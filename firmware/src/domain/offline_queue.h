#pragma once

/**
 * @file offline_queue.h
 * @brief 发送失败事件的本地文件队列（纯逻辑 + 可注入后端）。
 * @rule E-12 发送失败写 SPIFFS/LittleFS 文件队列，下次触发或心跳补传
 * @rule E-17 仅保存事件与状态量，不保存裸 PCM
 * @rule B-05 补传事件携带同一 eventId，按 eventId 幂等去重
 *
 * 队列条目文件名 = <eventId>.evt，天然按 eventId 去重；
 * 内容格式：[uint8 original_type][3B reserved][uint32 payload_len (LE)][JSON payload]。
 * 后端由 offline_queue_littlefs.c（设备）或测试内存桩提供，本模块不依赖 ESP-IDF。
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"
#include "contracts/device_event.h"

#define OFFLINE_QUEUE_MAX_ENTRIES 32u
#define OFFLINE_QUEUE_EVENT_ID_MAX 36u
#define OFFLINE_QUEUE_NAME_MAX 64u
#define OFFLINE_QUEUE_DIR_MAX 32u
#define OFFLINE_QUEUE_PAYLOAD_MAX DEVICE_EVENT_JSON_MAX_BYTES
#define OFFLINE_QUEUE_ENTRY_HEADER_BYTES 8u
#define OFFLINE_QUEUE_DEFAULT_MAX_BYTES (64u * 1024u)

/** 存储后端接口（LittleFS / 内存测试桩） */
typedef struct {
    int (*ensure_dir)(void *ctx, const char *path);
    int (*write_file)(void *ctx, const char *path, const void *data, size_t len);
    int (*read_file)(void *ctx, const char *path, void *buf, size_t cap, size_t *out_len);
    int (*remove_file)(void *ctx, const char *path);
    bool (*exists)(void *ctx, const char *path);
    int (*list_files)(void *ctx,
                      const char *dir,
                      char names[][OFFLINE_QUEUE_NAME_MAX],
                      size_t max_names,
                      size_t *out_count);
    void *ctx;
} offline_queue_backend_t;

/** 队列实例（无动态内存） */
typedef struct {
    const offline_queue_backend_t *backend;
    char dir[OFFLINE_QUEUE_DIR_MAX];
    uint32_t max_bytes;
} offline_queue_t;

/**
 * @brief 绑定后端并创建队列目录。
 * @param dir 目录名（不含结尾斜杠，如 "q"）
 */
error_code_t offline_queue_init(offline_queue_t *queue,
                                const offline_queue_backend_t *backend,
                                const char *dir,
                                uint32_t max_bytes);

/**
 * @brief 入队一条事件 JSON。
 * @return 1 新增；0 重复 eventId 已存在（幂等跳过，B-05）；负值为 -error_code_t
 * @rule E-12/E-17 只在发送失败时调用；补传时业务层以 OFFLINE_BACKFILL 重新序列化
 */
int offline_queue_enqueue(offline_queue_t *queue,
                          const char *event_id,
                          device_event_type_t original_type,
                          const void *payload,
                          size_t payload_len);

/**
 * @brief 读取队首条目（不删除）。
 * @return 1 取到；0 队列为空；负值为 -error_code_t
 * @param out_original_type 原始事件类型（补传时对外改报 OFFLINE_BACKFILL）
 */
int offline_queue_dequeue(offline_queue_t *queue,
                          char *out_event_id,
                          size_t event_id_cap,
                          device_event_type_t *out_original_type,
                          void *out_payload,
                          size_t payload_cap,
                          size_t *out_payload_len);

/** 删除指定 eventId 的条目（QoS1 publish 返回成功后调用） */
error_code_t offline_queue_ack(offline_queue_t *queue, const char *event_id);

/** 当前积压条目数（上限 OFFLINE_QUEUE_MAX_ENTRIES） */
size_t offline_queue_count(offline_queue_t *queue);

/** eventId 合法性：1~36 位 [A-Za-z0-9_-] */
bool offline_queue_event_id_valid(const char *event_id);

/**
 * @brief 将已序列化事件的 type 改写为 OFFLINE_BACKFILL（E-12 补传标记）。
 * @return ERROR_CODE_NONE 成功；ERROR_CODE_INVALID_PARAM 输入不含合法 type 字段或超长
 *
 * 补传时 eventId 保持不变，后端按 eventId 幂等去重（B-05）。
 */
error_code_t offline_queue_make_backfill_payload(const char *json,
                                                 size_t json_len,
                                                 char *out,
                                                 size_t out_cap,
                                                 size_t *out_len);
