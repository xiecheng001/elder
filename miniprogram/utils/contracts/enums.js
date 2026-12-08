// 镜像自 shared/contracts/generated/enums.ts，禁止手改。
// 由 miniprogram/scripts/sync-contracts.mjs 自动生成；源 schema 变更后请重新运行该脚本。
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
];

/** 设备事件类型（E-19） */
export const EVENT_TYPE = [
  'CALL_TRIGGERED',
  'HEARTBEAT',
  'NFC_VERIFIED',
  'LOW_BATTERY',
  'OFFLINE_BACKFILL',
];

/** NFC 校验状态（E-20） */
export const NFC_STATE = [
  'NONE',
  'VERIFIED',
  'FAILED',
];

/** 预约状态（C-12） */
export const SCHEDULE_STATUS = [
  'SCHEDULED',
  'PENDING_ACCEPT',
  'ACCEPTED',
  'CANCELLED',
  'EXPIRED',
];

/** 完成类型（G-28） */
export const COMPLETION_TYPE = [
  'MEDICAL',
  'ERRAND',
];

/** 支付方（G-31） */
export const PAID_BY = [
  'ELDER',
  'CHILD',
  'OTHER',
];

/** 服务类别（C-10） */
export const ORDER_CATEGORY = [
  '陪诊',
  '代取药',
  '代缴费',
  '代取送',
  '上门协助',
  '陪同办事',
  '其他',
];

/** 日志级别（E-24） */
export const LOG_LEVEL = [
  'ERROR',
  'WARN',
  'INFO',
  'DEBUG',
];
