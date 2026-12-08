import type { OrderStatus, ScheduleStatus } from '../contracts';
import { isTerminal } from './stateMachine';

/**
 * 预约单生命周期与取消退款。
 * @rule B-25~B-28 预约创建/转单/提醒/取消规则
 * @rule G-32~G-36 最远 30 天、24h 进抢单池、2h 内取消扣 20%（上限 30 元）、预约费上限 20
 */

export const MAX_SCHEDULE_DAYS = 30;
export const SCHEDULE_LEAD_HOURS_DEFAULT = 24;
export const REMINDER_HOURS = [24, 2] as const;
export const CANCEL_CUTOFF_HOURS = 2;
export const CANCEL_FEE_RATE = 0.2;
export const CANCEL_FEE_CAP = 30;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface ScheduleCreateInput {
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  now: number;
  maxDays?: number;
}

export interface ScheduleCreateResult {
  ok: boolean;
  code?: 'SCHEDULE_TIME_REQUIRED' | 'SCHEDULE_IN_PAST' | 'SCHEDULE_TOO_FAR' | 'SCHEDULE_END_BEFORE_START';
  message?: string;
}

/** 预约创建校验：开始时间必须在未来且不超过 30 天。 */
export function validateScheduleCreate(input: ScheduleCreateInput): ScheduleCreateResult {
  if (input.scheduleType === 'IMMEDIATE') {
    return { ok: true };
  }
  if (!input.scheduledStartTime) {
    return { ok: false, code: 'SCHEDULE_TIME_REQUIRED', message: '预约单必须提供 scheduledStartTime' };
  }
  if (input.scheduledStartTime <= input.now) {
    // Rule B-25: 预约时间必须在未来，禁止倒签
    return { ok: false, code: 'SCHEDULE_IN_PAST', message: '预约开始时间必须晚于当前时间' };
  }
  const maxMs = (input.maxDays ?? MAX_SCHEDULE_DAYS) * DAY_MS;
  if (input.scheduledStartTime - input.now > maxMs) {
    // Rule B-26/G-36: 最远 30 天
    return { ok: false, code: 'SCHEDULE_TOO_FAR', message: '预约开始时间不得超过 30 天' };
  }
  if (input.scheduledEndTime !== undefined && input.scheduledEndTime !== null) {
    if (input.scheduledEndTime < input.scheduledStartTime) {
      return {
        ok: false,
        code: 'SCHEDULE_END_BEFORE_START',
        message: '预约结束时间不得早于开始时间',
      };
    }
  }
  return { ok: true };
}

export interface PromotionInput {
  scheduleStatus: ScheduleStatus;
  status: OrderStatus;
  scheduledStartTime: number | null;
  now: number;
  paid: boolean;
  leadHours?: number;
}

export interface PromotionResult {
  changed: boolean;
  nextScheduleStatus: ScheduleStatus;
  nextStatus: OrderStatus;
}

/** 判断是否到达「提前 leadHours 进抢单池」的时刻。 */
export function isPromotionDue(input: PromotionInput): boolean {
  if (input.scheduleStatus !== 'SCHEDULED' || input.scheduledStartTime === null) {
    return false;
  }
  // 未支付订单不得进入抢单池（B-28）
  if (!input.paid) {
    return false;
  }
  // 已取消/已完成等终态不得再转单
  if (input.status !== 'PENDING_PAY' && input.status !== 'PENDING_ACCEPT') {
    return false;
  }
  const leadMs = (input.leadHours ?? SCHEDULE_LEAD_HOURS_DEFAULT) * HOUR_MS;
  return input.scheduledStartTime - leadMs <= input.now;
}

/**
 * 幂等转单：仅 SCHEDULED 且到达提前窗口时变更一次。
 * @rule B-27 定时任务重复扫描同一预约只广播一次
 */
export function promoteScheduledOrder(input: PromotionInput): PromotionResult {
  if (!isPromotionDue(input)) {
    // Rule B-27: 已是 PENDING_ACCEPT 或未到时间直接跳过，保证幂等
    return {
      changed: false,
      nextScheduleStatus: input.scheduleStatus,
      nextStatus: input.status,
    };
  }
  return {
    changed: true,
    nextScheduleStatus: 'PENDING_ACCEPT',
    nextStatus: 'PENDING_ACCEPT',
  };
}

export type ReminderKind = 'H24' | 'H2';

/** 计算当前应发送的提醒种类；已发送的不再返回。 */
export function dueReminder(
  scheduledStartTime: number | null,
  now: number,
  sent: { h24: boolean; h2: boolean },
): ReminderKind | null {
  if (scheduledStartTime === null) {
    return null;
  }
  const diff = scheduledStartTime - now;
  const twoHours = 2 * HOUR_MS;
  const oneDay = 24 * HOUR_MS;
  // 2h 窗口优先，避免 24h 与 2h 同时命中时重复推送
  if (diff <= twoHours && diff > 0 && !sent.h2) {
    return 'H2';
  }
  if (diff <= oneDay && diff > twoHours && !sent.h24) {
    return 'H24';
  }
  return null;
}

export interface CancelFeeInput {
  /** 已支付总额（服务费 + 预约费） */
  amountPaid: number;
  scheduledStartTime: number | null;
  now: number;
  departed: boolean;
  visitFee: number;
  appointmentFee?: number;
}

export interface CancelFeeResult {
  refundAmount: number;
  chargedAmount: number;
  rule: 'FULL_REFUND' | 'LATE_CANCEL_FEE' | 'VISIT_FEE' | 'NO_SCHEDULE';
}

/** 预约取消退款：>2h 全额；≤2h 扣 20% 上限 30 元；已出发按上门费。 */
export function computeCancelRefund(input: CancelFeeInput): CancelFeeResult {
  const amount = Math.max(0, input.amountPaid);
  if (input.departed) {
    // Rule G-35: 已出发按上门费扣除，且不超过订单实付
    const charged = Math.min(Math.max(0, input.visitFee), amount);
    return {
      refundAmount: Math.round((amount - charged) * 100) / 100,
      chargedAmount: Math.round(charged * 100) / 100,
      rule: 'VISIT_FEE',
    };
  }
  if (input.scheduledStartTime === null) {
    return { refundAmount: amount, chargedAmount: 0, rule: 'NO_SCHEDULE' };
  }
  const hoursToStart = (input.scheduledStartTime - input.now) / HOUR_MS;
  if (hoursToStart > CANCEL_CUTOFF_HOURS) {
    return { refundAmount: amount, chargedAmount: 0, rule: 'FULL_REFUND' };
  }
  // Rule G-35: 2h 内取消扣 20%，上限 30 元
  const charged = Math.min(amount * CANCEL_FEE_RATE, CANCEL_FEE_CAP);
  return {
    refundAmount: Math.round((amount - charged) * 100) / 100,
    chargedAmount: Math.round(charged * 100) / 100,
    rule: 'LATE_CANCEL_FEE',
  };
}

export interface EvidenceCollectionReview {
  autoConfirmable: boolean;
  blockReason?: string;
}

/** 结算前检查：争议冻结时禁止结算。 */
export function assertSettleable(status: OrderStatus, frozen: boolean): EvidenceCollectionReview {
  if (frozen) {
    // Rule B-22: 争议期间冻结结算，必须等 48h 运营裁决
    return { autoConfirmable: false, blockReason: 'SETTLEMENT_FROZEN' };
  }
  if (isTerminal(status)) {
    return { autoConfirmable: false, blockReason: 'TERMINAL' };
  }
  return { autoConfirmable: true };
}
