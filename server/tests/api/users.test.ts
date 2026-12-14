import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, createInMemoryPlatform, type InMemoryPlatform } from '../helpers/inMemoryPlatform';

/**
 * GET /api/v1/users/me：H5 个人中心读取当前账号资料。
 * @rule B-15 身份只从 Bearer token 解析
 */

const ME = '/api/v1/users/me';

describe('用户资料接口', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(() => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
  });

  it('验证码登录后返回手机号与身份', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800000201' });
    const login = await request(app)
      .post('/api/v1/auth/login/phone-otp')
      .send({ phone: '13800000201', otp: '123456', role: 'CHILD' });

    const me = await request(app)
      .get(ME)
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.phone).toBe('13800000201');
    expect(me.body.role).toBe('CHILD');
    expect(typeof me.body.id).toBe('string');
  });

  it('未选身份的 token 也能读取资料，role 为 null', async () => {
    const login = await request(app)
      .post('/api/v1/auth/login/wechat')
      .send({ code: 'me-wx-pending', phoneCode: 'phone:13800000202', platform: 'MINIPROGRAM' });
    expect(login.body.needsRoleSelection).toBe(true);

    const me = await request(app)
      .get(ME)
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.phone).toBe('13800000202');
    expect(me.body.role).toBeNull();
  });

  it('缺少 token 返回 401', async () => {
    const res = await request(app).get(ME);
    expect(res.status).toBe(401);
  });
});
