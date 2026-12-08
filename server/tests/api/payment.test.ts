import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, createInMemoryPlatform, type InMemoryPlatform } from '../helpers/inMemoryPlatform';
import { loginAs } from '../helpers/auth';

/**
 * 支付预下单路由：验证 platform 枚举校验与多端返回结构。
 * @rule M-06 支付参数按端返回，订单归属仍由 OrderService 校验
 */

const ELDER_ID = 'elder_pay_1';
const CHILD_ID = 'child_pay_1';

/** 建一笔待支付订单（子女已绑定老人），供支付接口使用。 */
async function seedPendingPayOrder(platform: InMemoryPlatform): Promise<string> {
  await platform.bindings.upsert(ELDER_ID, CHILD_ID, false);
  const created = await platform.orderService.createOrder(
    { role: 'CHILD', userId: CHILD_ID },
    {
      elderId: ELDER_ID,
      category: '陪诊',
      categoryConfidence: 1,
      estimatedMinutes: 60,
      difficulty: 1,
      distanceKm: 0,
      paidBy: 'CHILD',
      notifiedElder: true,
      scheduleType: 'IMMEDIATE',
      appointmentFee: 0,
    },
  );
  return String(created.id);
}

describe('支付预下单多端适配（M-06）', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(() => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
  });

  it('非法 platform 返回 400', async () => {
    const orderId = await seedPendingPayOrder(platform);
    const res = await request(app)
      .post(`/api/v1/orders/${orderId}/pay/prepay`)
      .set('Authorization', `Bearer ${loginAs('CHILD', CHILD_ID)}`)
      .send({ platform: 'WECHAT' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('H5 返回 mweb_url 且携带 outTradeNo', async () => {
    const orderId = await seedPendingPayOrder(platform);
    const res = await request(app)
      .post(`/api/v1/orders/${orderId}/pay/prepay`)
      .set('Authorization', `Bearer ${loginAs('CHILD', CHILD_ID)}`)
      .send({ platform: 'H5' });
    expect(res.status).toBe(200);
    expect(res.body.platform).toBe('H5');
    expect(res.body.outTradeNo).toBeTruthy();
    expect(String(res.body.mweb_url).startsWith('https://wx.tenpay.com/mock')).toBe(true);
    expect(String(res.body.mweb_url)).toContain(res.body.outTradeNo);
  });

  it('MINIPROGRAM 返回 paySign；未传 platform 默认小程序', async () => {
    const orderId = await seedPendingPayOrder(platform);
    const res = await request(app)
      .post(`/api/v1/orders/${orderId}/pay/prepay`)
      .set('Authorization', `Bearer ${loginAs('CHILD', CHILD_ID)}`)
      .send({ openid: 'openid_child_pay' });
    expect(res.status).toBe(200);
    expect(res.body.platform).toBe('MINIPROGRAM');
    expect(res.body.prepay.paySign).toMatch(/^[0-9a-f]+$/);
  });
});
