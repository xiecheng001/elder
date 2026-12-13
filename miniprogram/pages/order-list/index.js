/**
 * 子女端订单列表。
 * 支持「全部 / 进行中 / 已完成」筛选、下拉刷新；点击进入详情。
 * 列表只展示概要，语音等敏感入口只在详情且已授权时出现。
 * 左上角个人信息入口进入 pages/profile/index（角色切换/绑定管理集中在那里）。
 *
 * @rule M-01 子女端核心路径：绑定 → 代下单 → 看状态 → 支付 → 看结果
 * @rule M-17 列表显示状态与时间
 */
import { ensureRole, getProfileDisplay, ROLE } from '../../utils/auth.js';
import { listOrders } from '../../services/order.js';
import { formatPrice, formatTime, statusLabel, statusTone } from '../../utils/format.js';

const IN_PROGRESS = [
  'PENDING_PAY',
  'PENDING_ACCEPT',
  'ACCEPTED',
  'DEPARTED',
  'ARRIVED',
  'IN_SERVICE',
  'PENDING_CONFIRM',
];

function decorate(order) {
  const scheduled = order.scheduleType === 'SCHEDULED' && order.scheduledStartTime;
  return {
    id: order.id,
    status: order.status,
    statusText: statusLabel(order.status),
    statusTone: statusTone(order.status),
    category: order.category,
    serviceTask: order.serviceTask || '',
    createdText: order.createdAt ? formatTime(order.createdAt) : '',
    priceText: formatPrice(order.priceFinal),
    scheduleText: scheduled ? formatTime(order.scheduledStartTime) : '立即上门',
    reminderText: scheduled ? (order.reminderSent ? '已发送提醒' : '提醒待发送') : '',
  };
}

Page({
  data: {
    profile: {},
    loading: true,
    activeTab: 'all',
    tabs: [
      { key: 'all', label: '全部' },
      { key: 'progress', label: '进行中' },
      { key: 'done', label: '已完成' },
    ],
    allOrders: [],
    list: [],
  },

  onLoad() {
    ensureRole(ROLE.CHILD);
  },

  onShow() {
    if (!ensureRole(ROLE.CHILD)) return;
    this.setData({ profile: getProfileDisplay() });
    this.loadOrders();
  },

  onPullDownRefresh() {
    this.loadOrders().then(() => wx.stopPullDownRefresh());
  },

  async loadOrders() {
    this.setData({ loading: true });
    try {
      const res = await listOrders({ role: 'CHILD' });
      // 兼容服务层返回数组或原始 { items } 两种形态，避免对对象直接 .map。
      const allOrders = ((res && res.items) || res || []).map(decorate);
      this.setData({ allOrders, loading: false });
      this.applyFilter(this.data.activeTab, allOrders);
    } catch (err) {
      this.setData({ loading: false });
    }
  },

  applyFilter(tab, source) {
    const all = source || this.data.allOrders;
    let list = all;
    if (tab === 'progress') {
      list = all.filter((item) => IN_PROGRESS.indexOf(item.status) !== -1);
    } else if (tab === 'done') {
      list = all.filter((item) => IN_PROGRESS.indexOf(item.status) === -1);
    }
    this.setData({ list, activeTab: tab });
  },

  onTab(e) {
    this.applyFilter(e.currentTarget.dataset.tab);
  },

  onOrderTap(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/order-detail/index?id=' + encodeURIComponent(id) });
  },

  onProfile() {
    wx.navigateTo({ url: '/pages/profile/index' });
  },

  onCreate() {
    wx.navigateTo({ url: '/pages/order-create/index' });
  },
});
