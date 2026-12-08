/**
 * 角色选择 / 切换入口。
 * 子女、老人、接单人通过同一入口登录并进入各自首页；角色不落缓存（M-10）。
 *
 * @rule M-05 角色由服务端下发
 * @rule M-01 子女端核心路径从代下单开始
 * @rule M-02 老人端只辅助查看，不要求操作
 */
import { ROLE, ROLE_LABEL, ROLE_HOME, login, getSession, logout } from '../../utils/auth.js';

Page({
  data: {
    roles: [
      {
        key: ROLE.CHILD,
        label: '子女',
        desc: '绑定老人、代为下单、查看服务进度与支付',
      },
      {
        key: ROLE.ELDER,
        label: '老人',
        desc: '查看服务人员上门进度（只读，无需操作）',
      },
      {
        key: ROLE.PROVIDER,
        label: '接单人',
        desc: '查看附近订单、接单并上传履约证据',
      },
    ],
    currentRole: '',
    currentRoleLabel: '',
    loading: false,
  },

  onLoad() {
    const session = getSession();
    this.setData({
      currentRole: session.role || '',
      currentRoleLabel: ROLE_LABEL[session.role] || '',
    });
  },

  async onChooseRole(e) {
    if (this.data.loading) return;
    const role = e.currentTarget.dataset.role;
    this.setData({ loading: true });
    wx.showLoading({ title: '登录中', mask: true });
    try {
      await login(role);
      wx.hideLoading();
      wx.reLaunch({ url: ROLE_HOME[role] || '/pages/role/index' });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({
        title: (err && err.message) || '登录失败，请重试',
        icon: 'none',
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  onSwitchRole() {
    this.setData({ currentRole: '', currentRoleLabel: '' });
  },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新选择角色，本地登录信息将清除。',
      success: (res) => {
        if (!res.confirm) return;
        logout();
        this.setData({ currentRole: '', currentRoleLabel: '' });
        wx.showToast({ title: '已退出', icon: 'none' });
      },
    });
  },
});
