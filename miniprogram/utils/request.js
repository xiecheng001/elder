/**
 * 统一请求封装（小程序唯一网络出口）。
 * 所有页面不得直接调用 wx.request，必须经本模块（M-04）。
 *
 * @rule M-04 统一请求封装、注入 JWT、10s 超时、统一错误码提示、401 重新登录
 * @rule M-10 本地缓存只存 token，不缓存 baseUrl / 音频 URL / 完整地址 / 健康信息
 */

const DEFAULT_BASE_URL = 'http://localhost:3000';
const TIMEOUT_MS = 10000;

/** 与后端统一的错误码语义（无依赖，避免小程序依赖 npm）。 */
export const ERROR_CODE_MESSAGE = {
  400: '请求参数有误',
  401: '登录已过期，请重新登录',
  403: '无权访问该资源',
  404: '资源不存在',
  409: '状态冲突，请刷新后重试',
  429: '操作过于频繁，请稍后再试',
  500: '服务异常，请稍后重试',
  502: '服务暂不可用',
};

let currentBaseUrl = DEFAULT_BASE_URL;
let tokenProvider = () => null;
let unauthorizedHandler = null;

/**
 * 注入登录态来源，避免 request 与 auth 循环依赖。
 * @param {{ getToken:Function, onUnauthorized:Function }} providers
 */
export function configureAuth(providers) {
  if (!providers) return;
  if (providers.getToken) tokenProvider = providers.getToken;
  if (providers.onUnauthorized) unauthorizedHandler = providers.onUnauthorized;
}

export function getBaseUrl() {
  return currentBaseUrl;
}

/** 后端地址可配：由 app.js 或调试入口调用，不落本地缓存（M-10）。 */
export function setBaseUrl(url) {
  if (url) currentBaseUrl = String(url).replace(/\/+$/, '');
}

function buildUrl(baseUrl, path) {
  if (/^https?:\/\//.test(path)) return path;
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const suffix = String(path || '').replace(/^\/+/, '');
  return base + '/' + suffix;
}

/**
 * 发起请求。
 * @param {{url:string, method?:string, data?:object, header?:object, silent?:boolean}} options
 * @returns {Promise<any>} 解析后的业务数据（约定后端返回 { code, message, data }）
 */
export function request(options) {
  const fullUrl = buildUrl(currentBaseUrl, options.url);

  const header = Object.assign(
    {
      'content-type': 'application/json',
      // @rule M-04 身份只通过服务端签发的 JWT 传递，禁止页面自行拼接角色/用户头
    },
    options.header || {}
  );
  const token = tokenProvider();
  if (token) header.Authorization = 'Bearer ' + token;

  return new Promise((resolve, reject) => {
    wx.request({
      url: fullUrl,
      method: options.method || 'GET',
      data: options.data || {},
      header,
      timeout: TIMEOUT_MS,
      success(res) {
        unwrapResponse(res, options, resolve, reject);
      },
      fail(err) {
        const message = (err && err.errMsg) || '网络异常，请检查网络后重试';
        if (!options.silent) wx.showToast({ title: message, icon: 'none' });
        reject({ code: -1, message, error: err });
      },
    });
  });
}

function unwrapResponse(res, options, resolve, reject) {
  const statusCode = res.statusCode;
  const body = res.data && typeof res.data === 'object' ? res.data : {};

  // @rule M-04 401 统一重新登录，成功后自动重试一次原请求
  if (statusCode === 401) {
    const message = body.message || ERROR_CODE_MESSAGE[401];
    if (!options._retried && unauthorizedHandler) {
      Promise.resolve(unauthorizedHandler())
        .then((ok) => {
          if (ok) {
            resolve(request(Object.assign({}, options, { _retried: true })));
            return;
          }
          if (!options.silent) wx.showToast({ title: message, icon: 'none' });
          reject({ code: 401, message });
        })
        .catch(() => {
          if (!options.silent) wx.showToast({ title: message, icon: 'none' });
          reject({ code: 401, message });
        });
      return;
    }
    if (!options.silent) wx.showToast({ title: message, icon: 'none' });
    reject({ code: 401, message });
    return;
  }

  if (statusCode >= 200 && statusCode < 300) {
    if ('code' in body) {
      if (body.code === 0 || body.code === 200 || body.success === true) {
        resolve(body.data);
        return;
      }
      const message = body.message || ERROR_CODE_MESSAGE[body.code] || '请求失败';
      if (!options.silent) wx.showToast({ title: message, icon: 'none' });
      reject({ code: body.code, message });
      return;
    }
    resolve(body);
    return;
  }

  const message = body.message || ERROR_CODE_MESSAGE[statusCode] || '请求失败(' + statusCode + ')';
  // @rule M-03 隐私/授权类资源被拦截时给出明确提示
  if (statusCode === 403) {
    wx.showToast({ title: message, icon: 'none' });
  } else if (!options.silent) {
    wx.showToast({ title: message, icon: 'none' });
  }
  reject({ code: statusCode, message });
}

/**
 * 上传文件（履约证据直传）。
 * wx.uploadFile 不支持自定义 PUT，实际走服务端签发的上传地址；
 * 真实 OSS 若要求 PUT，需要后端签发 POST policy（留 TODO）。
 *
 * @rule M-16 接单人上传证据
 * @rule B-20 预签名直传
 * @param {{url:string, filePath:string, name?:string, formData?:object, header?:object}} options
 */
export function uploadFile(options) {
  const header = Object.assign({}, options.header || {});
  const token = tokenProvider();
  if (token) header.Authorization = 'Bearer ' + token;

  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: buildUrl(currentBaseUrl, options.url),
      filePath: options.filePath,
      name: options.name || 'file',
      formData: options.formData || {},
      header,
      timeout: TIMEOUT_MS,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
          return;
        }
        const message = ERROR_CODE_MESSAGE[res.statusCode] || '上传失败(' + res.statusCode + ')';
        wx.showToast({ title: message, icon: 'none' });
        reject({ code: res.statusCode, message });
      },
      fail(err) {
        const message = (err && err.errMsg) || '上传失败，请重试';
        wx.showToast({ title: message, icon: 'none' });
        reject({ code: -1, message, error: err });
      },
    });
  });
}

export const http = {
  get: (url, data, extra) => request(Object.assign({ url, method: 'GET', data }, extra)),
  post: (url, data, extra) => request(Object.assign({ url, method: 'POST', data }, extra)),
  put: (url, data, extra) => request(Object.assign({ url, method: 'PUT', data }, extra)),
  del: (url, data, extra) => request(Object.assign({ url, method: 'DELETE', data }, extra)),
};
