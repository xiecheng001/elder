/**
 * @file test_recorder_timing.c
 * @brief 录音时长/静音/取消窗口/分片阈值单测（SubTask 8.2）。
 */

#include "domain/recorder_timing.h"
#include "unity.h"

static recorder_timing_t timing;

static void setup_begin(int64_t now)
{
    recorder_timing_init(&timing, recorder_timing_default_config(), now);
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, recorder_timing_begin_record(&timing, now));
}

static void test_default_config_values(void)
{
    const recorder_timing_config_t *cfg = recorder_timing_default_config();

    TEST_ASSERT_EQUAL_UINT32(180000, cfg->max_record_ms);
    TEST_ASSERT_EQUAL_UINT32(8000, cfg->silence_stop_ms);
    TEST_ASSERT_EQUAL_UINT32(600000, cfg->max_total_ms);
    TEST_ASSERT_EQUAL_UINT32(5000, cfg->cancel_window_ms);
    TEST_ASSERT_EQUAL_UINT32(3000, cfg->long_press_cancel_ms);
    TEST_ASSERT_EQUAL_UINT32(1500, cfg->chunk_max_packets);
    TEST_ASSERT_TRUE(recorder_timing_config_is_valid(cfg));
}

static void test_silence_stops_after_8s(void)
{
    setup_begin(0);
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_NONE, recorder_timing_on_frame(&timing, 7999, false));
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_SILENCE, recorder_timing_on_frame(&timing, 8000, false));
}

static void test_voice_resets_silence(void)
{
    setup_begin(0);
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_NONE, recorder_timing_on_frame(&timing, 7000, true));
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_NONE, recorder_timing_on_frame(&timing, 14999, false));
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_SILENCE, recorder_timing_on_frame(&timing, 15000, false));
}

static void test_max_record_180s(void)
{
    setup_begin(0);
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_NONE, recorder_timing_on_frame(&timing, 179999, true));
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_MAX_RECORD, recorder_timing_on_frame(&timing, 180000, true));
}

static void test_max_total_600s_takes_priority(void)
{
    setup_begin(0);
    /* 持续有语音，8s 静音不触发；600s 总时长优先于 180s 单次上限 */
    TEST_ASSERT_EQUAL_INT(RECORDER_STOP_MAX_TOTAL,
                          recorder_timing_on_frame(&timing, 600000, true));
}

static void test_cancel_window_5s(void)
{
    setup_begin(1000);
    TEST_ASSERT_TRUE(recorder_timing_in_cancel_window(&timing, 6000));
    TEST_ASSERT_FALSE(recorder_timing_in_cancel_window(&timing, 6001));
}

static void test_long_press_3s(void)
{
    setup_begin(0);
    TEST_ASSERT_FALSE(recorder_timing_long_press_cancels(&timing, 2999));
    TEST_ASSERT_TRUE(recorder_timing_long_press_cancels(&timing, 3000));
}

static void test_chunk_cut_by_packet_count(void)
{
    recorder_timing_config_t cfg = *recorder_timing_default_config();
    int i;

    cfg.chunk_max_packets = 3;
    recorder_timing_init(&timing, &cfg, 0);
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, recorder_timing_begin_record(&timing, 0));
    for (i = 0; i < 2; i++) {
        TEST_ASSERT_FALSE(recorder_timing_note_packet(&timing, 20 * i, 60));
    }
    TEST_ASSERT_TRUE(recorder_timing_note_packet(&timing, 40, 60));
    recorder_timing_cut_chunk(&timing, 40);
    TEST_ASSERT_EQUAL_UINT32(1, timing.chunk_index);
    TEST_ASSERT_EQUAL_UINT32(0, timing.chunk_packets);
    TEST_ASSERT_EQUAL_UINT32(3, timing.total_packets);
}

static void test_chunk_cut_by_30s(void)
{
    setup_begin(0);
    TEST_ASSERT_FALSE(recorder_timing_note_packet(&timing, 29999, 60));
    TEST_ASSERT_TRUE(recorder_timing_note_packet(&timing, 30000, 60));
}

static void test_invalid_config_rejected(void)
{
    recorder_timing_config_t cfg = *recorder_timing_default_config();

    cfg.silence_stop_ms = 200000;
    TEST_ASSERT_FALSE(recorder_timing_config_is_valid(&cfg));
    cfg = *recorder_timing_default_config();
    cfg.max_record_ms = 0;
    TEST_ASSERT_FALSE(recorder_timing_config_is_valid(&cfg));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_default_config_values);
    RUN_TEST(test_silence_stops_after_8s);
    RUN_TEST(test_voice_resets_silence);
    RUN_TEST(test_max_record_180s);
    RUN_TEST(test_max_total_600s_takes_priority);
    RUN_TEST(test_cancel_window_5s);
    RUN_TEST(test_long_press_3s);
    RUN_TEST(test_chunk_cut_by_packet_count);
    RUN_TEST(test_chunk_cut_by_30s);
    RUN_TEST(test_invalid_config_rejected);
    return UNITY_END();
}
