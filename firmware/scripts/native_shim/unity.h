/**
 * @file unity.h
 * @brief 极简 Unity 兼容层，仅供 scripts/test_native.* 在无 PlatformIO 时使用。
 *
 * 说明：PlatformIO `test_framework = unity` 提供完整 Unity，本文件位于 scripts/ 下
 * 不参与 PlatformIO 构建；主机脚本通过 -Iscripts/native_shim 显式优先包含。
 */

#ifndef NATIVE_SHIM_UNITY_H
#define NATIVE_SHIM_UNITY_H

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int unity_failures = 0;
static int unity_ignored = 0;
static int unity_checks = 0;
static const char *unity_current_test = "";

static void UnityBegin(const char *name)
{
    printf("== %s ==\n", name);
}

static int UnityEnd(void)
{
    printf("checks=%d failures=%d ignored=%d\n", unity_checks, unity_failures, unity_ignored);
    if (unity_failures == 0) {
        printf("[PASS] all tests\n");
        return 0;
    }
    printf("[FAIL] see assertions above\n");
    return 1;
}

#define UNITY_BEGIN() UnityBegin(__FILE__)
#define UNITY_END() UnityEnd()

static void unity_ignore(const char *message)
{
    unity_ignored++;
    printf("[IGNORE] %s: %s\n", unity_current_test, message);
}

#define RUN_TEST(fn)                                                                     \
    do {                                                                                 \
        unity_current_test = #fn;                                                        \
        printf("[RUN] %s\n", #fn);                                                       \
        fn();                                                                            \
    } while (0)

#define TEST_IGNORE_MESSAGE(msg)                                                         \
    do {                                                                                 \
        unity_ignore(msg);                                                               \
        return;                                                                          \
    } while (0)

#define TEST_FAIL_MESSAGE(msg)                                                           \
    do {                                                                                 \
        unity_checks++;                                                                  \
        unity_failures++;                                                                \
        printf("[FAIL] %s:%d %s: %s\n", __FILE__, __LINE__, unity_current_test, msg);     \
    } while (0)

#define UNITY_CHECK(cond)                                                                \
    do {                                                                                 \
        unity_checks++;                                                                  \
        if (!(cond)) {                                                                   \
            unity_failures++;                                                            \
            printf("[FAIL] %s:%d %s: %s\n", __FILE__, __LINE__, unity_current_test, #cond); \
        }                                                                                \
    } while (0)

#define TEST_ASSERT_TRUE(cond) UNITY_CHECK(cond)
#define TEST_ASSERT_FALSE(cond) UNITY_CHECK(!(cond))
#define TEST_ASSERT_NULL(ptr) UNITY_CHECK((ptr) == NULL)
#define TEST_ASSERT_NOT_NULL(ptr) UNITY_CHECK((ptr) != NULL)
#define TEST_ASSERT_EQUAL_INT(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_UINT(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_UINT8(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_UINT16(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_UINT32(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_INT64(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_SIZE_T(expected, actual) UNITY_CHECK((expected) == (actual))
#define TEST_ASSERT_EQUAL_STRING(expected, actual) UNITY_CHECK(strcmp((expected), (actual)) == 0)
#define TEST_ASSERT_EQUAL_MEMORY(expected, actual, len)                                   \
    UNITY_CHECK(memcmp((expected), (actual), (len)) == 0)
#define TEST_ASSERT_EQUAL(error, expected) UNITY_CHECK((error) == (expected))

#endif /* NATIVE_SHIM_UNITY_H */
