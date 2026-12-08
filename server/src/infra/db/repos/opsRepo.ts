import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  SQL_INSERT_ASR_CALLBACK,
  SQL_INSERT_AUDIT,
  SQL_INSERT_DISPATCH_POOL,
  SQL_INSERT_EVIDENCE,
  SQL_INSERT_NOTIFICATION,
  SQL_INSERT_PAYMENT,
  SQL_INSERT_REVIEW,
  SQL_FIND_PAYMENT_BY_ORDER,
  SQL_FIND_PAYMENT_BY_OUT_TRADE_NO,
  SQL_FIND_DISPATCH_POOL,
  SQL_FIND_VIRTUAL_NUMBER,
  SQL_LIST_EVIDENCE,
  SQL_RELEASE_VIRTUAL_NUMBER,
  SQL_UPDATE_PAYMENT_STATUS,
  SQL_UPSERT_VIRTUAL_NUMBER,
  SQL_PROVIDER_BY_ID,
} from '../sql/ops';

/**
 * 运营/通知/支付/虚拟号/证据仓储。
 * @rule B-13 通知落 notification_logs 后推送
 * @rule B-14 支付记录按 outTradeNo 幂等更新
 */

export interface PaymentRecord {
  id: string;
  outTradeNo: string;
  orderId: string;
  amount: number;
  status: string;
  resultRaw: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface VirtualNumberRecord {
  orderId: string;
  elderId: string;
  virtualNo: string;
  providerNo: string | null;
  status: string;
  boundAt: number;
  releasedAt: number | null;
}

function mapPayment(row: Record<string, unknown>): PaymentRecord {
  return {
    id: String(row.id),
    outTradeNo: String(row.outTradeNo),
    orderId: String(row.orderId),
    amount: Number(row.amount ?? 0),
    status: String(row.status),
    resultRaw: row.resultRaw,
    createdAt: Number(row.createdAt ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

function mapVirtual(row: Record<string, unknown>): VirtualNumberRecord {
  return {
    orderId: String(row.orderId),
    elderId: String(row.elderId),
    virtualNo: String(row.virtualNo),
    providerNo: row.providerNo === null || row.providerNo === undefined ? null : String(row.providerNo),
    status: String(row.status),
    boundAt: Number(row.boundAt ?? 0),
    releasedAt: row.releasedAt === null || row.releasedAt === undefined ? null : Number(row.releasedAt),
  };
}

/** 支付/虚拟号持久化（供 Mock 适配器注入，真实支付替换此层即可）。 */
export class PgPaymentSupport {
  constructor(private readonly pool: Pool) {}

  async insertPayment(input: {
    outTradeNo: string;
    orderId: string;
    amount: number;
    status: string;
    resultRaw?: unknown;
  }): Promise<void> {
    await this.pool.query(SQL_INSERT_PAYMENT, [
      randomUUID(),
      input.outTradeNo,
      input.orderId,
      input.amount,
      input.status,
      input.resultRaw ?? null,
      Date.now(),
    ]);
  }

  async findPayment(outTradeNo: string): Promise<PaymentRecord | null> {
    const result = await this.pool.query(SQL_FIND_PAYMENT_BY_OUT_TRADE_NO, [outTradeNo]);
    const row = result.rows[0];
    return row ? mapPayment(row) : null;
  }

  async findLatestPaymentByOrder(orderId: string): Promise<PaymentRecord | null> {
    const result = await this.pool.query(SQL_FIND_PAYMENT_BY_ORDER, [orderId]);
    const row = result.rows[0];
    return row ? mapPayment(row) : null;
  }

  async updatePaymentStatus(outTradeNo: string, status: string, resultRaw: unknown): Promise<void> {
    await this.pool.query(SQL_UPDATE_PAYMENT_STATUS, [outTradeNo, status, resultRaw, Date.now()]);
  }

  async bindVirtualNumber(elderId: string, orderId: string, virtualNo: string, providerNo: string | null): Promise<VirtualNumberRecord> {
    const result = await this.pool.query(SQL_UPSERT_VIRTUAL_NUMBER, [
      randomUUID(),
      orderId,
      elderId,
      virtualNo,
      providerNo,
      Date.now(),
    ]);
    return mapVirtual(result.rows[0] as Record<string, unknown>);
  }

  async findVirtualNumber(orderId: string): Promise<VirtualNumberRecord | null> {
    const result = await this.pool.query(SQL_FIND_VIRTUAL_NUMBER, [orderId]);
    const row = result.rows[0];
    return row ? mapVirtual(row) : null;
  }

  async releaseVirtualNumber(orderId: string): Promise<boolean> {
    const result = await this.pool.query(SQL_RELEASE_VIRTUAL_NUMBER, [orderId, Date.now()]);
    return (result.rowCount ?? 0) > 0;
  }
}

export class PgOpsRepository {
  constructor(private readonly pool: Pool) {}

  async insertAudit(input: {
    actorId: string;
    actorRole: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    details?: unknown;
  }): Promise<void> {
    await this.pool.query(SQL_INSERT_AUDIT, [
      input.actorId,
      input.actorRole,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      input.details ?? null,
      Date.now(),
    ]);
  }

  /** 通知日志去重键写入；返回 true 表示首次写入（应推送）。 */
  async insertNotification(input: {
    orderId: string;
    status: string;
    channel: string;
    dedupeKey: string;
    payload?: unknown;
  }): Promise<boolean> {
    const result = await this.pool.query(SQL_INSERT_NOTIFICATION, [
      randomUUID(),
      input.orderId,
      input.status,
      input.channel,
      input.dedupeKey,
      input.payload ?? null,
      Date.now(),
      Date.now(),
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  async insertReview(input: {
    source: string;
    refId: string;
    category?: string | null;
    confidence?: number | null;
    status?: string;
    payload?: unknown;
  }): Promise<boolean> {
    const result = await this.pool.query(SQL_INSERT_REVIEW, [
      randomUUID(),
      input.source,
      input.refId,
      input.category ?? null,
      input.confidence ?? null,
      input.status ?? 'PENDING',
      input.payload ?? null,
      Date.now(),
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  async insertEvidence(input: {
    orderId: string;
    kind: string;
    objectKey: string;
    sizeBytes: number;
    contentType: string | null;
    uploadedBy: string;
  }): Promise<boolean> {
    const result = await this.pool.query(SQL_INSERT_EVIDENCE, [
      randomUUID(),
      input.orderId,
      input.kind,
      input.objectKey,
      input.sizeBytes,
      input.contentType,
      input.uploadedBy,
      Date.now(),
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  async listEvidence(orderId: string): Promise<Record<string, unknown>[]> {
    const result = await this.pool.query(SQL_LIST_EVIDENCE, [orderId]);
    return result.rows;
  }

  async insertAsrCallback(asrId: string, eventId: string, payload: unknown): Promise<boolean> {
    const result = await this.pool.query(SQL_INSERT_ASR_CALLBACK, [asrId, eventId, payload, Date.now()]);
    return (result.rowCount ?? 0) > 0;
  }

  /** 3 分钟无响应转人工池，唯一约束保证幂等。 */
  async insertDispatchPool(orderId: string, reason: string): Promise<boolean> {
    const result = await this.pool.query(SQL_INSERT_DISPATCH_POOL, [
      randomUUID(),
      orderId,
      reason,
      Date.now(),
    ]);
    return (result.rowCount ?? 0) > 0;
  }

  async findDispatchPool(orderId: string): Promise<{ orderId: string; createdAt: number } | null> {
    const result = await this.pool.query(SQL_FIND_DISPATCH_POOL, [orderId]);
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }
    return { orderId: String(row.orderId), createdAt: Number(row.createdAt ?? 0) };
  }

  async findProvider(providerId: string): Promise<Record<string, unknown> | null> {
    const result = await this.pool.query(SQL_PROVIDER_BY_ID, [providerId]);
    return (result.rows[0] as Record<string, unknown> | undefined) ?? null;
  }
}
