/**
 * 接单人订单大厅。
 * 只渲染白名单字段：id / category / status / createdAt / regionAddress / priceFinal / providerDisplayName。
 * 语音原声、ASR 文本、子女备注在服务层已裁剪，本页不读取也不展示（M-16/G-19）。
 *
 * @rule M-16 接单人端字段白名单
 * @rule G-19 接单人端绝不展示语音/ASR/子女备注
 * @rule M-07 定位前展示用途说明
 * @rule M-09 仅前台单次定位
 * @rule B-12 位置 90s 过期，不留轨迹
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { listProviderOrders, acceptOrder } from '../../services/order.js';
import { statusLabel, statusTone, formatPrice, formatTime } from '../../utils/format.js';
import { reportCurrentLocation } from '../../utils/location.js';

function decorate(order) {
  const tone = statusTone(order.status);
  return {
    id: order.id,
    category: order.category,
    status: order.status,
    statusText: statusLabel(order.status),
    statusClass: tone === 'danger' ? 'tag--danger' : tone === 'ok' ? 'tag--ok' : tone === 'warn' ? 'tag--warn' : '',
    createdText: order.createdAt ? formatTime(order.createdAt) : '',
    regionAddress: order.regionAddress || '',
    priceText: formatPrice(order.priceFinal),
    providerDisplayName: order.providerDisplayName || '',
    canAccept: order.status === 'PENDING_ACCEPT',
  };
}

Page({
  data: {
    loading: true,
    list: [],
    locating: false,
  },

  onLoad() {
    ensureRole(ROLE.PROVIDER);
  },

  onShow() {
    if (!ensureRole(ROLE.PROVIDER)) return;
    this.loadOrders();
  },

  onPullDownRefresh() {
    this.loadOrders().then(() => wx.stopPullDownRefresh());
  },

  async loadOrders() {
    this.setData({ loading: true });
    try {
      // toProviderViews 已在服务层完成白名单裁剪。
      const list = await listProviderOrders({});
      const source = (list && list.items) || list || [];
      this.setData({ list: source.map(decorate), loading: false });
    } catch (err) {
      this.setData({ loading: false });
    }
  },

  onAccept(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.showModal({
      title: '确认接单',
      content: '接单后将向子女展示您的显示名，并需要在服务过程中上传完成证据。',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '接单中', mask: true });
        try {
          await acceptOrder(id);
          wx.hideLoading();
          wx.showToast({ title: '接单成功', icon: 'success' });
          this.loadOrders();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || '接单失败', icon: 'none' });
        }
      },
    });
  },

  onDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/provider-order-detail/index?id=' + encodeURIComponent(id) });
  },

  async onReportLocation() {
    if (this.data.locating) return;
    this.setData({ locating: true });
    try {
      // @rule M-07/M-09 先用途说明再请求定位；只上报当前点，不持续定位。
      await reportCurrentLocation();
      wx.showToast({ title: '已上报当前位置', icon: 'none' });
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '位置上报失败', icon: 'none' });
    } finally {
      this.setData({ locating: false });
    }
  },

  onSwitchRole() {
    wx.reLaunch({ url: '/pages/role/index' });
  },
});
