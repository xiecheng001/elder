// 镜像自 shared/contracts/generated/order.ts，禁止手改。
// 由 miniprogram/scripts/sync-contracts.mjs 自动生成；源 schema 变更后请重新运行该脚本。
// AUTO-GENERATED FILE. DO NOT EDIT. Source: shared/contracts/schemas/*
/**
 * 订单 API 契约（由 shared/contracts/generate.mjs 生成）。
 * 时间字段统一为 UTC epoch 毫秒（G-09）。
 * @rule C-01 契约唯一真源
 * @rule C-05 修改 schema 后必须重新生成，禁止手改
 * @rule C-11 订单状态枚举
 * @rule C-12 预约字段
 */

import {
  COMPLETION_TYPE,
  ORDER_CATEGORY,
  ORDER_STATUS,
  PAID_BY,
  SCHEDULE_STATUS,
} from './enums.js';

export {
  COMPLETION_TYPE,
  ORDER_CATEGORY,
  ORDER_STATUS,
  PAID_BY,
  SCHEDULE_STATUS,
};

/** 执行方式：立即单 / 预约单（C-12） */
export const SCHEDULE_TYPE = ['IMMEDIATE', 'SCHEDULED'];


