/**
 * 登录与身份。
 * 冷启动闭环：微信一键授权 → （必要时绑定手机号）→ （首次注册时选择身份）→ 进入角色首页。
 *
 * @rule M-04 登录态统一，401 由 request 调用 onUnauthorized 回到登录页
 * @rule M-05 角色由服务端下发，页面只做展示与入口跳转
 * @rule M-10 本地只缓存 token 与角色标识，不缓存手机号/地址等隐私字段
 */
import { request, configureAuth } from './request.js';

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

/** 角色对应的首页（登录成功与角色切换统一使用）。 */
export const ROLE_HOME = {
  CHILD: '/pages/order-list/index',
  ELDER: '/pages/elder-home/index',
  PROVIDER: '/pages/provider-orders/index',
};

export const LOGIN_PAGE = '/pages/login/index';
export const ROLE_PAGE = '/pages/role/index';

const TOKEN_KEY = 'token';
const ROLE_KEY = 'role';
const USER_ID_KEY = 'user_id';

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

/**
 * 冷启动恢复：token + role 一并恢复到 globalData，供 app.js 判断是否直接进首页。
 */
export function initAuth() {
  if (authConfigured) return;
  authConfigured = true;

  try {
    const g = appGlobal();
    if (g) {
      g.token = wx.getStorageSync(TOKEN_KEY) || '';
      g.role = wx.getStorageSync(ROLE_KEY) || '';
      g.userId = wx.getStorageSync(USER_ID_KEY) || '';
    }
  } catch (err) {
    console.warn('[auth] 读取登录态失败', err);
  }

  configureAuth({
    getToken: () => getSession().token,
    onUnauthorized: () => handleUnauthorized(),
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

/**
 * 写入会话：服务端返回 { token, role, user: { id, phone, role } }。
 * 未选身份时 role 为空，此时不写 ROLE_KEY，避免冷启动误跳首页。
 */
function applySession(result) {
  const user = (result && result.user) || {};
  const role = result.role || user.role || '';
  const userId = user.id || result.userId || '';
  const g = appGlobal();
  if (g) {
    g.token = result.token || '';
    g.role = role;
    g.userId = userId;
  }
  try {
    wx.setStorageSync(TOKEN_KEY, result.token || '');
    wx.setStorageSync(USER_ID_KEY, userId);
    if (role) wx.setStorageSync(ROLE_KEY, role);
    else wx.removeStorageSync(ROLE_KEY);
  } catch (err) {
    console.warn('[auth] 写入登录态失败', err);
  }
  return { token: result.token || '', role, userId, elderId: result.elderId || '' };
}

/**
 * 微信一键登录：同时提交 wx.login 的 code 与手机号凭据。
 * 手机号凭据二选一：{ phoneCode } 微信授权 code，或 { phone, otp } 短信验证码降级。
 * 返回后端原始结构：{ token, role } / { token, needsRoleSelection } / { needsBinding }。
 * @param {{ phoneCode?: string, phone?: string, otp?: string }} payload
 */
export async function wechatOneTapLogin(payload) {
  const code = await getWxCode();
  const data = Object.assign({ code, platform: 'MINIPROGRAM' }, payload || {});
  const result = await request({
    url: '/api/v1/auth/login/wechat',
    method: 'POST',
    data,
    silent: true,
  });
  if (result && result.token) {
    applySession(result);
  }
  return result || {};
}

/** 微信登录返回 needsBinding 时缓存凭证（H5/App 绑定弹窗复用）。 */
export function cachePendingBinding(bindingToken, role) {
  try {
    wx.setStorageSync('binding_token', bindingToken || '');
    if (role) wx.setStorageSync('binding_role', role);
  } catch (err) {
    console.warn('[auth] 缓存绑定凭证失败', err);
  }
}

/**
 * 选择身份：调用 set-role 写入 users.role，并用新 token 覆盖本地登录态。
 * @param {'CHILD'|'ELDER'|'PROVIDER'} role
 */
export async function setRole(role) {
  const result = await request({
    url: '/api/v1/auth/set-role',
    method: 'POST',
    data: { role },
    silent: true,
  });
  if (!result || !result.token) {
    throw { code: 500, message: '身份设置失败，请重试' };
  }
  return applySession(result);
}

/** 发送短信验证码（服务端 60 秒 / 每日 10 次限流）。 */
export function sendSmsCode(phone) {
  return request({
    url: '/api/v1/auth/sms/send',
    method: 'POST',
    data: { phone },
    silent: true,
  });
}

/** 401 统一处理：清本地登录态并回到一键登录页。 */
function handleUnauthorized() {
  clearSession();
  wx.reLaunch({ url: LOGIN_PAGE });
  return Promise.resolve(null);
}

function clearSession() {
  const g = appGlobal();
  if (g) {
    g.token = '';
    g.role = '';
    g.userId = '';
    g.elderId = '';
  }
  try {
    wx.removeStorageSync(TOKEN_KEY);
    wx.removeStorageSync(ROLE_KEY);
    wx.removeStorageSync(USER_ID_KEY);
  } catch (err) {
    console.warn('[auth] 清理登录态失败', err);
  }
}

export function logout() {
  clearSession();
}

/**
 * 页面角色守卫：未登录去登录页，角色不匹配回身份选择页。
 * @param {string|string[]} expected
 * @returns {boolean} 是否通过
 */
export function ensureRole(expected) {
  const session = getSession();
  if (!session.token) {
    wx.reLaunch({ url: LOGIN_PAGE });
    return false;
  }
  const roles = Array.isArray(expected) ? expected : [expected];
  if (session.role && roles.indexOf(session.role) !== -1) return true;
  wx.reLaunch({ url: ROLE_PAGE });
  return false;
}

export function goHome(role) {
  const target = ROLE_HOME[role || getSession().role] || ROLE_PAGE;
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
 * 切换身份：调用 set-role 更新库内身份并回到目标角色首页。
 * @param {'CHILD'|'ELDER'|'PROVIDER'} role
 */
export async function switchRole(role) {
  await setRole(role);
  goHome(role);
}
