/**
 * @file test_chunk_stream.c
 * @brief Opus 分片 2 字节长度前缀流单测（SubTask 8.3）。
 */

#include <string.h>

#include "domain/opus_chunk.h"
#include "unity.h"

static void test_append_and_split_packets(void)
{
    static const uint8_t packet_a[] = {0x11, 0x22, 0x33};
    static const uint8_t packet_b[] = {0x44, 0x55, 0x66, 0x77, 0x88};
    uint8_t buffer[64];
    opus_chunk_writer_t writer;
    uint8_t parsed[OPUS_PACKET_MAX_BYTES];
    uint16_t parsed_len = 0;
    size_t offset = 0;

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_begin(&writer, buffer, sizeof(buffer), 0));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          opus_chunk_append_packet(&writer, packet_a, sizeof(packet_a), 20));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          opus_chunk_append_packet(&writer, packet_b, sizeof(packet_b), 40));
    TEST_ASSERT_EQUAL_UINT32(2, writer.packet_count);
    TEST_ASSERT_EQUAL_UINT32(12, (uint32_t)writer.used);
    TEST_ASSERT_EQUAL_UINT8(3, buffer[0]);
    TEST_ASSERT_EQUAL_UINT8(0, buffer[1]);
    TEST_ASSERT_EQUAL_UINT8(5, buffer[5]);
    TEST_ASSERT_EQUAL_UINT8(0, buffer[6]);

    TEST_ASSERT_TRUE(opus_packet_stream_next(buffer, writer.used, &offset, parsed,
                                             sizeof(parsed), &parsed_len));
    TEST_ASSERT_EQUAL_UINT16(3, parsed_len);
    TEST_ASSERT_EQUAL_MEMORY(packet_a, parsed, sizeof(packet_a));
    TEST_ASSERT_TRUE(opus_packet_stream_next(buffer, writer.used, &offset, parsed,
                                             sizeof(parsed), &parsed_len));
    TEST_ASSERT_EQUAL_UINT16(5, parsed_len);
    TEST_ASSERT_EQUAL_MEMORY(packet_b, parsed, sizeof(packet_b));
    TEST_ASSERT_FALSE(opus_packet_stream_next(buffer, writer.used, &offset, parsed,
                                              sizeof(parsed), &parsed_len));
}

static void test_truncated_stream_rejected(void)
{
    static const uint8_t truncated[] = {0x05, 0x00, 0xAA, 0xBB};
    uint8_t parsed[OPUS_PACKET_MAX_BYTES];
    uint16_t parsed_len = 0;
    size_t offset = 0;

    TEST_ASSERT_FALSE(opus_packet_stream_next(truncated, sizeof(truncated), &offset, parsed,
                                              sizeof(parsed), &parsed_len));
}

static void test_zero_length_packet_rejected(void)
{
    static const uint8_t zero_len[] = {0x00, 0x00, 0xAA};
    uint8_t parsed[OPUS_PACKET_MAX_BYTES];
    uint16_t parsed_len = 0;
    size_t offset = 0;

    TEST_ASSERT_FALSE(opus_packet_stream_next(zero_len, sizeof(zero_len), &offset, parsed,
                                              sizeof(parsed), &parsed_len));
}

static void test_buffer_overflow_rejected(void)
{
    static const uint8_t packet[] = {0x01, 0x02, 0x03};
    uint8_t buffer[4];
    opus_chunk_writer_t writer;

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_begin(&writer, buffer, sizeof(buffer), 0));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_STORAGE,
                          opus_chunk_append_packet(&writer, packet, sizeof(packet), 0));
    TEST_ASSERT_EQUAL_UINT32(0, writer.packet_count);
}

static void test_cut_thresholds(void)
{
    static const uint8_t packet[] = {0x01};
    uint8_t buffer[128];
    opus_chunk_writer_t writer;
    recorder_timing_config_t cfg = *recorder_timing_default_config();

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_begin(&writer, buffer, sizeof(buffer), 0));
    TEST_ASSERT_FALSE(opus_chunk_should_cut(&writer, 29999, &cfg));
    TEST_ASSERT_TRUE(opus_chunk_should_cut(&writer, 30000, &cfg));

    cfg.chunk_max_packets = 3;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_begin(&writer, buffer, sizeof(buffer), 0));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_append_packet(&writer, packet, 1, 0));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_append_packet(&writer, packet, 1, 0));
    TEST_ASSERT_FALSE(opus_chunk_should_cut(&writer, 10, &cfg));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_append_packet(&writer, packet, 1, 0));
    TEST_ASSERT_TRUE(opus_chunk_should_cut(&writer, 10, &cfg));
}

static void test_invalid_packet_len_rejected(void)
{
    uint8_t packet[OPUS_PACKET_MAX_BYTES];
    uint8_t buffer[OPUS_CHUNK_MAX_BYTES];
    opus_chunk_writer_t writer;

    memset(packet, 0x5A, sizeof(packet));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_begin(&writer, buffer, sizeof(buffer), 0));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          opus_chunk_append_packet(&writer, packet, 0, 0));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          opus_chunk_append_packet(&writer, packet,
                                                   (uint16_t)(OPUS_PACKET_MAX_BYTES + 1), 0));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_append_and_split_packets);
    RUN_TEST(test_truncated_stream_rejected);
    RUN_TEST(test_zero_length_packet_rejected);
    RUN_TEST(test_buffer_overflow_rejected);
    RUN_TEST(test_cut_thresholds);
    RUN_TEST(test_invalid_packet_len_rejected);
    return UNITY_END();
}
