/**
 * 订阅消息辅助。
 * 订阅失败/被拒绝不影响主流程，页面内仍可刷新查看状态（M-11）。
 *
 * @rule M-11 订阅消息失败时 toast / 站内兜底
 */
// TODO: 在微信公众平台配置「订单状态变更」订阅消息模板后填入模板 ID。
export const ORDER_TEMPLATE_IDS = [];

export function isSubscribeConfigured() {
  return ORDER_TEMPLATE_IDS.length > 0;
}

/**
 * 请求订单状态订阅。
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
export function requestOrderUpdates() {
  if (!isSubscribeConfigured()) {
    return Promise.resolve({ ok: false, reason: 'not-configured' });
  }
  return new Promise((resolve) => {
    wx.requestSubscribeMessage({
      tmplIds: ORDER_TEMPLATE_IDS,
      success(res) {
        const accepted = ORDER_TEMPLATE_IDS.every((id) => res[id] === 'accept');
        resolve({ ok: accepted, reason: accepted ? '' : 'rejected' });
      },
      fail() {
        resolve({ ok: false, reason: 'fail' });
      },
    });
  });
}

/** 兜底提示：订阅不可用时提醒用户回页面查看。 */
export function showSubscribeFallback() {
  wx.showToast({
    title: '订阅提醒未开启，可在订单页查看最新状态',
    icon: 'none',
    duration: 2500,
  });
}
