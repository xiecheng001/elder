/**
 * @file offline_queue.c
 * @brief 离线补传文件队列（纯逻辑）。
 * @rule E-12 失败事件落盘，下次触发/心跳补传
 * @rule E-17 仅存状态量与事件，不存裸 PCM
 * @rule B-05 按 eventId 幂等去重
 */

#include "domain/offline_queue.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static bool queue_ready(const offline_queue_t *queue)
{
    return queue != NULL && queue->backend != NULL && queue->dir[0] != '\0';
}

static void build_path(const offline_queue_t *queue, const char *event_id, char *out, size_t cap)
{
    (void)snprintf(out, cap, "%s/%s.evt", queue->dir, event_id);
}

bool offline_queue_event_id_valid(const char *event_id)
{
    size_t length;
    size_t i;

    if (event_id == NULL) {
        return false;
    }
    length = strlen(event_id);
    if (length == 0 || length > OFFLINE_QUEUE_EVENT_ID_MAX) {
        return false;
    }
    for (i = 0; i < length; i++) {
        char c = event_id[i];
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                  (c >= '0' && c <= '9') || c == '-' || c == '_';
        if (!ok) {
            return false;
        }
    }
    return true;
}

error_code_t offline_queue_init(offline_queue_t *queue,
                                const offline_queue_backend_t *backend,
                                const char *dir,
                                uint32_t max_bytes)
{
    if (queue == NULL || backend == NULL || dir == NULL || dir[0] == '\0' ||
        strlen(dir) >= sizeof(queue->dir)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(queue, 0, sizeof(*queue));
    queue->backend = backend;
    (void)snprintf(queue->dir, sizeof(queue->dir), "%s", dir);
    queue->max_bytes = (max_bytes == 0) ? OFFLINE_QUEUE_DEFAULT_MAX_BYTES : max_bytes;
    if (backend->ensure_dir != NULL && backend->ensure_dir(backend->ctx, queue->dir) != 0) {
        return ERROR_CODE_STORAGE;
    }
    return ERROR_CODE_NONE;
}

static size_t queue_file_count(offline_queue_t *queue,
                               char names[][OFFLINE_QUEUE_NAME_MAX],
                               size_t max_names)
{
    size_t count = 0;

    if (!queue_ready(queue) || queue->backend->list_files == NULL) {
        return 0;
    }
    if (queue->backend->list_files(queue->backend->ctx, queue->dir, names, max_names, &count) != 0) {
        return 0;
    }
    if (count > max_names) {
        count = max_names;
    }
    return count;
}

static uint32_t queue_total_bytes(offline_queue_t *queue)
{
    char names[OFFLINE_QUEUE_MAX_ENTRIES][OFFLINE_QUEUE_NAME_MAX];
    size_t count;
    size_t i;
    uint32_t total = 0;

    count = queue_file_count(queue, names, OFFLINE_QUEUE_MAX_ENTRIES);
    for (i = 0; i < count; i++) {
        char path[OFFLINE_QUEUE_DIR_MAX + OFFLINE_QUEUE_NAME_MAX + 2];
        char scratch[OFFLINE_QUEUE_ENTRY_HEADER_BYTES + OFFLINE_QUEUE_PAYLOAD_MAX];
        size_t length = 0;

        (void)snprintf(path, sizeof(path), "%s/%s", queue->dir, names[i]);
        if (queue->backend->read_file(queue->backend->ctx, path, scratch, sizeof(scratch), &length) == 0) {
            total += (uint32_t)length;
        } else {
            total += 128u;
        }
    }
    return total;
}

/**
 * @rule B-05 eventId 是幂等键：文件名即 eventId，重复入队直接返回 0，不产生第二条。
 */
int offline_queue_enqueue(offline_queue_t *queue,
                          const char *event_id,
                          device_event_type_t original_type,
                          const void *payload,
                          size_t payload_len)
{
    char path[OFFLINE_QUEUE_DIR_MAX + OFFLINE_QUEUE_NAME_MAX + 2];
    uint8_t entry[OFFLINE_QUEUE_ENTRY_HEADER_BYTES + OFFLINE_QUEUE_PAYLOAD_MAX];
    uint32_t length_le;
    size_t total;

    if (!queue_ready(queue) || !offline_queue_event_id_valid(event_id) || payload == NULL) {
        return -(int)ERROR_CODE_INVALID_PARAM;
    }
    if (payload_len == 0 || payload_len > OFFLINE_QUEUE_PAYLOAD_MAX) {
        return -(int)ERROR_CODE_INVALID_PARAM;
    }
    build_path(queue, event_id, path, sizeof(path));

    if (queue->backend->exists != NULL && queue->backend->exists(queue->backend->ctx, path)) {
        return 0;
    }
    if (queue->backend->write_file == NULL) {
        return -(int)ERROR_CODE_STORAGE;
    }
    if (offline_queue_count(queue) >= OFFLINE_QUEUE_MAX_ENTRIES) {
        return -(int)ERROR_CODE_STORAGE;
    }

    total = payload_len + OFFLINE_QUEUE_ENTRY_HEADER_BYTES;
    if (queue->max_bytes != 0 && queue_total_bytes(queue) + total > queue->max_bytes) {
        // Rule E-12: 队列满后拒绝新条目，避免写满 LittleFS 影响录音分片写入
        return -(int)ERROR_CODE_STORAGE;
    }

    entry[0] = (uint8_t)original_type;
    entry[1] = 0;
    entry[2] = 0;
    entry[3] = 0;
    length_le = (uint32_t)payload_len;
    entry[4] = (uint8_t)(length_le & 0xFFu);
    entry[5] = (uint8_t)((length_le >> 8) & 0xFFu);
    entry[6] = (uint8_t)((length_le >> 16) & 0xFFu);
    entry[7] = (uint8_t)((length_le >> 24) & 0xFFu);
    memcpy(entry + OFFLINE_QUEUE_ENTRY_HEADER_BYTES, payload, payload_len);

    if (queue->backend->write_file(queue->backend->ctx, path, entry, total) != 0) {
        return -(int)ERROR_CODE_STORAGE;
    }
    return 1;
}

static int compare_names(const void *left, const void *right)
{
    return strcmp((const char *)left, (const char *)right);
}

/**
 * @rule E-12 取出按文件名排序的首条（近似按写入时序），读取后不删除；
 *            publish 成功后再 ack，避免掉电导致事件丢失。
 */
int offline_queue_dequeue(offline_queue_t *queue,
                          char *out_event_id,
                          size_t event_id_cap,
                          device_event_type_t *out_original_type,
                          void *out_payload,
                          size_t payload_cap,
                          size_t *out_payload_len)
{
    char names[OFFLINE_QUEUE_MAX_ENTRIES][OFFLINE_QUEUE_NAME_MAX];
    char path[OFFLINE_QUEUE_DIR_MAX + OFFLINE_QUEUE_NAME_MAX + 2];
    char entry[OFFLINE_QUEUE_ENTRY_HEADER_BYTES + OFFLINE_QUEUE_PAYLOAD_MAX];
    size_t count;
    size_t length = 0;
    uint32_t payload_len;
    size_t name_len;

    if (out_payload_len != NULL) {
        *out_payload_len = 0;
    }
    if (!queue_ready(queue) || out_event_id == NULL || out_original_type == NULL ||
        out_payload == NULL || out_payload_len == NULL) {
        return -(int)ERROR_CODE_INVALID_PARAM;
    }
    count = queue_file_count(queue, names, OFFLINE_QUEUE_MAX_ENTRIES);
    if (count == 0) {
        return 0;
    }
    qsort(names, count, OFFLINE_QUEUE_NAME_MAX, compare_names);

    (void)snprintf(path, sizeof(path), "%s/%s", queue->dir, names[0]);
    if (queue->backend->read_file == NULL ||
        queue->backend->read_file(queue->backend->ctx, path, entry, sizeof(entry), &length) != 0) {
        return -(int)ERROR_CODE_STORAGE;
    }
    if (length < OFFLINE_QUEUE_ENTRY_HEADER_BYTES) {
        return -(int)ERROR_CODE_STORAGE;
    }
    payload_len = (uint32_t)entry[4] | ((uint32_t)entry[5] << 8) |
                  ((uint32_t)entry[6] << 16) | ((uint32_t)entry[7] << 24);
    if (payload_len == 0 || payload_len > OFFLINE_QUEUE_PAYLOAD_MAX ||
        payload_len > length - OFFLINE_QUEUE_ENTRY_HEADER_BYTES) {
        return -(int)ERROR_CODE_STORAGE;
    }
    if (payload_len > payload_cap) {
        return -(int)ERROR_CODE_STORAGE;
    }

    name_len = strlen(names[0]);
    if (name_len <= 4 || name_len - 4 > event_id_cap - 1) {
        return -(int)ERROR_CODE_STORAGE;
    }
    memcpy(out_event_id, names[0], name_len - 4);
    out_event_id[name_len - 4] = '\0';
    *out_original_type = (device_event_type_t)entry[0];
    memcpy(out_payload, entry + OFFLINE_QUEUE_ENTRY_HEADER_BYTES, payload_len);
    *out_payload_len = payload_len;
    return 1;
}

error_code_t offline_queue_ack(offline_queue_t *queue, const char *event_id)
{
    char path[OFFLINE_QUEUE_DIR_MAX + OFFLINE_QUEUE_NAME_MAX + 2];

    if (!queue_ready(queue) || !offline_queue_event_id_valid(event_id) ||
        queue->backend->remove_file == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    build_path(queue, event_id, path, sizeof(path));
    if (queue->backend->remove_file(queue->backend->ctx, path) != 0) {
        return ERROR_CODE_STORAGE;
    }
    return ERROR_CODE_NONE;
}

size_t offline_queue_count(offline_queue_t *queue)
{
    char names[OFFLINE_QUEUE_MAX_ENTRIES][OFFLINE_QUEUE_NAME_MAX];

    return queue_file_count(queue, names, OFFLINE_QUEUE_MAX_ENTRIES);
}

/**
 * @rule E-12 补传事件必须改为 OFFLINE_BACKFILL 类型，但 eventId 不变，
 *           后端据此幂等去重（B-05）；只替换本模块固定格式的 type 值。
 */
error_code_t offline_queue_make_backfill_payload(const char *json,
                                                 size_t json_len,
                                                 char *out,
                                                 size_t out_cap,
                                                 size_t *out_len)
{
    static const char k_key[] = "\"type\":\"";
    const char *type_start;
    const char *type_end;
    size_t prefix_len;
    size_t suffix_len;
    size_t new_len;

    if (out_len != NULL) {
        *out_len = 0;
    }
    if (json == NULL || out == NULL || json_len == 0 || out_cap == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    type_start = strstr(json, k_key);
    if (type_start == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    type_start += sizeof(k_key) - 1;
    type_end = strchr(type_start, '"');
    if (type_end == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }

    prefix_len = (size_t)(type_start - json);
    suffix_len = json_len - (size_t)(type_end - json);
    new_len = prefix_len + strlen("OFFLINE_BACKFILL") + suffix_len;
    if (new_len + 1 > out_cap) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memcpy(out, json, prefix_len);
    memcpy(out + prefix_len, "OFFLINE_BACKFILL", strlen("OFFLINE_BACKFILL"));
    memcpy(out + prefix_len + strlen("OFFLINE_BACKFILL"), type_end, suffix_len);
    out[new_len] = '\0';
    if (out_len != NULL) {
        *out_len = new_len;
    }
    return ERROR_CODE_NONE;
}
