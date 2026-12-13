/**
 * @file test_event_serializer.c
 * @brief 序列化单测：字段完整、512B 拒发、枚举一致（SubTask 8.1）。
 */

#include <string.h>

#include "domain/event_serializer.h"
#include "unity.h"

static device_event_v1_t make_event(void)
{
    device_event_v1_t event;

    memset(&event, 0, sizeof(event));
    event.schema_version = DEVICE_EVENT_SCHEMA_VERSION;
    snprintf(event.event_id, sizeof(event.event_id), "%s", "evt-1");
    snprintf(event.device_id, sizeof(event.device_id), "%s", "dev-1");
    snprintf(event.firmware_version, sizeof(event.firmware_version), "%s", "1.0.0");
    event.timestamp_ms = 1700000000000LL;
    event.type = DEVICE_EVENT_TYPE_CALL_TRIGGERED;
    event.nfc_state = DEVICE_NFC_STATE_VERIFIED;
    event.battery_mv = 3300;
    event.error_code = ERROR_CODE_NONE;
    return event;
}

static void test_serialize_all_fields(void)
{
    static const char *expected =
        "{\"schemaVersion\":1,\"eventId\":\"evt-1\",\"deviceId\":\"dev-1\","
        "\"firmwareVersion\":\"1.0.0\",\"timestampMs\":1700000000000,"
        "\"type\":\"CALL_TRIGGERED\",\"audioRef\":null,\"audioManifest\":null,"
        "\"nfc\":{\"state\":\"VERIFIED\"},\"battery\":{\"mv\":3300},\"errorCode\":0}";
    device_event_v1_t event = make_event();
    char json[DEVICE_EVENT_JSON_MAX_BYTES];
    size_t length = 0;

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          event_serialize(&event, json, sizeof(json), &length));
    TEST_ASSERT_EQUAL_UINT32((uint32_t)strlen(expected), (uint32_t)length);
    TEST_ASSERT_EQUAL_STRING(expected, json);
}

static void test_audio_refs_serialized(void)
{
    device_event_v1_t event = make_event();
    char json[DEVICE_EVENT_JSON_MAX_BYTES];
    size_t length = 0;

    snprintf(event.audio_ref, sizeof(event.audio_ref), "%s", "rec/evt-1/manifest.json");
    snprintf(event.audio_manifest, sizeof(event.audio_manifest), "%s",
             "oss://audio/evt-1/manifest.json");
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          event_serialize(&event, json, sizeof(json), &length));
    TEST_ASSERT_NOT_NULL(strstr(json, "\"audioRef\":\"rec/evt-1/manifest.json\""));
    TEST_ASSERT_NOT_NULL(strstr(json, "\"audioManifest\":\"oss://audio/evt-1/manifest.json\""));
}

/** 超长字段组合后序列化必须整体拒绝，不能截断（E-21） */
static void test_oversize_rejected(void)
{
    device_event_v1_t event = make_event();
    char json[DEVICE_EVENT_JSON_MAX_BYTES];
    size_t length = 123;

    memset(event.event_id, 'a', sizeof(event.event_id) - 1);
    event.event_id[sizeof(event.event_id) - 1] = '\0';
    memset(event.device_id, 'b', sizeof(event.device_id) - 1);
    event.device_id[sizeof(event.device_id) - 1] = '\0';
    memset(event.firmware_version, 'c', sizeof(event.firmware_version) - 1);
    event.firmware_version[sizeof(event.firmware_version) - 1] = '\0';
    memset(event.audio_ref, 'd', sizeof(event.audio_ref) - 1);
    event.audio_ref[sizeof(event.audio_ref) - 1] = '\0';
    memset(event.audio_manifest, 'e', sizeof(event.audio_manifest) - 1);
    event.audio_manifest[sizeof(event.audio_manifest) - 1] = '\0';

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));
    TEST_ASSERT_EQUAL_UINT32(0, (uint32_t)length);
    TEST_ASSERT_EQUAL_STRING("", json);
}

static void test_enum_values_match_contract(void)
{
    static const char *types[] = {
        "CALL_TRIGGERED", "HEARTBEAT", "NFC_VERIFIED", "LOW_BATTERY", "OFFLINE_BACKFILL",
    };
    static const char *nfc[] = {"NONE", "VERIFIED", "FAILED"};
    device_event_type_t parsed = DEVICE_EVENT_TYPE_HEARTBEAT;
    int i;

    for (i = 0; i < 5; i++) {
        TEST_ASSERT_EQUAL_STRING(types[i], event_type_to_string((device_event_type_t)i));
        TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                              event_type_from_string(types[i], &parsed));
        TEST_ASSERT_EQUAL_INT(i, (int)parsed);
    }
    for (i = 0; i < 3; i++) {
        TEST_ASSERT_EQUAL_STRING(nfc[i], nfc_state_to_string((device_nfc_state_t)i));
    }
    TEST_ASSERT_NULL(event_type_to_string((device_event_type_t)99));
    TEST_ASSERT_NULL(nfc_state_to_string((device_nfc_state_t)99));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_type_from_string("UNKNOWN", &parsed));
}

static void test_invalid_fields_rejected(void)
{
    device_event_v1_t event = make_event();
    char json[DEVICE_EVENT_JSON_MAX_BYTES];
    size_t length = 0;

    snprintf(event.event_id, sizeof(event.event_id), "%s", "bad\"id");
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));

    event = make_event();
    event.battery_mv = 6000;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));

    event = make_event();
    event.error_code = 99;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));

    event = make_event();
    event.schema_version = 2;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));

    event = make_event();
    event.type = (device_event_type_t)77;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));
}

static void test_small_output_buffer_rejected(void)
{
    device_event_v1_t event = make_event();
    char json[32];
    size_t length = 0;

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          event_serialize(&event, json, sizeof(json), &length));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_serialize_all_fields);
    RUN_TEST(test_audio_refs_serialized);
    RUN_TEST(test_oversize_rejected);
    RUN_TEST(test_enum_values_match_contract);
    RUN_TEST(test_invalid_fields_rejected);
    RUN_TEST(test_small_output_buffer_rejected);
    return UNITY_END();
}
