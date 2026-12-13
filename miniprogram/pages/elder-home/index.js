/**
 * 老人端首页（大字、高对比）。
 * 支持查看订单进度，并提供「我要找人帮忙」大按钮自助下单（为自己下单）。
 * 语音是否可看由子女授权决定，老人端不展示音频入口。
 *
 * @rule M-02 老人端以查看为主，同时提供极简自助下单入口
 * @rule M-18 自助下单固定为「为自己下单」，不支持为他人代下单
 * @rule M-17 状态展示
 */
import { ensureRole, getProfileDisplay, ROLE } from '../../utils/auth.js';
import { listElderOrders } from '../../services/elder.js';
import { statusLabel, formatTime } from '../../utils/format.js';

function decorate(order) {
  const status = order.status || '';
  return {
    id: order.id,
    category: order.category,
    serviceTask: order.serviceTask || '',
    status,
    statusText: statusLabel(status),
    statusBig: status === 'IN_SERVICE' || status === 'DEPARTED' || status === 'ARRIVED',
    statusDone: status === 'COMPLETED',
    timeText:
      order.scheduleType === 'SCHEDULED' && order.scheduledStartTime
        ? '预约 ' + formatTime(order.scheduledStartTime)
        : order.createdAt
          ? formatTime(order.createdAt)
          : '',
  };
}

Page({
  data: {
    profile: {},
    loading: true,
    list: [],
  },

  onLoad() {
    ensureRole(ROLE.ELDER);
  },

  onShow() {
    if (!ensureRole(ROLE.ELDER)) return;
    this.setData({ profile: getProfileDisplay() });
    this.loadOrders();
  },

  async loadOrders() {
    this.setData({ loading: true });
    try {
      const res = await listElderOrders({});
      const source = (res && res.items) || res || [];
      this.setData({ list: source.map(decorate), loading: false });
    } catch (err) {
      this.setData({ loading: false });
    }
  },

  onRefresh() {
    this.loadOrders();
    wx.showToast({ title: '已刷新', icon: 'none' });
  },

  onOrderTap(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/order-detail/index?id=' + encodeURIComponent(id) });
  },

  onProfile() {
    wx.navigateTo({ url: '/pages/profile/index' });
  },

  /** 老人自助下单：固定走为自己下单模式，下单页隐藏 Tab 与复杂参数 */
  onHelp() {
    wx.navigateTo({ url: '/pages/order-create/index?mode=elder' });
  },
});
