/**
 * 冷启动一键登录页（唯一登录入口）。
 * 主路径：微信手机号授权（getPhoneNumber）→ 服务端 code2Session + 手机号换号 → 直接签发 token。
 * 降级路径：用户拒绝授权或拿不到 phoneCode 时，切换为「手机号 + 短信验证码」登录。
 * 两条路径都按返回结果跳转：有角色进首页，未选身份进身份选择页。
 *
 * @rule M-04 身份由服务端签发，客户端只负责跳转
 * @rule M-10 本地只缓存 token / 角色标识
 */
import {
  LOGIN_PAGE,
  ROLE_HOME,
  ROLE_PAGE,
  getSession,
  sendSmsCode,
  wechatOneTapLogin,
} from '../../utils/auth.js';

const COUNTDOWN_SECONDS = 60;

Page({
  data: {
    loading: false,
    /** true：微信授权被拒绝，切换为手机号验证码登录 */
    smsMode: false,
    phone: '',
    otp: '',
    countdown: 0,
  },

  onLoad() {
    // 已登录（token + role 齐全）直接进对应首页
    const session = getSession();
    if (session.token && session.role) {
      wx.reLaunch({ url: ROLE_HOME[session.role] || LOGIN_PAGE });
    }
  },

  onUnload() {
    this.clearTimer();
  },

  clearTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  startCountdown() {
    this.clearTimer();
    this.setData({ countdown: COUNTDOWN_SECONDS });
    this.timer = setInterval(() => {
      const next = this.data.countdown - 1;
      if (next <= 0) {
        this.clearTimer();
        this.setData({ countdown: 0 });
        return;
      }
      this.setData({ countdown: next });
    }, 1000);
  },

  /** 微信手机号授权回调：授权成功走一键登录，拒绝则降级到验证码登录。 */
  async onGetPhoneNumber(e) {
    if (this.data.loading) return;
    const detail = (e && e.detail) || {};
    const errMsg = String(detail.errMsg || '');

    if (errMsg.indexOf('deny') !== -1) {
      this.setData({ smsMode: true });
      return;
    }
    if (!detail.code) {
      // 开发者工具或未开通手机号快速验证时没有 code，直接降级
      this.setData({ smsMode: true });
      wx.showToast({ title: '未获取到微信手机号，请用验证码登录', icon: 'none' });
      return;
    }
    await this.doLogin({ phoneCode: detail.code });
  },

  onPhoneInput(e) {
    this.setData({ phone: (e.detail.value || '').trim() });
  },

  onOtpInput(e) {
    this.setData({ otp: (e.detail.value || '').trim() });
  },

  async onSendCode() {
    if (this.data.countdown > 0) return;
    const phone = String(this.data.phone || '').trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return;
    }
    try {
      await sendSmsCode(phone);
      this.startCountdown();
      wx.showToast({ title: '验证码已发送', icon: 'none' });
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '验证码发送失败', icon: 'none' });
    }
  },

  async onSmsLogin() {
    const phone = String(this.data.phone || '').trim();
    const otp = String(this.data.otp || '').trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      wx.showToast({ title: '请输入 6 位验证码', icon: 'none' });
      return;
    }
    await this.doLogin({ phone, otp });
  },

  /** 统一登录调用与结果分流。 */
  async doLogin(payload) {
    if (this.data.loading) return;
    this.setData({ loading: true });
    wx.showLoading({ title: '登录中', mask: true });
    try {
      const result = await wechatOneTapLogin(payload);
      wx.hideLoading();

      if (result.token && result.role) {
        wx.reLaunch({ url: ROLE_HOME[result.role] || LOGIN_PAGE });
        return;
      }
      if (result.token) {
        // 已注册但未选身份：临时 token 用于 set-role
        wx.reLaunch({ url: ROLE_PAGE });
        return;
      }
      // 完全拿不到手机号：提示改用验证码登录
      this.setData({ smsMode: true });
      wx.showToast({ title: '请使用手机号验证码登录', icon: 'none' });
    } catch (err) {
      wx.hideLoading();
      const message = (err && err.message) || '登录失败，请重试';
      // 微信手机号换取失败时同样降级，避免用户卡死
      if (payload.phoneCode) {
        this.setData({ smsMode: true });
      }
      wx.showToast({ title: message, icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },
});
