// AUTO-GENERATED FILE. DO NOT EDIT. Source: shared/contracts/schemas/*
// 本文件由 shared/contracts/generate.mjs 生成后原样复制到 firmware/src/contracts/。
// 来源：shared/contracts/generated/device_event.h；禁止手改（C-05/E-03/E-04）。
/**
 * @file device_event.h
 * @brief 设备事件契约 v1（由 shared/contracts/generate.mjs 生成）。
 * @rule C-01 契约唯一真源
 * @rule C-05 修改 schema 后必须重新生成，禁止手改
 * @rule E-03/E-04 固件仅通过本头文件使用事件结构，禁止解析 TS/JSON
 * @rule E-21 序列化使用固定 512 字节缓冲，超长拒绝发送
 */
#pragma once

#include <stdint.h>

#define DEVICE_EVENT_SCHEMA_VERSION 1
#define DEVICE_EVENT_JSON_MAX_BYTES 512

/** 事件类型（E-19） */
typedef enum {
    DEVICE_EVENT_TYPE_CALL_TRIGGERED = 0,
    DEVICE_EVENT_TYPE_HEARTBEAT = 1,
    DEVICE_EVENT_TYPE_NFC_VERIFIED = 2,
    DEVICE_EVENT_TYPE_LOW_BATTERY = 3,
    DEVICE_EVENT_TYPE_OFFLINE_BACKFILL = 4,
} device_event_type_t;

/** NFC 校验状态（E-20） */
typedef enum {
    DEVICE_NFC_STATE_NONE = 0,
    DEVICE_NFC_STATE_VERIFIED = 1,
    DEVICE_NFC_STATE_FAILED = 2,
} device_nfc_state_t;

/** 设备事件 v1（C-06/G-07），字段顺序固定（E-18） */
typedef struct {
    uint8_t schema_version;       /**< 事件契约版本，固定 1 */
    char event_id[37];            /**< 事件唯一标识，最长 36 字符 */
    char device_id[33];           /**< 设备标识，最长 32 字符 */
    char firmware_version[16];    /**< 固件版本，最长 16 字符 */
    int64_t timestamp_ms;         /**< 事件时间，UTC epoch 毫秒 */
    device_event_type_t type;     /**< 事件类型 */
    char audio_ref[128];          /**< 音频对象 key，空串表示 null；禁止 base64 */
    char audio_manifest[256];     /**< 分片清单 key，空串表示 null */
    device_nfc_state_t nfc_state; /**< NFC 校验状态 */
    uint16_t battery_mv;          /**< 电池电压（mV），0-5000 */
    uint16_t error_code;          /**< 统一错误码，0-99 */
} device_event_v1_t;
