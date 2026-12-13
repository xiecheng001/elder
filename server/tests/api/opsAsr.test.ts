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
 * ASR 人工复核闭环（G-19/G-27）。
 * 覆盖低置信度过滤、ASR 访问审计、类别修正与重新入池、操作人校验。
 */

const CHILD_ID = 'child_asr_1';
const ELDER_ID = 'elder_asr_1';
const OPS_ID = 'ops_asr_1';

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = Date.now();
  return {
    id: 'ord_asr_low',
    deviceEventId: null,
    elderId: ELDER_ID,
    childId: CHILD_ID,
    providerId: null,
    status: 'PENDING_ACCEPT',
    category: '陪诊',
    categoryConfidence: 0.3,
    serviceTask: null,
    priceRef: 100,
    priceFinal: 100,
    priceReason: null,
    paidBy: 'CHILD',
    elderAuthorizedVoice: true,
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
    audioRef: 'audio/ord_asr_low/voice.opus',
    asrText: '老人说要去医院拿药',
    childNote: null,
    displayName: '张奶奶',
    isPaid: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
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

describe('ASR 人工复核（G-19/G-27）', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(async () => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
    await platform.orderStore.insert(makeOrder());
    await platform.orderStore.insert(
      makeOrder({ id: 'ord_asr_high', categoryConfidence: 0.8, asrText: '高置信度文本' }),
    );
  });

  it('asrConfidence 只返回置信度低于阈值的订单（三种写法等价）', async () => {
    for (const expression of ['<0.5', '0.5', 'lt:0.5']) {
      const res = await request(app)
        .get('/api/v1/orders')
        .query({ asrConfidence: expression })
        .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].id).toBe('ord_asr_low');
    }
  });

  it('OPS 查看 ASR 全文时写 VIEW_ASR 审计', async () => {
    const res = await request(app)
      .get('/api/v1/orders')
      .query({ asrConfidence: 'lt:0.5' })
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`);
    expect(res.status).toBe(200);
    expect(res.body.items[0].asrText).toBe('老人说要去医院拿药');
    // 音频对象 key 不下发，录音通过签名 URL 单独获取
    expect(res.body.items[0]).not.toHaveProperty('audioRef');
    expect(
      platform.ops.audits.some(
        (audit) => audit.action === 'VIEW_ASR' && audit.targetId === 'ord_asr_low',
      ),
    ).toBe(true);
  });

  it('OPS 获取订单录音会写 VIEW_AUDIO 审计', async () => {
    const res = await request(app)
      .get('/api/v1/orders/ord_asr_low/audio')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`);
    expect(res.status).toBe(200);
    expect(String(res.body.url)).toContain('mock-oss.local');
    expect(
      platform.ops.audits.some(
        (audit) => audit.action === 'VIEW_AUDIO' && audit.targetId === 'ord_asr_low',
      ),
    ).toBe(true);
  });

  it('PUT category 成功：置信度置 1、保持 PENDING_ACCEPT、重新入池并写审计', async () => {
    const res = await request(app)
      .put('/api/v1/orders/ord_asr_low/category')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ category: '代取药', operatorId: OPS_ID });
    expect(res.status).toBe(200);
    expect(res.body.category).toBe('代取药');
    expect(res.body.categoryConfidence).toBe(1);
    expect(res.body.status).toBe('PENDING_ACCEPT');
    expect(res.body.serviceProvider).toBeNull();

    const stored = await platform.orderStore.findById('ord_asr_low');
    expect(stored?.category).toBe('代取药');
    expect(stored?.categoryConfidence).toBe(1);
    // dispatch_pool 新增一条重新派单记录
    expect(platform.ops.dispatch.filter((item) => item.orderId === 'ord_asr_low')).toHaveLength(1);
    expect(
      platform.ops.audits.some(
        (audit) =>
          audit.action === 'UPDATE_CATEGORY' &&
          audit.targetId === 'ord_asr_low' &&
          (audit.details as Record<string, unknown> | undefined)?.newCategory === '代取药',
      ),
    ).toBe(true);
  });

  it('operatorId 与 token 不符返回 403', async () => {
    const res = await request(app)
      .put('/api/v1/orders/ord_asr_low/category')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ category: '代取药', operatorId: 'ops_other' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('OPERATOR_MISMATCH');
  });

  it('非法 category 返回 400', async () => {
    const res = await request(app)
      .put('/api/v1/orders/ord_asr_low/category')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ category: '不存在的类别', operatorId: OPS_ID });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('已完成订单修正类别返回 409', async () => {
    await platform.orderStore.insert(makeOrder({ id: 'ord_asr_done', status: 'COMPLETED' }));
    const res = await request(app)
      .put('/api/v1/orders/ord_asr_done/category')
      .set('Authorization', `Bearer ${loginAs('OPS', OPS_ID)}`)
      .send({ category: '代取药', operatorId: OPS_ID });
    expect(res.status).toBe(409);
  });
});
