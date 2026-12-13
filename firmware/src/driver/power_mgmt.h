#pragma once

/**
 * @file power_mgmt.h
 * @brief 低功耗结构：看门狗、深睡前状态保存、按键+定时唤醒（SubTask 7.9）。
 * @rule E-10 深度睡眠
 * @rule E-13 看门狗
 * @rule E-14 仅按键中断与心跳定时唤醒
 * @rule E-17 深睡前仅保存状态量到 RTC/NVS
 * @rule E-15 禁止 5V 升压（电路约束见 .c 文件头）
 */

#include <stdbool.h>
#include <stdint.h>

#include "domain/error_codes.h"

/** 深睡期间保留的状态量（无音频、无凭据） */
typedef struct {
    uint32_t boot_count;
    uint32_t last_event_seq;
    uint16_t battery_mv;
    uint8_t nfc_state;
    uint8_t reserved;
} power_state_t;

/** 心跳唤醒周期（秒），生产环境按 device-config 下发；默认 1 小时 */
#define POWER_HEARTBEAT_WAKEUP_SEC 3600u

/** 初始化/重配任务看门狗（超时秒） */
error_code_t power_mgmt_watchdog_init(uint32_t timeout_sec);

/** 喂狗；主循环每轮调用 */
void power_mgmt_watchdog_feed(void);

/** NVS 读取上次状态（首次启动返回 ERROR_CODE_INVALID_PARAM） */
error_code_t power_mgmt_state_load(power_state_t *state);

/** 深睡前写入 RTC/NVS 状态量（E-17） */
error_code_t power_mgmt_state_save(const power_state_t *state);

/**
 * @brief 进入深度睡眠：仅按键（EXT1 低电平）与定时心跳可唤醒。
 * @param heartbeat_sec 定时唤醒周期，0 表示只保留按键唤醒
 * @note 调用前请关闭麦克风/NFC/I2S 并保存状态；本函数不返回。
 */
void power_mgmt_enter_deep_sleep(uint32_t heartbeat_sec);

/** 打印本次唤醒原因（调试用） */
void power_mgmt_log_wake_cause(void);
