#pragma once

/**
 * @file call_flow.h
 * @brief 一键呼叫主状态机 IDLE -> RECORDING -> UPLOADING -> SLEEP（纯逻辑）。
 * @rule E-27 180s 上限 / 8s 静音结束 / 600s 强制结束
 * @rule E-28 5s 内再次短按取消 / 长按 3s 取消
 * @rule E-31 固定语音提示集
 * @rule G-25 误触取消后不上传、清理分片
 * @rule E-11 发送后立即休眠，不等下行
 *
 * 状态机不直接操作 GPIO/网络/文件系统，全部通过 call_flow_ops_t 注入，
 * 便于主机单元测试断言调用顺序（例如取消时绝不触发 upload）。
 */

#include <stdbool.h>
#include <stdint.h>

#include "domain/recorder_timing.h"

/** 固定语音提示集（E-31），禁止运行时拼接文案 */
typedef enum {
    CALL_PROMPT_PLEASE_SPEAK = 0,       /**< 请说 */
    CALL_PROMPT_CANCELLED = 1,          /**< 已取消 */
    CALL_PROMPT_RECORDED_SENDING = 2,   /**< 已记录，正在发送 */
    CALL_PROMPT_LOW_BATTERY = 3,        /**< 电量低 */
    CALL_PROMPT_NETWORK_UNAVAILABLE = 4 /**< 网络不可用 */
} call_prompt_t;

/** 状态机状态（SubTask 7.6） */
typedef enum {
    CALL_STATE_IDLE = 0,
    CALL_STATE_RECORDING = 1,
    CALL_STATE_UPLOADING = 2,
    CALL_STATE_SLEEP = 3
} call_state_t;

/** 状态机配置 */
typedef struct {
    recorder_timing_config_t timing;
    uint16_t battery_low_mv;
} call_flow_config_t;

/** 外部动作回调（由 main.c 注入真实硬件/网络实现） */
typedef struct {
    void (*on_record_start)(void *ctx, int64_t now_ms);
    void (*on_record_stop)(void *ctx);
    void (*on_discard)(void *ctx); /**< 删除该 eventId 的分片与 manifest（G-25） */
    void (*on_upload)(void *ctx);
    void (*on_prompt)(void *ctx, call_prompt_t prompt);
    void (*on_sleep)(void *ctx);
    void *ctx;
} call_flow_ops_t;

/** 状态机实例（无动态内存） */
typedef struct {
    call_flow_config_t config;
    call_flow_ops_t ops;
    recorder_timing_t timing;
    call_state_t state;
    int64_t press_start_ms;
    bool press_active;
    bool battery_low_reported;
} call_flow_t;

/** 取得默认配置（180s/8s/600s/5s/3s），battery_low_mv=3400 */
void call_flow_config_default(call_flow_config_t *config);

/** 初始化状态机；cfg 为 NULL 时使用默认配置 */
void call_flow_init(call_flow_t *flow, const call_flow_config_t *cfg, const call_flow_ops_t *ops);

/** 按键按下（去抖后调用） */
void call_flow_button_down(call_flow_t *flow, int64_t now_ms);

/** 按键释放（去抖后调用） */
void call_flow_button_up(call_flow_t *flow, int64_t now_ms);

/** 周期 tick：驱动长按 3s 取消与时长上限判定（建议 100ms 一次） */
void call_flow_tick(call_flow_t *flow, int64_t now_ms);

/** 20ms 音频帧到达：更新静音计时并判定 180s/600s/8s 结束条件 */
void call_flow_audio_frame(call_flow_t *flow, int64_t now_ms, bool has_voice);

/** 上传结束（success=false 时由调用方先写入离线队列） */
void call_flow_upload_done(call_flow_t *flow, int64_t now_ms, bool success);

/** 电量低通知：仅播报一次「电量低」 */
void call_flow_battery_low(call_flow_t *flow);

/** 录音启动失败（编码器/I2S 错误）：清理并休眠 */
void call_flow_record_failed(call_flow_t *flow, int64_t now_ms);

call_state_t call_flow_state(const call_flow_t *flow);

/** 固定提示音文案（E-31），用于日志与语音播放映射 */
const char *call_prompt_text(call_prompt_t prompt);
