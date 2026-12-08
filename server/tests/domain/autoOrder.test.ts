import { describe, expect, it } from 'vitest';
import { DeviceEventType, DeviceNfcState, type DeviceEventV1 } from '../../src/contracts';
import { FixedIntentClassifier } from '../../src/infra/classifier';
import type { IntentClassification } from '../../src/infra/classifier';
import { createInMemoryPlatform } from '../helpers/inMemoryPlatform';

const ELDER_ID = 'elder_1';
const CHILD_ID = 'child_1';
const DEVICE_ID = 'dev_auto_1';

function callEvent(eventId: string): DeviceEventV1 {
  return {
    schemaVersion: 1,
    eventId,
    deviceId: DEVICE_ID,
    firmwareVersion: '1.0.0',
    timestampMs: 1_700_000_000_000,
    type: DeviceEventType.CALL_TRIGGERED,
    audioRef: 'audio/auto-order.wav',
    nfc: { state: DeviceNfcState.VERIFIED },
    battery: { mv: 3300 },
    errorCode: 0,
  };
}

function classifierWith(confidence: number): FixedIntentClassifier {
  const result: IntentClassification = { category: '陪诊', confidence, text: null };
  return new FixedIntentClassifier(result);
}

describe('AutoOrderService 置信度分流（G-27）', () => {
  it('confidence=0.9 自动成单 PENDING_PAY，有子女绑定 paidBy=CHILD', async () => {
    const platform = createInMemoryPlatform(classifierWith(0.9));
    await platform.deviceBindings.upsert(DEVICE_ID, ELDER_ID);
    await platform.bindings.upsert(ELDER_ID, CHILD_ID, false);

    const outcome = await platform.autoOrderService.handle(callEvent('evt_auto_high'));

    expect(outcome.route).toBe('AUTO_ORDER');
    expect(outcome.orderId).toBeTruthy();
    const order = await platform.orderStore.findByDeviceEventId('evt_auto_high');
    expect(order).not.toBeNull();
    expect(order?.status).toBe('PENDING_PAY');
    expect(order?.paidBy).toBe('CHILD');
    expect(order?.category).toBe('陪诊');
    expect(order?.deviceEventId).toBe('evt_auto_high');
    // 自动成单后应完成虚拟号绑定
    const virtual = await platform.payments.findVirtualNumber(order!.id);
    expect(virtual?.status).toBe('BOUND');
  });

  it('confidence=0.6 建单 PENDING_PAY 且写 CLASSIFICATION_PENDING 待子女确认', async () => {
    const platform = createInMemoryPlatform(classifierWith(0.6));
    await platform.deviceBindings.upsert(DEVICE_ID, ELDER_ID);
    await platform.bindings.upsert(ELDER_ID, CHILD_ID, false);

    const outcome = await platform.autoOrderService.handle(callEvent('evt_auto_mid'));

    expect(outcome.route).toBe('PENDING_CONFIRM');
    const order = await platform.orderStore.findByDeviceEventId('evt_auto_mid');
    expect(order?.status).toBe('PENDING_PAY');
    const review = platform.ops.reviews.find((item) => item.source === 'CLASSIFICATION_PENDING');
    expect(review?.refId).toBe('evt_auto_mid');
    expect((review?.payload as { route?: string } | undefined)?.route).toBe('PENDING_CONFIRM');
    expect(
      platform.ops.notifications.some((item) => item.status === 'CLASSIFICATION_PENDING'),
    ).toBe(true);
  });

  it('confidence=0.3 不成单，仅写人工复核并通知运营', async () => {
    const platform = createInMemoryPlatform(classifierWith(0.3));
    await platform.deviceBindings.upsert(DEVICE_ID, ELDER_ID);
    await platform.bindings.upsert(ELDER_ID, CHILD_ID, false);

    const outcome = await platform.autoOrderService.handle(callEvent('evt_auto_low'));

    expect(outcome.route).toBe('MANUAL_REVIEW');
    expect(await platform.orderStore.findByDeviceEventId('evt_auto_low')).toBeNull();
    expect(platform.orderStore.all()).toHaveLength(0);
    expect(platform.ops.reviews.some((item) => item.source === 'CLASSIFICATION')).toBe(true);
    expect(platform.ops.notifications.some((item) => item.status === 'OPS_REVIEW')).toBe(true);
  });

  it('同一 eventId 重复处理只成一单（B-05 幂等）', async () => {
    const platform = createInMemoryPlatform(classifierWith(0.9));
    await platform.deviceBindings.upsert(DEVICE_ID, ELDER_ID);

    const first = await platform.autoOrderService.handle(callEvent('evt_auto_dup'));
    const second = await platform.autoOrderService.handle(callEvent('evt_auto_dup'));

    expect(first.route).toBe('AUTO_ORDER');
    expect(second.route).toBe('SKIPPED');
    expect(second.reason).toBe('DUPLICATE_EVENT');
    expect(second.orderId).toBe(first.orderId);
    expect(platform.orderStore.all()).toHaveLength(1);
  });

  it('无子女绑定时 paidBy=ELDER 并指定紧急服务方（G-31）', async () => {
    const platform = createInMemoryPlatform(classifierWith(0.9));
    await platform.deviceBindings.upsert(DEVICE_ID, ELDER_ID);

    const outcome = await platform.autoOrderService.handle(callEvent('evt_auto_nobind'));

    expect(outcome.route).toBe('AUTO_ORDER');
    const order = await platform.orderStore.findByDeviceEventId('evt_auto_nobind');
    expect(order?.paidBy).toBe('ELDER');
    expect(order?.providerId).toBe('provider_emergency');
  });
});
