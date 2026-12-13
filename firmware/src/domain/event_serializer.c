/**
 * @file event_serializer.c
 * @brief 设备事件唯一序列化实现（E-18~E-21）。
 * @rule E-18 字段顺序固定：schemaVersion,eventId,deviceId,firmwareVersion,timestampMs,
 *            type,audioRef,audioManifest,nfc,battery,errorCode
 * @rule E-21 固定 512B 缓冲，超长拒绝发送
 * @rule E-03/E-04 仅使用 device_event.h 结构，不解析 TS/JSON
 */

#include "domain/event_serializer.h"

#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

/** 追加格式化文本，返回 false 表示缓冲不足（调用方统一拒发） */
static bool append_fmt(char *buf, size_t cap, size_t *used, const char *fmt, ...)
{
    va_list args;
    int written;

    if (*used >= cap) {
        return false;
    }
    va_start(args, fmt);
    written = vsnprintf(buf + *used, cap - *used, fmt, args);
    va_end(args);
    if (written < 0 || (size_t)written >= cap - *used) {
        return false;
    }
    *used += (size_t)written;
    return true;
}

/** 非负 int64 转十进制，避免依赖 %lld（部分 newlib/msvcrt 不支持） */
static void uint64_to_dec(uint64_t value, char *out, size_t cap)
{
    char tmp[24];
    size_t pos = 0;
    size_t i;

    if (cap == 0) {
        return;
    }
    do {
        tmp[pos++] = (char)('0' + (uint8_t)(value % 10u));
        value /= 10u;
    } while (value != 0 && pos < sizeof(tmp));

    if (pos + 1 > cap) {
        out[0] = '\0';
        return;
    }
    for (i = 0; i < pos; i++) {
        out[i] = tmp[pos - 1 - i];
    }
    out[pos] = '\0';
}

/** JSON 字符串安全检查：拒绝引号、反斜杠、控制字符，避免注入与转义扩容 */
static bool json_string_safe(const char *text)
{
    const unsigned char *p = (const unsigned char *)text;

    if (text == NULL) {
        return false;
    }
    while (*p != '\0') {
        if (*p == '"' || *p == '\\' || *p < 0x20u) {
            return false;
        }
        p++;
    }
    return true;
}

static bool text_within(const char *text, size_t field_size)
{
    return text != NULL && strlen(text) < field_size;
}

const char *event_type_to_string(device_event_type_t type)
{
    switch (type) {
    case DEVICE_EVENT_TYPE_CALL_TRIGGERED:
        return "CALL_TRIGGERED";
    case DEVICE_EVENT_TYPE_HEARTBEAT:
        return "HEARTBEAT";
    case DEVICE_EVENT_TYPE_NFC_VERIFIED:
        return "NFC_VERIFIED";
    case DEVICE_EVENT_TYPE_LOW_BATTERY:
        return "LOW_BATTERY";
    case DEVICE_EVENT_TYPE_OFFLINE_BACKFILL:
        return "OFFLINE_BACKFILL";
    default:
        return NULL;
    }
}

const char *nfc_state_to_string(device_nfc_state_t state)
{
    switch (state) {
    case DEVICE_NFC_STATE_NONE:
        return "NONE";
    case DEVICE_NFC_STATE_VERIFIED:
        return "VERIFIED";
    case DEVICE_NFC_STATE_FAILED:
        return "FAILED";
    default:
        return NULL;
    }
}

error_code_t event_type_from_string(const char *text, device_event_type_t *out_type)
{
    static const device_event_type_t k_types[] = {
        DEVICE_EVENT_TYPE_CALL_TRIGGERED,
        DEVICE_EVENT_TYPE_HEARTBEAT,
        DEVICE_EVENT_TYPE_NFC_VERIFIED,
        DEVICE_EVENT_TYPE_LOW_BATTERY,
        DEVICE_EVENT_TYPE_OFFLINE_BACKFILL,
    };
    size_t i;

    if (text == NULL || out_type == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    for (i = 0; i < sizeof(k_types) / sizeof(k_types[0]); i++) {
        if (strcmp(text, event_type_to_string(k_types[i])) == 0) {
            *out_type = k_types[i];
            return ERROR_CODE_NONE;
        }
    }
    return ERROR_CODE_INVALID_PARAM;
}

/**
 * @rule E-21 先写入 512B 的本地缓冲，再整体拷贝给调用方；任何溢出都返回参数错误，
 *            保证不会发送被截断的事件。
 */
error_code_t event_serialize(const device_event_v1_t *event,
                             char *out,
                             size_t out_cap,
                             size_t *out_len)
{
    char buffer[DEVICE_EVENT_JSON_MAX_BYTES];
    char timestamp_text[24];
    size_t used = 0;
    size_t length;
    const char *type_text;
    const char *nfc_text;

    if (out_len != NULL) {
        *out_len = 0;
    }
    if (event == NULL || out == NULL || out_cap == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    out[0] = '\0';

    /* 契约字段约束（shared/contracts/schemas/device-event.schema.json） */
    if (event->schema_version != DEVICE_EVENT_SCHEMA_VERSION) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!text_within(event->event_id, sizeof(event->event_id)) || event->event_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!text_within(event->device_id, sizeof(event->device_id)) || event->device_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!text_within(event->firmware_version, sizeof(event->firmware_version)) ||
        event->firmware_version[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!text_within(event->audio_ref, sizeof(event->audio_ref)) ||
        !text_within(event->audio_manifest, sizeof(event->audio_manifest))) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!json_string_safe(event->event_id) || !json_string_safe(event->device_id) ||
        !json_string_safe(event->firmware_version) || !json_string_safe(event->audio_ref) ||
        !json_string_safe(event->audio_manifest)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (event->timestamp_ms < 0 || event->battery_mv > 5000u ||
        !error_code_is_valid(event->error_code)) {
        return ERROR_CODE_INVALID_PARAM;
    }

    type_text = event_type_to_string(event->type);
    nfc_text = nfc_state_to_string(event->nfc_state);
    if (type_text == NULL || nfc_text == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }

    uint64_to_dec((uint64_t)event->timestamp_ms, timestamp_text, sizeof(timestamp_text));

    if (!append_fmt(buffer, sizeof(buffer), &used,
                    "{\"schemaVersion\":%u,\"eventId\":\"%s\",\"deviceId\":\"%s\","
                    "\"firmwareVersion\":\"%s\",\"timestampMs\":%s,\"type\":\"%s\",",
                    (unsigned)event->schema_version, event->event_id, event->device_id,
                    event->firmware_version, timestamp_text, type_text)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    /* audioRef / audioManifest 为空串时输出 null（B-06/G-08 禁止 base64 内联） */
    if (event->audio_ref[0] == '\0') {
        if (!append_fmt(buffer, sizeof(buffer), &used, "\"audioRef\":null,")) {
            return ERROR_CODE_INVALID_PARAM;
        }
    } else if (!append_fmt(buffer, sizeof(buffer), &used, "\"audioRef\":\"%s\",",
                           event->audio_ref)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (event->audio_manifest[0] == '\0') {
        if (!append_fmt(buffer, sizeof(buffer), &used, "\"audioManifest\":null,")) {
            return ERROR_CODE_INVALID_PARAM;
        }
    } else if (!append_fmt(buffer, sizeof(buffer), &used, "\"audioManifest\":\"%s\",",
                           event->audio_manifest)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!append_fmt(buffer, sizeof(buffer), &used,
                    "\"nfc\":{\"state\":\"%s\"},\"battery\":{\"mv\":%u},\"errorCode\":%u}",
                    nfc_text, (unsigned)event->battery_mv, (unsigned)event->error_code)) {
        return ERROR_CODE_INVALID_PARAM;
    }

    length = used;
    if (length + 1 > out_cap) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memcpy(out, buffer, length + 1);
    if (out_len != NULL) {
        *out_len = length;
    }
    return ERROR_CODE_NONE;
}
