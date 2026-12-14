/**
 * 绑定老人。
 * 只收集代下单必需信息，详细地址与手机号仅提交服务端，不写本地缓存（M-10）。
 * 姓名随绑定关系保存，供「我的长辈」列表展示；绑定成功后返回上一页（通常是长辈列表）。
 *
 * @rule M-12 语音授权使用独立页面
 * @rule M-03 语音授权默认开启，老人可单独关闭
 * @rule M-10 不缓存完整地址与健康信息
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { bindElder } from '../../services/elder.js';

Page({
  data: {
    name: '',
    phone: '',
    region: [],
    regionText: '',
    address: '',
    relation: '子女',
    submitting: false,
  },

  onLoad() {
    ensureRole(ROLE.CHILD);
  },

  onNameInput(e) {
    this.setData({ name: e.detail.value });
  },

  onPhoneInput(e) {
    this.setData({ phone: e.detail.value });
  },

  onRegionChange(e) {
    const region = e.detail.value || [];
    this.setData({
      region,
      regionText: region.join(' '),
    });
  },

  onAddressInput(e) {
    this.setData({ address: e.detail.value });
  },

  onRelationInput(e) {
    this.setData({ relation: e.detail.value });
  },

  async onSubmit() {
    if (this.data.submitting) return;
    const name = String(this.data.name || '').trim();
    const region = this.data.region || [];

    // 为什么拦截：没有姓名与所在区域无法派单，也无法做区域级地址展示（B-23/M-08）。
    if (!name) {
      wx.showToast({ title: '请填写老人姓名', icon: 'none' });
      return;
    }
    if (!region.length) {
      wx.showToast({ title: '请选择老人所在区域', icon: 'none' });
      return;
    }

    const phone = String(this.data.phone || '').trim();
    if (!phone) {
      // 后端 /elders/:elderId/bind 只接受已存在的老人编号；当前用手机号作为稳定编号。
      wx.showToast({ title: '请填写老人手机号，作为绑定编号', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    wx.showLoading({ title: '绑定中', mask: true });
    try {
      const res = await bindElder(phone, { voiceAuthorized: true, elderName: name });
      wx.hideLoading();
      const elderId = (res && res.elderId) || phone;
      if (!elderId) {
        wx.showToast({ title: '绑定成功但缺少老人编号，请重试', icon: 'none' });
        return;
      }
      wx.showToast({ title: '绑定成功', icon: 'none' });
      // 返回长辈列表页（若页面栈只有本页则重新进入列表）
      wx.navigateBack({
        delta: 1,
        fail: () => wx.reLaunch({ url: '/pages/elder-list/index' }),
      });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({
        title: (err && err.message) || '绑定失败，请重试',
        icon: 'none',
      });
    } finally {
      this.setData({ submitting: false });
    }
  },
});
