/**
 * 订单服务（子女端 / 老人端 / 接单人端共用接口，权限由 JWT 载荷中的角色决定）。
 *
 * @rule M-04 所有请求经统一封装
 * @rule G-19 接单人端强制字段白名单，绝不返回语音原声/ASR/子女备注
 * @rule M-16 接单人端只渲染白名单字段
 * @rule B-20 证据走 presign → 直传 → confirm 三步
 * @rule G-21 ±5% 出价，超范围带理由进审核
 */
import { request } from '../utils/request.js';

/** 接单人端允许渲染的字段白名单（M-16/G-19）。 */
export const PROVIDER_FIELD_WHITELIST = [
  'id',
  'category',
  'serviceTask',
  'status',
  'createdAt',
  'region',
  'address',
  'regionAddress',
  'priceRef',
  'priceFinal',
  'estimatedMinutes',
  'scheduleType',
  'scheduledStartTime',
  'displayName',
  'providerDisplayName',
];

/**
 * 接单人端字段裁剪。
 * 为什么拦截：接单人无权接触语音原声、ASR 文本、子女备注与完整地址（服务端接单前只给区域），
 * 即使后端误返也必须在小程序侧再裁剪一次，页面不得读取原始对象。
 *
 * @rule G-19 / M-16 白名单
 * @param {object} raw
 */
export function toProviderView(raw) {
  const source = raw || {};
  const view = {};
  PROVIDER_FIELD_WHITELIST.forEach((key) => {
    view[key] = source[key] === undefined || source[key] === null ? '' : source[key];
  });
  return view;
}

export function toProviderViews(list) {
  return (list || []).map(toProviderView);
}

/**
 * 子女代下单。
 * @param {object} payload 含 notifiedElder / scheduleType / priceFinal / priceChangeReason 等
 */
export function createOrder(payload) {
  return request({ url: '/api/v1/orders', method: 'POST', data: payload });
}

export function listOrders(params) {
  // 后端统一返回 { items: [...] }，这里解构后返回数组，页面不再直接 .map 响应对象。
  return request({ url: '/api/v1/orders', data: params || {} }).then(
    (res) => (res && res.items) || []
  );
}

export function getOrder(orderId) {
  return request({ url: '/api/v1/orders/' + orderId, silent: true });
}

export function cancelOrder(orderId, reason) {
  return request({
    url: '/api/v1/orders/' + orderId + '/cancel',
    method: 'POST',
    data: { reason: reason || '' },
  });
}

export function confirmOrder(orderId) {
  return request({ url: '/api/v1/orders/' + orderId + '/confirm', method: 'POST' });
}

export function disputeOrder(orderId, reason) {
  return request({
    url: '/api/v1/orders/' + orderId + '/dispute',
    method: 'POST',
    data: { reason: reason || '' },
  });
}

/** 接单人接单（服务端 Redis 锁防重复接单，B-10）。 */
export function acceptOrder(orderId) {
  return request({ url: '/api/v1/orders/' + orderId + '/accept', method: 'POST' });
}

/** 接单人端订单列表，返回的是裁剪后的白名单视图。 */
export function listProviderOrders(params) {
  return request({
    url: '/api/v1/orders',
    data: Object.assign({ role: 'PROVIDER' }, params || {}),
  }).then((res) => toProviderViews((res && res.items) || []));
}

/** 接单人端订单详情，同样经过白名单裁剪。 */
export function getProviderOrder(orderId) {
  return request({ url: '/api/v1/orders/' + orderId, silent: true }).then(toProviderView);
}

/**
 * 证据直传第一步：签发 presigned 上传地址。
 * @param {string} orderId
 * @param {{fileName:string, contentType:string}} payload
 */
export function presignEvidence(orderId, payload) {
  return request({
    url: '/api/v1/orders/' + orderId + '/evidence/presign',
    method: 'POST',
    data: payload,
  });
}

/** 证据直传第三步：上传成功后回调确认，服务端校验对象存在与大小。 */
export function confirmEvidence(orderId, payload) {
  return request({
    url: '/api/v1/orders/' + orderId + '/evidence',
    method: 'POST',
    data: payload,
  });
}

/** 子女端证据展示：服务端只返回短期签名 GET 地址，不缓存（M-10）。 */
export function getEvidenceUrls(orderId) {
  return request({ url: '/api/v1/orders/' + orderId + '/evidence/urls', silent: true }).then(
    (res) => res || []
  );
}

/**
 * 语音回放：服务端按 elderAuthorizedVoice 二次校验，未授权返回 403。
 * @rule M-12 / G-18 未授权不返回音频与 ASR
 */
export function getVoice(orderId) {
  // 后端真实路由为 GET /orders/:id/audio，返回 { url, expiresAt }。
  return request({ url: '/api/v1/orders/' + orderId + '/audio', silent: true }).then((res) => ({
    audioUrl: (res && (res.url || res.audioUrl)) || '',
    asrText: (res && res.asrText) || '',
    expiresAt: (res && res.expiresAt) || 0,
  }));
}
