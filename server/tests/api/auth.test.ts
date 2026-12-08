import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, createInMemoryPlatform, type InMemoryPlatform } from '../helpers/inMemoryPlatform';
import { expiredToken, loginAs } from '../helpers/auth';
import type { ActorRole } from '../../src/domain/actor';

/**
 * JWT 鉴权测试：验证服务端不再信任 x-role / x-user-id，且 token 校验严格。
 * @rule B-15 身份只能来自签名 token
 * @rule B-16 验签失败/过期一律拒绝
 */

const ROLE_PATH = '/api/v1/orders';

/** 构造一笔 DISPUTED 订单，供 OPS 裁决接口使用（走真实状态机逐级迁移）。 */
async function seedDisputedOrder(platform: InMemoryPlatform): Promise<string> {
  const created = await platform.orderService.createOrder(
    { role: 'OPS', userId: 'ops_seed' },
    {
      elderId: 'elder_auth_1',
      category: '陪诊',
      categoryConfidence: 1,
      estimatedMinutes: 60,
      difficulty: 1,
      distanceKm: 0,
      notifiedElder: false,
      scheduleType: 'IMMEDIATE',
      appointmentFee: 0,
    },
  );
  const orderId = String(created.id);
  const path = [
    'PENDING_ACCEPT',
    'ACCEPTED',
    'DEPARTED',
    'ARRIVED',
    'IN_SERVICE',
    'PENDING_CONFIRM',
    'DISPUTED',
  ] as const;
  for (const status of path) {
    await platform.orderStore.transition(orderId, status, {}, { role: 'OPS', userId: 'ops_seed' });
  }
  return orderId;
}

describe('JWT 鉴权', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(() => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
  });

  it('无 token 访问业务接口返回 401 UNAUTHORIZED', async () => {
    const res = await request(app).get(ROLE_PATH);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
  });

  it('伪造 x-role: OPS 但无 Bearer token 仍返回 401', async () => {
    const res = await request(app)
      .get(ROLE_PATH)
      .set({ 'x-role': 'OPS', 'x-user-id': 'hacker' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
  });

  it('伪造/篡改 token 返回 401 TOKEN_INVALID', async () => {
    const invalid = await request(app)
      .get(ROLE_PATH)
      .set('Authorization', 'Bearer not-a-jwt');
    expect(invalid.status).toBe(401);
    expect(invalid.body.code).toBe('TOKEN_INVALID');

    const valid = loginAs('OPS', 'ops_tamper');
    const tampered = `${valid.slice(0, -3)}abc`;
    const res = await request(app).get(ROLE_PATH).set('Authorization', `Bearer ${tampered}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('TOKEN_INVALID');
  });

  it('过期 token 返回 401 TOKEN_INVALID', async () => {
    const res = await request(app)
      .get(ROLE_PATH)
      .set('Authorization', `Bearer ${expiredToken('OPS', 'ops_expired')}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('TOKEN_INVALID');
  });

  it('合法 OPS token 可成功访问 OPS 裁决接口', async () => {
    const orderId = await seedDisputedOrder(platform);
    const res = await request(app)
      .post(`${ROLE_PATH}/${orderId}/resolve`)
      .set('Authorization', `Bearer ${loginAs('OPS', 'ops_auth_1')}`)
      .send({ decision: 'COMPLETE' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('COMPLETED');
  });

  it('PROVIDER token 访问 OPS 裁决接口返回 403', async () => {
    const res = await request(app)
      .post(`${ROLE_PATH}/any-order/resolve`)
      .set('Authorization', `Bearer ${loginAs('PROVIDER', 'provider_auth_1')}`)
      .send({ decision: 'COMPLETE' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ROLE_FORBIDDEN');
  });

  it('wx-login 签发的 token 可访问受保护接口，且载荷含 userId/role', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/wx-login')
      .send({ code: 'auth-login-code', role: 'CHILD', userId: 'child_auth_1' });
    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.token).toBe('string');
    expect(loginRes.body.userId).toBe('child_auth_1');
    expect(loginRes.body.role).toBe('CHILD');

    const body = JSON.parse(
      Buffer.from(loginRes.body.token.split('.')[1], 'base64url').toString('utf8'),
    ) as { userId: string; role: ActorRole };
    expect(body.userId).toBe('child_auth_1');
    expect(body.role).toBe('CHILD');

    const protectedRes = await request(app)
      .get(ROLE_PATH)
      .set('Authorization', `Bearer ${loginRes.body.token}`);
    expect(protectedRes.status).toBe(200);
  });
});
