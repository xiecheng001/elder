/**
 * 老人绑定与语音授权服务。
 *
 * @rule M-02 老人端只辅助查看，不要求老人操作
 * @rule M-03 语音授权默认开启，老人可单独关闭
 * @rule M-12 语音授权使用独立页面
 * @rule G-18 未授权时服务端过滤 audioRef/ASR
 * @rule M-10 绑定信息只提交服务端，不在本地缓存完整地址/健康信息
 */
import { request } from '../utils/request.js';

/** 当前账号的绑定关系：子女返回已绑定老人，老人返回绑定自己的子女。 */
export function listBindings() {
  return request({ url: '/api/v1/elders', silent: true }).then(
    (res) => (res && res.items) || []
  );
}

/**
 * 绑定老人。后端路由为 POST /elders/:elderId/bind，接受 voiceAuthorized / childId / elderName。
 * 当前小程序用老人手机号作为 elderId（后端只保存绑定关系与姓名，不保存详细资料）。
 * @param {string} elderId
 * @param {{voiceAuthorized?:boolean, childId?:string, elderName?:string}} [options]
 */
export function bindElder(elderId, options) {
  const data = { voiceAuthorized: !!(options && options.voiceAuthorized) };
  if (options && options.childId) data.childId = options.childId;
  if (options && options.elderName) data.elderName = String(options.elderName).slice(0, 32);
  return request({
    url: '/api/v1/elders/' + encodeURIComponent(elderId) + '/bind',
    method: 'POST',
    data,
  });
}

/** 解绑长辈：DELETE /elders/:elderId/unbind，仅子女可调用。 */
export function unbindElder(elderId) {
  return request({
    url: '/api/v1/elders/' + encodeURIComponent(elderId) + '/unbind',
    method: 'DELETE',
    silent: true,
  });
}

/** 查询语音授权状态：后端无 GET 授权路由，从 GET /elders 的绑定记录读取。 */
export function getVoiceAuthorization(elderId) {
  return listBindings().then((items) => {
    const binding = (items || []).find((item) => item.elderId === elderId);
    return {
      elderId,
      elderAuthorizedVoice: !!(binding && binding.voiceAuthorized),
      voiceAuthorized: !!(binding && binding.voiceAuthorized),
    };
  });
}

/**
 * 更新语音授权。后端路由为 POST /elders/:elderId/voice-authorization，入参为 authorized。
 * 默认开启，仅老人本人或运营可操作（M-03/M-12/G-18）。
 * @param {string} elderId
 * @param {boolean} allow
 */
export function updateVoiceAuthorization(elderId, allow) {
  return request({
    url: '/api/v1/elders/' + encodeURIComponent(elderId) + '/voice-authorization',
    method: 'POST',
    data: { authorized: !!allow },
  });
}

/** 老人端订单列表：服务端按 token 归属返回，避免前端拼接他人订单。 */
export function listElderOrders(params) {
  return request({
    url: '/api/v1/orders',
    data: Object.assign({ role: 'ELDER' }, params || {}),
    silent: true,
  }).then((res) => (res && res.items) || []);
}
