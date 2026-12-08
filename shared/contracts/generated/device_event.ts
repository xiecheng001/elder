// AUTO-GENERATED FILE. DO NOT EDIT. Source: shared/contracts/schemas/*
/**
 * 设备事件契约 v1（由 shared/contracts/generate.mjs 生成）。
 * @rule C-01 契约唯一真源
 * @rule C-05 修改 schema 后必须重新生成，禁止手改
 * @rule E-19 事件类型枚举
 * @rule E-20 NFC 状态枚举
 */

export const DEVICE_EVENT_SCHEMA_VERSION = 1 as const;

/** 事件类型（E-19） */
export enum DeviceEventType {
  CALL_TRIGGERED = 'CALL_TRIGGERED',
  HEARTBEAT = 'HEARTBEAT',
  NFC_VERIFIED = 'NFC_VERIFIED',
  LOW_BATTERY = 'LOW_BATTERY',
  OFFLINE_BACKFILL = 'OFFLINE_BACKFILL',
}

/** NFC 校验状态（E-20） */
export enum DeviceNfcState {
  NONE = 'NONE',
  VERIFIED = 'VERIFIED',
  FAILED = 'FAILED',
}

/** 设备事件 v1（C-06/G-07），字段与 generated/device_event.h 保持一致 */
export interface DeviceEventV1 {
  /** 事件契约版本，固定 1 */
  schemaVersion: 1;
  /** 事件唯一标识，最长 36 字符，后端据此幂等去重（B-05） */
  eventId: string;
  /** 设备唯一标识，最长 32 字符（E-25） */
  deviceId: string;
  /** 固件版本，最长 16 字符（E-25） */
  firmwareVersion: string;
  /** 事件时间，UTC epoch 毫秒（G-09） */
  timestampMs: number;
  /** 事件类型 */
  type: DeviceEventType;
  /** 音频对象 key 或 null；禁止 base64、禁止二进制入库（B-06/G-08） */
  audioRef: string | null;
  /** 分片清单 key 或 null（可选字段） */
  audioManifest?: string | null;
  /** NFC 校验结果 */
  nfc: {
    state: DeviceNfcState;
  };
  /** 电池电压（mV），0-5000 */
  battery: {
    mv: number;
  };
  /** 统一错误码，0-99（E-09） */
  errorCode: number;
}
