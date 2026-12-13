/**
 * @file call_flow.c
 * @brief 一键呼叫主状态机实现。
 * @rule E-27 录音时长控制（委托 recorder_timing）
 * @rule E-28 误触取消与长按取消
 * @rule E-31 固定语音提示集
 * @rule G-25 取消后删除分片、不上传
 * @rule E-11 上传结束立即进入 SLEEP，不等服务端下行
 */

#include "domain/call_flow.h"

#include <string.h>

/*
 * 状态机保持纯逻辑（host 单测可复现），日志仅在设备构建启用。
 * 为什么用两个 tag：CALL_FLOW 描述状态迁移，RECORDER 描述录音结束原因，便于串口过滤。
 */
#ifdef HOST_TEST
#define FLOW_LOG(fmt, ...) ((void)0)
#define REC_LOG(fmt, ...) ((void)0)
#else
#include "esp_log.h"
#define FLOW_LOG(fmt, ...) ESP_LOGI("CALL_FLOW", fmt, ##__VA_ARGS__)
#define REC_LOG(fmt, ...) ESP_LOGI("RECORDER", fmt, ##__VA_ARGS__)
#endif

static const char *stop_reason_text(recorder_stop_reason_t reason)
{
    switch (reason) {
    case RECORDER_STOP_SILENCE:
        return "Silence timeout, stopping";
    case RECORDER_STOP_MAX_RECORD:
        return "Max duration reached (180s), stopping";
    case RECORDER_STOP_MAX_TOTAL:
        return "Max total duration reached (600s), stopping";
    default:
        return "Stopping";
    }
}

static int64_t elapsed_ms(int64_t now_ms, int64_t start_ms)
{
    int64_t delta = now_ms - start_ms;

    return (delta < 0) ? 0 : delta;
}

void call_flow_config_default(call_flow_config_t *config)
{
    if (config == NULL) {
        return;
    }
    config->timing = *recorder_timing_default_config();
    config->battery_low_mv = 3400;
}

void call_flow_init(call_flow_t *flow, const call_flow_config_t *cfg, const call_flow_ops_t *ops)
{
    if (flow == NULL) {
        return;
    }
    memset(flow, 0, sizeof(*flow));
    if (cfg != NULL) {
        flow->config = *cfg;
    } else {
        call_flow_config_default(&flow->config);
    }
    if (ops != NULL) {
        flow->ops = *ops;
    }
    flow->state = CALL_STATE_IDLE;
    recorder_timing_init(&flow->timing, &flow->config.timing, 0);
}

static void notify_prompt(call_flow_t *flow, call_prompt_t prompt)
{
    if (flow->ops.on_prompt != NULL) {
        flow->ops.on_prompt(flow->ops.ctx, prompt);
    }
}

/**
 * @rule G-25/E-28 取消路径只停止录音并删除分片，绝不调用 on_upload，
 *                保证误触不会产生任何上报事件与流量。
 */
static void cancel_recording(call_flow_t *flow, int64_t now_ms)
{
    (void)now_ms;
    flow->press_active = false;
    if (flow->ops.on_record_stop != NULL) {
        flow->ops.on_record_stop(flow->ops.ctx);
    }
    if (flow->ops.on_discard != NULL) {
        flow->ops.on_discard(flow->ops.ctx);
    }
    notify_prompt(flow, CALL_PROMPT_CANCELLED);
    flow->state = CALL_STATE_SLEEP;
    FLOW_LOG("State -> SLEEP (cancelled)");
    if (flow->ops.on_sleep != NULL) {
        flow->ops.on_sleep(flow->ops.ctx);
    }
}

static void finish_and_upload(call_flow_t *flow, int64_t now_ms, recorder_stop_reason_t reason)
{
    (void)now_ms;
    flow->press_active = false;
    if (reason != RECORDER_STOP_NONE) {
        REC_LOG("%s", stop_reason_text(reason));
    }
    if (flow->ops.on_record_stop != NULL) {
        flow->ops.on_record_stop(flow->ops.ctx);
    }
    flow->state = CALL_STATE_UPLOADING;
    FLOW_LOG("State -> UPLOADING");
    notify_prompt(flow, CALL_PROMPT_RECORDED_SENDING);
    if (flow->ops.on_upload != NULL) {
        /*
         * Task 3 上传契约：应用层 on_upload 必须按序执行
         *   1) modem_mqtt_publish() 上报 CALL_TRIGGERED 事件；
         *   2) upload_file_via_http() 上传录音分片（失败保留文件待补传）；
         *   3) call_flow_upload_done(success)，失败时由本状态机播报“网络不可用”。
         */
        flow->ops.on_upload(flow->ops.ctx);
    }
}

void call_flow_button_down(call_flow_t *flow, int64_t now_ms)
{
    if (flow == NULL) {
        return;
    }
    switch (flow->state) {
    case CALL_STATE_IDLE:
        recorder_timing_init(&flow->timing, &flow->config.timing, now_ms);
        if (recorder_timing_begin_record(&flow->timing, now_ms) != ERROR_CODE_NONE) {
            call_flow_record_failed(flow, now_ms);
            return;
        }
        flow->state = CALL_STATE_RECORDING;
        flow->press_start_ms = now_ms;
        flow->press_active = true;
        /*
         * 为什么先播报再开麦：MAX98357 与麦克风同板，先播「请说」再启动 I2S RX，
         * 避免把提示音录进首帧；on_prompt 同步播完（约 480ms）后 on_record_start
         * 内部再留 500ms 静默，确保功放尾音衰减完。
         */
        notify_prompt(flow, CALL_PROMPT_PLEASE_SPEAK);
        if (flow->ops.on_record_start != NULL) {
            flow->ops.on_record_start(flow->ops.ctx, now_ms);
        }
        FLOW_LOG("State -> RECORDING");
        break;
    case CALL_STATE_RECORDING:
        if (recorder_timing_in_cancel_window(&flow->timing, now_ms)) {
            // Rule E-28: 开始录音 5s 内再次短按，判定为误触，立即取消且不上传
            cancel_recording(flow, now_ms);
        } else {
            flow->press_start_ms = now_ms;
            flow->press_active = true;
        }
        break;
    case CALL_STATE_UPLOADING:
    case CALL_STATE_SLEEP:
    default:
        /* 上传/休眠阶段忽略按键，避免重复触发事件（E-11 发送后不等下行） */
        break;
    }
}

void call_flow_button_up(call_flow_t *flow, int64_t now_ms)
{
    int64_t held_ms;

    if (flow == NULL || flow->state != CALL_STATE_RECORDING || !flow->press_active) {
        return;
    }
    flow->press_active = false;
    held_ms = elapsed_ms(now_ms, flow->press_start_ms);
    if (recorder_timing_long_press_cancels(&flow->timing, (uint32_t)held_ms)) {
        REC_LOG("Stopped by user (long press cancel)");
        cancel_recording(flow, now_ms);
        return;
    }
    if (!recorder_timing_in_cancel_window(&flow->timing, now_ms)) {
        /* 超过 5s 取消窗口后的短按 = 手动结束录音，进入发送流程 */
        REC_LOG("Stopped by user");
        finish_and_upload(flow, now_ms, RECORDER_STOP_NONE);
    } else {
        /* 开始录音 5s 内松开属于正常操作，不结束录音，继续等待语音/静音判定 */
    }
}

void call_flow_tick(call_flow_t *flow, int64_t now_ms)
{
    recorder_stop_reason_t reason;
    int64_t held_ms;

    if (flow == NULL || flow->state != CALL_STATE_RECORDING) {
        return;
    }

    if (flow->press_active) {
        held_ms = elapsed_ms(now_ms, flow->press_start_ms);
        if (recorder_timing_long_press_cancels(&flow->timing, (uint32_t)held_ms)) {
            // Rule E-28: 长按 3s 取消，不依赖触摸屏或复杂手势，适合老年人
            REC_LOG("Stopped by user (long press cancel)");
            cancel_recording(flow, now_ms);
            return;
        }
    }

    reason = recorder_timing_on_frame(&flow->timing, now_ms, false);
    if (reason != RECORDER_STOP_NONE) {
        // Rule G-26: 到达 180s/600s 或 8s 静音后统一收尾并提示「已记录，正在发送」
        finish_and_upload(flow, now_ms, reason);
    }
}

void call_flow_audio_frame(call_flow_t *flow, int64_t now_ms, bool has_voice)
{
    recorder_stop_reason_t reason;

    if (flow == NULL || flow->state != CALL_STATE_RECORDING) {
        return;
    }
    reason = recorder_timing_on_frame(&flow->timing, now_ms, has_voice);
    if (reason != RECORDER_STOP_NONE) {
        finish_and_upload(flow, now_ms, reason);
    }
}

void call_flow_upload_done(call_flow_t *flow, int64_t now_ms, bool success)
{
    (void)now_ms;
    if (flow == NULL || flow->state != CALL_STATE_UPLOADING) {
        return;
    }
    if (!success) {
        // Rule E-12: 上传失败由调用方写入离线队列，随后补传为 OFFLINE_BACKFILL
        notify_prompt(flow, CALL_PROMPT_NETWORK_UNAVAILABLE);
    }
    flow->state = CALL_STATE_SLEEP;
    FLOW_LOG("State -> SLEEP (upload done, success=%d)", (int)success);
    if (flow->ops.on_sleep != NULL) {
        flow->ops.on_sleep(flow->ops.ctx);
    }
}

void call_flow_battery_low(call_flow_t *flow)
{
    if (flow == NULL || flow->battery_low_reported || flow->state == CALL_STATE_SLEEP) {
        return;
    }
    flow->battery_low_reported = true;
    notify_prompt(flow, CALL_PROMPT_LOW_BATTERY);
}

void call_flow_record_failed(call_flow_t *flow, int64_t now_ms)
{
    (void)now_ms;
    if (flow == NULL) {
        return;
    }
    flow->press_active = false;
    if (flow->ops.on_record_stop != NULL) {
        flow->ops.on_record_stop(flow->ops.ctx);
    }
    if (flow->ops.on_discard != NULL) {
        flow->ops.on_discard(flow->ops.ctx);
    }
    flow->state = CALL_STATE_SLEEP;
    FLOW_LOG("State -> SLEEP (record failed)");
    if (flow->ops.on_sleep != NULL) {
        flow->ops.on_sleep(flow->ops.ctx);
    }
}

call_state_t call_flow_state(const call_flow_t *flow)
{
    return (flow != NULL) ? flow->state : CALL_STATE_IDLE;
}

const char *call_prompt_text(call_prompt_t prompt)
{
    switch (prompt) {
    case CALL_PROMPT_PLEASE_SPEAK:
        return "请说";
    case CALL_PROMPT_CANCELLED:
        return "已取消";
    case CALL_PROMPT_RECORDED_SENDING:
        return "已记录，正在发送";
    case CALL_PROMPT_LOW_BATTERY:
        return "电量低";
    case CALL_PROMPT_NETWORK_UNAVAILABLE:
        return "网络不可用";
    default:
        return "";
    }
}
