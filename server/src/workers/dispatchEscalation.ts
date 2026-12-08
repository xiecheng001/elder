import type { OrderStatus } from '../contracts';
import { clock, type WorkerDeps } from './types';

/**
 * 派单升级：3 分钟无响应转人工池，30 分钟无响应通知子女。
 * @rule B-11 3 分钟转人工 / 30 分钟通知子女
 */
export type EscalationAction = 'MANUAL_POOL' | 'NOTIFY_CHILD' | 'NONE';

export interface DispatchEscalationInput {
  status: OrderStatus;
  /** 广播时间（订单进入 PENDING_ACCEPT 的时间） */
  broadcastAt: number;
  poolCreatedAt: number | null;
  childNotified: boolean;
  now: number;
  manualMs: number;
  childNotifyMs: number;
}

export function evaluateDispatchEscalation(input: DispatchEscalationInput): EscalationAction {
  if (input.status !== 'PENDING_ACCEPT') {
    return 'NONE';
  }
  const age = input.now - input.broadcastAt;
  if (age >= input.manualMs && input.poolCreatedAt === null) {
    // Rule B-11: 3 分钟无人响应，先转人工调度池一次（dispatch_pool 唯一约束防重）
    return 'MANUAL_POOL';
  }
  if (age >= input.childNotifyMs && !input.childNotified) {
    // Rule B-11: 30 分钟仍无人响应，通知子女取消或改约
    return 'NOTIFY_CHILD';
  }
  return 'NONE';
}

export async function tickDispatchEscalation(
  deps: WorkerDeps,
): Promise<{ manualPool: number; notified: number }> {
  const now = clock(deps);
  const manualMs = (deps.manualMinutes ?? 3) * 60 * 1000;
  const childNotifyMs = (deps.childNotifyMinutes ?? 30) * 60 * 1000;
  const orders = await deps.orders.listPendingAccept(200);
  let manualPool = 0;
  let notified = 0;
  for (const order of orders) {
    try {
      const pool = await deps.ops.findDispatchPool(order.id);
      const childNotified = (await deps.kv.get(`notify:${order.id}:DISPATCH_CHILD_NOTIFY`)) !== null;
      const action = evaluateDispatchEscalation({
        status: order.status,
        // 进入 PENDING_ACCEPT 时 updated_at 即广播时间
        broadcastAt: order.updatedAt,
        poolCreatedAt: pool ? pool.createdAt : null,
        childNotified,
        now,
        manualMs,
        childNotifyMs,
      });
      if (action === 'MANUAL_POOL') {
        const inserted = await deps.ops.insertDispatchPool(order.id, 'NO_RESPONSE_MANUAL_POOL');
        if (inserted) {
          manualPool += 1;
        }
      } else if (action === 'NOTIFY_CHILD') {
        const ok = await deps.notifications.send(order.id, 'DISPATCH_CHILD_NOTIFY', {
          orderId: order.id,
          message: '长时间无人接单，可取消或改约',
        });
        if (ok) {
          notified += 1;
        }
      }
    } catch (error) {
      deps.logger.warn('派单升级处理失败', {
        orderId: order.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { manualPool, notified };
}
