import type { Pool } from 'pg';
import type { CompletionType, OrderStatus } from '../../../contracts';
import type { OrderMutation, OrderRecord, PendingAcceptOrder, TransitionActor } from '../../../domain/order';
import { assertTransition } from '../../../domain/stateMachine';
import { notFound } from '../../../domain/errors';
import {
  ORDER_COLUMNS,
  ORDER_INSERT_COLUMNS,
  SQL_COUNT_LOW_CONFIDENCE_ORDERS,
  SQL_COUNT_PENDING_ACCEPT_BEFORE,
  SQL_ABNORMAL_ACCEPTED_ORDERS,
  SQL_DUE_SCHEDULED_ORDERS,
  SQL_FIND_ORDER,
  SQL_FIND_ORDER_BY_DEVICE_EVENT,
  SQL_INSERT_ORDER,
  SQL_INSERT_ORDER_EVENT,
  SQL_LIST_ALL_ORDERS,
  SQL_LIST_LOW_CONFIDENCE_ORDERS,
  SQL_LIST_ORDERS_BY_ELDER,
  SQL_LIST_ORDERS_BY_ELDER_IDS,
  SQL_LIST_ORDERS_BY_PROVIDER,
  SQL_LIST_ORDERS_BY_PROVIDER_CITY,
  SQL_LIST_PENDING_ACCEPT_BEFORE,
  SQL_PENDING_ACCEPT_ORDERS,
  SQL_PENDING_ACCEPT_ORDERS_CITY,
  SQL_PENDING_CONFIRM_ERRAND_ORDERS,
  SQL_SET_ELDER_VOICE_AUTHORIZATION,
} from '../sql/orders';

type Row = Record<string, unknown>;

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return num(value);
}

function bool(value: unknown): boolean {
  return value === true || value === 't' || value === 'true' || value === 1;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function stringArray(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string' && value.length > 0) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      return null;
    }
  }
  return null;
}

function mapOrder(row: Row): OrderRecord {
  return {
    id: String(row.id),
    deviceEventId: nullableString(row.deviceEventId),
    elderId: String(row.elderId),
    childId: nullableString(row.childId),
    providerId: nullableString(row.providerId),
    status: row.status as OrderStatus,
    category: row.category as OrderRecord['category'],
    categoryConfidence: num(row.categoryConfidence),
    serviceTask: nullableString(row.serviceTask),
    priceRef: num(row.priceRef),
    priceFinal: num(row.priceFinal),
    priceReason: nullableString(row.priceReason),
    paidBy: row.paidBy as OrderRecord['paidBy'],
    elderAuthorizedVoice: bool(row.elderAuthorizedVoice),
    notifiedElder: bool(row.notifiedElder),
    notifiedAt: nullableNum(row.notifiedAt),
    notifiedBy: nullableString(row.notifiedBy),
    completionType: (row.completionType as CompletionType | null) ?? null,
    completionEvidence: stringArray(row.completionEvidence),
    completionNote: nullableString(row.completionNote),
    scheduleType: row.scheduleType as OrderRecord['scheduleType'],
    scheduledStartTime: nullableNum(row.scheduledStartTime),
    scheduledEndTime: nullableNum(row.scheduledEndTime),
    scheduleStatus: row.scheduleStatus as OrderRecord['scheduleStatus'],
    reminderSent: bool(row.reminderSent),
    reminderSent24h: bool(row.reminderSent24h),
    reminderSent2h: bool(row.reminderSent2h),
    appointmentFee: num(row.appointmentFee),
    estimatedMinutes: num(row.estimatedMinutes, 30),
    actualMinutes: nullableNum(row.actualMinutes),
    difficulty: num(row.difficulty, 1),
    distanceKm: num(row.distanceKm),
    addressFull: nullableString(row.addressFull),
    addressRegion: nullableString(row.addressRegion),
    audioRef: nullableString(row.audioRef),
    asrText: nullableString(row.asrText),
    childNote: nullableString(row.childNote),
    displayName: nullableString(row.displayName),
    isPaid: bool(row.isPaid),
    version: num(row.version, 1),
    createdAt: num(row.createdAt),
    updatedAt: num(row.updatedAt),
    acceptedAt: nullableNum(row.acceptedAt),
    departedAt: nullableNum(row.departedAt),
    arrivedAt: nullableNum(row.arrivedAt),
    startedAt: nullableNum(row.startedAt),
    finishedAt: nullableNum(row.finishedAt),
    completedAt: nullableNum(row.completedAt),
    cancelledAt: nullableNum(row.cancelledAt),
    settlementFrozen: bool(row.settlementFrozen),
    disputeDeadlineAt: nullableNum(row.disputeDeadlineAt),
    riskLevel: (row.riskLevel as OrderRecord['riskLevel']) ?? 'NORMAL',
    elderDeviceId: (row.elderDeviceId as string | null) ?? null,
  };
}

/** 可变更字段白名单，避免动态 SQL 注入列名。 */
const MUTATION_COLUMNS: Record<keyof OrderMutation, string> = {
  status: 'status',
  category: 'category',
  categoryConfidence: 'category_confidence',
  scheduleStatus: 'schedule_status',
  providerId: 'provider_id',
  isPaid: 'is_paid',
  acceptedAt: 'accepted_at',
  departedAt: 'departed_at',
  arrivedAt: 'arrived_at',
  startedAt: 'started_at',
  finishedAt: 'finished_at',
  completedAt: 'completed_at',
  cancelledAt: 'cancelled_at',
  completionType: 'completion_type',
  completionEvidence: 'completion_evidence',
  completionNote: 'completion_note',
  priceReason: 'price_reason',
  settlementFrozen: 'settlement_frozen',
  disputeDeadlineAt: 'dispute_deadline_at',
  reminderSent: 'reminder_sent',
  reminderSent24h: 'reminder_sent_24h',
  reminderSent2h: 'reminder_sent_2h',
  actualMinutes: 'actual_minutes',
  riskLevel: 'risk_level',
};

function buildMutation(mutation: OrderMutation): { sets: string[]; values: unknown[] } {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const key of Object.keys(mutation) as (keyof OrderMutation)[]) {
    const value = mutation[key];
    if (value === undefined) {
      continue;
    }
    const column = MUTATION_COLUMNS[key];
    values.push(key === 'completionEvidence' ? JSON.stringify(value) : value);
    sets.push(`${column} = $${values.length}`);
  }
  // 每次变更推进乐观锁版本并刷新 updated_at
  values.push(Date.now());
  sets.push(`updated_at = $${values.length}`);
  sets.push('version = version + 1');
  return { sets, values };
}

export class PgOrderRepository {
  constructor(private readonly pool: Pool) {}

  private toInsertValues(order: OrderRecord): unknown[] {
    return [
      order.id,
      order.deviceEventId,
      order.elderId,
      order.childId,
      order.providerId,
      order.status,
      order.category,
      order.categoryConfidence,
      order.serviceTask,
      order.priceRef,
      order.priceFinal,
      order.priceReason,
      order.paidBy,
      order.elderAuthorizedVoice,
      order.notifiedElder,
      order.notifiedAt,
      order.notifiedBy,
      order.completionType,
      order.completionEvidence ? JSON.stringify(order.completionEvidence) : null,
      order.completionNote,
      order.scheduleType,
      order.scheduledStartTime,
      order.scheduledEndTime,
      order.scheduleStatus,
      order.reminderSent,
      order.reminderSent24h,
      order.reminderSent2h,
      order.appointmentFee,
      order.estimatedMinutes,
      order.actualMinutes,
      order.difficulty,
      order.distanceKm,
      order.addressFull,
      order.addressRegion,
      order.audioRef,
      order.asrText,
      order.childNote,
      order.displayName,
      order.isPaid,
      order.version,
      order.createdAt,
      order.updatedAt,
      order.acceptedAt,
      order.departedAt,
      order.arrivedAt,
      order.startedAt,
      order.finishedAt,
      order.completedAt,
      order.cancelledAt,
      order.settlementFrozen,
      order.disputeDeadlineAt,
      order.riskLevel ?? 'NORMAL',
      order.elderDeviceId ?? null,
    ];
  }

  async insert(order: OrderRecord): Promise<OrderRecord> {
    const values = this.toInsertValues(order);
    if (values.length !== ORDER_INSERT_COLUMNS.length) {
      throw new Error('订单 INSERT 列数与值数量不一致');
    }
    const result = await this.pool.query<Row>(SQL_INSERT_ORDER, values);
    return mapOrder(result.rows[0] as Row);
  }

  async findById(id: string): Promise<OrderRecord | null> {
    const result = await this.pool.query<Row>(SQL_FIND_ORDER, [id]);
    const row = result.rows[0];
    return row ? mapOrder(row) : null;
  }

  async findByDeviceEventId(deviceEventId: string): Promise<OrderRecord | null> {
    const result = await this.pool.query<Row>(SQL_FIND_ORDER_BY_DEVICE_EVENT, [deviceEventId]);
    const row = result.rows[0];
    return row ? mapOrder(row) : null;
  }

  /** 记录设备事件与订单关联（order_events.reason=eventId）。 */
  async appendEvent(
    orderId: string,
    status: OrderStatus,
    actor: string,
    reason?: string,
  ): Promise<void> {
    await this.pool.query(SQL_INSERT_ORDER_EVENT, [
      orderId,
      status,
      actor,
      reason ?? null,
      Date.now(),
    ]);
  }

  async listByElderIds(elderIds: string[]): Promise<OrderRecord[]> {
    if (elderIds.length === 0) {
      return [];
    }
    const result = await this.pool.query<Row>(SQL_LIST_ORDERS_BY_ELDER_IDS, [elderIds]);
    return result.rows.map(mapOrder);
  }

  async listByElder(elderId: string): Promise<OrderRecord[]> {
    const result = await this.pool.query<Row>(SQL_LIST_ORDERS_BY_ELDER, [elderId]);
    return result.rows.map(mapOrder);
  }

  async listByProvider(providerId: string, city?: string): Promise<OrderRecord[]> {
    const keyword = city?.trim();
    const sql = keyword ? SQL_LIST_ORDERS_BY_PROVIDER_CITY : SQL_LIST_ORDERS_BY_PROVIDER;
    const params = keyword ? [providerId, keyword] : [providerId];
    const result = await this.pool.query<Row>(sql, params);
    return result.rows.map(mapOrder);
  }

  async listAll(limit = 200): Promise<OrderRecord[]> {
    const result = await this.pool.query<Row>(SQL_LIST_ALL_ORDERS, [limit]);
    return result.rows.map(mapOrder);
  }

  async update(id: string, mutation: OrderMutation): Promise<OrderRecord> {
    const { sets, values } = buildMutation(mutation);
    values.push(id);
    const result = await this.pool.query<Row>(
      `UPDATE orders SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING ${ORDER_COLUMNS}`,
      values,
    );
    const row = result.rows[0];
    if (!row) {
      throw notFound('ORDER_NOT_FOUND', '订单不存在');
    }
    return mapOrder(row);
  }

  /**
   * 原子状态迁移：行锁 + 状态机断言 + order_events 落库。
   * @rule B-09 所有状态写入统一走这里，禁止 API 直接 UPDATE status
   */
  async transition(
    id: string,
    to: OrderStatus,
    mutation: OrderMutation,
    actor: TransitionActor,
    reason?: string,
  ): Promise<OrderRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const currentResult = await client.query<Row>(
        `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const currentRow = currentResult.rows[0];
      if (!currentRow) {
        throw notFound('ORDER_NOT_FOUND', '订单不存在');
      }
      const current = mapOrder(currentRow);
      // Rule B-09: 非法跳转抛 StateTransitionError，事务回滚
      assertTransition(current.status, to);
      const { sets, values } = buildMutation({ ...mutation, status: to });
      values.push(id);
      const updatedResult = await client.query<Row>(
        `UPDATE orders SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING ${ORDER_COLUMNS}`,
        values,
      );
      await client.query(SQL_INSERT_ORDER_EVENT, [
        id,
        to,
        `${actor.role}:${actor.userId}`,
        reason ?? null,
        Date.now(),
      ]);
      await client.query('COMMIT');
      return mapOrder(updatedResult.rows[0] as Row);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async setElderVoiceAuthorization(elderId: string, authorized: boolean): Promise<number> {
    const result = await this.pool.query(SQL_SET_ELDER_VOICE_AUTHORIZATION, [
      elderId,
      authorized,
      Date.now(),
    ]);
    return result.rowCount ?? 0;
  }

  async listDueScheduled(now: number, leadMs: number): Promise<OrderRecord[]> {
    const result = await this.pool.query<Row>(SQL_DUE_SCHEDULED_ORDERS, [leadMs, now]);
    return result.rows.map(mapOrder);
  }

  async listPendingAccept(limit = 200, city?: string): Promise<OrderRecord[]> {
    const keyword = city?.trim();
    const sql = keyword ? SQL_PENDING_ACCEPT_ORDERS_CITY : SQL_PENDING_ACCEPT_ORDERS;
    const params = keyword ? [keyword, limit] : [limit];
    const result = await this.pool.query<Row>(sql, params);
    return result.rows.map(mapOrder);
  }

  async listPendingConfirmErrand(limit = 200): Promise<OrderRecord[]> {
    const result = await this.pool.query<Row>(SQL_PENDING_CONFIRM_ERRAND_ORDERS, [limit]);
    return result.rows.map(mapOrder);
  }

  /** 超时待接单（B-11）：enteredAt 来自事件流，缺失回退 updated_at。 */
  async listPendingAcceptBefore(
    cutoff: number,
    limit: number,
    offset: number,
  ): Promise<PendingAcceptOrder[]> {
    const result = await this.pool.query<Row>(SQL_LIST_PENDING_ACCEPT_BEFORE, [
      cutoff,
      limit,
      offset,
    ]);
    return result.rows.map((row) => ({ order: mapOrder(row), enteredAt: num(row.enteredAt) }));
  }

  async countPendingAcceptBefore(cutoff: number): Promise<number> {
    const result = await this.pool.query<Row>(SQL_COUNT_PENDING_ACCEPT_BEFORE, [cutoff]);
    return num(result.rows[0]?.total);
  }

  /** 异常履约预警：ACCEPTED 且接单时间早于阈值。 */
  async listAbnormalAcceptedBefore(cutoff: number, limit: number): Promise<OrderRecord[]> {
    const result = await this.pool.query<Row>(SQL_ABNORMAL_ACCEPTED_ORDERS, [cutoff, limit]);
    return result.rows.map(mapOrder);
  }

  async listByCategoryConfidenceBelow(
    threshold: number,
    limit: number,
    offset: number,
  ): Promise<OrderRecord[]> {
    const result = await this.pool.query<Row>(SQL_LIST_LOW_CONFIDENCE_ORDERS, [
      threshold,
      limit,
      offset,
    ]);
    return result.rows.map(mapOrder);
  }

  async countByCategoryConfidenceBelow(threshold: number): Promise<number> {
    const result = await this.pool.query<Row>(SQL_COUNT_LOW_CONFIDENCE_ORDERS, [threshold]);
    return num(result.rows[0]?.total);
  }
}
