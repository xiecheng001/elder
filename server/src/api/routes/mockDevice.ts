import { Router } from 'express';
import { z } from 'zod';
import type { DeviceEventConsumer } from '../../infra/mqtt/consumer';
import type { DeviceBindingStore } from '../../domain/ports';
import { asyncHandler, validateBody } from '../middleware';

const deviceBindingSchema = z
  .object({
    deviceId: z.string().min(1).max(32),
    elderId: z.string().min(1).max(64),
  })
  .strict();

/**
 * 非生产 Mock 路由：设备-老人绑定。
 * 说明：生产由设备激活流程写入 device_bindings（TODO: 接入真实设备激活服务）。
 */
export function createMockDeviceBindingRouter(deviceBindings: DeviceBindingStore): Router {
  const router = Router();
  router.post(
    '/mock/device-binding',
    validateBody(deviceBindingSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { deviceId: string; elderId: string };
      const binding = await deviceBindings.upsert(body.deviceId, body.elderId);
      res.status(201).json(binding);
    }),
  );
  return router;
}

/**
 * 非生产 Mock 路由：设备事件投递。
 * @rule B-04/B-05 事件走与 MQTT 完全相同的 DeviceEventConsumer.handle 链路
 */
export function createMockDeviceEventRouter(consumer: DeviceEventConsumer): Router {
  const router = Router();
  router.post(
    '/mock/device-event',
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
      if (!deviceId) {
        res.status(400).json({ code: 'VALIDATION_ERROR', message: '缺少 deviceId' });
        return;
      }
      // 直接交给 MQTT 消费类，复用 schemaVersion/eventId 幂等/分类分流全部逻辑
      const result = await consumer.handle(
        `v1/devices/${deviceId}/events`,
        JSON.stringify(body),
      );
      res.json(result);
    }),
  );
  return router;
}
