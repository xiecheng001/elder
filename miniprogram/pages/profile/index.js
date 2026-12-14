/**
 * 个人信息页：展示头像/昵称/当前身份，并提供身份切换入口。
 *
 * @rule M-05 角色由服务端下发，页面只做展示与入口跳转
 * @rule M-10 昵称/头像仅本地展示缓存，不落隐私字段
 */
import {
  ensureRole,
  getProfileDisplay,
  getOtherRoles,
  saveProfile,
  switchRole,
  logout,
  goHome,
  LOGIN_PAGE,
  ROLE,
  ROLE_LABEL,
} from '../../utils/auth.js';

Page({
  data: {
    profile: {
      nickname: '',
      roleLabel: '',
      avatarUrl: '',
      avatarText: '安',
      role: '',
    },
    switching: false,
  },

  onLoad() {
    ensureRole([ROLE.CHILD, ROLE.ELDER, ROLE.PROVIDER]);
  },

  onShow() {
    this.setData({ profile: getProfileDisplay() });
  },

  /** 微信头像选择：临时文件另存为持久路径后再展示 */
  onChooseAvatar(e) {
    const tempPath = e && e.detail && e.detail.avatarUrl;
    if (!tempPath) return;
    const fs = wx.getFileSystemManager && wx.getFileSystemManager();
    if (!fs || !fs.saveFile) {
      saveProfile({ avatarUrl: tempPath });
      this.setData({ profile: getProfileDisplay() });
      return;
    }
    fs.saveFile({
      tempFilePath: tempPath,
      success: (res) => {
        saveProfile({ avatarUrl: res.savedFilePath || tempPath });
        this.setData({ profile: getProfileDisplay() });
      },
      fail: () => {
        saveProfile({ avatarUrl: tempPath });
        this.setData({ profile: getProfileDisplay() });
      },
    });
  },

  onNicknameChange(e) {
    const nickname = (e && e.detail && e.detail.value) || '';
    saveProfile({ nickname: nickname.trim() });
    this.setData({ profile: getProfileDisplay() });
  },

  /** 切换身份：ActionSheet 只列出「除当前角色外」的其他角色 */
  onSwitchRole() {
    const roles = getOtherRoles();
    if (!roles.length || this.data.switching) return;
    const labels = roles.map((role) => `切换为${ROLE_LABEL[role]}`);
    wx.showActionSheet({
      itemList: labels,
      success: (res) => this.doSwitch(roles[res.tapIndex]),
    });
  },

  async doSwitch(role) {
    if (!role) return;
    this.setData({ switching: true });
    wx.showLoading({ title: '切换中', mask: true });
    try {
      await switchRole(role);
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: (err && err.message) || '切换失败，请重试', icon: 'none' });
    } finally {
      this.setData({ switching: false });
    }
  },

  /** 我的长辈（绑定管理）：统一收敛到长辈列表页 */
  onOpenElderList() {
    wx.navigateTo({ url: '/pages/elder-list/index' });
  },

  onOpenProvisioning() {
    wx.navigateTo({ url: '/pages/ble-provisioning/index' });
  },

  onBackHome() {
    goHome();
  },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新微信授权登录，确定退出吗？',
      success: (res) => {
        if (!res.confirm) return;
        logout();
        wx.reLaunch({ url: LOGIN_PAGE });
      },
    });
  },
});
