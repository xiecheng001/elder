import express, { type Express } from 'express';
import type { Logger } from '../infra/logger';
import type { PaymentAdapter } from '../infra/payment';
import type { MockWxLoginAdapter } from '../infra/wx-login';
import type { DeviceEventConsumer } from '../infra/mqtt/consumer';
import type { BindingService } from '../domain/services/bindingService';
import type { OrderService } from '../domain/services/orderService';
import type { DeviceBindingStore } from '../domain/ports';
import type { MockOssAdapter } from '../infra/oss';
import { createAuthRouter } from './routes/auth';
import { createEldersRouter } from './routes/elders';
import { createHealthRouter } from './routes/health';
import { createMockDeviceBindingRouter, createMockDeviceEventRouter } from './routes/mockDevice';
import { createMockPayRouter } from './routes/mockPay';
import { createOrdersRouter } from './routes/orders';
import { createProvidersRouter } from './routes/providers';
import { configureAuthSecret, errorHandler, notFoundHandler } from './middleware';

export interface AppDependencies {
  orders: OrderService;
  bindings: BindingService;
  wxLogin: MockWxLoginAdapter;
  /** JWT 验签密钥，来自环境变量 JWT_SECRET（B-16，禁止硬编码） */
  jwtSecret: string;
  payment: PaymentAdapter;
  deviceConsumer: DeviceEventConsumer;
  deviceBindings: DeviceBindingStore;
  /** 仅 NODE_ENV!=production 时挂载 /api/mock/pay-callback 与 /api/mock/device-event */
  mockPayEnabled: boolean;
  mockDeviceEnabled: boolean;
  /** 本地 Mock OSS：接收直传并回读图片，生产环境不挂载 */
  oss?: MockOssAdapter;
  nodeEnv: string;
  logger: Logger;
}

/** 组装 Express 应用（/api/v1 + /health + 非生产 Mock 回调）。 */
export function createApp(deps: AppDependencies): Express {
  // 装配阶段注入验签密钥：缺失/过短直接抛错，避免带病启动
  configureAuthSecret(deps.jwtSecret);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use('/', createHealthRouter());
  app.use('/api/v1/auth', createAuthRouter(deps.wxLogin));
  app.use('/api/v1/elders', createEldersRouter(deps.bindings));
  app.use('/api/v1/orders', createOrdersRouter(deps.orders));
  app.use('/api/v1/providers', createProvidersRouter(deps.orders));

  const isProduction = deps.nodeEnv === 'production';
  if (deps.mockPayEnabled && !isProduction) {
    app.use('/api', createMockPayRouter(deps.payment));
    deps.logger.info('Mock 支付回调已挂载', { path: '/api/mock/pay-callback' });
  } else if (deps.mockPayEnabled) {
    // Rule M-06/B-14: 生产环境显式拒绝挂载 Mock 支付回调
    deps.logger.warn('生产环境禁止挂载 /api/mock/pay-callback，已跳过');
  }

  if (deps.mockDeviceEnabled && !isProduction) {
    app.use('/api/v1', createMockDeviceBindingRouter(deps.deviceBindings));
    app.use('/api', createMockDeviceEventRouter(deps.deviceConsumer));
    deps.logger.info('Mock 设备路由已挂载', {
      paths: ['/api/v1/mock/device-binding', '/api/mock/device-event'],
    });
  } else if (deps.mockDeviceEnabled) {
    // Rule B-04: 生产环境不挂载设备事件模拟入口
    deps.logger.warn('生产环境禁止挂载 /api/mock/device-event 与 device-binding，已跳过');
  }

  if (deps.oss && !isProduction) {
    // 接单人 H5 PUT 直传：保存原始文件，确认接口随后走 headObject 校验
    app.put(
      '/api/mock/oss/upload',
      express.raw({ type: () => true, limit: '10mb' }),
      (req, res) => {
        const key = String(req.query.key ?? '');
        if (!key.startsWith('evidence/')) {
          res.status(400).json({ message: 'invalid object key' });
          return;
        }
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        deps.oss!.registerMockObject(
          key,
          body.length,
          typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : null,
          body,
        );
        res.status(200).json({ ok: true, objectKey: key, size: body.length });
      },
    );
    // 图片回读：已上传对象直接返回；种子数据没有二进制时返回占位 SVG
    app.get('/api/mock/oss/object', (req, res) => {
      const key = String(req.query.key ?? '');
      const object = deps.oss!.getObject(key);
      if (!object || !object.data) {
        const fileName = key.split('/').pop() ?? '证据图片';
        const safeName = fileName.replace(/[<>&"]/g, '');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
  <rect width="640" height="480" fill="#eef2fb"/>
  <rect x="40" y="40" width="560" height="400" rx="16" fill="#ffffff" stroke="#c9d6f5" stroke-dasharray="10 8"/>
  <text x="320" y="220" text-anchor="middle" font-size="34" fill="#2f7df6" font-family="sans-serif">证据图片</text>
  <text x="320" y="270" text-anchor="middle" font-size="18" fill="#7b8496" font-family="sans-serif">${safeName}</text>
</svg>`;
        res.type('image/svg+xml').send(svg);
        return;
      }
      res.type(object.contentType ?? 'application/octet-stream').send(object.data);
    });
    deps.logger.info('Mock OSS 直传/回读路由已挂载', {
      paths: ['/api/mock/oss/upload', '/api/mock/oss/object'],
    });
  } else if (deps.oss) {
    deps.logger.warn('生产环境禁止挂载 Mock OSS 路由，已跳过');
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
