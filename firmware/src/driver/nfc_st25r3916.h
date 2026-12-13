#pragma once

/**
 * @file nfc_st25r3916.h
 * @brief ST25R3916 NFC 读卡器抽象（init / power_off / verify）。
 * @rule E-10 NFC 默认物理断电，仅校验时短暂上电
 * @rule E-20 nfc.state 仅 NONE/VERIFIED/FAILED
 * @rule E-31 校验失败启用拍照兜底（接口预留）
 *
 * 当前无真实读卡器硬件：verify 走模拟实现并返回 FAILED + 拍照兜底标记，
 * 真实 SPI 交互留 TODO（见 nfc_st25r3916.c）。
 */

#include <stdbool.h>
#include <stdint.h>

#include "domain/error_codes.h"
#include "contracts/device_event.h"

/** 校验结果与兜底标记 */
typedef struct {
    device_nfc_state_t state;
    bool fallback_photo_requested;
    uint8_t tag_uid[10];
    uint8_t tag_uid_len;
} nfc_verify_result_t;

/** 初始化抽象层（不上电，不发起 SPI 事务） */
error_code_t nfc_init(void);

/** 物理断电（负载开关 EN 拉低），任意状态下安全可重复调用 */
error_code_t nfc_power_off(void);

/**
 * @brief 上电 -> 读卡校验 -> 立即断电。
 * @note 硬件缺失/通信失败时 state=FAILED 且 fallback_photo_requested=true，
 *       由上层事件携带 FAILED 并触发拍照兜底（接口预留）。
 */
error_code_t nfc_verify(nfc_verify_result_t *result);

/** 是否已请求拍照兜底（供主流程轮询） */
bool nfc_fallback_requested(void);

/** 清除兜底标记（拍照完成或用户确认后） */
void nfc_fallback_clear(void);
