/**
 * 微信小程序入口。
 * 全局只保留可配置的后端地址；本地缓存仅允许存 token、角色标识与 orderId 等非敏感字段。
 *
 * @rule M-04 统一请求封装
 * @rule M-10 缓存不存录音 URL / 完整地址 / 健康信息
 * @rule M-11 订阅消息失败时站内兜底提示
 */
import { getBaseUrl, setBaseUrl } from './utils/request.js';
import { LOGIN_PAGE, getSession, initAuth, ROLE_HOME } from './utils/auth.js';

App({
  globalData: {
    baseUrl: getBaseUrl(),
    token: '',
    role: '',
    userId: '',
    elderId: '',
  },

  onLaunch() {
    // 冷启动先恢复 token + 角色（M-10）
    initAuth();
    this.globalData.baseUrl = getBaseUrl();

    const session = getSession();
    if (!session.token || !session.role) {
      // 登录态不完整：统一回到一键登录页
      wx.reLaunch({ url: LOGIN_PAGE });
      return;
    }
    // 老用户：跳过登录页直接进入对应角色首页
    wx.reLaunch({ url: ROLE_HOME[session.role] || LOGIN_PAGE });
  },

  /** 后端地址可配：调试时调用 getApp().setBaseUrl('http://192.168.x.x:3000')。 */
  setBaseUrl(url) {
    if (!url) return;
    setBaseUrl(url);
    this.globalData.baseUrl = url;
  },

  /** 订阅消息失败时的站内兜底：toast 提示，页面仍可刷新查看状态（M-11）。 */
  notifyFallback(message) {
    wx.showToast({
      title: message || '消息订阅失败，可在订单列表查看最新状态',
      icon: 'none',
      duration: 2500,
    });
  },
});
