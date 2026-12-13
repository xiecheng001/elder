import type { OrderStatus } from '../contracts';
import { StateTransitionError } from './errors';

/**
 * 订单状态机（唯一合法迁移表）。
 * @rule B-09 禁止跳过状态（如 PENDING_ACCEPT 直接 COMPLETED）
 * @rule G-20 订单状态与迁移集中定义，API 层不得自行改状态
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PENDING_PAY: ['PENDING_ACCEPT', 'CANCELLED'],
  PENDING_ACCEPT: ['ACCEPTED', 'CANCELLED', 'EXCEPTION'],
  // 双向取消：接单人 5 分钟内无责拒单，订单回滚到抢单池
  ACCEPTED: ['DEPARTED', 'CANCELLED', 'EXCEPTION', 'PENDING_ACCEPT'],
  DEPARTED: ['ARRIVED', 'CANCELLED', 'EXCEPTION'],
  ARRIVED: ['IN_SERVICE', 'CANCELLED', 'EXCEPTION'],
  IN_SERVICE: ['PENDING_CONFIRM', 'EXCEPTION'],
  PENDING_CONFIRM: ['COMPLETED', 'DISPUTED', 'EXCEPTION'],
  COMPLETED: [],
  CANCELLED: [],
  EXCEPTION: ['DISPUTED', 'CANCELLED', 'IN_SERVICE'],
  DISPUTED: ['COMPLETED', 'CANCELLED'],
} as const;

/** 终态：进入后不可再迁移（争议裁决只允许 DISPUTED -> 终态）。 */
export const TERMINAL_STATUSES: readonly OrderStatus[] = ['COMPLETED', 'CANCELLED'];

export function allowedTransitions(status: OrderStatus): readonly OrderStatus[] {
  return ORDER_TRANSITIONS[status] ?? [];
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return allowedTransitions(from).includes(to);
}

export function isTerminal(status: OrderStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/**
 * 断言迁移合法，非法直接抛 StateTransitionError（API 映射 409）。
 * @rule B-09 任何状态写入前必须经过此断言
 */
export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  // Rule B-09: 终态不可再变，跳过状态一律拦截
  if (!canTransition(from, to)) {
    throw new StateTransitionError(from, to);
  }
}
