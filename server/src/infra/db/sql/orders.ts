/**
 * 订单 SQL 查询模块（手写 SQL，禁止 ORM）。
 * 所有时间列为 BIGINT UTC 毫秒（G-09）。
 * @rule B-09 状态写入只经仓储 transition，SQL 不暴露任意改状态入口
 * @rule B-05 device_event_id 部分唯一索引保证同一事件只成一单
 */

/** 统一 SELECT 别名，pg 返回 camelCase 字段。 */
export const ORDER_COLUMNS = `
  id,
  device_event_id AS "deviceEventId",
  elder_id AS "elderId",
  child_id AS "childId",
  provider_id AS "providerId",
  status,
  category,
  category_confidence AS "categoryConfidence",
  service_task AS "serviceTask",
  price_ref AS "priceRef",
  price_final AS "priceFinal",
  price_reason AS "priceReason",
  paid_by AS "paidBy",
  elder_authorized_voice AS "elderAuthorizedVoice",
  notified_elder AS "notifiedElder",
  notified_at AS "notifiedAt",
  notified_by AS "notifiedBy",
  completion_type AS "completionType",
  completion_evidence AS "completionEvidence",
  completion_note AS "completionNote",
  schedule_type AS "scheduleType",
  scheduled_start_time AS "scheduledStartTime",
  scheduled_end_time AS "scheduledEndTime",
  schedule_status AS "scheduleStatus",
  reminder_sent AS "reminderSent",
  reminder_sent_24h AS "reminderSent24h",
  reminder_sent_2h AS "reminderSent2h",
  appointment_fee AS "appointmentFee",
  estimated_minutes AS "estimatedMinutes",
  actual_minutes AS "actualMinutes",
  difficulty,
  distance_km AS "distanceKm",
  address_full AS "addressFull",
  address_region AS "addressRegion",
  audio_ref AS "audioRef",
  asr_text AS "asrText",
  child_note AS "childNote",
  display_name AS "displayName",
  is_paid AS "isPaid",
  version,
  created_at AS "createdAt",
  updated_at AS "updatedAt",
  accepted_at AS "acceptedAt",
  departed_at AS "departedAt",
  arrived_at AS "arrivedAt",
  started_at AS "startedAt",
  finished_at AS "finishedAt",
  completed_at AS "completedAt",
  cancelled_at AS "cancelledAt",
  settlement_frozen AS "settlementFrozen",
  dispute_deadline_at AS "disputeDeadlineAt",
  risk_level AS "riskLevel",
  elder_device_id AS "elderDeviceId"
`;

/** INSERT 列顺序必须与 PgOrderRepository.toInsertValues 完全一致。 */
export const ORDER_INSERT_COLUMNS = [
  'id',
  'device_event_id',
  'elder_id',
  'child_id',
  'provider_id',
  'status',
  'category',
  'category_confidence',
  'service_task',
  'price_ref',
  'price_final',
  'price_reason',
  'paid_by',
  'elder_authorized_voice',
  'notified_elder',
  'notified_at',
  'notified_by',
  'completion_type',
  'completion_evidence',
  'completion_note',
  'schedule_type',
  'scheduled_start_time',
  'scheduled_end_time',
  'schedule_status',
  'reminder_sent',
  'reminder_sent_24h',
  'reminder_sent_2h',
  'appointment_fee',
  'estimated_minutes',
  'actual_minutes',
  'difficulty',
  'distance_km',
  'address_full',
  'address_region',
  'audio_ref',
  'asr_text',
  'child_note',
  'display_name',
  'is_paid',
  'version',
  'created_at',
  'updated_at',
  'accepted_at',
  'departed_at',
  'arrived_at',
  'started_at',
  'finished_at',
  'completed_at',
  'cancelled_at',
  'settlement_frozen',
  'dispute_deadline_at',
  'risk_level',
  'elder_device_id',
] as const;

const INSERT_PLACEHOLDERS = ORDER_INSERT_COLUMNS.map((_, index) => `$${index + 1}`).join(', ');

export const SQL_INSERT_ORDER = `
  INSERT INTO orders (${ORDER_INSERT_COLUMNS.join(', ')})
  VALUES (${INSERT_PLACEHOLDERS})
  RETURNING ${ORDER_COLUMNS}
`;

export const SQL_FIND_ORDER = `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`;

/** 事件幂等查询：同一 eventId 只允许一单（部分唯一索引兜底）。 */
export const SQL_FIND_ORDER_BY_DEVICE_EVENT = `
  SELECT ${ORDER_COLUMNS} FROM orders WHERE device_event_id = $1 LIMIT 1
`;

export const SQL_LIST_ORDERS_BY_ELDER_IDS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE elder_id = ANY($1::text[])
  ORDER BY created_at DESC
`;

export const SQL_LIST_ORDERS_BY_ELDER = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE elder_id = $1
  ORDER BY created_at DESC
`;

export const SQL_LIST_ORDERS_BY_PROVIDER = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE provider_id = $1
  ORDER BY created_at DESC
`;

/** 接单人区域派单：只返回地址包含所选城市/区域关键字的已指派订单。 */
export const SQL_LIST_ORDERS_BY_PROVIDER_CITY = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE provider_id = $1
    AND (
      address_region ILIKE '%' || $2 || '%'
      OR address_full ILIKE '%' || $2 || '%'
    )
  ORDER BY created_at DESC
`;

export const SQL_LIST_ALL_ORDERS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  ORDER BY created_at DESC
  LIMIT $1
`;

export const SQL_INSERT_ORDER_EVENT = `
  INSERT INTO order_events (order_id, status, actor, reason, created_at)
  VALUES ($1, $2, $3, $4, $5)
`;

export const SQL_SET_ELDER_VOICE_AUTHORIZATION = `
  UPDATE orders SET elder_authorized_voice = $2, updated_at = $3 WHERE elder_id = $1
`;

/** 定时任务扫描：到期待转单的预约单（仅已支付）。 */
export const SQL_DUE_SCHEDULED_ORDERS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE schedule_type = 'SCHEDULED'
    AND schedule_status = 'SCHEDULED'
    AND is_paid = TRUE
    AND scheduled_start_time IS NOT NULL
    AND scheduled_start_time - ($1::bigint) <= $2::bigint
  ORDER BY scheduled_start_time ASC
`;

/** 30 分钟无响应通知子女：扫描仍在待接单的订单。 */
export const SQL_PENDING_ACCEPT_ORDERS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE status = 'PENDING_ACCEPT'
  ORDER BY created_at ASC
  LIMIT $1
`;

/**
 * 异常履约预警：已接单但超过阈值仍处于 ACCEPTED（即尚未 DEPARTED）。
 */
export const SQL_ABNORMAL_ACCEPTED_ORDERS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE status = 'ACCEPTED'
    AND accepted_at IS NOT NULL
    AND accepted_at <= $1
  ORDER BY accepted_at ASC
  LIMIT $2
`;

/** 接单人区域抢单池：按城市/区域关键字过滤待接单订单。 */
export const SQL_PENDING_ACCEPT_ORDERS_CITY = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE status = 'PENDING_ACCEPT'
    AND (
      address_region ILIKE '%' || $1 || '%'
      OR address_full ILIKE '%' || $1 || '%'
    )
  ORDER BY created_at ASC
  LIMIT $2
`;

/**
 * 进入待接单时间：优先取 order_events 最近一次 PENDING_ACCEPT 事件，
 * 历史数据无事件时回退 orders.updated_at（B-11）。
 */
const PENDING_ACCEPT_ENTERED_AT = `COALESCE(
  (SELECT MAX(e.created_at) FROM order_events e
   WHERE e.order_id = o.id AND e.status = 'PENDING_ACCEPT'),
  o.updated_at
)`;

/** 超时待接单分页查询：进入待接单早于 cutoff 仍无人接单。 */
export const SQL_LIST_PENDING_ACCEPT_BEFORE = `
  SELECT ${ORDER_COLUMNS}, ${PENDING_ACCEPT_ENTERED_AT} AS "enteredAt"
  FROM orders o
  WHERE o.status = 'PENDING_ACCEPT'
    AND ${PENDING_ACCEPT_ENTERED_AT} <= $1::bigint
  ORDER BY "enteredAt" ASC
  LIMIT $2 OFFSET $3
`;

export const SQL_COUNT_PENDING_ACCEPT_BEFORE = `
  SELECT COUNT(*)::int AS "total"
  FROM orders o
  WHERE o.status = 'PENDING_ACCEPT'
    AND ${PENDING_ACCEPT_ENTERED_AT} <= $1::bigint
`;

/** ASR 低置信度：严格小于阈值（G-27）。 */
export const SQL_LIST_LOW_CONFIDENCE_ORDERS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE category_confidence < $1
  ORDER BY category_confidence ASC, created_at DESC
  LIMIT $2 OFFSET $3
`;

export const SQL_COUNT_LOW_CONFIDENCE_ORDERS = `
  SELECT COUNT(*)::int AS "total" FROM orders WHERE category_confidence < $1
`;

export const SQL_PENDING_CONFIRM_ERRAND_ORDERS = `
  SELECT ${ORDER_COLUMNS} FROM orders
  WHERE status = 'PENDING_CONFIRM' AND completion_type = 'ERRAND'
  ORDER BY finished_at ASC
  LIMIT $1
`;
