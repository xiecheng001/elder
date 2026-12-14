import { networkInterfaces } from 'node:os';
import { createApp } from './api/app';
import { BindingService } from './domain/services/bindingService';
import { AuthService } from './domain/services/authService';
import { NotificationService } from './domain/services/notificationService';
import { OrderService } from './domain/services/orderService';
import { AutoOrderService } from './domain/services/autoOrderService';
import { loadConfig } from './infra/config';
import { closePool, createPool } from './infra/db';
import { PgBindingRepository } from './infra/db/repos/bindingRepo';
import { PgDeviceBindingRepository } from './infra/db/repos/deviceBindingRepo';
import { PgDeviceEventRepository } from './infra/db/repos/deviceEventRepo';
import { PgOpsRepository, PgPaymentSupport } from './infra/db/repos/opsRepo';
import { PgOrderRepository } from './infra/db/repos/orderRepo';
import { PgUserRepository } from './infra/db/repos/userRepo';
import { PgReviewRepository } from './infra/db/repos/reviewRepo';
import { MockIntentClassifier } from './infra/classifier';
import { createLogger } from './infra/logger';
import { DeviceEventConsumer } from './infra/mqtt/consumer';
import { createMqttTransport } from './infra/mqtt/transport';
import { MockOssAdapter } from './infra/oss';
import { MockPaymentAdapter } from './infra/payment';
import { acquireLock } from './infra/redis/lock';
import { createRedisKv } from './infra/redis';
import { MockVirtualNumberAdapter } from './infra/virtual-number';
import { WechatAuthAdapter } from './infra/wechat';
import type { LockPort } from './domain/ports';
import { startWorkers, type WorkerDeps } from './workers';

/** 虚拟机/容器网卡名字特征：优先挑选真实局域网网卡，避免小程序拿到不可达地址。 */
const VIRTUAL_ADAPTER = /vmnet|vmware|virtual|vethernet|hyper-v|docker|wsl|loopback|tailscale|zerotier/i;

/**
 * 取本机非回环 IPv4，供 Mock OSS 拼绝对图片 URL。
 * 小程序 `<image>` 无法解析相对路径，真机/开发者工具都需要局域网 IP。
 */
function lanAddress(): string | null {
  const candidates: Array<{ name: string; address: string }> = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        candidates.push({ name, address: entry.address });
      }
    }
  }
  const physical = candidates.find((item) => !VIRTUAL_ADAPTER.test(item.name));
  return (physical ?? candidates[0])?.address ?? null;
}

/**
 * 服务启动入口：所有外部能力以 Mock 适配器装配，真实服务替换点见各适配器 TODO。
 * @rule G-12 连接串/密钥只从环境变量读取，缺失启动失败
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const appLogger = createLogger(
    (process.env.LOG_LEVEL ?? 'INFO').toUpperCase() === 'DEBUG' ? 'DEBUG' : 'INFO',
  );
  const pool = createPool(config.databaseUrl);
  const redis = createRedisKv(config.redisUrl);

  const users = new PgUserRepository(pool);
  const wechat = new WechatAuthAdapter(
    config.wechatAppId,
    config.wechatSecret,
    appLogger,
    config.nodeEnv,
  );
  const auth = new AuthService({
    users,
    cache: redis.store,
    wechat,
    logger: appLogger,
    jwtSecret: config.jwtSecret,
    jwtExpiresIn: config.jwtExpiresIn,
    // 生产环境绝不打印验证码
    logSmsCode: config.nodeEnv !== 'production',
  });

  const orders = new PgOrderRepository(pool);
  const reviews = new PgReviewRepository(pool);
  const bindings = new PgBindingRepository(pool);
  const ops = new PgOpsRepository(pool);
  const paymentSupport = new PgPaymentSupport(pool);
  const deviceEvents = new PgDeviceEventRepository(pool);
  const deviceBindings = new PgDeviceBindingRepository(pool);

  // TODO: 接入真实 OSS 后传入 OSS_BUCKET/OSS_ACCESS_KEY_ID/OSS_ACCESS_KEY_SECRET
  const publicBaseUrl =
    config.apiPublicBaseUrl?.replace(/\/+$/, '') ??
    `http://${lanAddress() ?? '127.0.0.1'}:${config.port}`;
  const oss = new MockOssAdapter(
    config.ossEndpoint,
    config.ossBucket ?? 'mock-bucket',
    config.ossAccessKeyId ?? 'MOCK_ACCESS_KEY_ID',
    config.ossAccessKeySecret ?? 'MOCK_ACCESS_KEY_SECRET',
    publicBaseUrl,
  );
  appLogger.info('Mock OSS 对外基址', { publicBaseUrl });
  const virtualNumbers = new MockVirtualNumberAdapter();
  const payment = new MockPaymentAdapter();

  const locks: LockPort = {
    acquire: (key, ttlSeconds) => acquireLock(redis.store, key, ttlSeconds),
  };

  const notifications = new NotificationService({
    store: redis.store,
    ops,
    logger: appLogger,
  });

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
    logger: appLogger,
    leadHours: config.scheduleLeadHours,
  });

  // 支付回调幂等推进订单：按 outTradeNo 反查支付记录
  payment.setOnPaid((orderId) => orderService.onPaymentSuccess(orderId));
  payment.setResolver(async (outTradeNo) => {
    const record = await paymentSupport.findPayment(outTradeNo);
    return record ? record.orderId : null;
  });

  const bindingService = new BindingService({
    bindings,
    orders,
    ops,
    logger: appLogger,
  });

  const classifier = new MockIntentClassifier();
  const autoOrderService = new AutoOrderService({
    deviceBindings,
    orders,
    orderService,
    bindings,
    ops,
    notifications,
    logger: appLogger,
    classifier,
    saveClassification: (eventId, category, confidence, route) =>
      deviceEvents.saveClassification(eventId, category, confidence, route),
  });

  const transport = createMqttTransport({
    url: config.mqttUrl,
    username: config.mqttUsername,
    password: config.mqttPassword,
  });
  const consumer = new DeviceEventConsumer({
    transport,
    sink: deviceEvents,
    oss,
    logger: appLogger,
    onAccepted: async (event) => {
      // 设备事件入库后：分类 -> 自动成单/待确认/人工复核（G-27/B-17）
      return autoOrderService.handle(event);
    },
  });
  await consumer.start();

  const app = createApp({
    orders: orderService,
    bindings: bindingService,
    auth,
    // Rule B-16: 验签密钥只从 config（环境变量）注入，不做任何硬编码兜底
    jwtSecret: config.jwtSecret,
    payment,
    deviceConsumer: consumer,
    deviceBindings,
    // 能力开关交给 createApp 判断环境：生产环境只记录拒绝挂载日志，绝不暴露 Mock 入口
    mockPayEnabled: true,
    mockDeviceEnabled: true,
    oss,
    nodeEnv: config.nodeEnv,
    logger: appLogger,
  });

  const workerDeps: WorkerDeps = {
    orders,
    ops,
    notifications,
    payments: paymentSupport,
    virtualNumbers,
    kv: redis.store,
    logger: appLogger,
    leadHours: config.scheduleLeadHours,
    manualMinutes: config.dispatchManualMinutes,
    childNotifyMinutes: config.dispatchChildNotifyMinutes,
    orderRetentionDays: config.orderRetentionDays,
    voiceRetentionDays: config.voiceRetentionDays,
    auditRetentionDays: config.auditRetentionDays,
  };
  const stopWorkers = startWorkers(workerDeps);

  const server = app.listen(config.port, () => {
    appLogger.info('服务已启动', { port: config.port, nodeEnv: config.nodeEnv });
  });

  const shutdown = async (): Promise<void> => {
    appLogger.info('正在关闭服务');
    stopWorkers();
    server.close();
    await transport.close();
    await redis.close();
    await closePool();
  };

  process.on('SIGINT', () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0));
  });
}

main().catch((error) => {
  console.error('[server] 启动失败:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
