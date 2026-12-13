/**
 * @file app_state.c
 * @brief 核心业务状态机实现：按键 -> 播报 -> 录音 -> 上传/离线 -> IDLE。
 * @rule E-11 上传结束立即回到 IDLE，不等待服务端下行
 * @rule E-12 无网络落盘离线队列
 */

#include "app/app_state.h"

#include <stdio.h>
#include <string.h>

#include "domain/call_flow.h"
#include "driver/board_gpio.h"
#include "driver/button.h"
#include "driver/fs_littlefs.h"
#include "esp_log.h"
#include "esp_random.h"
#include "service/audio_service.h"
#include "service/net_service.h"
#include "service/recorder.h"

#define APP_RECORD_DIR "/littlefs/rec"
#define APP_CAPTURE_TIMEOUT_MS 5u

#ifndef APP_FIRMWARE_VERSION
#define APP_FIRMWARE_VERSION "0.1.0"
#endif

static const char *k_tag = "app_state";

static app_state_t s_state;
static call_flow_t s_flow;
static recorder_t s_rec;
static button_t s_btn;
static char s_event_id[37];
static char s_firmware_version[16];
static device_event_v1_t s_event;
static bool s_upload_pending;
static bool s_record_failed;

static const char *k_state_names[] = {
    "INIT", "IDLE", "PROMPTING", "RECORDING", "UPLOADING", "OFFLINE_STORE", "PROVISIONING",
};

const char *app_state_name(app_state_t state)
{
    size_t index = (size_t)state;

    if (index >= sizeof(k_state_names) / sizeof(k_state_names[0])) {
        return "UNKNOWN";
    }
    return k_state_names[index];
}

static void enter_state(app_state_t next)
{
    if (s_state == next) {
        return;
    }
    ESP_LOGI(k_tag, "%s -> %s", app_state_name(s_state), app_state_name(next));
    s_state = next;
}

/** eventId：evt + 8 位毫秒时间戳 + 4 位随机，满足 ≤36 且唯一性足够 */
static void make_event_id(int64_t now_ms)
{
    (void)snprintf(s_event_id, sizeof(s_event_id), "evt%08lx%04x", (unsigned long)(now_ms & 0xFFFFFFFF),
                   (unsigned)(esp_random() & 0xFFFFu));
}

static void prepare_event(int64_t now_ms)
{
    memset(&s_event, 0, sizeof(s_event));
    s_event.schema_version = DEVICE_EVENT_SCHEMA_VERSION;
    (void)snprintf(s_event.event_id, sizeof(s_event.event_id), "%s", s_event_id);
    (void)snprintf(s_event.device_id, sizeof(s_event.device_id), "%s", net_service_device_id());
    (void)snprintf(s_event.firmware_version, sizeof(s_event.firmware_version), "%s", s_firmware_version);
    s_event.timestamp_ms = now_ms;
    s_event.type = DEVICE_EVENT_TYPE_CALL_TRIGGERED;
    s_event.nfc_state = DEVICE_NFC_STATE_NONE;
    s_event.battery_mv = board_battery_read_mv();
    s_event.error_code = 0;
}

/* ---------------- call_flow 回调：把 domain 事件翻译成服务调用 ---------------- */

static void on_prompt(void *ctx, call_prompt_t prompt)
{
    (void)ctx;
    (void)audio_service_prompt(prompt);
}

static void on_record_start(void *ctx, int64_t now_ms)
{
    (void)ctx;
    if (recorder_start(&s_rec, s_event_id, now_ms) != ERROR_CODE_NONE ||
        audio_service_capture_begin() != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "录音启动失败");
        s_record_failed = true;
        return;
    }
    enter_state(APP_STATE_RECORDING);
}

static void on_record_stop(void *ctx)
{
    (void)ctx;
    (void)audio_service_capture_end();
    (void)recorder_stop(&s_rec);
}

static void on_discard(void *ctx)
{
    (void)ctx;
    (void)recorder_discard(&s_rec, s_event_id);
}

static void on_upload(void *ctx)
{
    (void)ctx;
    s_upload_pending = true;
    enter_state(APP_STATE_UPLOADING);
}

static void on_sleep(void *ctx)
{
    (void)ctx;
    s_upload_pending = false;
    enter_state(APP_STATE_IDLE);
}

static const call_flow_ops_t k_ops = {
    .on_prompt = on_prompt,
    .on_record_start = on_record_start,
    .on_record_stop = on_record_stop,
    .on_upload = on_upload,
    .on_discard = on_discard,
    .on_sleep = on_sleep,
};

/* ---------------- 状态机 ---------------- */

/** 4G 状态文案（状态机日志用，不阻塞） */
static const char *modem_state_text(void)
{
    switch (net_service_modem_state()) {
    case NET_MODEM_ONLINE:
        return "在线";
    case NET_MODEM_BACKOFF:
        return "退避重试中";
    case NET_MODEM_DIALING:
        return "拨号中";
    default:
        return "离线";
    }
}

error_code_t app_state_init(const char *device_id,
                            const char *firmware_version,
                            bool wifi_online,
                            bool provisioning_active)
{
    error_code_t result;

    s_state = APP_STATE_INIT;
    (void)snprintf(s_firmware_version, sizeof(s_firmware_version), "%s",
                   (firmware_version != NULL) ? firmware_version : APP_FIRMWARE_VERSION);

    /* 配网模式：不初始化音频/录音/4G，避免与 BLE 配网抢占资源并产生无意义拨号 */
    if (provisioning_active) {
        enter_state(APP_STATE_PROVISIONING);
        ESP_LOGW(k_tag, "PROVISIONING：业务、录音与 4G 均已挂起，等待配网完成");
        return ERROR_CODE_NONE;
    }

    result = board_gpio_init();
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "GPIO 初始化失败");
        return result;
    }
    result = audio_service_init();
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "音频初始化失败");
        return result;
    }
    result = fs_littlefs_mount();
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "LittleFS 挂载失败");
        return result;
    }
    result = recorder_init(&s_rec, APP_RECORD_DIR);
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "录音器初始化失败（PSRAM 不足？）");
        return result;
    }
    result = net_service_init(device_id, s_firmware_version, wifi_online);
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "网络服务初始化失败");
        return result;
    }
    call_flow_init(&s_flow, NULL, &k_ops);
    button_init(&s_btn);

    /* 4G 拨号/补传交给后台网络任务：失败按指数退避，不阻塞按键 */
    (void)net_service_start();

    enter_state(APP_STATE_IDLE);
    ESP_LOGI(k_tag, "INIT 完成 -> IDLE（Wi-Fi=%s，4G=%s，离线积压 %u 条）",
             wifi_online ? "在线" : "离线", modem_state_text(),
             (unsigned)net_service_pending_count());
    return ERROR_CODE_NONE;
}

/** RECORDING：读取 20ms PCM、编码、喂给 domain 判定 */
static void tick_recording(int64_t now_ms)
{
    int16_t frame[RECORDER_FRAME_SAMPLES];
    size_t got = 0;
    button_event_t event;

    if (audio_service_read(frame, RECORDER_FRAME_SAMPLES, &got, APP_CAPTURE_TIMEOUT_MS) ==
            ERROR_CODE_NONE &&
        got > 0) {
        (void)recorder_push_pcm(&s_rec, frame, got);
        (void)recorder_process(&s_rec, now_ms);
        call_flow_audio_frame(&s_flow, now_ms, audio_service_has_voice(frame, got));
    } else {
        call_flow_tick(&s_flow, now_ms);
    }

    event = button_poll(&s_btn, board_button_pressed(), now_ms);
    if (event == BUTTON_EVENT_PRESSED) {
        call_flow_button_down(&s_flow, now_ms);
    } else if (event == BUTTON_EVENT_SHORT_PRESS) {
        call_flow_button_up(&s_flow, now_ms);
    } else if (event == BUTTON_EVENT_LONG_PRESS) {
        /* 长按判定在 call_flow_tick 内完成（press_active 已置位） */
        call_flow_tick(&s_flow, now_ms);
    }
}

/** UPLOADING：上传音频 + 发布事件；失败自动落盘离线队列 */
static void tick_uploading(int64_t now_ms)
{
    error_code_t result;

    if (!s_upload_pending) {
        return;
    }
    s_upload_pending = false;
    prepare_event(now_ms);
    result = net_service_deliver(&s_event, s_rec.event_dir);
    if (result == ERROR_CODE_NONE) {
        (void)recorder_discard(&s_rec, s_event_id);
        call_flow_upload_done(&s_flow, now_ms, true);
        enter_state(APP_STATE_IDLE);
        return;
    }
    /* 事件由 net_service 入队，音频目录保留供 BLE 中继/补传 */
    call_flow_upload_done(&s_flow, now_ms, false);
    enter_state(APP_STATE_OFFLINE_STORE);
}

void app_state_tick(int64_t now_ms)
{
    switch (s_state) {
    case APP_STATE_INIT:
        /* init 由 app_main 调 app_state_init() 完成，这里不做事 */
        break;

    case APP_STATE_IDLE: {
        button_event_t event = button_poll(&s_btn, board_button_pressed(), now_ms);

        /* 联网补传由 net_worker 后台按退避节奏执行，这里保持静默、不阻塞按键 */
        if (event == BUTTON_EVENT_PRESSED) {
            make_event_id(now_ms);
            s_record_failed = false;
            enter_state(APP_STATE_PROMPTING);
            /* 同步播报「请说」，随后 on_record_start 进入 RECORDING */
            call_flow_button_down(&s_flow, now_ms);
            if (s_record_failed) {
                s_record_failed = false;
                call_flow_record_failed(&s_flow, now_ms);
            }
        }
        break;
    }

    case APP_STATE_RECORDING:
        tick_recording(now_ms);
        break;

    case APP_STATE_UPLOADING:
        tick_uploading(now_ms);
        break;

    case APP_STATE_OFFLINE_STORE:
        ESP_LOGW(k_tag, "OFFLINE_STORE：待补传 %u 条，4G=%s（%lu 秒后重试），音频保留在 %s",
                 (unsigned)net_service_pending_count(), modem_state_text(),
                 (unsigned long)(net_service_backoff_remaining_ms() / 1000u), s_rec.event_dir);
        enter_state(APP_STATE_IDLE);
        break;

    case APP_STATE_PROVISIONING:
        /* 配网中：不轮询按键、不录音、不拨号；BLE/AP 保持开启，主任务阻塞等配置 */
        break;

    default:
        break;
    }
}

app_state_t app_state_current(void)
{
    return s_state;
}

bool app_state_ready(void)
{
    return s_state != APP_STATE_INIT;
}
