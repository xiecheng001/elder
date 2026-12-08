import { describe, expect, it } from 'vitest';
import { MockPaymentAdapter } from '../../src/infra/payment';

describe('Mock 支付适配器（M-06/B-14）', () => {
  it('MINIPROGRAM 返回小程序可消费的 prepay 字段', async () => {
    const payment = new MockPaymentAdapter({ now: () => 1_700_000_000_000 });
    const result = await payment.createPrepay({
      orderId: 'ord_1',
      amount: 100,
      platform: 'MINIPROGRAM',
    });
    expect(result.platform).toBe('MINIPROGRAM');
    if (result.platform !== 'MINIPROGRAM') throw new Error('expected MINIPROGRAM');
    expect(result.outTradeNo).toBeTruthy();
    expect(result.timeStamp).toMatch(/^\d+$/);
    expect(result.nonceStr.length).toBeGreaterThan(0);
    expect(result.package).toContain('prepay_id');
    expect(result.signType).toBe('RSA');
    expect(result.paySign).toMatch(/^[0-9a-f]+$/);
  });

  it('H5 返回可跳转的 mweb_url 且携带 outTradeNo', async () => {
    const payment = new MockPaymentAdapter({ now: () => 1_700_000_000_000 });
    const result = await payment.createPrepay({
      orderId: 'ord_h5',
      amount: 80,
      platform: 'H5',
    });
    expect(result.platform).toBe('H5');
    if (result.platform !== 'H5') throw new Error('expected H5');
    expect(result.outTradeNo).toBeTruthy();
    expect(result.mweb_url.startsWith('https://wx.tenpay.com/mock')).toBe(true);
    expect(result.mweb_url).toContain(result.outTradeNo);
  });

  it('APP 返回三方调起参数', async () => {
    const payment = new MockPaymentAdapter({ now: () => 1_700_000_000_000 });
    const result = await payment.createPrepay({
      orderId: 'ord_app',
      amount: 60,
      platform: 'APP',
    });
    expect(result.platform).toBe('APP');
    if (result.platform !== 'APP') throw new Error('expected APP');
    expect(result.outTradeNo).toBeTruthy();
    expect(result.appid.length).toBeGreaterThan(0);
    expect(result.partnerid.length).toBeGreaterThan(0);
    expect(result.prepayid.length).toBeGreaterThan(0);
    expect(result.package).toBe('Sign=WXPay');
    expect(result.noncestr.length).toBeGreaterThan(0);
    expect(result.timestamp).toMatch(/^\d+$/);
    expect(result.sign).toMatch(/^[0-9a-f]+$/);
  });

  it('三种 platform 的 outTradeNo 全局唯一', async () => {
    // 固定 now 与 nonce，验证唯一性仅由内部自增序号保证
    const payment = new MockPaymentAdapter({
      now: () => 1_700_000_000_000,
      nonce: () => 'fixednonce',
    });
    const results = await Promise.all([
      payment.createPrepay({ orderId: 'ord_u', amount: 10, platform: 'MINIPROGRAM' }),
      payment.createPrepay({ orderId: 'ord_u', amount: 10, platform: 'H5' }),
      payment.createPrepay({ orderId: 'ord_u', amount: 10, platform: 'APP' }),
      payment.createPrepay({ orderId: 'ord_u', amount: 10, platform: 'MINIPROGRAM' }),
    ]);
    const outTradeNos = results.map((item) => item.outTradeNo);
    expect(new Set(outTradeNos).size).toBe(outTradeNos.length);
  });

  it('同一 outTradeNo 重复回调只推进一次', async () => {
    const advanced: string[] = [];
    const payment = new MockPaymentAdapter({
      now: () => 1_700_000_000_000,
      onPaid: async (orderId) => {
        advanced.push(orderId);
      },
    });
    const prepay = await payment.createPrepay({
      orderId: 'ord_1',
      amount: 100,
      platform: 'MINIPROGRAM',
    });

    const first = await payment.handleCallback({ outTradeNo: prepay.outTradeNo, result: 'SUCCESS' });
    expect(first.applied).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(advanced).toEqual(['ord_1']);

    const second = await payment.handleCallback({ outTradeNo: prepay.outTradeNo, result: 'SUCCESS' });
    expect(second.applied).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(advanced).toEqual(['ord_1']);
  });

  it('失败回调不推进订单', async () => {
    const advanced: string[] = [];
    const payment = new MockPaymentAdapter({
      now: () => 1_700_000_000_000,
      onPaid: async (orderId) => {
        advanced.push(orderId);
      },
    });
    const prepay = await payment.createPrepay({
      orderId: 'ord_2',
      amount: 50,
      platform: 'MINIPROGRAM',
    });
    const result = await payment.handleCallback({ outTradeNo: prepay.outTradeNo, result: 'FAIL' });
    expect(result.applied).toBe(true);
    expect(advanced).toEqual([]);
  });

  it('退款返回金额且不可为负', async () => {
    const payment = new MockPaymentAdapter({ now: () => 1_700_000_000_000 });
    const refund = await payment.refund('ord_1', 80, 'USER_CANCEL');
    expect(refund.amount).toBe(80);
    expect(refund.status).toBe('SUCCESS');
    await expect(payment.refund('ord_1', -1, 'BAD')).rejects.toThrow();
  });
});
