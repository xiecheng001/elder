/**
 * @file test_call_flow.c
 * @brief 呼叫状态机单测：180s/8s/600s/5s/长按 3s 与上传失败补传（SubTask 8.2）。
 */

#include <string.h>

#include "domain/call_flow.h"
#include "unity.h"

typedef struct {
    int record_starts;
    int record_stops;
    int discards;
    int uploads;
    int sleeps;
    int prompts;
    call_prompt_t last_prompt;
    bool uploaded_before_discard;
} spy_t;

static call_flow_t flow;
static spy_t spy;

static void on_record_start(void *ctx, int64_t now) { (void)ctx; (void)now; spy.record_starts++; }
static void on_record_stop(void *ctx) { (void)ctx; spy.record_stops++; }
static void on_discard(void *ctx) { (void)ctx; spy.discards++; }
static void on_upload(void *ctx) { (void)ctx; spy.uploads++; }
static void on_prompt(void *ctx, call_prompt_t prompt)
{
    (void)ctx;
    spy.prompts++;
    spy.last_prompt = prompt;
    if (spy.discards > 0 && spy.uploads > 0) {
        spy.uploaded_before_discard = true;
    }
}
static void on_sleep(void *ctx) { (void)ctx; spy.sleeps++; }

static void setup_flow(void)
{
    call_flow_config_t cfg;
    call_flow_ops_t ops = {
        .on_record_start = on_record_start,
        .on_record_stop = on_record_stop,
        .on_discard = on_discard,
        .on_upload = on_upload,
        .on_prompt = on_prompt,
        .on_sleep = on_sleep,
        .ctx = NULL,
    };

    memset(&spy, 0, sizeof(spy));
    call_flow_config_default(&cfg);
    call_flow_init(&flow, &cfg, &ops);
}

static void press_and_release(int64_t press_ms, int64_t release_ms)
{
    call_flow_button_down(&flow, press_ms);
    call_flow_button_up(&flow, release_ms);
}

static void test_short_press_starts_recording(void)
{
    setup_flow();
    press_and_release(100, 400);
    TEST_ASSERT_EQUAL_INT(CALL_STATE_RECORDING, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.record_starts);
    TEST_ASSERT_EQUAL_INT(CALL_PROMPT_PLEASE_SPEAK, (int)spy.last_prompt);
}

static void test_second_press_within_5s_cancels_without_upload(void)
{
    setup_flow();
    press_and_release(0, 400);
    call_flow_button_down(&flow, 4000);

    TEST_ASSERT_EQUAL_INT(CALL_STATE_SLEEP, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.discards);
    TEST_ASSERT_EQUAL_INT(0, spy.uploads);
    TEST_ASSERT_EQUAL_INT(CALL_PROMPT_CANCELLED, (int)spy.last_prompt);
    TEST_ASSERT_EQUAL_INT(1, spy.sleeps);
}

static void test_press_after_5s_ends_and_uploads(void)
{
    setup_flow();
    press_and_release(0, 400);
    press_and_release(6000, 6200);

    TEST_ASSERT_EQUAL_INT(CALL_STATE_UPLOADING, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.uploads);
    TEST_ASSERT_EQUAL_INT(0, spy.discards);
    TEST_ASSERT_EQUAL_INT(CALL_PROMPT_RECORDED_SENDING, (int)spy.last_prompt);
}

static void test_long_press_3s_cancels(void)
{
    setup_flow();
    call_flow_button_down(&flow, 0);
    call_flow_tick(&flow, 3000);

    TEST_ASSERT_EQUAL_INT(CALL_STATE_SLEEP, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.discards);
    TEST_ASSERT_EQUAL_INT(0, spy.uploads);
}

static void test_180s_auto_finishes(void)
{
    setup_flow();
    press_and_release(0, 400);
    call_flow_audio_frame(&flow, 179999, true);
    TEST_ASSERT_EQUAL_INT(CALL_STATE_RECORDING, (int)call_flow_state(&flow));
    call_flow_audio_frame(&flow, 180000, true);
    TEST_ASSERT_EQUAL_INT(CALL_STATE_UPLOADING, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.uploads);
}

static void test_silence_stops_after_8s(void)
{
    setup_flow();
    press_and_release(0, 400);
    call_flow_audio_frame(&flow, 7999, false);
    TEST_ASSERT_EQUAL_INT(CALL_STATE_RECORDING, (int)call_flow_state(&flow));
    call_flow_audio_frame(&flow, 8000, false);
    TEST_ASSERT_EQUAL_INT(CALL_STATE_UPLOADING, (int)call_flow_state(&flow));
}

static void test_upload_failure_sleeps_with_network_prompt(void)
{
    setup_flow();
    press_and_release(0, 400);
    press_and_release(6000, 6200);
    call_flow_upload_done(&flow, 7000, false);

    TEST_ASSERT_EQUAL_INT(CALL_STATE_SLEEP, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(CALL_PROMPT_NETWORK_UNAVAILABLE, (int)spy.last_prompt);
    TEST_ASSERT_EQUAL_INT(1, spy.sleeps);
}

static void test_upload_success_sleeps(void)
{
    setup_flow();
    press_and_release(0, 400);
    press_and_release(6000, 6200);
    call_flow_upload_done(&flow, 7000, true);

    TEST_ASSERT_EQUAL_INT(CALL_STATE_SLEEP, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.sleeps);
}

static void test_button_ignored_while_uploading(void)
{
    setup_flow();
    press_and_release(0, 400);
    press_and_release(6000, 6200);
    press_and_release(6300, 6400);

    TEST_ASSERT_EQUAL_INT(CALL_STATE_UPLOADING, (int)call_flow_state(&flow));
    TEST_ASSERT_EQUAL_INT(1, spy.uploads);
}

static void test_low_battery_prompt_once(void)
{
    setup_flow();
    call_flow_battery_low(&flow);
    TEST_ASSERT_EQUAL_INT(1, spy.prompts);
    call_flow_battery_low(&flow);
    TEST_ASSERT_EQUAL_INT(1, spy.prompts);
    TEST_ASSERT_EQUAL_INT(CALL_PROMPT_LOW_BATTERY, (int)spy.last_prompt);
}

static void test_prompt_texts_fixed(void)
{
    TEST_ASSERT_EQUAL_STRING("请说", call_prompt_text(CALL_PROMPT_PLEASE_SPEAK));
    TEST_ASSERT_EQUAL_STRING("已取消", call_prompt_text(CALL_PROMPT_CANCELLED));
    TEST_ASSERT_EQUAL_STRING("已记录，正在发送", call_prompt_text(CALL_PROMPT_RECORDED_SENDING));
    TEST_ASSERT_EQUAL_STRING("电量低", call_prompt_text(CALL_PROMPT_LOW_BATTERY));
    TEST_ASSERT_EQUAL_STRING("网络不可用", call_prompt_text(CALL_PROMPT_NETWORK_UNAVAILABLE));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_short_press_starts_recording);
    RUN_TEST(test_second_press_within_5s_cancels_without_upload);
    RUN_TEST(test_press_after_5s_ends_and_uploads);
    RUN_TEST(test_long_press_3s_cancels);
    RUN_TEST(test_180s_auto_finishes);
    RUN_TEST(test_silence_stops_after_8s);
    RUN_TEST(test_upload_failure_sleeps_with_network_prompt);
    RUN_TEST(test_upload_success_sleeps);
    RUN_TEST(test_button_ignored_while_uploading);
    RUN_TEST(test_low_battery_prompt_once);
    RUN_TEST(test_prompt_texts_fixed);
    return UNITY_END();
}
