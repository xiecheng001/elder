#pragma once

/**
 * @file opus_chunk.h
 * @brief Opus packet 分片文件格式的纯逻辑（无 ESP-IDF 依赖）。
 * @rule E-27 分片文件内容为连续 [uint16 length][packet bytes] 流
 * @rule E-29 每 30s 或 1500 packet 切分片
 *
 * 选择自定义长度前缀而不是 Ogg 封装，避免固件引入 Ogg 封装库；
 * 后端与测试可按 2 字节长度前缀逐包切分并交给 libopus 解码。
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"
#include "domain/recorder_timing.h"

/** 单分片上限：24kbps × 30s = 90KB，留 8KB 余量 */
#define OPUS_CHUNK_MAX_BYTES (98304u)
/** 单个 Opus packet 协议上限 1275 字节 */
#define OPUS_PACKET_MAX_BYTES 1275u

/** 分片写入器（缓冲由调用方提供，通常位于 PSRAM） */
typedef struct {
    uint8_t *buffer;
    size_t capacity;
    size_t used;
    uint32_t packet_count;
    int64_t start_ms;
} opus_chunk_writer_t;

/** 绑定外部缓冲并重置写入器 */
error_code_t opus_chunk_begin(opus_chunk_writer_t *writer,
                              uint8_t *buffer,
                              size_t capacity,
                              int64_t now_ms);

/**
 * @brief 追加一个 Opus packet（自动写入 2 字节长度前缀）。
 * @return ERROR_CODE_INVALID_PARAM packet 非法或缓冲不足
 */
error_code_t opus_chunk_append_packet(opus_chunk_writer_t *writer,
                                      const uint8_t *packet,
                                      uint16_t packet_len,
                                      int64_t now_ms);

/** 当前分片是否已满足切分条件（>=30s 或 >=1500 packet） */
bool opus_chunk_should_cut(const opus_chunk_writer_t *writer,
                           int64_t now_ms,
                           const recorder_timing_config_t *cfg);

/** 从 packet 流中读取下一包，成功返回 true 并推进 offset */
bool opus_packet_stream_next(const uint8_t *stream,
                             size_t stream_len,
                             size_t *offset,
                             uint8_t *out_packet,
                             uint16_t out_capacity,
                             uint16_t *out_len);
