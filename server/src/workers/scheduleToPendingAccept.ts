import type { OrderRecord } from '../domain/order';
import { promoteScheduledOrder } from '../domain/schedule';
import { clock, type WorkerDeps } from './types';

/**
 * 预约定时转单：scheduledStartTime - leadHours <= now 时转 PENDING_ACCEPT 并广播一次。
 * @rule B-27 幂等：同一预约多次扫描只广播一次
 */
export function selectDueScheduled(
  orders: readonly OrderRecord[],
  now: number,
  leadHours = 24,
): OrderRecord[] {
  return orders.filter((order) => {
    const plan = promoteScheduledOrder({
      scheduleStatus: order.scheduleStatus,
      status: order.status,
      scheduledStartTime: order.scheduledStartTime,
      now,
      paid: order.isPaid,
      leadHours,
    });
    return plan.changed;
  });
}

export async function tickScheduleToPendingAccept(deps: WorkerDeps): Promise<{ promoted: number }> {
  const now = clock(deps);
  const leadHours = deps.leadHours ?? 24;
  const due = await deps.orders.listDueScheduled(now, leadHours * 3600 * 1000);
  const targets = selectDueScheduled(due, now, leadHours);
  let promoted = 0;
  for (const order of targets) {
    try {
      // 二次幂等保护：仅 SCHEDULED 状态允许转单
      // Rule B-09: 预约定时转单也经仓储 transition 校验状态机
      const updated = await deps.orders.transition(
        order.id,
        'PENDING_ACCEPT',
        { scheduleStatus: 'PENDING_ACCEPT' },
        { role: 'SYSTEM', userId: 'scheduler' },
      );
      await deps.notifications.send(order.id, 'PENDING_ACCEPT', {
        orderId: order.id,
        scheduledStartTime: updated.scheduledStartTime,
      });
      promoted += 1;
    } catch (error) {
      deps.logger.warn('预约转单失败（可能已被并发处理）', {
        orderId: order.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { promoted };
}
