/**
 * 独立语音授权页（默认开启）。
 * 老人求助语音默认上传并允许子女查看；老人可在此关闭，关闭后子女端不再展示语音入口。
 *
 * @rule M-12 语音授权独立页面
 * @rule M-03 默认开启，老人可单独关闭
 * @rule G-18 未授权时不返回音频与 ASR 文本
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { getVoiceAuthorization, updateVoiceAuthorization } from '../../services/elder.js';

Page({
  data: {
    elderId: '',
    from: '',
    allow: true,
    submitting: false,
    loading: false,
  },

  onLoad(options) {
    ensureRole([ROLE.CHILD, ROLE.ELDER]);
    this.setData({
      elderId: options.elderId || '',
      from: options.from || '',
    });
    // 默认开启；服务端返回后以其为准
    this.loadAuthorization();
  },

  async loadAuthorization() {
    if (!this.data.elderId) return;
    this.setData({ loading: true });
    try {
      const res = await getVoiceAuthorization(this.data.elderId);
      this.setData({ allow: !!(res && res.elderAuthorizedVoice) });
    } catch (err) {
      // 查询失败保持默认开启，与业务默认值一致
      this.setData({ allow: true });
    } finally {
      this.setData({ loading: false });
    }
  },

  onSwitchChange(e) {
    this.setData({ allow: !!e.detail.value });
  },

  async onSubmit() {
    const elderId = this.data.elderId;
    if (!elderId) {
      wx.showToast({ title: '缺少老人信息，请重新绑定', icon: 'none' });
      return;
    }
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '保存中', mask: true });
    try {
      await updateVoiceAuthorization(elderId, this.data.allow);
      wx.hideLoading();
      wx.showToast({
        title: this.data.allow ? '已开启语音查看' : '已保持关闭',
        icon: 'none',
      });
      if (this.data.from === 'bind') {
        wx.reLaunch({ url: '/pages/order-list/index' });
      } else {
        setTimeout(() => wx.navigateBack({ delta: 1 }), 600);
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({
        title: (err && err.message) || '保存失败，请重试',
        icon: 'none',
      });
    } finally {
      this.setData({ submitting: false });
    }
  },
});
