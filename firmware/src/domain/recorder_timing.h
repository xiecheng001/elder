#pragma once

/**
 * @file recorder_timing.h
 * @brief 录音时长/静音/取消窗口的纯逻辑（无 ESP-IDF 依赖，注入时钟）。
 * @rule E-27 单次上限 180s、静音 8s 结束、总时长 600s 强制结束
 * @rule E-28 5s 内再次短按取消、长按 3s 取消
 * @rule G-25/G-26 误触取消与超长保护
 * @rule E-29 每 30s 或 1500 packet 切分片
 *
 * 所有时间均由调用方传入 now_ms（单调递增的毫秒），本模块不 sleep、不读系统时钟，
 * 因此可在主机单元测试中完全可复现。
 */

#include <stdbool.h>
#include <stdint.h>

#include "domain/error_codes.h"

#define RECORDER_DEFAULT_MAX_RECORD_MS 180000u
#define RECORDER_DEFAULT_SILENCE_STOP_MS 8000u
#define RECORDER_DEFAULT_MAX_TOTAL_MS 600000u
#define RECORDER_DEFAULT_CANCEL_WINDOW_MS 5000u
#define RECORDER_DEFAULT_LONG_PRESS_CANCEL_MS 3000u
#define RECORDER_DEFAULT_CHUNK_MS 30000u
#define RECORDER_DEFAULT_CHUNK_MAX_PACKETS 1500u

/** 录音时长与分片参数（默认值见上方宏） */
typedef struct {
    uint32_t max_record_ms;
    uint32_t silence_stop_ms;
    uint32_t max_total_ms;
    uint32_t cancel_window_ms;
    uint32_t long_press_cancel_ms;
    uint32_t chunk_ms;
    uint32_t chunk_max_packets;
} recorder_timing_config_t;

/** 返回默认配置（180s/8s/600s/5s/3s/30s/1500） */
const recorder_timing_config_t *recorder_timing_default_config(void);

/** 配置合法性校验：所有阈值必须 >0，静音阈值不得越过单次上限 */
bool recorder_timing_config_is_valid(const recorder_timing_config_t *cfg);

/** 录音结束原因 */
typedef enum {
    RECORDER_STOP_NONE = 0,
    RECORDER_STOP_MAX_RECORD = 1, /**< 达到单次 180s 上限 */
    RECORDER_STOP_SILENCE = 2,    /**< 连续 8s 静音 */
    RECORDER_STOP_MAX_TOTAL = 3,  /**< 总时长 600s 强制结束 */
} recorder_stop_reason_t;

/** 录音计时状态（由调用方持有，热路径无 malloc） */
typedef struct {
    const recorder_timing_config_t *cfg;
    int64_t session_start_ms; /**< 按键触发时刻，600s 总时长从这里计算 */
    int64_t record_start_ms;  /**< 实际开始录音时刻 */
    int64_t last_voice_ms;    /**< 最近一次检测到有效语音的时刻 */
    int64_t chunk_start_ms;   /**< 当前分片起点 */
    uint32_t chunk_packets;   /**< 当前分片已写入 packet 数 */
    uint32_t chunk_index;     /**< 当前分片序号 */
    uint32_t total_packets;   /**< 会话累计 packet 数 */
    bool recording;
} recorder_timing_t;

/** 初始化计时器；event_trigger_ms 为按键按下时刻（未传 cfg 时使用默认配置） */
void recorder_timing_init(recorder_timing_t *timing,
                          const recorder_timing_config_t *cfg,
                          int64_t event_trigger_ms);

/** 开始录音（记录录音起点、分片起点、静音基准），重复调用返回内部错误 */
error_code_t recorder_timing_begin_record(recorder_timing_t *timing, int64_t now_ms);

/**
 * @brief 每帧（20ms）调用，返回是否需要结束录音及原因。
 * @param has_voice 该帧是否为有效语音（非静音）
 */
recorder_stop_reason_t recorder_timing_on_frame(recorder_timing_t *timing,
                                                int64_t now_ms,
                                                bool has_voice);

/** 当前时刻是否仍处于 5s 误触取消窗口内（E-28/G-25） */
bool recorder_timing_in_cancel_window(const recorder_timing_t *timing, int64_t now_ms);

/** 按键已持续按住 held_ms，是否达到 3s 取消阈值（E-28） */
bool recorder_timing_long_press_cancels(const recorder_timing_t *timing, uint32_t held_ms);

/**
 * @brief 记录一个已写入分片的 Opus packet，返回是否需要切分片。
 * @return true 表示已达到 30s 或 1500 packet 阈值，调用方应 close 当前分片并开启下一片
 */
bool recorder_timing_note_packet(recorder_timing_t *timing, int64_t now_ms, uint32_t packet_bytes);

/** 执行切分片：chunk_index+1，重置当前分片计数 */
void recorder_timing_cut_chunk(recorder_timing_t *timing, int64_t now_ms);

/** 已录音时长（毫秒） */
uint32_t recorder_timing_duration_ms(const recorder_timing_t *timing, int64_t now_ms);
