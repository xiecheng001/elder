import { Pool, type PoolClient } from 'pg';
import bcrypt from 'bcryptjs';

/**
 * 本地联调测试数据。
 * - 只删除/写入 demo_ / *-demo-* 前缀的数据，不碰真实业务数据。
 * - 可重复执行，每次都会把演示数据恢复到固定状态。
 * - 运行：npm run seed（dotenv-cli 会先加载 .env）
 */

const ELDER_ID = 'elder-demo-001';
const CHILD_ID = 'child-demo-001';
const PROVIDER_A = 'provider-demo-001';
const PROVIDER_B = 'provider-demo-002';
const PROVIDER_C = 'provider-demo-003';
const OPS_ID = 'ops-demo-001';
/** 演示账号统一密码（真实鉴权走 users.password_hash + bcrypt）。 */
const DEMO_PASSWORD = 'demo1234';
const DEMO_USERS: Array<{ id: string; phone: string; role: string }> = [
  { id: CHILD_ID, phone: '13800000101', role: 'CHILD' },
  { id: ELDER_ID, phone: '13800000102', role: 'ELDER' },
  { id: PROVIDER_A, phone: '13800000001', role: 'PROVIDER' },
  { id: PROVIDER_B, phone: '13800000002', role: 'PROVIDER' },
  { id: PROVIDER_C, phone: '13800000003', role: 'PROVIDER' },
  { id: OPS_ID, phone: '13800000109', role: 'OPS' },
];
const DEVICE_ID = 'demo-device-001';
const REGION = '四川省成都市武侯区';
const ADDRESS = '四川省成都市武侯区人民南路四段 88 号 3 单元 501';

const now = Date.now();
const min = (n: number) => n * 60 * 1000;
const hours = (n: number) => n * 60 * min(1);
const days = (n: number) => n * 24 * hours(1);

type SeedOrder = Record<string, unknown>;

const ORDER_COLUMNS = [
  'id',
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
] as const;

function baseOrder(overrides: SeedOrder): SeedOrder {
  return {
    elder_id: ELDER_ID,
    child_id: CHILD_ID,
    provider_id: null,
    status: 'PENDING_PAY',
    category: '陪诊',
    category_confidence: 0.9,
    service_task: null,
    price_ref: 60,
    price_final: 60,
    price_reason: null,
    paid_by: 'CHILD',
    elder_authorized_voice: true,
    notified_elder: true,
    notified_at: null,
    notified_by: null,
    completion_type: null,
    completion_evidence: null,
    completion_note: null,
    schedule_type: 'IMMEDIATE',
    scheduled_start_time: null,
    scheduled_end_time: null,
    schedule_status: 'PENDING_ACCEPT',
    appointment_fee: 0,
    estimated_minutes: 60,
    actual_minutes: null,
    difficulty: 1,
    distance_km: 2,
    address_full: ADDRESS,
    address_region: REGION,
    audio_ref: null,
    asr_text: null,
    child_note: null,
    display_name: '张奶奶',
    is_paid: false,
    version: 1,
    created_at: now,
    updated_at: now,
    accepted_at: null,
    departed_at: null,
    arrived_at: null,
    started_at: null,
    finished_at: null,
    completed_at: null,
    cancelled_at: null,
    settlement_frozen: false,
    dispute_deadline_at: null,
    ...overrides,
  };
}

const orders: SeedOrder[] = [
  baseOrder({
    id: 'demo_order_001',
    status: 'PENDING_PAY',
    category: '陪诊',
    category_confidence: 0.95,
    service_task: '陪老人去华西医院心内科复诊',
    price_ref: 80,
    price_final: 80,
    child_note: '明天上午去医院复查，需要人陪同。',
    created_at: now - min(5),
    updated_at: now - min(5),
  }),
  baseOrder({
    id: 'demo_order_002',
    status: 'PENDING_ACCEPT',
    category: '代取药',
    category_confidence: 0.92,
    service_task: '去社区医院代取降压药',
    price_ref: 50,
    price_final: 50,
    is_paid: true,
    child_note: '降压药快吃完了，麻烦去社区医院代取。',
    created_at: now - min(15),
    updated_at: now - min(12),
  }),
  baseOrder({
    id: 'demo_order_003',
    status: 'ACCEPTED',
    category: '陪诊',
    category_confidence: 0.9,
    service_task: '陪同老人到省人民医院做常规复查',
    price_ref: 80,
    price_final: 80,
    provider_id: PROVIDER_A,
    is_paid: true,
    accepted_at: now - min(45),
    created_at: now - min(30),
    updated_at: now - min(20),
  }),
  baseOrder({
    id: 'demo_order_004',
    status: 'IN_SERVICE',
    category: '上门协助',
    category_confidence: 0.88,
    service_task: '上门协助老人整理房间并更换床单',
    price_ref: 60,
    price_final: 60,
    provider_id: PROVIDER_A,
    is_paid: true,
    accepted_at: now - min(50),
    departed_at: now - min(40),
    arrived_at: now - min(30),
    started_at: now - min(25),
    estimated_minutes: 90,
    created_at: now - min(60),
    updated_at: now - min(25),
  }),
  baseOrder({
    id: 'demo_order_005',
    status: 'PENDING_CONFIRM',
    category: '陪诊',
    category_confidence: 0.9,
    service_task: '陪老人去华西医院取检查报告并复诊',
    price_ref: 120,
    price_final: 120,
    provider_id: PROVIDER_A,
    is_paid: true,
    completion_type: 'MEDICAL',
    completion_evidence: ['demo/order-005/report.jpg', 'demo/order-005/receipt.jpg'],
    completion_note: '已完成陪诊，检查报告和缴费收据已上传，老人状态平稳。',
    accepted_at: now - hours(3),
    departed_at: now - min(150),
    arrived_at: now - min(130),
    started_at: now - hours(2),
    finished_at: now - min(20),
    actual_minutes: 100,
    estimated_minutes: 120,
    child_note: '需要带上之前的检查报告。',
    created_at: now - hours(4),
    updated_at: now - min(20),
  }),
  baseOrder({
    id: 'demo_order_006',
    status: 'COMPLETED',
    category: '代取药',
    category_confidence: 0.93,
    service_task: '去省人民医院代取降压药并送到家',
    price_ref: 50,
    price_final: 50,
    provider_id: PROVIDER_B,
    is_paid: true,
    completion_type: 'ERRAND',
    completion_evidence: ['demo/order-006/medicine.jpg'],
    completion_note: '药品已取回并送到家门口，药盒照片已上传。',
    accepted_at: now - days(1) - hours(3),
    departed_at: now - days(1) - hours(2),
    arrived_at: now - days(1) - hours(1),
    started_at: now - days(1) - hours(1),
    finished_at: now - days(1) - min(20),
    completed_at: now - days(1),
    actual_minutes: 35,
    created_at: now - days(1) - hours(4),
    updated_at: now - days(1),
  }),
  baseOrder({
    id: 'demo_order_007',
    status: 'DISPUTED',
    category: '代缴费',
    category_confidence: 0.86,
    service_task: '代老人到物业缴纳水电费',
    price_ref: 40,
    price_final: 40,
    provider_id: PROVIDER_A,
    is_paid: true,
    completion_type: 'ERRAND',
    completion_evidence: ['demo/order-007/receipt.jpg'],
    completion_note: '缴费凭证已上传，实际金额与预估不一致，等待平台核实。',
    accepted_at: now - hours(4),
    departed_at: now - min(210),
    arrived_at: now - hours(3),
    started_at: now - hours(3),
    finished_at: now - hours(2),
    actual_minutes: 60,
    settlement_frozen: true,
    dispute_deadline_at: now + hours(46),
    child_note: '费用金额有疑问，申请平台核实。',
    created_at: now - hours(5),
    updated_at: now - hours(2),
  }),
  baseOrder({
    id: 'demo_order_008',
    status: 'PENDING_ACCEPT',
    category: '陪同办事',
    category_confidence: 0.9,
    service_task: '陪老人去银行办理定期存款续存',
    price_ref: 60,
    price_final: 60,
    is_paid: true,
    schedule_type: 'SCHEDULED',
    schedule_status: 'SCHEDULED',
    scheduled_start_time: now + days(3),
    scheduled_end_time: now + days(3) + hours(2),
    appointment_fee: 10,
    estimated_minutes: 120,
    child_note: '周五上午去银行办业务。',
    created_at: now - hours(1),
    updated_at: now - min(1),
  }),
  baseOrder({
    id: 'demo_order_009',
    status: 'PENDING_ACCEPT',
    category: '其他',
    category_confidence: 0.35,
    service_task: '陪老人去银行咨询业务',
    price_ref: 30,
    price_final: 30,
    is_paid: true,
    asr_text: '老人说想让人陪着去趟银行，具体办什么没听清。',
    audio_ref: 'demo/order-009/voice.opus',
    child_note: '语音识别不确定，等待运营复核。',
    created_at: now - min(10),
    updated_at: now - min(8),
  }),
  baseOrder({
    id: 'demo_order_010',
    status: 'CANCELLED',
    category: '代取送',
    category_confidence: 0.95,
    service_task: '代取快递并送到老人家',
    price_ref: 30,
    price_final: 30,
    schedule_status: 'CANCELLED',
    cancelled_at: now - days(1),
    created_at: now - days(1) - hours(1),
    updated_at: now - days(1),
    child_note: '老人临时不需要了。',
  }),
  // 子女“为自己下单”：受益人/下单人均为演示子女账号
  baseOrder({
    id: 'demo_order_011',
    elder_id: CHILD_ID,
    child_id: CHILD_ID,
    status: 'PENDING_PAY',
    category: '代取药',
    category_confidence: 0.96,
    service_task: '去药店代取感冒药',
    notified_elder: false,
    price_ref: 45,
    price_final: 45,
    display_name: '我自己',
    child_note: '给自己下单测试。',
    created_at: now - min(3),
    updated_at: now - min(3),
  }),
];

const events: Record<string, Array<{ status: string; actor: string; reason?: string; at: number }>> = {
  demo_order_001: [{ status: 'PENDING_PAY', actor: 'CHILD', at: now - min(5) }],
  demo_order_002: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - min(15) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - min(12) },
  ],
  demo_order_003: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - min(30) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - min(28) },
    { status: 'ACCEPTED', actor: 'PROVIDER', at: now - min(20) },
  ],
  demo_order_004: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - min(60) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - min(55) },
    { status: 'ACCEPTED', actor: 'PROVIDER', at: now - min(50) },
    { status: 'DEPARTED', actor: 'PROVIDER', at: now - min(40) },
    { status: 'ARRIVED', actor: 'PROVIDER', at: now - min(30) },
    { status: 'IN_SERVICE', actor: 'PROVIDER', at: now - min(25) },
  ],
  demo_order_005: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - hours(4) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - hours(4) + min(1) },
    { status: 'ACCEPTED', actor: 'PROVIDER', at: now - hours(3) },
    { status: 'DEPARTED', actor: 'PROVIDER', at: now - min(150) },
    { status: 'ARRIVED', actor: 'PROVIDER', at: now - min(130) },
    { status: 'IN_SERVICE', actor: 'PROVIDER', at: now - hours(2) },
    { status: 'PENDING_CONFIRM', actor: 'PROVIDER', at: now - min(20) },
  ],
  demo_order_006: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - days(1) - hours(4) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - days(1) - hours(4) },
    { status: 'ACCEPTED', actor: 'PROVIDER', at: now - days(1) - hours(3) },
    { status: 'DEPARTED', actor: 'PROVIDER', at: now - days(1) - hours(2) },
    { status: 'ARRIVED', actor: 'PROVIDER', at: now - days(1) - hours(1) },
    { status: 'IN_SERVICE', actor: 'PROVIDER', at: now - days(1) - hours(1) },
    { status: 'PENDING_CONFIRM', actor: 'PROVIDER', at: now - days(1) - min(20) },
    { status: 'COMPLETED', actor: 'CHILD', at: now - days(1) },
  ],
  demo_order_007: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - hours(5) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - hours(5) + min(1) },
    { status: 'ACCEPTED', actor: 'PROVIDER', at: now - hours(4) },
    { status: 'IN_SERVICE', actor: 'PROVIDER', at: now - hours(3) },
    { status: 'PENDING_CONFIRM', actor: 'PROVIDER', at: now - hours(2) },
    { status: 'DISPUTED', actor: 'CHILD', reason: '金额有疑问', at: now - min(120) },
  ],
  demo_order_008: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - hours(1) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - min(1) },
  ],
  demo_order_009: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - min(10) },
    { status: 'PENDING_ACCEPT', actor: 'SYSTEM', reason: 'PAYMENT_SUCCESS', at: now - min(7) },
  ],
  demo_order_010: [
    { status: 'PENDING_PAY', actor: 'CHILD', at: now - days(1) - hours(1) },
    { status: 'CANCELLED', actor: 'CHILD', reason: '老人不需要了', at: now - days(1) },
  ],
  demo_order_011: [{ status: 'PENDING_PAY', actor: 'CHILD', at: now - min(3) }],
};

async function insertOrder(client: PoolClient, order: SeedOrder): Promise<void> {
  const placeholders = ORDER_COLUMNS.map((_, index) => `$${index + 1}`).join(', ');
  const values = ORDER_COLUMNS.map((column) => {
    const value = order[column];
    if (value !== null && typeof value === 'object') {
      return JSON.stringify(value);
    }
    return value;
  });
  await client.query(
    `INSERT INTO orders (${ORDER_COLUMNS.join(', ')}) VALUES (${placeholders})`,
    values,
  );
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL 未配置');
  }
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 清理旧演示数据（只删本脚本写入的 ID）
    await client.query("DELETE FROM order_events WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM completion_evidence WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM payments WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM virtual_numbers WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM notification_logs WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM dispatch_pool WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM review_queue WHERE ref_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM reviews WHERE order_id LIKE 'demo_order_%'");
    await client.query("DELETE FROM orders WHERE id LIKE 'demo_order_%'");
    await client.query(
      "DELETE FROM providers WHERE id IN ('provider-demo-001','provider-demo-002','provider-demo-003')",
    );
    await client.query('DELETE FROM elder_child_bindings WHERE elder_id = $1', [ELDER_ID]);
    await client.query('DELETE FROM device_bindings WHERE device_id = $1', [DEVICE_ID]);
    await client.query("DELETE FROM device_event WHERE event_id LIKE 'demo_event_%'");
    await client.query('DELETE FROM audit_logs WHERE actor_id = $1', [OPS_ID]);
    await client.query(
      `DELETE FROM users WHERE id IN (${DEMO_USERS.map((_, index) => `$${index + 1}`).join(',')})`,
      DEMO_USERS.map((user) => user.id),
    );

    // 演示账号：手机号 + 密码登录（手机号口径与 providers.phone 保持一致）
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 4);
    for (const user of DEMO_USERS) {
      await client.query(
        `INSERT INTO users
          (id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at)
         VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6)`,
        [user.id, user.phone, passwordHash, user.role, now - days(30), now - days(1)],
      );
    }

    // 绑定关系：演示子女账号可查看老人订单
    await client.query(
      `INSERT INTO elder_child_bindings
        (id, elder_id, child_id, voice_authorized, elder_name, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        `bind_${ELDER_ID}_${CHILD_ID}`,
        ELDER_ID,
        CHILD_ID,
        true,
        '张桂英',
        now - days(30),
        now - days(1),
      ],
    );

    // 接单人（provider-demo-003 故意离线，用于验证人工派单只列在线人员）
    await client.query(
      `INSERT INTO providers
        (id, name, phone, region, skills, status, is_emergency, created_at, online)
       VALUES
        ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9),
        ($10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18),
        ($19, $20, $21, $22, $23::jsonb, $24, $25, $26, $27)`,
      [
        PROVIDER_A,
        '王师傅',
        '13800000001',
        REGION,
        JSON.stringify(['陪诊', '代取药']),
        'AVAILABLE',
        true,
        now - days(60),
        true,
        PROVIDER_B,
        '李阿姨',
        '13800000002',
        '四川省成都市锦江区',
        JSON.stringify(['代缴费', '代取送']),
        'AVAILABLE',
        false,
        now - days(45),
        true,
        PROVIDER_C,
        '赵师傅',
        '13800000003',
        REGION,
        JSON.stringify(['上门协助']),
        'BUSY',
        false,
        now - days(20),
        false,
      ],
    );

    for (const order of orders) {
      await insertOrder(client, order);
    }

    for (const [orderId, items] of Object.entries(events)) {
      for (const item of items) {
        await client.query(
          `INSERT INTO order_events (order_id, status, actor, reason, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderId, item.status, item.actor, item.reason ?? null, item.at],
        );
      }
    }

    // 支付记录：所有已支付订单
    for (const order of orders.filter((item) => item.is_paid === true)) {
      const orderId = String(order.id);
      await client.query(
        `INSERT INTO payments
          (id, out_trade_no, order_id, amount, status, result_raw, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
        [
          `demo_payment_${orderId}`,
          `demo_trade_${orderId}`,
          orderId,
          Number(order.price_final),
          'PAID',
          JSON.stringify({ mock: true, paidAt: now }),
          Number(order.created_at),
          now,
        ],
      );
    }

    // 完成留证
    const evidence = [
      {
        id: 'demo_evidence_005_report',
        orderId: 'demo_order_005',
        kind: 'REPORT',
        key: 'demo/order-005/report.jpg',
      },
      {
        id: 'demo_evidence_005_receipt',
        orderId: 'demo_order_005',
        kind: 'RECEIPT',
        key: 'demo/order-005/receipt.jpg',
      },
      {
        id: 'demo_evidence_006_medicine',
        orderId: 'demo_order_006',
        kind: 'MEDICINE',
        key: 'demo/order-006/medicine.jpg',
      },
    ];
    for (const item of evidence) {
      await client.query(
        `INSERT INTO completion_evidence
          (id, order_id, kind, object_key, size_bytes, content_type, uploaded_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [item.id, item.orderId, item.kind, item.key, 102400, 'image/jpeg', PROVIDER_A, now - min(30)],
      );
    }

    // 评价：已完成订单的一单一评示例
    await client.query(
      `INSERT INTO reviews
        (id, order_id, provider_id, child_id, rating, tags, content, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
      [
        'demo_review_order_006',
        'demo_order_006',
        PROVIDER_B,
        CHILD_ID,
        5,
        JSON.stringify(['准时', '耐心', '专业']),
        '准时到达，取药后详细交代了用法，服务很贴心。',
        now - days(1) + min(10),
      ],
    );

    // 虚拟号：已接单/履约中的订单
    const virtualOrderIds = ['demo_order_003', 'demo_order_004', 'demo_order_005', 'demo_order_007'];
    for (let index = 0; index < virtualOrderIds.length; index += 1) {
      await client.query(
        `INSERT INTO virtual_numbers
          (id, order_id, elder_id, virtual_no, provider_no, status, bound_at, released_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          `demo_vn_${index + 1}`,
          virtualOrderIds[index],
          ELDER_ID,
          `1700000000${index + 1}`,
          '13800000001',
          'BOUND',
          now - hours(1),
          null,
        ],
      );
    }
    await client.query(
      `INSERT INTO virtual_numbers
        (id, order_id, elder_id, virtual_no, provider_no, status, bound_at, released_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [`demo_vn_released`, 'demo_order_006', ELDER_ID, '17000000009', '13800000002', 'RELEASED', now - days(1), now - days(1)],
    );

    // 设备与设备事件
    await client.query(
      `INSERT INTO device_bindings (device_id, elder_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4)`,
      [DEVICE_ID, ELDER_ID, now - days(30), now - days(1)],
    );
    await client.query(
      `INSERT INTO device_event
        (event_id, device_id, firmware_version, timestamp_ms, type, audio_ref, audio_manifest,
         nfc_state, battery_mv, error_code, payload, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)`,
      [
        'demo_event_001',
        DEVICE_ID,
        'test-1.0.0',
        now - min(6),
        'CALL_TRIGGERED',
        'demo/event-001/voice.opus',
        JSON.stringify(['demo/event-001/voice.opus']),
        'NONE',
        3900,
        0,
        JSON.stringify({
          eventId: 'demo_event_001',
          deviceId: DEVICE_ID,
          type: 'CALL_TRIGGERED',
          batteryMv: 3900,
          nfcState: 'NONE',
        }),
        now - min(6),
      ],
    );

    // 人工派单池 + ASR 复核队列
    await client.query(
      `INSERT INTO dispatch_pool (id, order_id, reason, created_at)
       VALUES ($1, $2, $3, $4)`,
      ['demo_dispatch_001', 'demo_order_002', 'PENDING_ACCEPT_TIMEOUT', now - min(10)],
    );
    await client.query(
      `INSERT INTO review_queue
        (id, source, ref_id, category, confidence, status, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        'demo_review_001',
        'ASR_REVIEW',
        'demo_order_009',
        '其他',
        0.35,
        'PENDING',
        JSON.stringify({ asrText: '老人说想让人陪着去趟银行，具体办什么没听清。' }),
        now - min(8),
      ],
    );

    // 运营操作审计
    await client.query(
      `INSERT INTO audit_logs
        (actor_id, actor_role, action, target_type, target_id, details, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        OPS_ID,
        'OPS',
        'MANUAL_ASSIGN',
        'ORDER',
        'demo_order_003',
        JSON.stringify({ providerId: PROVIDER_A }),
        now - min(20),
      ],
    );

    await client.query('COMMIT');

    console.log('[seed] 测试数据写入完成');
    console.log(`  统一密码: ${DEMO_PASSWORD}`);
    for (const user of DEMO_USERS) {
      console.log(`  ${user.role.padEnd(8)} ${user.phone}  userId=${user.id}`);
    }
    console.log(`  订单数量: ${orders.length}`);
    console.log('  覆盖状态: 待支付/待接单/已接单/服务中/待确认/已完成/争议/预约/低置信度/已取消');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[seed] 失败:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
