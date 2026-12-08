/**
 * 支付页：服务端 prepay → wx.requestPayment。
 * 成功 / 失败 / 取消 三种结果都只调用服务端查询订单状态，绝不本地改状态；
 * 取消时订单保持 PENDING_PAY，可重新支付；老人自付时引导微信支付亲属卡。
 *
 * @rule M-06 支付不本地改状态，回调后查询服务端
 * @rule G-31 老人自付引导亲属卡，不自建代付钱包
 * @rule B-16 支付密钥只在服务端
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { getOrder } from '../../services/order.js';
import {
  createPrepay,
  requestPayment,
  triggerMockPayment,
  refreshOrder,
} from '../../services/pay.js';
import { formatPrice } from '../../utils/format.js';
import { isPayCallbackEnabled } from '../../utils/mock.js';

Page({
  data: {
    orderId: '',
    amount: 0,
    amountText: '¥0.00',
    priceRefText: '¥0.00',
    paidBy: 'CHILD',
    scheduleType: 'IMMEDIATE',
    appointmentFee: 0,
    feeText: '¥0.00',
    status: 'PENDING_PAY',
    statusText: '待支付',
    paying: false,
    mocking: false,
    canPay: true,
    loading: true,
    autoPay: false,
    mockCallbackEnabled: false,
  },

  onLoad(options) {
    if (!ensureRole([ROLE.CHILD, ROLE.ELDER])) return;
    const orderId = options.orderId || '';
    this.setData({
      orderId,
      autoPay: options.autoPay === '1',
      mockCallbackEnabled: isPayCallbackEnabled(),
    });
    this.loadOrder(true);
  },

  async loadOrder(firstLoad) {
    if (!this.data.orderId) {
      this.setData({ loading: false });
      return;
    }
    try {
      const order = await getOrder(this.data.orderId);
      if (!order) {
        this.setData({ loading: false });
        return;
      }
      const amount = Number(order.priceFinal || 0) + Number(order.appointmentFee || 0);
      const status = order.status || 'PENDING_PAY';
      this.setData({
        amount,
        amountText: formatPrice(amount),
        priceRefText: formatPrice(order.priceRef),
        paidBy: order.paidBy || 'CHILD',
        scheduleType: order.scheduleType || 'IMMEDIATE',
        appointmentFee: Number(order.appointmentFee || 0),
        feeText: formatPrice(order.appointmentFee || 0),
        status,
        statusText: this.statusLabel(status),
        canPay: status === 'PENDING_PAY',
        loading: false,
      });
      if (firstLoad && status !== 'PENDING_PAY') {
        // 已支付或状态已推进，直接引导去详情，避免重复支付。
        wx.redirectTo({ url: '/pages/order-detail/index?id=' + encodeURIComponent(this.data.orderId) });
        return;
      }
      // 下单后自动进入支付页时，按服务端 prepay 直接拉起一次（用户取消仍可手动重试）。
      if (firstLoad && this.data.autoPay && status === 'PENDING_PAY' && !this._autoPaid) {
        this._autoPaid = true;
        setTimeout(() => this.onPay(), 0);
      }
    } catch (err) {
      this.setData({ loading: false });
      wx.showToast({ title: '订单加载失败，请重试', icon: 'none' });
    }
  },

  statusLabel(status) {
    const map = { PENDING_PAY: '待支付', PENDING_ACCEPT: '待接单', CANCELLED: '已取消' };
    return map[status] || status;
  },

  async onPay() {
    if (this.data.paying) return;
    if (!this.data.canPay) {
      wx.showToast({ title: '当前订单无需支付', icon: 'none' });
      return;
    }

    this.setData({ paying: true });
    wx.showLoading({ title: '发起支付', mask: true });

    try {
      const result = await createPrepay(this.data.orderId, this.data.amount);
      wx.hideLoading();

      const payResult = await requestPayment(result.prepay);
      await this.afterPayment(payResult, result);
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: (err && err.message) || '发起支付失败', icon: 'none' });
    } finally {
      this.setData({ paying: false });
    }
  },

  /** Mock 兜底：无真机时模拟支付成功并投递服务端回调（仅联调）。 */
  async onMockPay() {
    if (this.data.mocking) return;
    this.setData({ mocking: true });
    wx.showLoading({ title: '模拟支付', mask: true });
    try {
      const result = await createPrepay(this.data.orderId, this.data.amount);
      const ok = await triggerMockPayment(result.outTradeNo);
      wx.hideLoading();
      if (!ok) {
        wx.showToast({
          title: '模拟回调失败，请确认后端 /api/mock/pay-callback 可用',
          icon: 'none',
        });
        return;
      }
      await refreshOrder(this.data.orderId);
      wx.showToast({ title: '模拟支付成功', icon: 'success' });
      setTimeout(() => {
        wx.redirectTo({
          url: '/pages/order-detail/index?id=' + encodeURIComponent(this.data.orderId),
        });
      }, 800);
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: '模拟支付失败', icon: 'none' });
    } finally {
      this.setData({ mocking: false });
    }
  },

  /**
   * 支付后统一处理：三种结果都查询服务端，不本地改状态（M-06）。
   */
  async afterPayment(payResult, prepayResult) {
    // 联调：若启用 Mock 回调且支付参数为假参数，补一次回调投递，推进服务端状态。
    if (payResult === 'SUCCESS' && prepayResult && prepayResult.mock && this.data.mockCallbackEnabled) {
      await triggerMockPayment(prepayResult.outTradeNo);
    }

    const order = await refreshOrder(this.data.orderId);
    const status = (order && order.status) || this.data.status;
    this.setData({ status, canPay: status === 'PENDING_PAY', statusText: this.statusLabel(status) });

    if (payResult === 'SUCCESS') {
      // 支付结果以服务端查询为准：未推进则提示确认中，不能本地宣告成功。
      if (!order || status === 'PENDING_PAY') {
        wx.showModal({
          title: '支付结果确认中',
          content: '暂未查询到支付成功状态，请稍后到订单详情查看最新结果。',
          showCancel: false,
          success: () => {
            wx.redirectTo({
              url: '/pages/order-detail/index?id=' + encodeURIComponent(this.data.orderId),
            });
          },
        });
        return;
      }
      wx.showToast({ title: '支付成功', icon: 'success' });
      setTimeout(() => {
        wx.redirectTo({
          url: '/pages/order-detail/index?id=' + encodeURIComponent(this.data.orderId),
        });
      }, 800);
      return;
    }

    if (payResult === 'CANCEL') {
      // 取消不改变订单：仍为 PENDING_PAY，可重新支付。
      wx.showModal({
        title: '支付已取消',
        content: '订单已保留，仍处于待支付状态，你可以稍后继续支付。',
        confirmText: '重新支付',
        cancelText: '稍后再说',
        success: (res) => {
          if (res.confirm) this.onPay();
        },
      });
      return;
    }

    wx.showToast({ title: '支付未完成，请重试', icon: 'none' });
  },

  onElderPayTip() {
    wx.showModal({
      title: '老人自付说明',
      content:
        '本单由老人本人支付。请在微信「我 - 服务 - 钱包 - 亲属卡」中由子女为老人开通亲属卡，或让老人直接使用微信零钱支付；平台不提供代付钱包。',
      showCancel: false,
      confirmText: '我知道了',
    });
  },

  onViewOrder() {
    wx.redirectTo({ url: '/pages/order-detail/index?id=' + encodeURIComponent(this.data.orderId) });
  },
});
