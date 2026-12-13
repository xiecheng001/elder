/**
 * @file opus_codec_test.c
 * @brief Opus 编解码验证（SubTask 8.3，E-27）。
 *
 * 仅当主机存在 libopus 并通过 -DHAVE_OPUS 编译时执行真实编解码；
 * 无 libopus 时标记 IGNORE，绝不伪造通过。
 *
 * TODO: 在可联网的 CI 环境安装 opus（apt: libopus-dev / brew: opus / vcpkg: opus）
 *       后执行 `scripts/test_native.sh --with-opus`。
 */

#include <string.h>

#include "domain/opus_chunk.h"
#include "unity.h"

#ifdef HAVE_OPUS
#include <opus.h>

#define CODEC_SAMPLE_RATE 16000
#define CODEC_CHANNELS 1
#define CODEC_FRAME_SAMPLES 320 /* 20ms @16kHz */
#define CODEC_FRAME_COUNT 10

static void test_encode_decode_first_packet(void)
{
    OpusEncoder *encoder;
    OpusDecoder *decoder;
    int error = OPUS_OK;
    int16_t pcm[CODEC_FRAME_SAMPLES];
    int16_t decoded[CODEC_FRAME_SAMPLES];
    uint8_t packet[512];
    opus_int32 encoded;
    int decoded_samples;
    uint8_t chunk[2048];
    opus_chunk_writer_t writer;
    uint8_t parsed[OPUS_PACKET_MAX_BYTES];
    uint16_t parsed_len = 0;
    size_t offset = 0;
    opus_int32 rate = 0;
    opus_int32 channels = 0;

    encoder = opus_encoder_create(CODEC_SAMPLE_RATE, CODEC_CHANNELS, OPUS_APPLICATION_VOIP, &error);
    TEST_ASSERT_NOT_NULL(encoder);
    TEST_ASSERT_EQUAL_INT(OPUS_OK, error);
    decoder = opus_decoder_create(CODEC_SAMPLE_RATE, CODEC_CHANNELS, &error);
    TEST_ASSERT_NOT_NULL(decoder);
    TEST_ASSERT_EQUAL_INT(OPUS_OK, error);
    (void)opus_encoder_ctl(encoder, OPUS_SET_BITRATE(24000));
    (void)opus_encoder_ctl(encoder, OPUS_SET_COMPLEXITY(3));
    (void)opus_encoder_ctl(encoder, OPUS_SET_VBR(0));
    (void)opus_encoder_ctl(encoder, OPUS_GET_SAMPLE_RATE(&rate));
    (void)opus_decoder_ctl(decoder, OPUS_GET_SAMPLE_RATE(&rate));
    (void)opus_encoder_ctl(encoder, OPUS_GET_CHANNELS(&channels));

    TEST_ASSERT_EQUAL_INT(CODEC_SAMPLE_RATE, (int)rate);
    TEST_ASSERT_EQUAL_INT(CODEC_CHANNELS, (int)channels);

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_begin(&writer, chunk, sizeof(chunk), 0));
    {
        int i;
        for (i = 0; i < CODEC_FRAME_COUNT; i++) {
            int j;
            for (j = 0; j < CODEC_FRAME_SAMPLES; j++) {
                pcm[j] = (int16_t)((j % 40) * 200 - 3000);
            }
            encoded = opus_encode(encoder, pcm, CODEC_FRAME_SAMPLES, packet, sizeof(packet));
            TEST_ASSERT_TRUE(encoded > 0);
            TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, opus_chunk_append_packet(
                                                       &writer, packet, (uint16_t)encoded,
                                                       (int64_t)i * 20));
        }
    }

    TEST_ASSERT_TRUE(opus_packet_stream_next(chunk, writer.used, &offset, parsed,
                                             sizeof(parsed), &parsed_len));
    TEST_ASSERT_EQUAL_UINT32(CODEC_FRAME_COUNT, writer.packet_count);

    decoded_samples = opus_decode(decoder, parsed, (int)parsed_len, decoded, CODEC_FRAME_SAMPLES, 0);
    TEST_ASSERT_EQUAL_INT(CODEC_FRAME_SAMPLES, decoded_samples);

    opus_decoder_destroy(decoder);
    opus_encoder_destroy(encoder);
}
#endif /* HAVE_OPUS */

static void test_opus_not_available_marked_ignore(void)
{
#ifndef HAVE_OPUS
    TEST_IGNORE_MESSAGE("libopus not available; install libopus and rebuild with -DHAVE_OPUS");
#else
    /* 已启用 libopus：真实编解码用例在 test_encode_decode_first_packet 中执行 */
    TEST_ASSERT_TRUE(true);
#endif
}

int main(void)
{
    UNITY_BEGIN();
#ifdef HAVE_OPUS
    RUN_TEST(test_encode_decode_first_packet);
#endif
    RUN_TEST(test_opus_not_available_marked_ignore);
    return UNITY_END();
}
