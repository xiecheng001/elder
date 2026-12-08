import { createHash, randomUUID } from 'node:crypto';
import type {
  AppPrepayPort,
  CreatePrepayCommand,
  H5PrepayPort,
  MiniProgramPrepayPort,
  PrepayParamsPort,
  PrepayResultPort,
} from '../../domain/ports';

/**
 * 微信支付适配器 + Mock 实现。
 * @rule M-06 统一支付接口：createPrepay / handleCallback / refund / close
 * @rule B-16 真实支付凭据仅来自环境变量，当前为 Mock
 */

export type PaymentResultStatus = 'SUCCESS' | 'FAIL';

export type { PaymentPlatform } from '../../domain/ports';
export type PrepayParams = PrepayParamsPort;
export type CreatePrepayResult = PrepayResultPort;
export type CreatePrepayInput = CreatePrepayCommand;

export interface PaymentCallbackPayload {
  outTradeNo: string;
  result: PaymentResultStatus;
}

export interface PaymentCallbackResult {
  outTradeNo: string;
  orderId: string | null;
  result: PaymentResultStatus;
  /** true 表示本次回调真正推进了业务；重复回调为 false */
  applied: boolean;
  duplicate: boolean;
}

export interface RefundResult {
  refundId: string;
  orderId: string;
  amount: number;
  status: 'SUCCESS';
}

export interface PaymentAdapter {
  createPrepay(input: CreatePrepayInput): Promise<CreatePrepayResult>;
  handleCallback(payload: PaymentCallbackPayload): Promise<PaymentCallbackResult>;
  refund(orderId: string, amount: number, reason: string): Promise<RefundResult>;
  close(orderId: string): Promise<{ closed: boolean }>;
}

export interface MockPaymentOptions {
  now?: () => number;
  nonce?: () => string;
  onPaid?: (orderId: string) => Promise<void>;
  resolveOrderId?: (outTradeNo: string) => Promise<string | null>;
}

/**
 * Mock 支付：返回可被小程序消费的假 prepay 参数，并在本地回调时幂等推进订单。
 * TODO: 接入真实微信支付（统一下单 / 回调验签 / 退款 / 关单），替换本类实现。
 */
export class MockPaymentAdapter implements PaymentAdapter {
  private readonly now: () => number;
  private readonly nonce: () => string;
  private onPaid?: (orderId: string) => Promise<void>;
  private resolveOrderId?: (outTradeNo: string) => Promise<string | null>;
  private readonly outTradeOrder = new Map<string, string>();
  private readonly processed = new Map<string, PaymentCallbackResult>();
  /** 自增序号，保证同一毫秒内多次预下单的 outTradeNo 仍全局唯一 */
  private sequence = 0;

  constructor(options: MockPaymentOptions = {}) {
    this.now = options.now ?? Date.now;
    this.nonce = options.nonce ?? (() => randomUUID().replace(/-/g, '').slice(0, 16));
    this.onPaid = options.onPaid;
    this.resolveOrderId = options.resolveOrderId;
  }

  setOnPaid(handler: (orderId: string) => Promise<void>): void {
    this.onPaid = handler;
  }

  setResolver(resolver: (outTradeNo: string) => Promise<string | null>): void {
    this.resolveOrderId = resolver;
  }

  /**
   * 预下单：按终端返回不同调起参数。
   * @rule M-06 统一支付接口，支付结果只由服务端回调推进
   */
  async createPrepay(input: CreatePrepayInput): Promise<CreatePrepayResult> {
    const { orderId, amount, openid, platform } = input;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('支付金额必须大于 0');
    }
    const timestamp = this.now();
    // 防重键：outTradeNo 全局唯一（时间戳 + 自增序号 + 随机串），支付回调按此幂等
    const seq = this.sequence++;
    const outTradeNo = `MOCK${timestamp}${seq}${this.nonce().slice(0, 8)}${orderId.slice(0, 8)}`;
    this.outTradeOrder.set(outTradeNo, orderId);

    // 为什么按平台区分：小程序用 wx.requestPayment 参数、H5 需跳转微信收银台、APP 需 SDK 调起参数。
    if (platform === 'H5') {
      const h5: H5PrepayPort = {
        outTradeNo,
        platform,
        mweb_url: `https://wx.tenpay.com/mock?out_trade_no=${encodeURIComponent(outTradeNo)}&amount=${amount}`,
      };
      return h5;
    }

    if (platform === 'APP') {
      // TODO: 接入真实微信支付
      const app: AppPrepayPort = {
        outTradeNo,
        platform,
        appid: 'mock_appid',
        partnerid: 'mock_partnerid',
        prepayid: `wx${outTradeNo}`,
        package: 'Sign=WXPay',
        noncestr: this.nonce(),
        timestamp: String(Math.floor(timestamp / 1000)),
        sign: createHash('sha256').update(`${outTradeNo}:${amount}:APP`).digest('hex'),
      };
      return app;
    }

    // 小程序：字段与 wx.requestPayment 入参一致
    const mini: MiniProgramPrepayPort = {
      outTradeNo,
      platform,
      timeStamp: String(Math.floor(timestamp / 1000)),
      nonceStr: this.nonce(),
      package: `prepay_id=mock_${outTradeNo}`,
      signType: 'RSA',
      paySign: createHash('sha256').update(`${outTradeNo}:${openid ?? ''}:${amount}`).digest('hex'),
    };
    return mini;
  }

  /**
   * 支付回调幂等：同一 outTradeNo 只推进一次。
   * @rule B-14 回调防重键=outTradeNo
   */
  async handleCallback(payload: PaymentCallbackPayload): Promise<PaymentCallbackResult> {
    const cached = this.processed.get(payload.outTradeNo);
    if (cached) {
      // 回调重复到达：返回 duplicate，不再触发 onPaid
      return { ...cached, applied: false, duplicate: true };
    }
    const orderId =
      this.outTradeOrder.get(payload.outTradeNo) ??
      (this.resolveOrderId ? await this.resolveOrderId(payload.outTradeNo) : null);
    if (payload.result === 'SUCCESS' && orderId && this.onPaid) {
      await this.onPaid(orderId);
    }
    const record: PaymentCallbackResult = {
      outTradeNo: payload.outTradeNo,
      orderId,
      result: payload.result,
      applied: true,
      duplicate: false,
    };
    this.processed.set(payload.outTradeNo, record);
    return record;
  }

  async refund(orderId: string, amount: number, reason: string): Promise<RefundResult> {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error('退款金额非法');
    }
    return {
      refundId: `MOCKREFUND${this.now()}${this.nonce().slice(0, 6)}`,
      orderId,
      amount,
      status: 'SUCCESS',
    };
  }

  async close(orderId: string): Promise<{ closed: boolean }> {
    this.outTradeOrder.forEach((value, key) => {
      if (value === orderId) {
        this.outTradeOrder.delete(key);
      }
    });
    return { closed: true };
  }
}
