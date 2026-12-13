/**
 * 登录与角色。
 * 子女（CHILD）/ 老人（ELDER）/ 接单人（PROVIDER）通过同一登录接口换取身份，
 * 角色仅保存在运行内存与 token 中，不额外落缓存（M-10）。
 *
 * @rule M-04 登录态统一，401 由 request 调用 onUnauthorized 重新登录
 * @rule M-05 角色由服务端下发，页面只做展示与入口跳转
 * @rule M-10 本地只缓存 token
 */
import { request, configureAuth } from './request.js';
import { mockLogin, isLoginFallbackEnabled } from './mock.js';

export const ROLE = {
  CHILD: 'CHILD',
  ELDER: 'ELDER',
  PROVIDER: 'PROVIDER',
};

export const ROLE_LABEL = {
  CHILD: '子女',
  ELDER: '老人',
  PROVIDER: '接单人',
};

/** 角色对应的首页（角色切换入口使用）。 */
export const ROLE_HOME = {
  CHILD: '/pages/order-list/index',
  ELDER: '/pages/elder-home/index',
  PROVIDER: '/pages/provider-orders/index',
};

const TOKEN_KEY = 'token';
let reloginPromise = null;
let authConfigured = false;

function appGlobal() {
  try {
    return getApp().globalData;
  } catch (err) {
    return null;
  }
}

export function getSession() {
  const g = appGlobal() || {};
  return {
    token: g.token || '',
    role: g.role || '',
    userId: g.userId || '',
    elderId: g.elderId || '',
  };
}

export function getRole() {
  return getSession().role;
}

export function getElderId() {
  return getSession().elderId;
}

export function setElderId(elderId) {
  const g = appGlobal();
  if (g) g.elderId = elderId || '';
}

export function isRole(role) {
  return getSession().role === role;
}

export function initAuth() {
  if (authConfigured) return;
  authConfigured = true;

  // 冷启动只恢复 token，角色需重新选择（避免缓存身份造成越权渲染）。
  try {
    const token = wx.getStorageSync(TOKEN_KEY);
    const g = appGlobal();
    if (token && g) g.token = token;
  } catch (err) {
    console.warn('[auth] 读取 token 失败', err);
  }

  configureAuth({
    getToken: () => getSession().token,
    onUnauthorized: () => relogin(),
  });
}

function getWxCode() {
  return new Promise((resolve, reject) => {
    wx.login({
      success(res) {
        if (res && res.code) resolve(res.code);
        else reject({ code: -1, message: '微信登录失败，请重试' });
      },
      fail(err) {
        reject({ code: -1, message: (err && err.errMsg) || '微信登录失败' });
      },
    });
  });
}

function applySession(data) {
  const g = appGlobal();
  if (g) {
    g.token = data.token;
    g.role = data.role || '';
    g.userId = data.userId || '';
    g.elderId = data.elderId || '';
  }
  // @rule M-10 只缓存 token 与必要的 orderId，不缓存地址/健康信息
  wx.setStorageSync(TOKEN_KEY, data.token);
}

/**
 * 登录并写入会话。
 * @param {'CHILD'|'ELDER'|'PROVIDER'} role
 * @param {{ silent?: boolean }} options
 */
export async function login(role, options) {
  const targetRole = role || ROLE.CHILD;
  const code = await getWxCode();
  let result;

  try {
    result = await request({
      url: '/api/v1/auth/wx-login',
      method: 'POST',
      data: { code, role: targetRole },
      silent: true,
    });
  } catch (err) {
    // 无后端时的本地预览兜底，真实环境依赖服务端下发 token。
    if (isLoginFallbackEnabled() && err && err.code === -1) {
      result = mockLogin(targetRole);
    } else {
      throw err;
    }
  }

  if (!result || !result.token) {
    throw { code: 500, message: '登录失败，请重试' };
  }
  applySession(result);
  return result;
}

function relogin() {
  if (reloginPromise) return reloginPromise;
  const role = getSession().role || ROLE.CHILD;
  reloginPromise = login(role, { silent: true })
    .catch((err) => {
      console.warn('[auth] 重新登录失败', err);
      return null;
    })
    .then((res) => {
      reloginPromise = null;
      return res;
    });
  return reloginPromise;
}

export function logout() {
  const g = appGlobal();
  if (g) {
    g.token = '';
    g.role = '';
    g.userId = '';
    g.elderId = '';
  }
  wx.removeStorageSync(TOKEN_KEY);
}

/**
 * 页面角色守卫：角色不匹配直接回到角色选择页。
 * @param {string|string[]} expected
 * @returns {boolean} 是否通过
 */
export function ensureRole(expected) {
  const roles = Array.isArray(expected) ? expected : [expected];
  const current = getSession().role;
  if (current && roles.indexOf(current) !== -1) return true;
  wx.reLaunch({ url: '/pages/role/index' });
  return false;
}

export function goHome(role) {
  const target = ROLE_HOME[role || getSession().role] || '/pages/role/index';
  wx.reLaunch({ url: target });
}

const PROFILE_NAME_KEY = 'profile_nickname';
const PROFILE_AVATAR_KEY = 'profile_avatar';

/**
 * 个人展示信息（头像/昵称/当前身份）。
 * 昵称与头像只存本地展示缓存，不含手机号等隐私字段（M-10）。
 */
export function getProfileDisplay() {
  const role = getSession().role;
  const roleLabel = ROLE_LABEL[role] || '访客';
  let nickname = '';
  let avatarUrl = '';
  try {
    nickname = wx.getStorageSync(PROFILE_NAME_KEY) || '';
    avatarUrl = wx.getStorageSync(PROFILE_AVATAR_KEY) || '';
  } catch (err) {
    console.warn('[auth] 读取个人资料失败', err);
  }
  return {
    role,
    roleLabel,
    nickname: nickname || `${roleLabel}用户`,
    avatarUrl,
    avatarText: roleLabel.slice(0, 1),
  };
}

/** 保存个人展示信息（部分字段） */
export function saveProfile(patch) {
  try {
    if (patch && typeof patch.nickname === 'string') {
      wx.setStorageSync(PROFILE_NAME_KEY, patch.nickname.slice(0, 20));
    }
    if (patch && typeof patch.avatarUrl === 'string') {
      wx.setStorageSync(PROFILE_AVATAR_KEY, patch.avatarUrl);
    }
  } catch (err) {
    console.warn('[auth] 保存个人资料失败', err);
  }
}

/** 除当前角色外的其他身份（切换身份 ActionSheet 使用） */
export function getOtherRoles() {
  const current = getSession().role;
  return [ROLE.CHILD, ROLE.ELDER, ROLE.PROVIDER].filter((role) => role !== current);
}

/**
 * 切换身份：重新登录并回到目标角色首页。
 * @param {'CHILD'|'ELDER'|'PROVIDER'} role
 */
export async function switchRole(role) {
  await login(role);
  goHome(role);
}
