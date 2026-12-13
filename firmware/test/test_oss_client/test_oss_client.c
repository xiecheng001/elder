/**
 * @file test_oss_client.c
 * @brief OSS 上传桩单测：确定 key、长度越界、非法参数（HOST_TEST）。
 */

#include <stdio.h>
#include <string.h>

#include "service/oss_client.h"
#include "unity.h"

static void test_deterministic_key(void)
{
    char ref[128];

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          oss_upload_audio("dev-001", "evt-9", "/littlefs/rec/evt-9", ref,
                                           sizeof(ref)));
    TEST_ASSERT_EQUAL_STRING("audio/dev-001/evt-9.opus", ref);
}

static void test_output_too_small_rejected(void)
{
    char ref[8];

    memset(ref, 'x', sizeof(ref));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          oss_upload_audio("dev-001", "evt-9", "/littlefs/rec/evt-9", ref,
                                           sizeof(ref)));
    TEST_ASSERT_EQUAL_STRING("", ref);
}

static void test_invalid_params_rejected(void)
{
    char ref[128];

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          oss_upload_audio(NULL, "evt-9", "/littlefs/rec", ref, sizeof(ref)));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          oss_upload_audio("dev-001", NULL, "/littlefs/rec", ref, sizeof(ref)));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          oss_upload_audio("", "evt-9", "/littlefs/rec", ref, sizeof(ref)));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          oss_upload_audio("dev-001", "evt-9", "/littlefs/rec", NULL, 0));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_deterministic_key);
    RUN_TEST(test_output_too_small_rejected);
    RUN_TEST(test_invalid_params_rejected);
    return UNITY_END();
}
