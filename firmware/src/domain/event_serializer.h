#pragma once

/**
 * @file event_serializer.h
 * @brief 设备事件唯一序列化模块（E-18~E-21）。
 * @rule E-18 字段顺序固定
 * @rule E-19 事件类型枚举值固定
 * @rule E-20 NFC 状态枚举值固定
 * @rule E-21 固定 512 字节缓冲，超长拒绝发送
 *
 * 本模块为纯 C、无 ESP-IDF 依赖，可在主机单元测试中直接编译。
 */

#include <stddef.h>

#include "domain/error_codes.h"
#include "contracts/device_event.h"

/** 事件类型 -> 契约字符串（E-19），非法枚举返回 NULL */
const char *event_type_to_string(device_event_type_t type);

/** NFC 状态 -> 契约字符串（E-20），非法枚举返回 NULL */
const char *nfc_state_to_string(device_nfc_state_t state);

/** 契约字符串 -> 事件类型，成功返回 0 */
error_code_t event_type_from_string(const char *text, device_event_type_t *out_type);

/**
 * @brief 将 device_event_v1_t 序列化为契约 JSON。
 * @param event    事件结构（唯一真源 device_event.h）
 * @param out      输出缓冲
 * @param out_cap  输出缓冲容量
 * @param out_len  实际写入长度（不含结尾 NUL），失败置 0
 * @return ERROR_CODE_NONE 成功；ERROR_CODE_INVALID_PARAM 字段非法或超长拒发
 *
 * @rule E-21 序列化结果超过 DEVICE_EVENT_JSON_MAX_BYTES(512) 时整体拒绝，
 *            不截断、不发送半包，避免后端解析到残缺事件。
 */
error_code_t event_serialize(const device_event_v1_t *event,
                             char *out,
                             size_t out_cap,
                             size_t *out_len);
