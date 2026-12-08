import type { Logger } from '../infra/logger';
import type {
  KvPort,
  NotificationPort,
  OpsStore,
  OrderStore,
  PaymentStore,
  VirtualNumberPort,
} from '../domain/ports';

/** workers 依赖（可注入，便于单测 pure 函数与 tick）。
 * @rule B-13 后台任务只通过端口调用通知/存储，不直接依赖实现
 */
export interface WorkerDeps {
  orders: OrderStore;
  ops: OpsStore;
  notifications: NotificationPort;
  payments: PaymentStore;
  virtualNumbers: VirtualNumberPort;
  kv: KvPort;
  logger: Logger;
  now?: () => number;
  leadHours?: number;
  manualMinutes?: number;
  childNotifyMinutes?: number;
  orderRetentionDays?: number;
  voiceRetentionDays?: number;
  auditRetentionDays?: number;
}

export function clock(deps: WorkerDeps): number {
  return deps.now ? deps.now() : Date.now();
}
