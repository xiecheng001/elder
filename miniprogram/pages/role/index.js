/**
 * 身份选择页。
 * 仅在「已注册但未选身份」时进入：选择后调用 set-role 写入 users.role 并进入对应首页。
 * 已登录且有身份的用户不会停留在此页。
 *
 * @rule M-05 角色由服务端下发，页面只做展示与入口跳转
 * @rule M-01 子女端核心路径从代下单开始
 * @rule M-02 老人端只辅助查看，不要求操作
 */
import {
  LOGIN_PAGE,
  ROLE,
  ROLE_HOME,
  ROLE_LABEL,
  ROLE_PAGE,
  getSession,
  setRole,
} from '../../utils/auth.js';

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
    // 没有登录态：不能选身份，回到一键登录页
    if (!session.token) {
      wx.reLaunch({ url: LOGIN_PAGE });
      return;
    }
    this.setData({
      currentRole: session.role || '',
      currentRoleLabel: ROLE_LABEL[session.role] || '',
    });
  },

  async onChooseRole(e) {
    if (this.data.loading) return;
    const role = e.currentTarget.dataset.role;
    this.setData({ loading: true });
    wx.showLoading({ title: '设置身份', mask: true });
    try {
      await setRole(role);
      wx.hideLoading();
      wx.reLaunch({ url: ROLE_HOME[role] || ROLE_PAGE });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({
        title: (err && err.message) || '设置身份失败，请重试',
        icon: 'none',
      });
    } finally {
      this.setData({ loading: false });
    }
  },
});
