/**
 * 支付服务：服务端 prepay → wx.requestPayment；成功/失败/取消均由服务端查询决定状态。
 *
 * @rule M-06 小程序不本地改订单状态，回调后必须 GET /orders/:id 刷新
 * @rule G-31 老人自付引导微信支付亲属卡，不自建代付钱包
 * @rule B-16 支付密钥/签名只在服务端，小程序只消费 prepay 参数
 */
import { request, uploadFile } from '../utils/request.js';
import { isPayFallbackEnabled, mockPrepay, notifyMockPaid } from '../utils/mock.js';

/**
 * 获取支付参数。
 * @param {string} orderId
 * @param {number} amount 订单应付金额
 * @returns {Promise<{prepay:object, outTradeNo:string, mock?:boolean}>}
 */
export async function createPrepay(orderId, amount) {
  try {
    const res = await request({
      url: '/api/v1/orders/' + orderId + '/pay/prepay',
      method: 'POST',
      // 小程序端固定 MINIPROGRAM，服务端据此返回 wx.requestPayment 所需参数
      // amount 由服务端按订单计算，这里不再上送（避免被严格校验拒绝）
      data: { platform: 'MINIPROGRAM' },
      silent: true,
    });
    if (res && res.prepay) return res;
    throw { code: 500, message: '服务端未返回支付参数' };
  } catch (err) {
    // 仅联调兜底：prepay 网络不可达时用本地假参数，跳过 wx.requestPayment。
    // TODO: 接入真实微信支付后必须移除该兜底。
    if (isPayFallbackEnabled() && err && err.code === -1) {
      return mockPrepay(orderId, amount);
    }
    throw err;
  }
}

/**
 * 调起微信支付。返回值区分 SUCCESS / FAIL / CANCEL，页面据此提示但不改本地状态。
 * @param {object} prepay
 * @returns {Promise<'SUCCESS'|'FAIL'|'CANCEL'>}
 */
export function requestPayment(prepay) {
  // TODO: 接入真实微信支付；当前 Mock 参数会直接以 SUCCESS 返回，避免开发者工具报错。
  if (!prepay || prepay.mock) {
    return Promise.resolve('SUCCESS');
  }
  return new Promise((resolve) => {
    wx.requestPayment({
      timeStamp: prepay.timeStamp,
      nonceStr: prepay.nonceStr,
      package: prepay.package,
      signType: prepay.signType || 'RSA',
      paySign: prepay.paySign,
      success: () => resolve('SUCCESS'),
      fail: (err) => {
        const msg = (err && err.errMsg) || '';
        // 用户取消与支付失败必须区分：取消时订单保持 PENDING_PAY 可重新支付（M-06）。
        resolve(msg.indexOf('cancel') !== -1 ? 'CANCEL' : 'FAIL');
      },
    });
  });
}

/**
 * Mock 支付回调：模拟真实微信回调投递到服务端同一处理链。
 * @param {string} outTradeNo
 */
export async function triggerMockPayment(outTradeNo) {
  // TODO: 接入真实微信支付/后端后删除；仅本地联调使用。
  try {
    await notifyMockPaid(outTradeNo, 'SUCCESS');
    return true;
  } catch (err) {
    console.warn('[pay] mock 回调失败', err);
    return false;
  }
}

/**
 * 支付完成后刷新订单：状态只以服务端为准。
 * @param {string} orderId
 */
export function refreshOrder(orderId) {
  return request({ url: '/api/v1/orders/' + orderId, silent: true }).catch((err) => {
    console.warn('[pay] 刷新订单失败', err);
    return null;
  });
}

/**
 * 上传履约证据：presign → wx.uploadFile 直传 → confirm。
 * 为什么三步：小程序不持有 OSS 密钥，服务端限定前缀与过期时间，直传后由服务端校验对象。
 *
 * @rule B-20 预签名直传
 * @rule G-28 分类型留证
 * @param {string} orderId
 * @param {{filePath:string, evidenceType:string, remotePath?:string}} payload
 */
export async function uploadEvidence(orderId, payload) {
  const fileName = payload.remotePath || 'evidence-' + Date.now() + '.jpg';
  // wx.uploadFile 只能发送 multipart POST，故固定申请 OSS V1 POST 表单直传参数。
  const presign = await request({
    url: '/api/v1/orders/' + orderId + '/evidence/presign',
    method: 'POST',
    data: { fileName, contentType: 'image/jpeg', uploadType: 'FORM' },
  });
  if (!presign || presign.uploadType !== 'FORM' || !presign.action || !presign.fields) {
    throw { code: -1, message: '未获取到表单直传参数' };
  }

  // key 必须回填服务端下发的 objectKey，客户端不得改写目录，否则 policy 前缀校验会失败。
  const formData = Object.assign({}, presign.fields, { key: presign.objectKey });
  // TODO: 接入真实 OSS 后校验返回的 ETag/状态码，并处理过期重签
  await uploadFile({
    url: presign.action,
    filePath: payload.filePath,
    name: 'file',
    formData,
  });

  return request({
    url: '/api/v1/orders/' + orderId + '/evidence',
    method: 'POST',
    data: {
      objectKey: presign.objectKey,
      uploadType: 'FORM',
      contentType: 'image/jpeg',
      kind: evidenceKind(payload.evidenceType),
    },
  });
}

/** 证据槽位类型映射到服务端 completion_evidence.kind。 */
function evidenceKind(type) {
  if (type === 'MEDICAL_ORDER' || type === 'REPORT_PHOTO' || type === 'BODY_CONDITION') {
    return 'MEDICAL';
  }
  if (type === 'ITEM_PHOTO' || type === 'FINISH_PHOTO') {
    return 'ERRAND';
  }
  return 'OTHER';
}

/** 纯文本证据（医嘱摘要 / 身体状况）不走文件直传，直接确认。 */
export function saveTextEvidence(orderId, payload) {
  return request({
    url: '/api/v1/orders/' + orderId + '/evidence',
    method: 'POST',
    data: {
      evidenceType: payload.evidenceType,
      text: payload.text,
      contentType: 'text/plain',
    },
  });
}
