import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { OrderRecord } from '../../src/domain/order';
import {
  createApp,
  createInMemoryPlatform,
  type InMemoryPlatform,
} from '../helpers/inMemoryPlatform';
import { authHeader } from '../helpers/auth';

/**
 * 到达打卡：BLE 物理在场 + 多源交叉验证（Task 2）。
 * 覆盖：BLE 未验证拒绝、弱 RSSI 仅告警、基站城市不一致标记 HIGH_RISK 入复核池。
 */

const PROVIDER_ID = 'provider_arrive_1';
const ORDER_ID = 'ord_arrive_1';

/** 构造一笔已出发、归属当前接单人的成都订单。 */
function makeDepartedOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = Date.now();
  return {
    id: ORDER_ID,
    deviceEventId: null,
    elderDeviceId: 'dev_test_1',
    elderId: 'elder_arrive_1',
    childId: 'child_arrive_1',
    providerId: PROVIDER_ID,
    status: 'DEPARTED',
    category: '陪诊',
    categoryConfidence: 0.9,
    serviceTask: null,
    priceRef: 100,
    priceFinal: 100,
    priceReason: null,
    paidBy: 'CHILD',
    elderAuthorizedVoice: false,
    notifiedElder: true,
    notifiedAt: now,
    notifiedBy: 'child_arrive_1',
    completionType: null,
    completionEvidence: null,
    completionNote: null,
    scheduleType: 'IMMEDIATE',
    scheduledStartTime: null,
    scheduledEndTime: null,
    scheduleStatus: 'PENDING_ACCEPT',
    reminderSent: false,
    reminderSent24h: false,
    reminderSent2h: false,
    appointmentFee: 0,
    estimatedMinutes: 30,
    actualMinutes: null,
    difficulty: 1,
    distanceKm: 0,
    addressFull: '四川省成都市武侯区人民南路四段 88 号 3 单元 501',
    addressRegion: '四川省成都市武侯区',
    audioRef: 'audio/ord_arrive_1/voice.opus',
    asrText: '老人说要去医院复查',
    childNote: '请多照顾老人',
    displayName: '张奶奶',
    isPaid: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
    acceptedAt: now,
    departedAt: now,
    arrivedAt: null,
    startedAt: null,
    finishedAt: null,
    completedAt: null,
    cancelledAt: null,
    settlementFrozen: false,
    disputeDeadlineAt: null,
    riskLevel: 'NORMAL',
    ...overrides,
  };
}

function arriveBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lat: 30.6421,
    lng: 104.0431,
    bleVerified: true,
    bleRssi: -55,
    ...overrides,
  };
}

describe('到达打卡 BLE 多源验证（Task 2）', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(async () => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
    await platform.orderStore.insert(makeDepartedOrder());
  });

  it('bleVerified 非 true 时拒绝打卡', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/arrive`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send(arriveBody({ bleVerified: false }));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BLE_NOT_VERIFIED');
    const order = await platform.orderStore.findById(ORDER_ID);
    expect(order?.status).toBe('DEPARTED');
  });

  it('弱 RSSI 仅告警不阻断，风险保持 NORMAL', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/arrive`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send(arriveBody({ bleRssi: -95 }));

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ARRIVED');
    // 服务方视图不得出现风控字段
    expect(res.body).not.toHaveProperty('riskLevel');

    const order = await platform.orderStore.findById(ORDER_ID);
    expect(order?.riskLevel).toBe('NORMAL');
    // 打卡审计保留 BLE 信息
    expect(
      platform.ops.audits.some(
        (item) => item.action === 'ARRIVE_CHECKIN' && (item.details as { bleRssi?: number }).bleRssi === -95,
      ),
    ).toBe(true);
  });

  it('基站城市与订单城市不一致时标记 HIGH_RISK 并入复核池', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/arrive`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send(arriveBody({ networkCellInfo: { mcc: 460, mnc: 0, lac: 1, cid: 2, city: '北京市' } }));

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ARRIVED');
    // 服务方视图不泄露风控结论
    expect(res.body).not.toHaveProperty('riskLevel');

    const order = await platform.orderStore.findById(ORDER_ID);
    expect(order?.riskLevel).toBe('HIGH_RISK');
    expect(platform.ops.reviews.some((item) => item.source === 'ARRIVE_RISK')).toBe(true);
    expect(platform.ops.audits.some((item) => item.action === 'ARRIVE_RISK_FLAGGED')).toBe(true);
  });

  it('基站城市与订单城市一致时不升级风险', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/arrive`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send(arriveBody({ networkCellInfo: { city: '成都市' } }));

    expect(res.status).toBe(200);
    const order = await platform.orderStore.findById(ORDER_ID);
    expect(order?.riskLevel).toBe('NORMAL');
    expect(platform.ops.reviews.some((item) => item.source === 'ARRIVE_RISK')).toBe(false);
  });

  it('仅到达窗口向服务方披露手环 deviceId', async () => {
    const departed = await request(app)
      .get(`/api/v1/orders/${ORDER_ID}`)
      .set(authHeader('PROVIDER', PROVIDER_ID));
    expect(departed.status).toBe(200);
    expect(departed.body.deviceId).toBe('dev_test_1');

    await platform.orderStore.insert(
      makeDepartedOrder({ id: 'ord_arrive_2', status: 'ACCEPTED', elderDeviceId: 'dev_test_2' }),
    );
    const accepted = await request(app)
      .get('/api/v1/orders/ord_arrive_2')
      .set(authHeader('PROVIDER', PROVIDER_ID));
    expect(accepted.status).toBe(200);
    expect(accepted.body).not.toHaveProperty('deviceId');
  });
});
