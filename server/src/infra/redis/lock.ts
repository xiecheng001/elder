import { randomUUID } from 'node:crypto';
import type { KvStore } from './index';

/**
 * 抢单分布式锁。
 * @rule B-10 lock key=order:{id}:accept，TTL=5s，SETNX 防重复接单
 */

export interface AcquiredLock {
  acquired: boolean;
  token: string;
  release: () => Promise<void>;
}

/**
 * 获取锁；释放时校验 token 防止误删他人锁。
 * 生产可替换为 Lua compare-and-delete，这里用 get+del 并记录告警。
 */
export async function acquireLock(
  store: KvStore,
  key: string,
  ttlSeconds = 5,
): Promise<AcquiredLock> {
  const token = randomUUID();
  // Rule B-10: key 形如 order:<orderId>:accept，NX 保证同一订单并发只有一个接单人
  const acquired = await store.set(key, token, { nx: true, ttlSeconds });
  const release = async (): Promise<void> => {
    const current = await store.get(key);
    // 只有仍持有同一 token 时才释放，避免锁过期后被其他请求持有而误删
    if (current === token) {
      await store.del(key);
    }
  };
  return { acquired, token, release };
}

export function acceptLockKey(orderId: string): string {
  return `order:${orderId}:accept`;
}
