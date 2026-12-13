import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { OrderRecord } from '../../src/domain/order';
import {
  createApp,
  createInMemoryPlatform,
  type InMemoryPlatform,
} from '../helpers/inMemoryPlatform';
import { loginAs } from '../helpers/auth';

/**
 * 人工派单闭环（B-11/B-22）。
 * 覆盖鉴权、超时单查询、人工指派、重复指派与接单人不存在。
 */

const CHILD_ID = 'child_dispatch_1';
const ELDER_ID = 'elder_dispatch_1';
const PROVIDER_ID = 'provider_dispatch_1';
const OPS_ID = 'ops_dispatch_1';

/** 构造一笔已在待接单状态停留 5 分钟的订单。 */
function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = Date.now();
  const enteredAt = now - 5 * 60 * 1000;
  return {
    id: 'ord_dispatch_1',
    deviceEventId: null,
    elderId: ELDER_ID,
    childId: CHILD_ID,
    providerId: null,
    status: 'PENDING_ACCEPT',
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
    notifiedBy: CHILD_ID,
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
    addressFull: '上海市浦东新区世纪大道 100 号 101 室',
    addressRegion: '上海市浦东新区',
    audioRef: 'audio/ord_dispatch_1/voice.opus',
    asrText: '老人说要去医院复查',
    childNote: '请多照顾老人',
    displayName: '张奶奶',
    isPaid: true,
    version: 1,
    createdAt: enteredAt,
    updatedAt: enteredAt,
    acceptedAt: null,
    departedAt: null,
    arrivedAt: null,
    startedAt: null,
    finishedAt: null,
    completedAt: null,
    cancelledAt: null,
    settlementFrozen: false,
    disputeDeadlineAt: null,
    ...overrides,
  };
}

describe('人工派单（B-11/B-22）', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(() => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
  });

  it('无 token 返回 401', async () => {
    const res = await request(app).get('/api/v1/orders?status=PENDING_ACCEPT&timeout=true');
    expect(res.status).toBe(401);
  });

  it('CHILD 角色查询超时单返回 403', async () => {
    const res = await request(app)
      .get('/api/v1/orders?status=PENDING_ACCEPT&timeout=true')
      .set('Authorization', `Bearer ${loginAs('CHILD', CHILD_ID)}`);
    expect(res.status).toBe(403);
  });

  it('OPS 能查到超时单，且响应不含 audioRef/asrText', async () => {
    await platform.orderStore.insert(makeOrder());
    const res = await request(app)
      .get('/api/v1/orders?status=PENDING_ACCEPT&timeout=true')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.page).toBe(1);
    expect(res.body.pageSize).toBe(20);
    const item = res.body.items[0] as Record<string, unknown>;
    expect(item.id).toBe('ord_dispatch_1');
    // OPS 可见完整地址与联系方式，但语音字段必须剔除（G-19 精神）
    expect(item.address).toBe('上海市浦东新区世纪大道 100 号 101 室');
    expect(item).not.toHaveProperty('audioRef');
    expect(item).not.toHaveProperty('asrText');
    expect(Number(item.timeoutMinutes)).toBeGreaterThanOrEqual(5);
  });

  it('assign 成功：状态变 ACCEPTED 且写入 MANUAL_ASSIGN 审计', async () => {
    await platform.orderStore.insert(makeOrder());
    platform.providers.register({ id: PROVIDER_ID, displayName: '李师傅' });
    const res = await request(app)
      .post('/api/v1/orders/ord_dispatch_1/assign')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ providerId: PROVIDER_ID });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ACCEPTED');
    expect(res.body.serviceProvider).toBe(PROVIDER_ID);

    const stored = await platform.orderStore.findById('ord_dispatch_1');
    expect(stored?.status).toBe('ACCEPTED');
    expect(stored?.providerId).toBe(PROVIDER_ID);
    expect(
      platform.ops.audits.some(
        (audit) =>
          audit.action === 'MANUAL_ASSIGN' &&
          audit.targetId === 'ord_dispatch_1' &&
          (audit.details as Record<string, unknown> | undefined)?.providerId === PROVIDER_ID,
      ),
    ).toBe(true);
  });

  it('重复 assign 返回 409', async () => {
    await platform.orderStore.insert(makeOrder());
    platform.providers.register({ id: PROVIDER_ID });
    const first = await request(app)
      .post('/api/v1/orders/ord_dispatch_1/assign')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ providerId: PROVIDER_ID });
    expect(first.status).toBe(200);

    const second = await request(app)
      .post('/api/v1/orders/ord_dispatch_1/assign')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ providerId: PROVIDER_ID });
    expect(second.status).toBe(409);
  });

  it('assign 不存在的接单人返回 404', async () => {
    await platform.orderStore.insert(makeOrder());
    const res = await request(app)
      .post('/api/v1/orders/ord_dispatch_1/assign')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ providerId: 'provider_missing' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('PROVIDER_NOT_FOUND');
  });

  it('GET /providers?online=true 返回在线接单人', async () => {
    platform.providers.register({ id: 'p_online', displayName: '在线师傅', rating: 4.8, serviceAreas: ['浦东'] });
    platform.providers.register({ id: 'p_offline', displayName: '离线师傅', online: false });
    const res = await request(app)
      .get('/api/v1/providers?online=true')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      id: 'p_online',
      displayName: '在线师傅',
      online: true,
      rating: 4.8,
      serviceAreas: ['浦东'],
    });
  });
});
