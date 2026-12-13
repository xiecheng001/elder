/**
 * @file opus_chunk.c
 * @brief Opus packet 分片流实现（纯逻辑）。
 * @rule E-27 2 字节小端长度前缀 + packet 原始字节
 * @rule E-29 30s / 1500 packet 切分片
 */

#include "domain/opus_chunk.h"

#include <string.h>

error_code_t opus_chunk_begin(opus_chunk_writer_t *writer,
                              uint8_t *buffer,
                              size_t capacity,
                              int64_t now_ms)
{
    if (writer == NULL || buffer == NULL || capacity == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(writer, 0, sizeof(*writer));
    writer->buffer = buffer;
    writer->capacity = capacity;
    writer->start_ms = now_ms;
    return ERROR_CODE_NONE;
}

/**
 * @rule E-27 长度前缀固定 2 字节（little-endian），解码端据此逐包切分。
 * @rule E-07 热路径零 malloc：缓冲在录音开始前一次性预分配。
 */
error_code_t opus_chunk_append_packet(opus_chunk_writer_t *writer,
                                      const uint8_t *packet,
                                      uint16_t packet_len,
                                      int64_t now_ms)
{
    size_t needed;

    (void)now_ms;
    if (writer == NULL || writer->buffer == NULL || packet == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (packet_len == 0 || packet_len > OPUS_PACKET_MAX_BYTES) {
        return ERROR_CODE_INVALID_PARAM;
    }
    needed = writer->used + 2u + packet_len;
    if (needed > writer->capacity) {
        // Rule E-27: 缓冲不足说明分片切分策略失效，拒绝写入而不是丢弃长度前缀，
        // 否则后端会读到错位的数据流。
        return ERROR_CODE_STORAGE;
    }
    writer->buffer[writer->used] = (uint8_t)(packet_len & 0xFFu);
    writer->buffer[writer->used + 1] = (uint8_t)((packet_len >> 8) & 0xFFu);
    memcpy(writer->buffer + writer->used + 2, packet, packet_len);
    writer->used = needed;
    writer->packet_count++;
    return ERROR_CODE_NONE;
}

bool opus_chunk_should_cut(const opus_chunk_writer_t *writer,
                           int64_t now_ms,
                           const recorder_timing_config_t *cfg)
{
    if (writer == NULL || cfg == NULL) {
        return false;
    }
    if (cfg->chunk_max_packets != 0 && writer->packet_count >= cfg->chunk_max_packets) {
        return true;
    }
    return cfg->chunk_ms != 0 && (now_ms - writer->start_ms) >= (int64_t)cfg->chunk_ms;
}

bool opus_packet_stream_next(const uint8_t *stream,
                             size_t stream_len,
                             size_t *offset,
                             uint8_t *out_packet,
                             uint16_t out_capacity,
                             uint16_t *out_len)
{
    uint16_t length;

    if (stream == NULL || offset == NULL || out_packet == NULL || out_len == NULL) {
        return false;
    }
    if (*offset + 2u > stream_len) {
        return false;
    }
    length = (uint16_t)(stream[*offset] | ((uint16_t)stream[*offset + 1] << 8));
    *offset += 2u;
    if (length == 0 || length > OPUS_PACKET_MAX_BYTES || *offset + length > stream_len) {
        return false;
    }
    if (length > out_capacity) {
        return false;
    }
    memcpy(out_packet, stream + *offset, length);
    *offset += length;
    *out_len = length;
    return true;
}
