/**
 * @file recorder_timing.c
 * @brief 录音时长控制实现（注入时钟，纯逻辑）。
 * @rule E-27 180s 单次上限 / 8s 静音结束 / 600s 总时长强制结束
 * @rule E-28 5s 取消窗口 / 长按 3s 取消
 * @rule E-29 30s 或 1500 packet 分片
 */

#include "domain/recorder_timing.h"

#include <string.h>

static const recorder_timing_config_t k_default_config = {
    .max_record_ms = RECORDER_DEFAULT_MAX_RECORD_MS,
    .silence_stop_ms = RECORDER_DEFAULT_SILENCE_STOP_MS,
    .max_total_ms = RECORDER_DEFAULT_MAX_TOTAL_MS,
    .cancel_window_ms = RECORDER_DEFAULT_CANCEL_WINDOW_MS,
    .long_press_cancel_ms = RECORDER_DEFAULT_LONG_PRESS_CANCEL_MS,
    .chunk_ms = RECORDER_DEFAULT_CHUNK_MS,
    .chunk_max_packets = RECORDER_DEFAULT_CHUNK_MAX_PACKETS,
};

const recorder_timing_config_t *recorder_timing_default_config(void)
{
    return &k_default_config;
}

bool recorder_timing_config_is_valid(const recorder_timing_config_t *cfg)
{
    if (cfg == NULL) {
        return false;
    }
    if (cfg->max_record_ms == 0 || cfg->silence_stop_ms == 0 || cfg->max_total_ms == 0 ||
        cfg->cancel_window_ms == 0 || cfg->long_press_cancel_ms == 0 || cfg->chunk_ms == 0 ||
        cfg->chunk_max_packets == 0) {
        return false;
    }
    if (cfg->silence_stop_ms > cfg->max_record_ms) {
        return false;
    }
    if (cfg->max_record_ms > cfg->max_total_ms) {
        return false;
    }
    return true;
}

void recorder_timing_init(recorder_timing_t *timing,
                          const recorder_timing_config_t *cfg,
                          int64_t event_trigger_ms)
{
    if (timing == NULL) {
        return;
    }
    memset(timing, 0, sizeof(*timing));
    timing->cfg = (cfg != NULL) ? cfg : &k_default_config;
    timing->session_start_ms = event_trigger_ms;
    timing->record_start_ms = event_trigger_ms;
    timing->last_voice_ms = event_trigger_ms;
    timing->chunk_start_ms = event_trigger_ms;
    timing->recording = false;
}

error_code_t recorder_timing_begin_record(recorder_timing_t *timing, int64_t now_ms)
{
    if (timing == NULL || timing->cfg == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (timing->recording) {
        return ERROR_CODE_INTERNAL;
    }
    timing->recording = true;
    timing->session_start_ms = now_ms;
    timing->record_start_ms = now_ms;
    timing->last_voice_ms = now_ms;
    timing->chunk_start_ms = now_ms;
    timing->chunk_packets = 0;
    timing->chunk_index = 0;
    timing->total_packets = 0;
    return ERROR_CODE_NONE;
}

/**
 * @rule E-27 判定顺序：总时长（600s）优先于单次上限（180s），静音结束最后判定，
 *            保证任何情况下都不会突破硬上限继续录音。
 */
recorder_stop_reason_t recorder_timing_on_frame(recorder_timing_t *timing,
                                                int64_t now_ms,
                                                bool has_voice)
{
    if (timing == NULL || timing->cfg == NULL || !timing->recording) {
        return RECORDER_STOP_NONE;
    }

    if (has_voice) {
        timing->last_voice_ms = now_ms;
    }

    if (now_ms - timing->session_start_ms >= (int64_t)timing->cfg->max_total_ms) {
        timing->recording = false;
        return RECORDER_STOP_MAX_TOTAL;
    }
    if (now_ms - timing->record_start_ms >= (int64_t)timing->cfg->max_record_ms) {
        timing->recording = false;
        return RECORDER_STOP_MAX_RECORD;
    }
    if (now_ms - timing->last_voice_ms >= (int64_t)timing->cfg->silence_stop_ms) {
        // Rule G-26: 连续 8s 无人说话自动收尾，避免录到无意义环境音并浪费电量/流量
        timing->recording = false;
        return RECORDER_STOP_SILENCE;
    }
    return RECORDER_STOP_NONE;
}

bool recorder_timing_in_cancel_window(const recorder_timing_t *timing, int64_t now_ms)
{
    if (timing == NULL || timing->cfg == NULL) {
        return false;
    }
    /* Rule E-28: 只有在开始录音后的 5s 内，第二次短按才被视为误触取消 */
    return (now_ms - timing->record_start_ms) <= (int64_t)timing->cfg->cancel_window_ms;
}

bool recorder_timing_long_press_cancels(const recorder_timing_t *timing, uint32_t held_ms)
{
    if (timing == NULL || timing->cfg == NULL) {
        return false;
    }
    /* Rule E-28: 长按 3s 立即取消，老人无需精确双击 */
    return held_ms >= timing->cfg->long_press_cancel_ms;
}

/**
 * @rule E-29 分片条件：累计 30s 或 1500 个 packet，先到先切。
 */
bool recorder_timing_note_packet(recorder_timing_t *timing, int64_t now_ms, uint32_t packet_bytes)
{
    (void)packet_bytes;
    if (timing == NULL || timing->cfg == NULL) {
        return false;
    }
    timing->chunk_packets++;
    timing->total_packets++;
    if (timing->chunk_packets >= timing->cfg->chunk_max_packets) {
        return true;
    }
    return (now_ms - timing->chunk_start_ms) >= (int64_t)timing->cfg->chunk_ms;
}

void recorder_timing_cut_chunk(recorder_timing_t *timing, int64_t now_ms)
{
    if (timing == NULL) {
        return;
    }
    timing->chunk_index++;
    timing->chunk_packets = 0;
    timing->chunk_start_ms = now_ms;
}

uint32_t recorder_timing_duration_ms(const recorder_timing_t *timing, int64_t now_ms)
{
    if (timing == NULL || now_ms <= timing->record_start_ms) {
        return 0;
    }
    return (uint32_t)(now_ms - timing->record_start_ms);
}
