/**
 * @file test_offline_queue.c
 * @brief 离线队列单测：落盘/重复 eventId 去重/补传类型改写（SubTask 8.4）。
 */

#include <stdio.h>
#include <string.h>

#include "domain/offline_queue.h"
#include "unity.h"

#define SLOT_COUNT 8
#define SLOT_DATA_MAX 512

typedef struct {
    char name[OFFLINE_QUEUE_NAME_MAX];
    uint8_t data[SLOT_DATA_MAX];
    size_t length;
    bool used;
} slot_t;

typedef struct {
    slot_t slots[SLOT_COUNT];
    int ensure_calls;
} memory_backend_t;

static memory_backend_t memory;

static const char *basename_of(const char *path)
{
    const char *slash = strrchr(path, '/');

    return (slash != NULL) ? slash + 1 : path;
}

static int mem_ensure_dir(void *ctx, const char *path)
{
    (void)ctx;
    (void)path;
    memory.ensure_calls++;
    return 0;
}

static slot_t *find_slot(const char *name)
{
    int i;

    for (i = 0; i < SLOT_COUNT; i++) {
        if (memory.slots[i].used && strcmp(memory.slots[i].name, name) == 0) {
            return &memory.slots[i];
        }
    }
    return NULL;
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
            if (!memory.slots[i].used) {
                slot = &memory.slots[i];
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
        if (memory.slots[i].used) {
            (void)snprintf(names[count], OFFLINE_QUEUE_NAME_MAX, "%s", memory.slots[i].name);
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

static offline_queue_t queue;

static void reset_queue(void)
{
    memset(&memory, 0, sizeof(memory));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          offline_queue_init(&queue, &k_memory_backend, "q",
                                             OFFLINE_QUEUE_DEFAULT_MAX_BYTES));
}

static void test_enqueue_and_dedup(void)
{
    const char payload[] = "{\"eventId\":\"evt-1\"}";
    int first;
    int second;

    reset_queue();
    first = offline_queue_enqueue(&queue, "evt-1", DEVICE_EVENT_TYPE_CALL_TRIGGERED,
                                  payload, strlen(payload));
    second = offline_queue_enqueue(&queue, "evt-1", DEVICE_EVENT_TYPE_CALL_TRIGGERED,
                                   payload, strlen(payload));
    TEST_ASSERT_EQUAL_INT(1, first);
    TEST_ASSERT_EQUAL_INT(0, second);
    TEST_ASSERT_EQUAL_UINT32(1, (uint32_t)offline_queue_count(&queue));
    TEST_ASSERT_EQUAL_INT(1, memory.ensure_calls);
}

static void test_dequeue_and_ack(void)
{
    char event_id[OFFLINE_QUEUE_EVENT_ID_MAX + 1];
    char payload[DEVICE_EVENT_JSON_MAX_BYTES];
    device_event_type_t original = DEVICE_EVENT_TYPE_HEARTBEAT;
    size_t payload_len = 0;
    int result;

    reset_queue();
    (void)offline_queue_enqueue(&queue, "evt-a", DEVICE_EVENT_TYPE_CALL_TRIGGERED, "PAYLOAD-A", 9);
    (void)offline_queue_enqueue(&queue, "evt-b", DEVICE_EVENT_TYPE_HEARTBEAT, "PAYLOAD-B", 9);

    result = offline_queue_dequeue(&queue, event_id, sizeof(event_id), &original, payload,
                                   sizeof(payload), &payload_len);
    TEST_ASSERT_EQUAL_INT(1, result);
    TEST_ASSERT_EQUAL_STRING("evt-a", event_id);
    TEST_ASSERT_EQUAL_INT(DEVICE_EVENT_TYPE_CALL_TRIGGERED, (int)original);
    TEST_ASSERT_EQUAL_UINT32(9, (uint32_t)payload_len);
    TEST_ASSERT_EQUAL_STRING("PAYLOAD-A", payload);

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, offline_queue_ack(&queue, "evt-a"));
    TEST_ASSERT_EQUAL_UINT32(1, (uint32_t)offline_queue_count(&queue));
}

static void test_empty_dequeue(void)
{
    char event_id[OFFLINE_QUEUE_EVENT_ID_MAX + 1];
    char payload[DEVICE_EVENT_JSON_MAX_BYTES];
    device_event_type_t original = DEVICE_EVENT_TYPE_HEARTBEAT;
    size_t payload_len = 0;

    reset_queue();
    TEST_ASSERT_EQUAL_INT(0, offline_queue_dequeue(&queue, event_id, sizeof(event_id), &original,
                                                   payload, sizeof(payload), &payload_len));
}

static void test_backfill_payload_keeps_event_id(void)
{
    static const char json[] =
        "{\"schemaVersion\":1,\"eventId\":\"evt-9\",\"type\":\"CALL_TRIGGERED\"}";
    char out[DEVICE_EVENT_JSON_MAX_BYTES];
    size_t out_len = 0;

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          offline_queue_make_backfill_payload(json, strlen(json), out,
                                                              sizeof(out), &out_len));
    TEST_ASSERT_EQUAL_UINT32((uint32_t)strlen(out), (uint32_t)out_len);
    TEST_ASSERT_NOT_NULL(strstr(out, "\"eventId\":\"evt-9\""));
    TEST_ASSERT_NOT_NULL(strstr(out, "\"type\":\"OFFLINE_BACKFILL\""));
    TEST_ASSERT_NULL(strstr(out, "CALL_TRIGGERED"));
}

static void test_event_id_validation(void)
{
    TEST_ASSERT_TRUE(offline_queue_event_id_valid("abc-123_XYZ"));
    TEST_ASSERT_FALSE(offline_queue_event_id_valid(""));
    TEST_ASSERT_FALSE(offline_queue_event_id_valid("bad/id"));
    TEST_ASSERT_FALSE(offline_queue_event_id_valid(
        "0123456789012345678901234567890123456")); /* 37 字符 */
}

static void test_invalid_payload_rejected(void)
{
    reset_queue();
    TEST_ASSERT_TRUE(offline_queue_enqueue(&queue, "evt-1", DEVICE_EVENT_TYPE_HEARTBEAT, NULL, 0) <
                     0);
    TEST_ASSERT_TRUE(offline_queue_enqueue(&queue, "bad id", DEVICE_EVENT_TYPE_HEARTBEAT, "x", 1) <
                     0);
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_enqueue_and_dedup);
    RUN_TEST(test_dequeue_and_ack);
    RUN_TEST(test_empty_dequeue);
    RUN_TEST(test_backfill_payload_keeps_event_id);
    RUN_TEST(test_event_id_validation);
    RUN_TEST(test_invalid_payload_rejected);
    return UNITY_END();
}
