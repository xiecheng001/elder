import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import type { Express } from 'express';
import { createApp, createInMemoryPlatform, type InMemoryPlatform } from '../helpers/inMemoryPlatform';
import { expiredToken, loginAs } from '../helpers/auth';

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
});

describe('真实多端登录', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(() => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
  });

  it('发送验证码写入 Redis，phone-otp 自动注册并签发可访问受保护接口的 token', async () => {
    const send = await request(app)
      .post('/api/v1/auth/sms/send')
      .send({ phone: '13800000001' });
    expect(send.status).toBe(200);
    expect(send.body.expiresIn).toBe(300);
    expect(await platform.kv.get('sms:code:13800000001')).toBe('123456');

    const login = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000001', otp: '123456', role: 'CHILD' });
    expect(login.status).toBe(200);
    expect(typeof login.body.token).toBe('string');
    expect(login.body.user.role).toBe('CHILD');
    expect(platform.users.all()).toHaveLength(1);

    const protectedRes = await request(app)
      .get(ROLE_PATH)
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(protectedRes.status).toBe(200);
  });

  it('验证码错误返回 400，未发送验证码返回 OTP_EXPIRED', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000002' });
    const wrong = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000002', otp: '000000', role: 'CHILD' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('OTP_INVALID');

    const expired = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000003', otp: '123456', role: 'CHILD' });
    expect(expired.status).toBe(400);
    expect(expired.body.code).toBe('OTP_EXPIRED');
  });

  it('同一手机号 60 秒内重复发送返回 429', async () => {
    const first = await request(app)
      .post('/api/v1/auth/sms/send')
      .send({ phone: '13800000004' });
    expect(first.status).toBe(200);
    const second = await request(app)
      .post('/api/v1/auth/sms/send')
      .send({ phone: '13800000004' });
    expect(second.status).toBe(429);
    expect(second.body.code).toBe('SMS_TOO_FREQUENT');
  });

  it('验证码一次性消费：重复登录返回 OTP_EXPIRED', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000005' });
    const first = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000005', otp: '123456', role: 'PROVIDER' });
    expect(first.status).toBe(200);
    const second = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000005', otp: '123456', role: 'PROVIDER' });
    expect(second.status).toBe(400);
    expect(second.body.code).toBe('OTP_EXPIRED');
  });

  it('密码登录：bcrypt 校验通过签发 token，密码错误返回 401', async () => {
    const now = Date.now();
    await platform.users.insert({
      id: 'user_pwd_1',
      phone: '13800000006',
      passwordHash: await bcrypt.hash('secret123', 4),
      wxUnionid: null,
      wxOpenid: null,
      role: 'PROVIDER',
      createdAt: now,
      updatedAt: now,
    });

    const ok = await request(app)
      .post('/api/v1/auth/login/password')
      .send({ phone: '13800000006', password: 'secret123' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('PROVIDER');

    const bad = await request(app)
      .post('/api/v1/auth/login/password')
      .send({ phone: '13800000006', password: 'wrong-password' });
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('微信登录走 binding 闭环：绑定手机号后需选身份，set-role 后再次登录直接签发 token', async () => {
    // 小程序端不声明角色，绑定后由身份选择页写入
    const wx = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({ code: 'wx-code-bind', platform: 'MINIPROGRAM' });
    expect(wx.status).toBe(200);
    expect(wx.body.needsBinding).toBe(true);
    expect(typeof wx.body.bindingToken).toBe('string');

    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000007' });
    const bind = await request(app)
      .post('/api/v1/auth/bind-phone')
      .send({ bindingToken: wx.body.bindingToken, phone: '13800000007', otp: '123456' });
    expect(bind.status).toBe(200);
    expect(bind.body.user.phone).toBe('13800000007');
    expect(bind.body.needsRoleSelection).toBe(true);
    expect(typeof bind.body.token).toBe('string');

    const setRole = await request(app)
      .post('/api/v1/auth/set-role')
      .set('Authorization', `Bearer ${bind.body.token}`)
      .send({ role: 'PROVIDER' });
    expect(setRole.status).toBe(200);
    expect(setRole.body.role).toBe('PROVIDER');

    const again = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({ code: 'wx-code-bind', platform: 'MINIPROGRAM' });
    expect(again.status).toBe(200);
    expect(again.body.needsBinding).toBeUndefined();
    expect(again.body.role).toBe('PROVIDER');
    expect(typeof again.body.token).toBe('string');
  });

  it('微信一键登录携带 phoneCode：新用户返回 needsRoleSelection，set-role 后按角色签发', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({
        code: 'wx-one-tap-code',
        phoneCode: 'phone:13800000012',
        platform: 'MINIPROGRAM',
      });
    expect(login.status).toBe(200);
    expect(login.body.needsRoleSelection).toBe(true);
    expect(login.body.user.phone).toBe('13800000012');
    expect(typeof login.body.token).toBe('string');

    // 未选身份的 token 不能访问业务接口
    const blocked = await request(app)
      .get(ROLE_PATH)
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(blocked.status).toBe(401);

    const setRole = await request(app)
      .post('/api/v1/auth/set-role')
      .set('Authorization', `Bearer ${login.body.token}`)
      .send({ role: 'CHILD' });
    expect(setRole.status).toBe(200);
    expect(setRole.body.role).toBe('CHILD');

    const protectedRes = await request(app)
      .get(ROLE_PATH)
      .set('Authorization', `Bearer ${setRole.body.token}`);
    expect(protectedRes.status).toBe(200);

    // 老用户：同一微信 + 同一手机号再次一键登录，直接返回 token 与角色
    const relogin = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({
        code: 'wx-one-tap-code',
        phoneCode: 'phone:13800000012',
        platform: 'MINIPROGRAM',
      });
    expect(relogin.status).toBe(200);
    expect(relogin.body.role).toBe('CHILD');
    expect(relogin.body.needsRoleSelection).toBeUndefined();
  });

  it('微信一键登录降级：手机号 + 验证码直接登录，未选身份返回 needsRoleSelection', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000014' });
    const login = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({
        code: 'wx-sms-fallback',
        platform: 'MINIPROGRAM',
        phone: '13800000014',
        otp: '123456',
      });
    expect(login.status).toBe(200);
    expect(login.body.needsRoleSelection).toBe(true);
    expect(login.body.user.phone).toBe('13800000014');

    const setRole = await request(app)
      .post('/api/v1/auth/set-role')
      .set('Authorization', `Bearer ${login.body.token}`)
      .send({ role: 'ELDER' });
    expect(setRole.status).toBe(200);
    expect(setRole.body.role).toBe('ELDER');

    // 老用户：手机号已入账，仅凭微信 code 再次登录即直接返回角色
    const relogin = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({ code: 'wx-sms-fallback', platform: 'MINIPROGRAM' });
    expect(relogin.status).toBe(200);
    expect(relogin.body.role).toBe('ELDER');
    expect(relogin.body.needsRoleSelection).toBeUndefined();
  });

  it('微信一键登录降级：验证码错误返回 400，缺验证码被参数校验拒绝', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000015' });
    const wrong = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({
        code: 'wx-sms-wrong',
        platform: 'MINIPROGRAM',
        phone: '13800000015',
        otp: '000000',
      });
    expect(wrong.status).toBe(400);

    const missing = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({ code: 'wx-sms-wrong', platform: 'MINIPROGRAM', phone: '13800000015' });
    expect(missing.status).toBe(400);
  });

  it('set-role 拒绝 OPS 与无 token 请求', async () => {    const anonymous = await request(app).post('/api/v1/auth/set-role').send({ role: 'CHILD' });
    expect(anonymous.status).toBe(401);

    const login = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({ code: 'wx-role-ops', phoneCode: 'phone:13800000013', platform: 'MINIPROGRAM' });
    const ops = await request(app)
      .post('/api/v1/auth/set-role')
      .set('Authorization', `Bearer ${login.body.token}`)
      .send({ role: 'OPS' });
    expect(ops.status).toBe(400);
  });

  it('bind-phone 携带伪造 bindingToken 返回 401', async () => {
    const res = await request(app)
      .post('/api/v1/auth/bind-phone')
      .send({ bindingToken: 'not-a-token', phone: '13800000008', otp: '123456' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('BINDING_TOKEN_INVALID');
  });

  it('注册：phone-otp 同传密码后可直接用密码登录', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000010' });
    const register = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000010', otp: '123456', role: 'CHILD', password: 'register-pass' });
    expect(register.status).toBe(200);
    expect(register.body.user.phone).toBe('13800000010');

    const login = await request(app)
      .post('/api/v1/auth/login/password')
      .send({ phone: '13800000010', password: 'register-pass' });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('CHILD');
  });
});
