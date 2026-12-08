import express, { type Express } from 'express';
import type { Logger } from '../infra/logger';
import type { PaymentAdapter } from '../infra/payment';
import type { MockWxLoginAdapter } from '../infra/wx-login';
import type { DeviceEventConsumer } from '../infra/mqtt/consumer';
import type { BindingService } from '../domain/services/bindingService';
import type { OrderService } from '../domain/services/orderService';
import type { DeviceBindingStore } from '../domain/ports';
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

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
