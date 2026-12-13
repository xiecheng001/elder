/**
 * @file oss_client.c
 * @brief 录音分片上传 OSS 实现（HOST_TEST 假 key / 真实构建 HTTP PUT 骨架）。
 * @rule E-22 上传成功后事件只带 object key，不内联音频
 * @rule E-12 失败返回错误码，由调用方写离线队列并补传
 */

#include "service/oss_client.h"

#include <stdio.h>
#include <string.h>

#ifdef HOST_TEST

/**
 * @rule E-22 单测桩：不发起网络请求，返回可预测的 object key，
 *            用于验证 on_upload 成功路径与长度越界保护。
 */
error_code_t oss_upload_audio(const char *device_id,
                              const char *event_id,
                              const char *chunk_dir,
                              char *out_ref,
                              size_t out_len)
{
    int written;

    (void)chunk_dir;
    if (device_id == NULL || event_id == NULL || out_ref == NULL || out_len == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (device_id[0] == '\0' || event_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    out_ref[0] = '\0';
    written = snprintf(out_ref, out_len, "audio/%s/%s.opus", device_id, event_id);
    if (written < 0 || (size_t)written >= out_len) {
        out_ref[0] = '\0';
        return ERROR_CODE_INVALID_PARAM;
    }
    return ERROR_CODE_NONE;
}

#else /* !HOST_TEST */

#include <dirent.h>

#include "esp_http_client.h"
#include "esp_log.h"

static const char *k_tag = "oss_client";

#define OSS_MAX_CHUNKS 32
#define OSS_CHUNK_NAME_MAX 64
#define OSS_PATH_MAX 192
#define OSS_URL_MAX 384

/** 从 chunk_<n>.ext 解析序号，用于保证分片按序上传 */
static unsigned chunk_index_of(const char *name)
{
    unsigned value = 0;
    const char *p = name;

    if (strncmp(p, "chunk_", 6) != 0) {
        return 0;
    }
    p += 6;
    while (*p >= '0' && *p <= '9') {
        value = value * 10u + (unsigned)(*p - '0');
        p++;
    }
    return value;
}

/**
 * @rule E-22 分片必须按 chunk_0、chunk_1 ... 顺序上传，否则服务端拼接会乱序。
 * @return 分片数量；<0 表示目录不可读或没有分片
 */
static int collect_chunk_names(const char *chunk_dir,
                               char names[][OSS_CHUNK_NAME_MAX],
                               int max_names)
{
    DIR *dir;
    struct dirent *entry;
    int count = 0;
    int i;
    int j;
    char tmp[OSS_CHUNK_NAME_MAX];

    if (chunk_dir == NULL || chunk_dir[0] == '\0') {
        return -1;
    }
    dir = opendir(chunk_dir);
    if (dir == NULL) {
        return -1;
    }
    while ((entry = readdir(dir)) != NULL) {
        size_t name_len;

        if (strncmp(entry->d_name, "chunk_", 6) != 0) {
            continue;
        }
        name_len = strlen(entry->d_name);
        /* 忽略异常长的文件名，避免截断后上传到错误的 object key */
        if (name_len >= OSS_CHUNK_NAME_MAX) {
            continue;
        }
        if (count >= max_names) {
            (void)closedir(dir);
            return -1;
        }
        memcpy(names[count], entry->d_name, name_len + 1);
        count++;
    }
    (void)closedir(dir);
    if (count == 0) {
        return -1;
    }
    /* 数量最多 32，冒泡排序足够且不引入动态内存 */
    for (i = 0; i < count - 1; i++) {
        for (j = 0; j < count - 1 - i; j++) {
            if (chunk_index_of(names[j]) > chunk_index_of(names[j + 1])) {
                size_t len_j = strlen(names[j]) + 1;
                size_t len_j1 = strlen(names[j + 1]) + 1;

                memcpy(tmp, names[j], len_j);
                memmove(names[j], names[j + 1], len_j1);
                memcpy(names[j + 1], tmp, len_j);
            }
        }
    }
    return count;
}

/**
 * TODO: 接入真实 OSS —— 预签名 URL 应由服务端下发（注册/心跳响应）或首次配网写入 NVS，
 *       当前未接入，返回 NULL 让上传明确失败，绝不静默成功。
 */
static const char *oss_presigned_base_url(void)
{
    return NULL;
}

/**
 * @rule E-22 单个分片 PUT 到预签名 URL：Content-Type 固定为二进制流，
 *            失败（网络/非 2xx）返回错误码，由上层写离线队列。
 */
static error_code_t oss_put_chunk(const char *url, const char *path)
{
    esp_http_client_config_t cfg;
    esp_http_client_handle_t client;
    FILE *file;
    char buffer[512];
    long file_size;
    size_t read_len;
    int status;
    bool failed = false;

    memset(&cfg, 0, sizeof(cfg));
    cfg.url = url;
    cfg.method = HTTP_METHOD_PUT;
    cfg.timeout_ms = 10000;

    client = esp_http_client_init(&cfg);
    if (client == NULL) {
        return ERROR_CODE_NETWORK;
    }
    (void)esp_http_client_set_header(client, "Content-Type", "application/octet-stream");
    (void)esp_http_client_set_header(client, "x-oss-object-acl", "private");

    file = fopen(path, "rb");
    if (file == NULL) {
        (void)esp_http_client_cleanup(client);
        return ERROR_CODE_STORAGE;
    }
    if (fseek(file, 0, SEEK_END) != 0 || (file_size = ftell(file)) <= 0 ||
        fseek(file, 0, SEEK_SET) != 0) {
        (void)fclose(file);
        (void)esp_http_client_cleanup(client);
        return ERROR_CODE_STORAGE;
    }
    if (esp_http_client_open(client, (int)file_size) != ESP_OK) {
        (void)fclose(file);
        (void)esp_http_client_cleanup(client);
        return ERROR_CODE_NETWORK;
    }
    while ((read_len = fread(buffer, 1, sizeof(buffer), file)) > 0) {
        if (esp_http_client_write(client, buffer, (int)read_len) != (int)read_len) {
            failed = true;
            break;
        }
    }
    (void)fclose(file);
    if (!failed) {
        (void)esp_http_client_fetch_headers(client);
    }
    status = esp_http_client_get_status_code(client);
    (void)esp_http_client_close(client);
    (void)esp_http_client_cleanup(client);

    if (failed || status < 200 || status >= 300) {
        ESP_LOGE(k_tag, "PUT %s failed status=%d", url, status);
        return ERROR_CODE_NETWORK;
    }
    return ERROR_CODE_NONE;
}

error_code_t oss_upload_audio(const char *device_id,
                              const char *event_id,
                              const char *chunk_dir,
                              char *out_ref,
                              size_t out_len)
{
    char names[OSS_MAX_CHUNKS][OSS_CHUNK_NAME_MAX];
    char path[OSS_PATH_MAX];
    char url[OSS_URL_MAX];
    const char *base;
    int count;
    int i;
    int written;
    error_code_t result;

    if (device_id == NULL || event_id == NULL || chunk_dir == NULL || out_ref == NULL ||
        out_len == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (device_id[0] == '\0' || event_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    out_ref[0] = '\0';

    count = collect_chunk_names(chunk_dir, names, OSS_MAX_CHUNKS);
    if (count <= 0) {
        ESP_LOGE(k_tag, "no chunk in %s", chunk_dir);
        return ERROR_CODE_STORAGE;
    }
    base = oss_presigned_base_url();
    if (base == NULL) {
        ESP_LOGE(k_tag, "TODO: 未配置 OSS 预签名 URL，上传失败（不静默成功）");
        return ERROR_CODE_NETWORK;
    }

    for (i = 0; i < count; i++) {
        (void)snprintf(path, sizeof(path), "%s/%s", chunk_dir, names[i]);
        /* TODO: 接入真实 OSS —— 多分片应使用 OSS multipart upload 合并为单个 object */
        (void)snprintf(url, sizeof(url), "%s/%s/%s/%s", base, device_id, event_id, names[i]);
        result = oss_put_chunk(url, path);
        if (result != ERROR_CODE_NONE) {
            return result;
        }
    }

    written = snprintf(out_ref, out_len, "audio/%s/%s.opus", device_id, event_id);
    if (written < 0 || (size_t)written >= out_len) {
        out_ref[0] = '\0';
        return ERROR_CODE_INVALID_PARAM;
    }
    return ERROR_CODE_NONE;
}

#endif /* HOST_TEST */
