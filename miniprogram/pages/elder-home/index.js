/**
 * 老人端首页（大字只读）。
 * 只辅助查看订单状态，不提供预约/下单入口，不要求老人操作小程序（M-02/M-18）。
 * 语音是否可看由子女授权决定，老人端不展示音频入口。
 *
 * @rule M-02 老人端只辅助查看，不要求操作
 * @rule M-18 不提供预约入口
 * @rule M-17 状态展示
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { listElderOrders } from '../../services/elder.js';
import { statusLabel, formatPrice, formatTime } from '../../utils/format.js';

function decorate(order) {
  const status = order.status || '';
  return {
    id: order.id,
    category: order.category,
    status,
    statusText: statusLabel(status),
    statusBig: status === 'IN_SERVICE' || status === 'DEPARTED' || status === 'ARRIVED',
    statusDone: status === 'COMPLETED',
    priceText: formatPrice(order.priceFinal),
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
    loading: true,
    list: [],
  },

  onLoad() {
    ensureRole(ROLE.ELDER);
  },

  onShow() {
    if (!ensureRole(ROLE.ELDER)) return;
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

  onSwitchRole() {
    wx.reLaunch({ url: '/pages/role/index' });
  },
});
