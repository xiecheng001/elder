/**
 * @file test_net_transport.c
 * @brief 传输层 HOST_TEST 桩单测：发布成功/失败，以及失败由上层写离线队列。
 */

#include <stdio.h>
#include <string.h>

#include "service/net_transport.h"
#include "domain/offline_queue.h"
#include "unity.h"

#define SLOT_COUNT 4
#define SLOT_DATA_MAX 512

typedef struct {
    char name[OFFLINE_QUEUE_NAME_MAX];
    uint8_t data[SLOT_DATA_MAX];
    size_t length;
    bool used;
} slot_t;

static slot_t slots[SLOT_COUNT];
static offline_queue_t queue;

static const char *basename_of(const char *path)
{
    const char *slash = strrchr(path, '/');

    return (slash != NULL) ? slash + 1 : path;
}

static slot_t *find_slot(const char *name)
{
    int i;

    for (i = 0; i < SLOT_COUNT; i++) {
        if (slots[i].used && strcmp(slots[i].name, name) == 0) {
            return &slots[i];
        }
    }
    return NULL;
}

static int mem_ensure_dir(void *ctx, const char *path)
{
    (void)ctx;
    (void)path;
    return 0;
}

static int mem_write(void *ctx, const char *path, const void *data, size_t len)
{
    const char *name = basename_of(path);
    slot_t *slot = find_slot(name);
    int i;

    (void)ctx;
    if (len > SLOT_DATA_MAX) {
        return -1;
    }
    if (slot == NULL) {
        for (i = 0; i < SLOT_COUNT; i++) {
            if (!slots[i].used) {
                slot = &slots[i];
                slot->used = true;
                (void)snprintf(slot->name, sizeof(slot->name), "%s", name);
                break;
            }
        }
    }
    if (slot == NULL) {
        return -1;
    }
    memcpy(slot->data, data, len);
    slot->length = len;
    return 0;
}

static int mem_read(void *ctx, const char *path, void *buf, size_t cap, size_t *out_len)
{
    slot_t *slot = find_slot(basename_of(path));

    (void)ctx;
    if (slot == NULL || slot->length > cap) {
        return -1;
    }
    memcpy(buf, slot->data, slot->length);
    *out_len = slot->length;
    return 0;
}

static int mem_remove(void *ctx, const char *path)
{
    slot_t *slot = find_slot(basename_of(path));

    (void)ctx;
    if (slot == NULL) {
        return -1;
    }
    slot->used = false;
    return 0;
}

static bool mem_exists(void *ctx, const char *path)
{
    (void)ctx;
    return find_slot(basename_of(path)) != NULL;
}

static int mem_list(void *ctx,
                    const char *dir,
                    char names[][OFFLINE_QUEUE_NAME_MAX],
                    size_t max_names,
                    size_t *out_count)
{
    size_t count = 0;
    int i;

    (void)ctx;
    (void)dir;
    for (i = 0; i < SLOT_COUNT && count < max_names; i++) {
        if (slots[i].used) {
            (void)snprintf(names[count], OFFLINE_QUEUE_NAME_MAX, "%s", slots[i].name);
            count++;
        }
    }
    *out_count = count;
    return 0;
}

static const offline_queue_backend_t k_memory_backend = {
    .ensure_dir = mem_ensure_dir,
    .write_file = mem_write,
    .read_file = mem_read,
    .remove_file = mem_remove,
    .exists = mem_exists,
    .list_files = mem_list,
    .ctx = NULL,
};

static void reset_all(void)
{
    net_transport_test_reset();
    memset(slots, 0, sizeof(slots));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          offline_queue_init(&queue, &k_memory_backend, "q",
                                             OFFLINE_QUEUE_DEFAULT_MAX_BYTES));
}

static net_transport_config_t make_config(net_transport_kind_t kind)
{
    net_transport_config_t config;

    memset(&config, 0, sizeof(config));
    config.kind = kind;
    (void)snprintf(config.wifi_ssid, sizeof(config.wifi_ssid), "%s", "test-wifi");
    (void)snprintf(config.wifi_password, sizeof(config.wifi_password), "%s", "test-pass");
    (void)snprintf(config.apn, sizeof(config.apn), "%s", "cmnet");
    (void)snprintf(config.mqtt_host, sizeof(config.mqtt_host), "%s", "broker.local");
    config.mqtt_port = 1883;
    (void)snprintf(config.device_id, sizeof(config.device_id), "%s", "dev-001");
    return config;
}

static void test_publish_success_after_connect(void)
{
    net_transport_config_t config = make_config(NET_TRANSPORT_WIFI);
    const char *payload = "{\"eventId\":\"evt-1\"}";

    reset_all();
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, net_transport_connect(&config));
    TEST_ASSERT_EQUAL_INT(NET_TRANSPORT_WIFI, (int)net_transport_kind());
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          net_transport_publish("v1/devices/dev-001/events",
                                                (const uint8_t *)payload, strlen(payload), 1));
    TEST_ASSERT_EQUAL_INT(1, net_transport_test_publish_count());
    TEST_ASSERT_EQUAL_STRING("v1/devices/dev-001/events", net_transport_test_last_topic());
    TEST_ASSERT_EQUAL_UINT32(0, (uint32_t)offline_queue_count(&queue));
    net_transport_close();
}

static void test_publish_failure_enqueues_backfill(void)
{
    net_transport_config_t config = make_config(NET_TRANSPORT_MODEM_4G);
    const char payload[] = "{\"schemaVersion\":1,\"eventId\":\"evt-2\",\"type\":\"CALL_TRIGGERED\"}";
    char backfill[DEVICE_EVENT_JSON_MAX_BYTES];
    size_t backfill_len = 0;
    int queued;

    reset_all();
    net_transport_test_set_publish_result(ERROR_CODE_NETWORK);
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, net_transport_connect(&config));
    TEST_ASSERT_EQUAL_INT(NET_TRANSPORT_MODEM_4G, (int)net_transport_kind());

    /* 上层（main.c publish_event）在发布失败后写离线队列 */
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NETWORK,
                          net_transport_publish("v1/devices/dev-001/events",
                                                (const uint8_t *)payload, strlen(payload), 1));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          offline_queue_make_backfill_payload(payload, strlen(payload), backfill,
                                                              sizeof(backfill), &backfill_len));
    queued = offline_queue_enqueue(&queue, "evt-2", DEVICE_EVENT_TYPE_CALL_TRIGGERED, backfill,
                                   backfill_len);
    TEST_ASSERT_EQUAL_INT(1, queued);
    TEST_ASSERT_EQUAL_UINT32(1, (uint32_t)offline_queue_count(&queue));
    TEST_ASSERT_NOT_NULL(strstr(backfill, "\"type\":\"OFFLINE_BACKFILL\""));
    net_transport_close();
}

static void test_invalid_params_rejected(void)
{
    reset_all();
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM, net_transport_connect(NULL));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          net_transport_publish(NULL, (const uint8_t *)"x", 1, 1));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          net_transport_publish("t", NULL, 1, 1));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          net_transport_publish("t", (const uint8_t *)"x", 0, 1));
    TEST_ASSERT_EQUAL_INT(0, net_transport_test_publish_count());
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_publish_success_after_connect);
    RUN_TEST(test_publish_failure_enqueues_backfill);
    RUN_TEST(test_invalid_params_rejected);
    return UNITY_END();
}
