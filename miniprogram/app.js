/**
 * 微信小程序入口。
 * 全局只保留可配置的后端地址；本地缓存仅允许存 token 与 orderId 等非敏感字段。
 *
 * @rule M-04 统一请求封装
 * @rule M-10 缓存不存录音 URL / 完整地址 / 健康信息
 * @rule M-11 订阅消息失败时站内兜底提示
 */
import { getBaseUrl, setBaseUrl } from './utils/request.js';
import { initAuth } from './utils/auth.js';

App({
  globalData: {
    baseUrl: getBaseUrl(),
    token: '',
    role: '',
    userId: '',
    elderId: '',
  },

  onLaunch() {
    // 启动只恢复 token（M-10），角色由用户在角色页重新选择。
    initAuth();
    this.globalData.baseUrl = getBaseUrl();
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
