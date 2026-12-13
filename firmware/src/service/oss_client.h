#pragma once

/**
 * @file oss_client.h
 * @brief 录音分片上传 OSS 并返回对象 key（E-12/E-22/G-08）。
 * @rule E-22 事件音频通过 OSS 直传，事件体只携带对象 key，禁止 base64 内联
 * @rule E-12 上传失败由调用方写离线队列，下次心跳补传
 * @rule G-08 audioRef 为 OSS object key；空串表示 null
 *
 * 真实构建使用 HTTP PUT 上传预签名 URL；HOST_TEST 返回确定的假 key 供单测。
 */

#include <stddef.h>

#include "domain/error_codes.h"

/**
 * @brief 上传一次呼叫的全部分片，成功时输出 OSS 对象 key。
 * @param device_id 设备 ID（来自 NVS）
 * @param event_id  事件 ID（同一次呼叫幂等键）
 * @param chunk_dir 该事件分片目录，如 /littlefs/rec/<eventId>
 * @param out_ref   输出 audioRef（对象 key），失败时置空
 * @param out_len   out_ref 容量
 * @return ERROR_CODE_NONE 成功；其余为失败原因（上层据此写离线队列）
 */
error_code_t oss_upload_audio(const char *device_id,
                              const char *event_id,
                              const char *chunk_dir,
                              char *out_ref,
                              size_t out_len);
