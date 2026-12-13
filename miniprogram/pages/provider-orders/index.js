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
import { ensureRole, getProfileDisplay, ROLE } from '../../utils/auth.js';
import { listProviderOrders, acceptOrder } from '../../services/order.js';
import { statusLabel, statusTone, formatPrice, formatTime } from '../../utils/format.js';
import { reportCurrentLocation, tryGetFuzzyLocation } from '../../utils/location.js';

const REGION_OPTIONS = [
  '四川省-成都市-武侯区',
  '四川省-成都市-锦江区',
  '四川省-成都市-青羊区',
  '四川省-成都市-成华区',
  '四川省-成都市-金牛区',
  '北京市-北京市-朝阳区',
];

function decorate(order) {
  const tone = statusTone(order.status);
  return {
    id: order.id,
    category: order.category,
    serviceTask: order.serviceTask || '',
    status: order.status,
    statusText: statusLabel(order.status),
    statusClass: tone === 'danger' ? 'tag--danger' : tone === 'ok' ? 'tag--ok' : tone === 'warn' ? 'tag--warn' : '',
    createdText: order.createdAt ? formatTime(order.createdAt) : '',
    region: order.region || '',
    address: order.address || order.region || order.regionAddress || '',
    regionAddress: order.regionAddress || order.region || '',
    priceText: formatPrice(order.priceFinal),
    providerDisplayName: order.providerDisplayName || order.displayName || '',
    canAccept: order.status === 'PENDING_ACCEPT',
  };
}

Page({
  data: {
    profile: {},
    loading: true,
    list: [],
    locating: false,
    regions: REGION_OPTIONS,
    regionIndex: 0,
    selectedRegion: REGION_OPTIONS[0],
    city: '成都市',
    located: false,
  },

  onLoad() {
    if (!ensureRole(ROLE.PROVIDER)) return;
    const saved = wx.getStorageSync('provider_region') || REGION_OPTIONS[0];
    const index = Math.max(0, REGION_OPTIONS.indexOf(saved));
    const region = REGION_OPTIONS[index];
    const parts = region.split('-');
    const city = (parts[1] || '成都市') + (parts[2] || '');
    this.setData({ selectedRegion: region, regionIndex: index, city });
    this.tryLocate();
  },

  onShow() {
    if (!ensureRole(ROLE.PROVIDER)) return;
    this.setData({ profile: getProfileDisplay() });
    this.loadOrders();
  },

  async tryLocate() {
    const point = await tryGetFuzzyLocation();
    if (point) {
      this.setData({ located: true });
    }
  },

  onRegionChange(e) {
    const index = Number(e.detail.value);
    const region = REGION_OPTIONS[index] || REGION_OPTIONS[0];
    const parts = region.split('-');
    const city = (parts[1] || '成都市') + (parts[2] || '');
    wx.setStorageSync('provider_region', region);
    wx.setStorageSync('provider_city', city);
    this.setData({ regionIndex: index, selectedRegion: region, city });
    this.loadOrders();
  },

  onOpenMap(e) {
    const dataset = e.currentTarget.dataset || {};
    const address = dataset.address || '';
    if (!address) return;
    if (dataset.latitude && dataset.longitude) {
      wx.openLocation({
        latitude: Number(dataset.latitude),
        longitude: Number(dataset.longitude),
        name: '服务地点',
        address,
        scale: 16,
      });
      return;
    }
    // 无经纬度兜底：复制地址，用户可粘贴到地图 App
    wx.setClipboardData({
      data: address,
      success: () => wx.showToast({ title: '地址已复制，请在地图App中粘贴', icon: 'none' }),
    });
  },

  onPullDownRefresh() {
    this.loadOrders().then(() => wx.stopPullDownRefresh());
  },

  async loadOrders() {
    this.setData({ loading: true });
    try {
      // toProviderViews 已在服务层完成白名单裁剪。
      const list = await listProviderOrders({ city: this.data.city });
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

  onProfile() {
    wx.navigateTo({ url: '/pages/profile/index' });
  },
});
