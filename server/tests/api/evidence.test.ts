import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { OrderRecord } from '../../src/domain/order';
import {
  createApp,
  createInMemoryPlatform,
  type InMemoryPlatform,
} from '../helpers/inMemoryPlatform';
import { authHeader, loginAs } from '../helpers/auth';

/**
 * 履约证据上传：FORM（OSS POST policy）与 PUT（预签名 URL）双协议。
 * @rule B-20 证据仅接单人/运营可写，key 限定 evidence/<orderId>/，直传后服务端校验
 */

const ORDER_ID = 'ord_evidence_1';
const PROVIDER_ID = 'provider_evidence_1';
const CHILD_ID = 'child_evidence_1';
const OPS_ID = 'ops_evidence_1';
const ELDER_ID = 'elder_evidence_1';

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = Date.now();
  return {
    id: ORDER_ID,
    deviceEventId: null,
    elderId: ELDER_ID,
    childId: CHILD_ID,
    providerId: PROVIDER_ID,
    status: 'IN_SERVICE',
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
    completionType: 'MEDICAL',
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
    audioRef: 'audio/ord_evidence_1/voice.opus',
    asrText: '老人说要去医院复查',
    childNote: '请多照顾老人',
    displayName: '张奶奶',
    isPaid: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
    acceptedAt: now,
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

describe('履约证据上传（B-20）', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(async () => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
    await platform.orderStore.insert(makeOrder());
  });

  function presign(body: Record<string, unknown>, role: 'PROVIDER' | 'OPS' | 'CHILD' = 'PROVIDER') {
    const userId = role === 'PROVIDER' ? PROVIDER_ID : role === 'OPS' ? OPS_ID : CHILD_ID;
    return request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence/presign`)
      .set(authHeader(role, userId))
      .send(body);
  }

  it('FORM 返回 action + policy/signature，且 key 前缀限定在 evidence/<orderId>/', async () => {
    const res = await presign({ contentType: 'image/jpeg', fileName: 'report.jpg', uploadType: 'FORM' });
    expect(res.status).toBe(200);
    expect(res.body.uploadType).toBe('FORM');
    expect(res.body.method).toBe('POST');
    expect(String(res.body.action)).toMatch(/^https:\/\/.+/);
    expect(res.body.fields.key).toBe(res.body.objectKey);
    expect(String(res.body.objectKey).startsWith(`evidence/${ORDER_ID}/`)).toBe(true);
    expect(res.body.fields.success_action_status).toBe('200');
    expect(typeof res.body.fields.signature).toBe('string');
    expect(res.body.fields.signature.length).toBeGreaterThan(0);

    const policy = JSON.parse(Buffer.from(res.body.fields.policy, 'base64').toString('utf8')) as {
      expiration: string;
      conditions: unknown[][];
    };
    expect(Date.parse(policy.expiration)).toBeGreaterThan(Date.now());
    expect(policy.conditions).toContainEqual(['starts-with', '$key', `evidence/${ORDER_ID}/`]);
    expect(policy.conditions).toContainEqual(['content-length-range', 0, 10 * 1024 * 1024]);
  });

  it('PUT 返回预签名 url 与 Content-Type 头，默认模式兼容旧调用', async () => {
    const explicit = await presign({ contentType: 'image/png', fileName: 'a.png', uploadType: 'PUT' });
    expect(explicit.status).toBe(200);
    expect(explicit.body.uploadType).toBe('PUT');
    expect(explicit.body.method).toBe('PUT');
    expect(String(explicit.body.url)).toMatch(/^https:\/\/.+/);
    expect(explicit.body.headers['Content-Type']).toBe('image/png');
    expect(String(explicit.body.objectKey).startsWith(`evidence/${ORDER_ID}/`)).toBe(true);

    const legacy = await presign({ contentType: 'image/jpeg', fileName: 'legacy.jpg' });
    expect(legacy.status).toBe(200);
    expect(legacy.body.uploadType).toBe('PUT');
  });

  it('非法 uploadType 返回 400', async () => {
    const res = await presign({ contentType: 'image/jpeg', uploadType: 'PATCH' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('无 token 返回 401', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence/presign`)
      .send({ contentType: 'image/jpeg', uploadType: 'FORM' });
    expect(res.status).toBe(401);
  });

  it('未绑定子女不可上传（B-20/B-24）', async () => {
    const presignRes = await presign({ contentType: 'image/jpeg', uploadType: 'FORM' }, 'CHILD');
    expect(presignRes.status).toBe(403);

    const confirmRes = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence`)
      .set(authHeader('CHILD', CHILD_ID))
      .send({ objectKey: `evidence/${ORDER_ID}/x.jpg`, uploadType: 'FORM' });
    expect(confirmRes.status).toBe(403);
  });

  it('已绑定子女也不能上传证据（履约方仅接单人）', async () => {
    await platform.bindings.upsert(ELDER_ID, CHILD_ID, false);
    const res = await presign({ contentType: 'image/jpeg', uploadType: 'FORM' }, 'CHILD');
    expect(res.status).toBe(403);
  });

  it('OPS 也不能代上传证据', async () => {
    const res = await presign({ contentType: 'image/jpeg', uploadType: 'PUT' }, 'OPS');
    expect(res.status).toBe(403);
  });

  it('子女不能调用完成服务接口', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/complete`)
      .set(authHeader('CHILD', CHILD_ID))
      .send({ completionType: 'ERRAND', actualMinutes: 30, conditionNote: '测试' });
    expect(res.status).toBe(403);
  });

  it('objectKey 不属于该订单返回 400', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send({ objectKey: 'evidence/other-order/x.jpg', uploadType: 'FORM' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('EVIDENCE_KEY_INVALID');
  });

  it('对象不存在返回 400 OBJECT_NOT_FOUND', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send({ objectKey: `evidence/${ORDER_ID}/missing.jpg`, uploadType: 'FORM' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('OBJECT_NOT_FOUND');
  });

  it('FORM 未回传 size 时由服务端 head 补齐并只落 objectKey', async () => {
    const presignRes = await presign({ contentType: 'image/jpeg', fileName: 'ok.jpg', uploadType: 'FORM' });
    const objectKey = String(presignRes.body.objectKey);
    platform.oss.registerMockObject(objectKey, 2048, 'image/jpeg');

    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send({ objectKey, uploadType: 'FORM' });
    expect(res.status).toBe(201);
    expect(res.body.objectKey).toBe(objectKey);
    expect(res.body.sizeBytes).toBe(2048);
    expect(res.body.contentType).toBe('image/jpeg');

    expect(platform.ops.evidence).toHaveLength(1);
    expect(platform.ops.evidence[0].objectKey).toBe(objectKey);
  });

  it('超过 10MB 的对象返回 400', async () => {
    const objectKey = `evidence/${ORDER_ID}/too-big.jpg`;
    platform.oss.registerMockObject(objectKey, 10 * 1024 * 1024 + 1, 'image/jpeg');
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence`)
      .set(authHeader('PROVIDER', PROVIDER_ID))
      .send({ objectKey, uploadType: 'PUT' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('EVIDENCE_SIZE_INVALID');
  });

  it('token 无效时拒绝', async () => {
    const res = await request(app)
      .post(`/api/v1/orders/${ORDER_ID}/evidence/presign`)
      .set('Authorization', `Bearer ${loginAs('PROVIDER', PROVIDER_ID)}x`)
      .send({ contentType: 'image/jpeg' });
    expect(res.status).toBe(401);
  });
});
