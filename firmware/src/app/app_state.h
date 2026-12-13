/**
 * @file app_state.h
 * @brief 核心业务状态机（应用层）。
 * @rule E-11 上传结束立即回到 IDLE
 * @rule E-12 无网络时录音落盘并进入离线队列
 * @rule E-27/E-28 录音时长与取消手势由 domain 层判定
 *
 * 状态流转：
 *   INIT -> IDLE -> PROMPTING -> RECORDING -> UPLOADING
 *                                          -> OFFLINE_STORE -> IDLE
 *   RECORDING 取消/失败 -> IDLE
 *   无 Wi-Fi 凭据且进入 BLE/AP 配网 -> PROVISIONING（业务与 4G 全部挂起）
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "domain/error_codes.h"

typedef enum {
    APP_STATE_INIT = 0,
    APP_STATE_IDLE,
    APP_STATE_PROMPTING,
    APP_STATE_RECORDING,
    APP_STATE_UPLOADING,
    APP_STATE_OFFLINE_STORE,
    APP_STATE_PROVISIONING, /**< 配网中：不录音、不拨号，等待 app_main 重启 */
} app_state_t;

/**
 * @brief INIT：初始化 GPIO/音频/LittleFS/网络/录音器，成功后进入 IDLE。
 * @param device_id 设备 ID（NVS 或 MAC 派生）
 * @param firmware_version 固件版本（≤15 字符）
 * @param wifi_online 启动阶段 STA 是否已连接
 * @param provisioning_active true 时直接进入 PROVISIONING：
 *        跳过音频/录音器/4G 初始化，按键与业务全部挂起
 * @note BLE（配网或信标）由 main 按入网结果选择，避免与配网抢占 NimBLE。
 */
error_code_t app_state_init(const char *device_id,
                            const char *firmware_version,
                            bool wifi_online,
                            bool provisioning_active);

/** 主循环每 20ms 调用一次：驱动按键、录音、上传与补传 */
void app_state_tick(int64_t now_ms);

/** 当前状态 */
app_state_t app_state_current(void);

/** INIT 是否完成（peripherals ready） */
bool app_state_ready(void);

/** 状态名（日志/测试） */
const char *app_state_name(app_state_t state);
