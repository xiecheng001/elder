import type { OrderRecord } from '../domain/order';
import { dueReminder, type ReminderKind } from '../domain/schedule';
import { isTerminal } from '../domain/stateMachine';
import { clock, type WorkerDeps } from './types';

/**
 * 预约提醒：执行前 24h / 2h 各一次，写 notification_logs，失败下一轮重试。
 * @rule G-34 执行前 24h/2h 提醒
 */
export function selectDueReminders(
  orders: readonly OrderRecord[],
  now: number,
): Array<{ order: OrderRecord; kind: ReminderKind }> {
  const result: Array<{ order: OrderRecord; kind: ReminderKind }> = [];
  for (const order of orders) {
    if (order.scheduleType !== 'SCHEDULED' || !order.isPaid || isTerminal(order.status)) {
      continue;
    }
    const kind = dueReminder(order.scheduledStartTime, now, {
      h24: order.reminderSent24h,
      h2: order.reminderSent2h,
    });
    if (kind) {
      result.push({ order, kind });
    }
  }
  return result;
}

export async function tickScheduleReminders(deps: WorkerDeps): Promise<{ sent: number }> {
  const now = clock(deps);
  const orders = await deps.orders.listAll(1000);
  const due = selectDueReminders(orders, now);
  let sent = 0;
  for (const { order, kind } of due) {
    // 通知去重键 notify:<orderId>:REMINDER_H24|REMINDER_H2
    const ok = await deps.notifications.send(
      order.id,
      kind === 'H2' ? 'REMINDER_H2' : 'REMINDER_H24',
      { orderId: order.id, kind, scheduledStartTime: order.scheduledStartTime },
    );
    if (!ok) {
      // 发送失败不更新标记，下一轮重试（worker 可重试）
      continue;
    }
    await deps.orders.update(
      order.id,
      kind === 'H2'
        ? { reminderSent2h: true, reminderSent: true }
        : { reminderSent24h: true, reminderSent: true },
    );
    sent += 1;
  }
  return { sent };
}
