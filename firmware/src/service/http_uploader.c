/**
 * @file http_uploader.c
 * @brief Air780E HTTP AT 上传实现（HTTPINIT/HTTPDATA/HTTPACTION）。
 *
 * 数据通路复用 modem_4g 暴露的 AT 原语（modem_at_send / modem_at_write_raw /
 * modem_at_wait_for），避免在多个模块里各自维护 UART 与环形缓冲。
 *
 * 传输格式：application/octet-stream，原始二进制直写（Air780E HTTPDATA 支持 raw）。
 * 失败策略：保留本地文件；HTTPACTION 超时 30s 判定失败，整段流程最多重试 2 次。
 */

#include "service/http_uploader.h"

#include <stdio.h>
#include <string.h>

#include "driver/modem_4g.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *k_tag = "http_uploader";

#define HTTP_INIT_TIMEOUT_MS 5000u
#define HTTP_DOWNLOAD_TIMEOUT_MS 15000u
#define HTTP_ACTION_TIMEOUT_MS 30000u
#define HTTP_TERM_TIMEOUT_MS 5000u
#define HTTP_MAX_ATTEMPTS 2u
#define HTTP_CHUNK_BYTES 512u
/** 单文件上限：录音分片远小于该值，防止异常文件把 UART 卡死 */
#define HTTP_MAX_FILE_BYTES (8u * 1024u * 1024u)

/** 解析 "+HTTPACTION: 1,200,1234"；method 必须为 1（POST），返回 HTTP 状态码。 */
static bool parse_http_action(const char *text, int *http_status)
{
    const char *p = strstr(text, "+HTTPACTION:");
    int method = 0;
    int status = 0;
    int length = 0;

    if (p == NULL) {
        return false;
    }
    p += strlen("+HTTPACTION:");
    if (sscanf(p, " %d,%d,%d", &method, &status, &length) != 3) {
        return false;
    }
    if (method != 1 || status <= 0) {
        return false;
    }
    *http_status = status;
    return true;
}

/** 单次完整 HTTP 会话；成功时删除本地文件。 */
static bool http_upload_once(const char *url, const char *filepath, long file_size)
{
    char command[320];
    char response[256];
    unsigned char buffer[HTTP_CHUNK_BYTES];
    FILE *file = fopen(filepath, "rb");
    long sent = 0;
    int status = 0;
    bool ok = false;

    if (file == NULL) {
        ESP_LOGE(k_tag, "打开文件失败: %s", filepath);
        return false;
    }

    if (!modem_at_send("AT+HTTPINIT", "OK", HTTP_INIT_TIMEOUT_MS, response, sizeof(response))) {
        ESP_LOGE(k_tag, "HTTPINIT 失败: %s", response);
        goto cleanup;
    }

    (void)snprintf(command, sizeof(command), "AT+HTTPPARA=\"URL\",\"%s\"", url);
    if (!modem_at_send(command, "OK", HTTP_INIT_TIMEOUT_MS, response, sizeof(response))) {
        ESP_LOGE(k_tag, "HTTPPARA URL 失败: %s", response);
        goto cleanup;
    }
    if (!modem_at_send("AT+HTTPPARA=\"CONTENT\",\"application/octet-stream\"", "OK",
                       HTTP_INIT_TIMEOUT_MS, response, sizeof(response))) {
        ESP_LOGE(k_tag, "HTTPPARA CONTENT 失败: %s", response);
        goto cleanup;
    }
    /* 部分固件需要显式指定 PDP context，失败不阻断 */
    (void)modem_at_send("AT+HTTPPARA=\"CID\",1", "OK", 2000u, response, sizeof(response));

    (void)snprintf(command, sizeof(command), "AT+HTTPDATA=%ld,%u", file_size,
                   (unsigned)HTTP_DOWNLOAD_TIMEOUT_MS);
    if (!modem_at_send(command, "DOWNLOAD", HTTP_DOWNLOAD_TIMEOUT_MS, response,
                       sizeof(response))) {
        ESP_LOGE(k_tag, "HTTPDATA 未进入 DOWNLOAD: %s", response);
        goto cleanup;
    }

    while (sent < file_size) {
        size_t want = (size_t)(file_size - sent);
        size_t got;

        if (want > HTTP_CHUNK_BYTES) {
            want = HTTP_CHUNK_BYTES;
        }
        got = fread(buffer, 1, want, file);
        if (got == 0u) {
            ESP_LOGE(k_tag, "读取文件中断: sent=%ld/%ld", sent, file_size);
            goto cleanup;
        }
        if (!modem_at_write_raw(buffer, got)) {
            ESP_LOGE(k_tag, "UART 写入文件体失败: sent=%ld", sent);
            goto cleanup;
        }
        sent += (long)got;
    }
    ESP_LOGI(k_tag, "文件体发送完成 %ld 字节，等待模组接收确认", file_size);

    /* 模组接收完 HTTPDATA 后会回 OK；不依赖该 OK（二进制数据可能含 "OK" 子串），
     * 等待 500ms 后清空缓冲，直接触发 HTTPACTION。 */
    vTaskDelay(pdMS_TO_TICKS(500));
    modem_at_flush_input();

    if (!modem_at_send("AT+HTTPACTION=1", "OK", HTTP_INIT_TIMEOUT_MS, response,
                       sizeof(response))) {
        ESP_LOGE(k_tag, "HTTPACTION 指令失败: %s", response);
        goto cleanup;
    }
    if (!modem_at_wait_for("+HTTPACTION:", HTTP_ACTION_TIMEOUT_MS, response, sizeof(response))) {
        ESP_LOGE(k_tag, "HTTPACTION 超时（%ums）", (unsigned)HTTP_ACTION_TIMEOUT_MS);
        goto cleanup;
    }
    if (!parse_http_action(response, &status)) {
        ESP_LOGE(k_tag, "HTTPACTION 解析失败: %s", response);
        goto cleanup;
    }
    if (status != 200) {
        ESP_LOGE(k_tag, "HTTP 状态码非 200: %d", status);
        goto cleanup;
    }

    ok = true;
    ESP_LOGI(k_tag, "HTTP 上传成功: %s (%ld 字节)", url, file_size);

cleanup:
    (void)fclose(file);
    (void)modem_at_send("AT+HTTPTERM", "OK", HTTP_TERM_TIMEOUT_MS, NULL, 0);
    if (ok) {
        if (remove(filepath) == 0) {
            ESP_LOGI(k_tag, "已删除本地文件: %s", filepath);
        } else {
            ESP_LOGW(k_tag, "上传成功但删除文件失败: %s", filepath);
        }
    }
    return ok;
}

error_code_t upload_file_via_http(const char *url, const char *filepath)
{
    FILE *file;
    long file_size;
    uint32_t attempt;

    if (url == NULL || filepath == NULL || url[0] == '\0' || filepath[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }

    file = fopen(filepath, "rb");
    if (file == NULL) {
        ESP_LOGE(k_tag, "文件不存在: %s", filepath);
        return ERROR_CODE_INVALID_PARAM;
    }
    if (fseek(file, 0, SEEK_END) != 0) {
        (void)fclose(file);
        return ERROR_CODE_INVALID_PARAM;
    }
    file_size = ftell(file);
    (void)fclose(file);
    if (file_size <= 0 || file_size > (long)HTTP_MAX_FILE_BYTES) {
        ESP_LOGE(k_tag, "文件大小非法: %ld", file_size);
        return ERROR_CODE_INVALID_PARAM;
    }

    for (attempt = 1u; attempt <= HTTP_MAX_ATTEMPTS; attempt++) {
        if (attempt > 1u) {
            /* 清理上一次可能残留的 HTTP 会话 */
            (void)modem_at_send("AT+HTTPTERM", "OK", HTTP_TERM_TIMEOUT_MS, NULL, 0);
            ESP_LOGW(k_tag, "HTTP 上传重试 %u/%u", (unsigned)attempt,
                     (unsigned)HTTP_MAX_ATTEMPTS);
        }
        if (http_upload_once(url, filepath, file_size)) {
            return ERROR_CODE_NONE;
        }
    }

    ESP_LOGE(k_tag, "HTTP 上传失败，保留文件待补传: %s", filepath);
    return ERROR_CODE_NETWORK;
}
