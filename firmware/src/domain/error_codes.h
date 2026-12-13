#pragma once

/**
 * @file error_codes.h
 * @brief 固件统一错误码（E-09）。
 * @rule E-09 统一 error_code_t，事件 errorCode 字段只允许 0~99
 */

#include <stdint.h>

/** 统一错误码，直接写入 device_event_v1_t.error_code */
typedef enum {
    ERROR_CODE_NONE = 0,          /**< 成功 */
    ERROR_CODE_INVALID_PARAM = 1, /**< 参数错误 / 序列化超长拒发 */
    ERROR_CODE_NETWORK = 2,       /**< 网络失败 */
    ERROR_CODE_STORAGE = 3,       /**< 存储失败 */
    ERROR_CODE_AUDIO = 4,         /**< 音频采集/编码失败 */
    ERROR_CODE_NFC = 5,           /**< NFC 失败 */
    ERROR_CODE_POWER = 6,         /**< 电源/低电量 */
    ERROR_CODE_INTERNAL = 7,      /**< 内部错误 / 状态机非法迁移 */
} error_code_t;

#define ERROR_CODE_MAX_VALUE ((uint16_t)ERROR_CODE_INTERNAL)

/** 判断错误码是否在契约允许范围内（0~99，且为本模块定义值） */
static inline int error_code_is_valid(uint16_t value)
{
    return value <= ERROR_CODE_MAX_VALUE;
}
