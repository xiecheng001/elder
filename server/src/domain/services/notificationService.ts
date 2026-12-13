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
      // Mock 推送：真实环境按「微信订阅消息 → 短信兜底」顺序触达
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

/** 微信订阅消息入参（模板字段由微信后台配置）。 */
export interface WechatSubscribeMessage {
  openid: string;
  templateId: string;
  page?: string;
  data: Record<string, { value: string }>;
}

/**
 * 发送微信订阅消息。
 * TODO: 接入微信 access_token 缓存与 `subscribeMessage.send`，当前返回 false 走短信兜底。
 */
export async function sendWechatSubscribeMessage(
  message: WechatSubscribeMessage,
  logger?: Logger,
): Promise<boolean> {
  logger?.info('TODO 微信订阅消息待接入', {
    openid: message.openid,
    templateId: message.templateId,
  });
  return false;
}

/**
 * 短信兜底发送。
 * TODO: 接入短信服务商（如阿里云/腾讯云短信），当前仅占位。
 */
export async function sendSmsFallback(
  mobile: string,
  content: string,
  logger?: Logger,
): Promise<boolean> {
  logger?.info('TODO 短信兜底待接入', { mobile, content });
  return false;
}
