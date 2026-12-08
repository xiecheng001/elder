/**
 * 本地联调兜底（无后端 / 无真机支付时）。
 * 注意：Mock 只模拟「端侧拉起支付」，订单状态推进仍由服务端回调驱动。
 *
 * @rule M-06 支付走服务端 prepay + wx.requestPayment，不自建代付钱包
 * @rule G-31 老人自付引导微信支付亲属卡
 * @rule B-16 支付密钥不得下发到小程序，Mock 参数仅为假数据
 */
import { request } from './request.js';

export const MOCK_CONFIG = {
  /** 后端不可达时用本地假登录，方便开发者工具预览页面。 */
  loginFallback: true,
  /** prepay 不可达时用本地假 prepay，跳过 wx.requestPayment，便于无真机联调。 */
  payFallback: true,
  /** Mock 支付后是否调用服务端 POST /api/mock/pay-callback 推进订单。 */
  payCallback: true,
};

const PRICE_BASE = {
  陪诊: 120,
  代取药: 40,
  代缴费: 30,
  代取送: 40,
  上门协助: 60,
  陪同办事: 80,
  其他: 50,
};
const PER_MINUTE = 0.5;

export function isLoginFallbackEnabled() {
  return MOCK_CONFIG.loginFallback;
}

export function isPayFallbackEnabled() {
  return MOCK_CONFIG.payFallback;
}

export function isPayCallbackEnabled() {
  return MOCK_CONFIG.payCallback;
}

/** 本地假登录：仅用于后端未启动时的页面预览，token 前缀 mock- 便于区分。 */
export function mockLogin(role) {
  return {
    token: 'mock-token-' + String(role || 'CHILD').toLowerCase(),
    userId: 'mock-user-' + String(role || 'CHILD').toLowerCase(),
    role: role || 'CHILD',
    elderId: role === 'ELDER' ? 'elder-mock' : null,
  };
}

/**
 * 本地假 prepay：字段与真实微信支付返回一致，但 paySign 为假值。
 * @rule M-06 真实环境必须由服务端 createPrepay 返回
 */
export function mockPrepay(orderId, amount) {
  const outTradeNo = 'MOCK' + Date.now() + Math.floor(Math.random() * 1000);
  return {
    mock: true,
    outTradeNo,
    amount,
    prepay: {
      timeStamp: String(Math.floor(Date.now() / 1000)),
      nonceStr: 'mocknonce' + Math.floor(Math.random() * 100000),
      package: 'prepay_id=mock_' + orderId,
      signType: 'RSA',
      paySign: 'mock-sign',
      mock: true,
    },
  };
}

/** 参考价本地估算，仅在后端 quote 接口不可达时兜底，避免页面空白。 */
export function estimatePriceRef(category, minutes) {
  const base = PRICE_BASE[category] || PRICE_BASE['其他'];
  const duration = Math.max(30, Number(minutes) || 60);
  return Math.round((base + duration * PER_MINUTE) * 100) / 100;
}

/**
 * Mock 支付回调：调用服务端专用测试路由，和真实回调走同一 handleCallback 链路。
 * @rule M-06 仅非生产环境启用，生产启动时服务端显式关闭
 */
export function notifyMockPaid(outTradeNo, result) {
  return request({
    url: '/api/mock/pay-callback',
    method: 'POST',
    data: { outTradeNo, result: result || 'SUCCESS' },
    silent: true,
  });
}
