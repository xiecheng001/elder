import type { Logger } from '../../infra/logger';
import type { KvPort, NotificationPort, OpsStore } from '../ports';

/**
 * 状态通知：先写 DB（notification_logs）再推送，失败不阻塞主流程。
 * @rule B-13 同一订单同一状态只推一次
 * @rule B-14 通知去重键 notify:<orderId>:<status>
 */
export class NotificationService implements NotificationPort {
  constructor(
    private readonly deps: {
      store: KvPort;
      ops: OpsStore;
      logger: Logger;
      channel?: string;
    },
  ) {}

  async send(orderId: string, status: string, payload: Record<string, unknown>): Promise<boolean> {
    // Rule B-13/B-14: Redis 去重键 notify:<orderId>:<status>，TTL 7 天，SETNX
    const dedupeKey = `notify:${orderId}:${status}`;
    const channel = this.deps.channel ?? 'INAPP';
    try {
      const acquired = await this.deps.store.set(dedupeKey, '1', {
        nx: true,
        ttlSeconds: 7 * 24 * 3600,
      });
      if (!acquired) {
        return true;
      }
      const inserted = await this.deps.ops.insertNotification({
        orderId,
        status,
        channel,
        dedupeKey,
        payload,
      });
      if (!inserted) {
        return true;
      }
      // Mock 推送：真实环境在此调用小程序订阅消息/短信通道
      this.deps.logger.info('状态通知已派发', { orderId, status, channel });
      return true;
    } catch (error) {
      // 通知失败不阻塞状态变更主流程；释放去重键以便重试
      this.deps.logger.warn('状态通知失败，不阻塞主流程', {
        orderId,
        status,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.deps.store.del(dedupeKey).catch(() => 0);
      return false;
    }
  }
}
