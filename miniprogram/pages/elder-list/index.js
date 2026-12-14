/**
 * 我的长辈（绑定管理）。
 * 列表展示已绑定长辈，支持解除绑定；底部固定「添加老人」入口。
 *
 * @rule B-15 绑定关系是子女查看/代下单的前提，解绑后立即失效
 * @rule M-10 列表只在页面内展示，不落本地缓存
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { listBindings, unbindElder } from '../../services/elder.js';

/** 手机号脱敏：保留前 3 位与后 4 位。 */
function maskPhone(value) {
  const text = String(value || '');
  if (/^1\d{10}$/.test(text)) {
    return text.slice(0, 3) + '****' + text.slice(-4);
  }
  return text;
}

Page({
  data: {
    loading: true,
    list: [],
    unbindingId: '',
  },

  onLoad() {
    ensureRole(ROLE.CHILD);
  },

  onShow() {
    this.loadList();
  },

  async loadList() {
    this.setData({ loading: true });
    try {
      const items = await listBindings();
      const list = (items || []).map((item) => ({
        elderId: item.elderId,
        // 姓名由绑定时填写；老数据缺失时用手机号兜底，避免出现空白卡片
        displayName: item.elderName || '长辈',
        phoneText: maskPhone(item.elderId),
        voiceAuthorized: !!item.voiceAuthorized,
      }));
      this.setData({ list, loading: false });
    } catch (err) {
      this.setData({ list: [], loading: false });
      wx.showToast({ title: '长辈列表加载失败', icon: 'none' });
    }
  },

  onAdd() {
    wx.navigateTo({ url: '/pages/bind/index' });
  },

  onUnbind(e) {
    const { id, name } = e.currentTarget.dataset;
    if (!id || this.data.unbindingId) return;
    wx.showModal({
      title: '解除绑定',
      content: `确定解除与「${name || '该长辈'}」的绑定吗？解除后将无法查看其订单。`,
      confirmText: '解除',
      confirmColor: '#e5484d',
      success: (res) => {
        if (!res.confirm) return;
        this.doUnbind(id);
      },
    });
  },

  async doUnbind(elderId) {
    this.setData({ unbindingId: elderId });
    wx.showLoading({ title: '解绑中', mask: true });
    try {
      await unbindElder(elderId);
      wx.hideLoading();
      wx.showToast({ title: '已解除绑定', icon: 'none' });
      await this.loadList();
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: (err && err.message) || '解绑失败，请重试', icon: 'none' });
    } finally {
      this.setData({ unbindingId: '' });
    }
  },
});
