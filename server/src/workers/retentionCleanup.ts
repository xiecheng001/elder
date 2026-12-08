import { getPool } from '../infra/db';
import { clock, type WorkerDeps } from './types';

/**
 * 数据留存清理：订单 2 年、语音 90 天、审计 2 年；争议语音保留至处理完毕。
 * @rule G-23 留存策略
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionCutoffs {
  orderCutoff: number;
  voiceCutoff: number;
  auditCutoff: number;
}

export function computeRetentionCutoffs(
  now: number,
  options: { orderRetentionDays?: number; voiceRetentionDays?: number; auditRetentionDays?: number } = {},
): RetentionCutoffs {
  return {
    orderCutoff: now - (options.orderRetentionDays ?? 730) * DAY_MS,
    voiceCutoff: now - (options.voiceRetentionDays ?? 90) * DAY_MS,
    auditCutoff: now - (options.auditRetentionDays ?? 730) * DAY_MS,
  };
}

export async function tickRetentionCleanup(
  deps: WorkerDeps,
): Promise<{ voicesPurged: number; auditsDeleted: number; ordersDeleted: number }> {
  const now = clock(deps);
  const cutoffs = computeRetentionCutoffs(now, {
    orderRetentionDays: deps.orderRetentionDays,
    voiceRetentionDays: deps.voiceRetentionDays,
    auditRetentionDays: deps.auditRetentionDays,
  });
  const pool = getPool();
  // 语音 90 天清理；争议单保留语音直到处理完毕
  const voiceResult = await pool.query(
    `UPDATE orders SET audio_ref = NULL, asr_text = NULL, updated_at = $2
     WHERE created_at < $1 AND status <> 'DISPUTED'`,
    [cutoffs.voiceCutoff, now],
  );
  // 审计 2 年后清理
  const auditResult = await pool.query('DELETE FROM audit_logs WHERE created_at < $1', [
    cutoffs.auditCutoff,
  ]);
  // 终态订单 2 年后清理关联数据
  const expiredOrders = await pool.query(
    `SELECT id FROM orders WHERE created_at < $1 AND status IN ('COMPLETED', 'CANCELLED')`,
    [cutoffs.orderCutoff],
  );
  const ids: string[] = expiredOrders.rows.map((row: { id: string }) => row.id);
  let ordersDeleted = 0;
  if (ids.length > 0) {
    await pool.query('DELETE FROM order_events WHERE order_id = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM completion_evidence WHERE order_id = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM virtual_numbers WHERE order_id = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM notification_logs WHERE order_id = ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM dispatch_pool WHERE order_id = ANY($1::text[])', [ids]);
    const deleted = await pool.query('DELETE FROM orders WHERE id = ANY($1::text[])', [ids]);
    ordersDeleted = deleted.rowCount ?? 0;
  }
  return {
    voicesPurged: voiceResult.rowCount ?? 0,
    auditsDeleted: auditResult.rowCount ?? 0,
    ordersDeleted,
  };
}
