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
} from './enums';

export {
  COMPLETION_TYPE,
  ORDER_CATEGORY,
  ORDER_STATUS,
  PAID_BY,
  SCHEDULE_STATUS,
};

/** 执行方式：立即单 / 预约单（C-12） */
export const SCHEDULE_TYPE = ['IMMEDIATE', 'SCHEDULED'] as const;
export type ScheduleType = (typeof SCHEDULE_TYPE)[number];

/** 订单状态（G-20/C-11） */
export type OrderStatus = (typeof ORDER_STATUS)[number];
/** 服务类别（C-10） */
export type OrderCategory = (typeof ORDER_CATEGORY)[number];
/** 支付方（G-31） */
export type PaidBy = (typeof PAID_BY)[number];
/** 完成类型（G-28） */
export type CompletionType = (typeof COMPLETION_TYPE)[number];
/** 预约状态（C-12） */
export type ScheduleStatus = (typeof SCHEDULE_STATUS)[number];

/** 订单（C-10/C-11/C-12） */
export interface Order {
  /** 订单唯一标识 */
  id: string;
  /** 订单状态，合法迁移由 domain 状态机集中约束（B-09/G-20） */
  status: OrderStatus;
  /** 服务类别 */
  category: OrderCategory;
  /** 意图分类置信度 0-1，按 0.75/0.5 阈值分流（G-27） */
  categoryConfidence: number;
  /** 参考价，>= 0（B-19） */
  priceRef: number;
  /** 最终价，>= 0；超出参考价 ±5% 需理由并进审核（G-21） */
  priceFinal: number;
  /** 支付方（G-31） */
  paidBy: PaidBy;
  /** 老人是否单独授权子女查看语音；未授权时过滤 audioRef/ASR（G-18） */
  elderAuthorizedVoice: boolean;
  /** 代下单是否已告知老人，必须为 true 才能提交（G-22） */
  notifiedElder: boolean;
  /** 完成类型，未完成时缺省（G-28） */
  completionType?: CompletionType;
  /** 履约证据对象 key 列表，仅存 key 不存二进制（B-20/G-28） */
  completionEvidence?: string[] | null;
  /** 执行方式（C-12） */
  scheduleType: ScheduleType;
  /** 预约开始时间，UTC epoch 毫秒；立即单为 null（G-09/C-12） */
  scheduledStartTime?: number | null;
  /** 预约结束时间，UTC epoch 毫秒；立即单为 null（G-09/C-12） */
  scheduledEndTime?: number | null;
  /** 预约状态（C-12） */
  scheduleStatus: ScheduleStatus;
  /** 执行前 24h/2h 提醒是否已发送（G-34） */
  reminderSent: boolean;
  /** 预约服务费，默认 0、上限 20（G-36） */
  appointmentFee: number;
}
