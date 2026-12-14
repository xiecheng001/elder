import { createApp } from '../src/api/app';
import bcrypt from 'bcryptjs';
import { AuthService } from '../src/domain/services/authService';
import { AutoOrderService } from '../src/domain/services/autoOrderService';
import { BindingService } from '../src/domain/services/bindingService';
import { NotificationService } from '../src/domain/services/notificationService';
import { OrderService } from '../src/domain/services/orderService';
import { MockIntentClassifier } from '../src/infra/classifier';
import { createPool } from '../src/infra/db';
import { migrateUp } from '../src/infra/db/migrate';
import { PgBindingRepository } from '../src/infra/db/repos/bindingRepo';
import { PgDeviceBindingRepository } from '../src/infra/db/repos/deviceBindingRepo';
import { PgDeviceEventRepository } from '../src/infra/db/repos/deviceEventRepo';
import { PgOpsRepository, PgPaymentSupport } from '../src/infra/db/repos/opsRepo';
import { PgOrderRepository } from '../src/infra/db/repos/orderRepo';
import { PgReviewRepository } from '../src/infra/db/repos/reviewRepo';
import { PgUserRepository } from '../src/infra/db/repos/userRepo';
import { createLogger } from '../src/infra/logger';
import { DeviceEventConsumer } from '../src/infra/mqtt/consumer';
import { MemoryMqttTransport } from '../src/infra/mqtt/transport';
import { MockOssAdapter } from '../src/infra/oss';
import { MockPaymentAdapter } from '../src/infra/payment';
import { acquireLock } from '../src/infra/redis/lock';
import { createRedisKv } from '../src/infra/redis';
import { MockVirtualNumberAdapter } from '../src/infra/virtual-number';
import { WechatAuthAdapter } from '../src/infra/wechat';
import type { LockPort } from '../src/domain/ports';

/**
 * 真实 Postgres/Redis 端到端自检。
 * 缺少 DATABASE_URL/REDIS_URL 时提示 docker compose 并非 0 退出。
 * 用法：docker compose up -d && npm --prefix server run e2e
 */

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? '7d';

if (!DATABASE_URL || !REDIS_URL) {
  console.error('[e2e] 缺少 DATABASE_URL 或 REDIS_URL。');
  console.error('[e2e] 请先启动依赖：docker compose up -d');
  console.error('[e2e] 再执行：npm --prefix server run e2e');
  process.exit(1);
}

if (!JWT_SECRET || JWT_SECRET.length < 8) {
  // @rule B-16 签名密钥只来自环境变量，脚本不提供硬编码兜底
  console.error('[e2e] 缺少 JWT_SECRET（至少 8 位），请通过环境变量注入。');
  process.exit(1);
}

interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

async function call(
  baseUrl: string,
  path: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body: parsed };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`[e2e] 断言失败: ${message}`);
  }
}

/** 密码登录换取真实 JWT（e2e 用户由脚本预置，token 载荷 userId 可控）。 */
async function loginToken(baseUrl: string, phone: string, password: string): Promise<string> {
  const res = await call(baseUrl, '/api/v1/auth/login/password', 'POST', { phone, password });
  assert(res.status === 200 && typeof res.body.token === 'string', `登录失败 HTTP ${res.status}`);
  return String(res.body.token);
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function main(): Promise<void> {
  // 函数作用域内重新收窄，避免模块级可选变量在闭包中丢失类型
  const databaseUrl = DATABASE_URL;
  const redisUrl = REDIS_URL;
  const jwtSecret = JWT_SECRET;
  if (!databaseUrl || !redisUrl) {
    throw new Error('[e2e] 缺少 DATABASE_URL 或 REDIS_URL');
  }
  if (!jwtSecret || jwtSecret.length < 8) {
    // Rule B-16: 只允许环境变量注入，脚本不提供硬编码密钥
    throw new Error('[e2e] 缺少 JWT_SECRET（至少 8 位）');
  }
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const elderId = `elder_e2e_${suffix}`;
  const childId = `child_e2e_${suffix}`;
  const providerId = `provider_e2e_${suffix}`;
  const deviceId = `dev_${suffix.slice(-20)}`;
  const eventId = `evt_e2e_${suffix}`;

  const logger = createLogger('INFO');
  const pool = createPool(databaseUrl);
  const redis = createRedisKv(redisUrl);

  const applied = await migrateUp(pool);
  logger.info('迁移完成', { applied });

  const orders = new PgOrderRepository(pool);
  const reviews = new PgReviewRepository(pool);
  const bindings = new PgBindingRepository(pool);
  const ops = new PgOpsRepository(pool);
  const paymentSupport = new PgPaymentSupport(pool);
  const deviceEvents = new PgDeviceEventRepository(pool);
  const deviceBindings = new PgDeviceBindingRepository(pool);

  const oss = new MockOssAdapter();
  const virtualNumbers = new MockVirtualNumberAdapter();
  const payment = new MockPaymentAdapter();
  const users = new PgUserRepository(pool);
  const wechat = new WechatAuthAdapter(
    process.env.WX_APPID,
    process.env.WX_SECRET,
    logger,
    'development',
  );
  const auth = new AuthService({
    users,
    cache: redis.store,
    wechat,
    logger,
    jwtSecret,
    jwtExpiresIn: JWT_EXPIRES_IN,
    logSmsCode: true,
  });
  const locks: LockPort = { acquire: (key, ttlSeconds) => acquireLock(redis.store, key, ttlSeconds) };
  const notifications = new NotificationService({ store: redis.store, ops, logger });

  const orderService = new OrderService({
    orders,
    bindings,
    providers: bindings,
    ops,
    payments: paymentSupport,
    reviews,
    oss,
    payment,
    virtualNumbers,
    locks,
    notifications,
    geoStore: redis.store,
    logger,
  });
  payment.setOnPaid((orderId) => orderService.onPaymentSuccess(orderId));
  payment.setResolver(async (outTradeNo) => {
    const record = await paymentSupport.findPayment(outTradeNo);
    return record ? record.orderId : null;
  });

  const bindingService = new BindingService({ bindings, orders, ops, logger });
  const autoOrderService = new AutoOrderService({
    deviceBindings,
    orders,
    orderService,
    bindings,
    ops,
    notifications,
    logger,
    classifier: new MockIntentClassifier(),
    saveClassification: (id, category, confidence, route) =>
      deviceEvents.saveClassification(id, category, confidence, route),
  });

  const consumer = new DeviceEventConsumer({
    transport: new MemoryMqttTransport(),
    sink: deviceEvents,
    oss,
    logger,
    onAccepted: (event) => autoOrderService.handle(event),
  });

  await bindings.upsert(elderId, childId, false);

  const app = createApp({
    orders: orderService,
    bindings: bindingService,
    auth,
    jwtSecret,
    payment,
    deviceConsumer: consumer,
    deviceBindings,
    mockPayEnabled: true,
    mockDeviceEnabled: true,
    nodeEnv: 'development',
    logger,
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('[e2e] 无法获取监听端口');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  logger.info('e2e 服务已启动', { baseUrl });

  // 先预置两端账号（密码登录换取 JWT），业务接口统一发送 Bearer
  const password = 'e2e-pass-123';
  const passwordHash = await bcrypt.hash(password, 4);
  const childPhone = `199${suffix.replace(/\D/g, '').slice(-8).padStart(8, '0')}`;
  const providerPhone = `198${suffix.replace(/\D/g, '').slice(-8).padStart(8, '0')}`;
  const now = Date.now();
  for (const [id, phone, role] of [
    [childId, childPhone, 'CHILD'],
    [providerId, providerPhone, 'PROVIDER'],
  ] as const) {
    await users.insert({
      id,
      phone,
      passwordHash,
      wxUnionid: null,
      wxOpenid: null,
      role,
      createdAt: now,
      updatedAt: now,
    });
  }

  const childToken = await loginToken(baseUrl, childPhone, password);
  const providerToken = await loginToken(baseUrl, providerPhone, password);

  try {
    const bindRes = await call(baseUrl, '/api/v1/mock/device-binding', 'POST', {
      deviceId,
      elderId,
    });
    assert(bindRes.status === 201, `绑定设备 HTTP ${bindRes.status}`);

    const eventRes = await call(baseUrl, '/api/mock/device-event', 'POST', {
      schemaVersion: 1,
      eventId,
      deviceId,
      firmwareVersion: '1.0.0',
      timestampMs: Date.now(),
      type: 'CALL_TRIGGERED',
      audioRef: 'audio/medical-e2e.wav',
      nfc: { state: 'VERIFIED' },
      battery: { mv: 3300 },
      errorCode: 0,
    });
    assert(eventRes.status === 200, `设备事件 HTTP ${eventRes.status}`);
    assert(eventRes.body.status === 'ACCEPTED', `设备事件状态 ${String(eventRes.body.status)}`);
    const autoOrder = eventRes.body.autoOrder as { route?: string; orderId?: string } | undefined;
    assert(autoOrder?.route === 'AUTO_ORDER', `自动成单分流 ${String(autoOrder?.route)}`);
    const orderId = String(autoOrder?.orderId ?? '');
    assert(orderId.length > 0, '自动成单未返回 orderId');

    const childView = await call(
      baseUrl,
      `/api/v1/orders/${orderId}`,
      'GET',
      undefined,
      bearer(childToken),
    );
    assert(childView.status === 200, `子女查看订单 HTTP ${childView.status}`);
    assert(childView.body.status === 'PENDING_PAY', `订单状态 ${String(childView.body.status)}`);
    // 设备求助自动成单默认开启语音授权，子女可直接看到语音对象 key
    assert('audioRef' in childView.body, '默认授权时子女应能拿到 audioRef');

    const prepayRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/pay/prepay`,
      'POST',
      { openid: `openid_${childId}` },
      bearer(childToken),
    );
    assert(prepayRes.status === 200, `支付预下单 HTTP ${prepayRes.status}`);
    const outTradeNo = String(prepayRes.body.outTradeNo ?? '');
    assert(outTradeNo.length > 0, '预下单未返回 outTradeNo');

    const payRes = await call(baseUrl, '/api/mock/pay-callback', 'POST', {
      outTradeNo,
      result: 'SUCCESS',
    });
    assert(payRes.status === 200 && payRes.body.applied === true, '支付回调未推进订单');

    const payAgain = await call(baseUrl, '/api/mock/pay-callback', 'POST', {
      outTradeNo,
      result: 'SUCCESS',
    });
    assert(payAgain.body.duplicate === true, '重复支付回调未按 outTradeNo 幂等');

    const acceptRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/accept`,
      'POST',
      undefined,
      bearer(providerToken),
    );
    assert(acceptRes.status === 200, `接单 HTTP ${acceptRes.status}`);
    assert(!('audioRef' in acceptRes.body), '服务方响应不应含 audioRef');

    const acceptAgain = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/accept`,
      'POST',
      undefined,
      bearer(providerToken),
    );
    assert(acceptAgain.status === 409, `重复接单应 409，实际 ${acceptAgain.status}`);

    // 出发 → 到达打卡（BLE 物理在场为硬门槛，固件 GATT 已读取验证令牌）→ 开始服务
    const departRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/depart`,
      'POST',
      undefined,
      bearer(providerToken),
    );
    assert(departRes.status === 200, `depart HTTP ${departRes.status}`);

    const arriveRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/arrive`,
      'POST',
      { lat: 31.2304, lng: 104.0665, bleVerified: true, bleRssi: -60 },
      bearer(providerToken),
    );
    assert(arriveRes.status === 200, `arrive HTTP ${arriveRes.status}`);

    const startRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/start`,
      'POST',
      undefined,
      bearer(providerToken),
    );
    assert(startRes.status === 200, `start HTTP ${startRes.status}`);

    const presignRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/evidence/presign`,
      'POST',
      { contentType: 'image/jpeg', fileName: 'report.jpg' },
      bearer(providerToken),
    );
    assert(presignRes.status === 200, `证据 presign HTTP ${presignRes.status}`);
    const objectKey = String(presignRes.body.objectKey ?? '');
    oss.registerMockObject(objectKey, 1024, 'image/jpeg');

    const attachRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/evidence`,
      'POST',
      { objectKey, sizeBytes: 1024, contentType: 'image/jpeg', kind: 'MEDICAL' },
      bearer(providerToken),
    );
    assert(attachRes.status === 201, `证据确认 HTTP ${attachRes.status}`);

    const completeRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/complete`,
      'POST',
      {
        completionType: 'MEDICAL',
        actualMinutes: 32,
        medicalSummary: '已完成检查，医嘱已记录',
        reportPhotos: [objectKey],
        conditionNote: '状态平稳',
      },
      bearer(providerToken),
    );
    assert(completeRes.status === 200, `完成履约 HTTP ${completeRes.status}`);

    const confirmRes = await call(
      baseUrl,
      `/api/v1/orders/${orderId}/confirm`,
      'POST',
      undefined,
      bearer(childToken),
    );
    assert(confirmRes.status === 200, `子女确认 HTTP ${confirmRes.status}`);
    assert(confirmRes.body.status === 'COMPLETED', `最终状态 ${String(confirmRes.body.status)}`);

    logger.info('e2e 全链路通过', { orderId, outTradeNo });
    console.log(`[e2e] 通过：orderId=${orderId}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.close();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[e2e] 失败:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
