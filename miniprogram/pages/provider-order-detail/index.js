/**
 * 接单人履约详情。
 * 只渲染订单服务层裁剪后的白名单字段（id/category/status/createdAt/regionAddress/priceFinal/providerDisplayName），
 * 语音原声、ASR 文本与子女备注不会进入本页数据对象（M-16/G-19）。
 *
 * @rule M-16 接单人端字段白名单
 * @rule G-19 接单人端强制剔除敏感字段
 * @rule B-20 证据直传
 * @rule G-28 分类型留证
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { getProviderOrder, acceptOrder } from '../../services/order.js';
import { statusLabel, statusTone, formatPrice, formatTime } from '../../utils/format.js';

Page({
  data: {
    id: '',
    loading: true,
    view: {},
    completionType: 'ERRAND',
    canAccept: false,
    canUpload: false,
  },

  onLoad(options) {
    if (!ensureRole(ROLE.PROVIDER)) return;
    this.setData({ id: options.id || '' });
  },

  onShow() {
    if (!ensureRole(ROLE.PROVIDER)) return;
    this.loadOrder();
  },

  async loadOrder() {
    if (!this.data.id) {
      this.setData({ loading: false });
      return;
    }
    this.setData({ loading: true });
    try {
      // 服务层已按白名单裁剪，页面不得读取原始订单对象。
      const order = await getProviderOrder(this.data.id);
      const tone = statusTone(order.status);
      this.setData({
        loading: false,
        view: {
          id: order.id,
          category: order.category,
          serviceTask: order.serviceTask || '',
          status: order.status,
          statusText: statusLabel(order.status),
          statusClass:
            tone === 'danger' ? 'tag--danger' : tone === 'ok' ? 'tag--ok' : tone === 'warn' ? 'tag--warn' : '',
          createdText: order.createdAt ? formatTime(order.createdAt) : '',
          region: order.region || '',
          address: order.address || order.region || '',
          regionAddress: order.address || order.region || order.regionAddress || '',
          priceText: formatPrice(order.priceFinal),
          providerDisplayName: order.providerDisplayName || order.displayName || '',
        },
        // 分类型留证：陪诊类与跑腿类要求的证据不同（G-28）。
        completionType: order.category === '陪诊' ? 'MEDICAL' : 'ERRAND',
        canAccept: order.status === 'PENDING_ACCEPT',
        canUpload: ['IN_SERVICE', 'PENDING_CONFIRM'].indexOf(order.status) !== -1,
      });
    } catch (err) {
      this.setData({ loading: false });
      wx.showToast({ title: '订单加载失败', icon: 'none' });
    }
  },

  onAccept() {
    if (!this.data.canAccept) return;
    wx.showModal({
      title: '确认接单',
      content: '接单后请及时出发，并在服务过程中上传完成证据。',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '接单中', mask: true });
        try {
          await acceptOrder(this.data.id);
          wx.hideLoading();
          wx.showToast({ title: '接单成功', icon: 'success' });
          this.loadOrder();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || '接单失败', icon: 'none' });
        }
      },
    });
  },

  onEvidenceChange() {
    wx.showToast({ title: '证据已上传', icon: 'none' });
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
    wx.setClipboardData({
      data: address,
      success: () => wx.showToast({ title: '地址已复制，请在地图App中粘贴', icon: 'none' }),
    });
  },

  onSwitchRole() {
    wx.reLaunch({ url: '/pages/role/index' });
  },
});
