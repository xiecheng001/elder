// AUTO-GENERATED FILE. DO NOT EDIT. Source: shared/contracts/schemas/*
/**
 * 集中枚举定义（由 shared/contracts/enums.json 生成）。
 * @rule C-01 契约唯一真源
 * @rule G-17 枚举集中定义，禁止各端重复硬编码
 * @rule G-06 生成文件禁止手改
 */

/** 订单状态（G-20/C-11） */
export const ORDER_STATUS = [
  'PENDING_PAY',
  'PENDING_ACCEPT',
  'ACCEPTED',
  'DEPARTED',
  'ARRIVED',
  'IN_SERVICE',
  'PENDING_CONFIRM',
  'COMPLETED',
  'CANCELLED',
  'EXCEPTION',
  'DISPUTED',
] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number];

/** 设备事件类型（E-19） */
export const EVENT_TYPE = [
  'CALL_TRIGGERED',
  'HEARTBEAT',
  'NFC_VERIFIED',
  'LOW_BATTERY',
  'OFFLINE_BACKFILL',
] as const;
export type EventType = (typeof EVENT_TYPE)[number];

/** NFC 校验状态（E-20） */
export const NFC_STATE = [
  'NONE',
  'VERIFIED',
  'FAILED',
] as const;
export type NfcState = (typeof NFC_STATE)[number];

/** 预约状态（C-12） */
export const SCHEDULE_STATUS = [
  'SCHEDULED',
  'PENDING_ACCEPT',
  'ACCEPTED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUS)[number];

/** 完成类型（G-28） */
export const COMPLETION_TYPE = [
  'MEDICAL',
  'ERRAND',
] as const;
export type CompletionType = (typeof COMPLETION_TYPE)[number];

/** 支付方（G-31） */
export const PAID_BY = [
  'ELDER',
  'CHILD',
  'OTHER',
] as const;
export type PaidBy = (typeof PAID_BY)[number];

/** 服务类别（C-10） */
export const ORDER_CATEGORY = [
  '陪诊',
  '代取药',
  '代缴费',
  '代取送',
  '上门协助',
  '陪同办事',
  '其他',
] as const;
export type OrderCategory = (typeof ORDER_CATEGORY)[number];

/** 日志级别（E-24） */
export const LOG_LEVEL = [
  'ERROR',
  'WARN',
  'INFO',
  'DEBUG',
] as const;
export type LogLevel = (typeof LOG_LEVEL)[number];
