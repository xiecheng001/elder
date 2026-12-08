import type { OrderRecord } from '../domain/order';
import { shouldAutoConfirm } from '../domain/completion';
import { clock, type WorkerDeps } from './types';

/**
 * 跑腿类 24h 未确认自动确认；陪诊类必须人工确认。
 * @rule G-28 仅跑腿类自动确认
 */
export function selectAutoConfirmable(orders: readonly OrderRecord[], now: number): OrderRecord[] {
  return orders.filter((order) =>
    shouldAutoConfirm({
      completionType: order.completionType,
      status: order.status,
      finishedAt: order.finishedAt,
      now,
    }),
  );
}

export async function tickAutoConfirmErrand(deps: WorkerDeps): Promise<{ confirmed: number }> {
  const now = clock(deps);
  const candidates = await deps.orders.listPendingConfirmErrand(200);
  const targets = selectAutoConfirmable(candidates, now);
  let confirmed = 0;
  for (const order of targets) {
    try {
      // Rule B-09: 自动确认同样走仓储 transition，禁止直接 UPDATE status
      await deps.orders.transition(
        order.id,
        'COMPLETED',
        { completedAt: now, settlementFrozen: false },
        { role: 'SYSTEM', userId: 'auto-confirm' },
      );
      await deps.virtualNumbers.release(order.id);
      await deps.payments.releaseVirtualNumber(order.id);
      await deps.notifications.send(order.id, 'COMPLETED', {
        orderId: order.id,
        autoConfirmed: true,
      });
      confirmed += 1;
    } catch (error) {
      deps.logger.warn('跑腿自动确认失败', {
        orderId: order.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { confirmed };
}
