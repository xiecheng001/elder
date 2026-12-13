/**
 * 定位权限与位置上报。
 * 仅用于接单人「当前所在区域」展示，不做后台持续定位、不留连续轨迹。
 *
 * @rule M-07 权限请求前展示用途说明弹窗
 * @rule M-09 仅前台定位，不申请后台持续定位
 * @rule M-08 位置离散展示（已出发/已到达/服务中 + 当前点文案）
 * @rule B-12 位置仅写 Redis GEO，90s 过期，不留轨迹
 */
import { request } from './request.js';

const PURPOSE_TEXT =
  '用于向平台展示您当前所在区域，便于就近派单与服务范围确认。仅获取当前一次位置，不记录连续轨迹，也不会用于其他用途。';

function askPurpose() {
  return new Promise((resolve, reject) => {
    // @rule M-07 权限请求前必须说明用途，用户拒绝则不申请系统权限
    wx.showModal({
      title: '位置使用说明',
      content: PURPOSE_TEXT,
      confirmText: '同意并继续',
      cancelText: '暂不',
      success(res) {
        if (res.confirm) resolve(true);
        else reject({ code: -2, message: '未同意位置用途说明' });
      },
      fail() {
        reject({ code: -2, message: '无法展示用途说明' });
      },
    });
  });
}

/**
 * 静默尝试一次模糊定位：只用于“已定位”提示，失败不阻塞页面。
 * 优先 wx.getFuzzyLocation（微信推荐），不支持时回退 wx.getLocation。
 */
export function tryGetFuzzyLocation() {
  return new Promise((resolve) => {
    if (typeof wx.getFuzzyLocation === 'function') {
      wx.getFuzzyLocation({
        type: 'wgs84',
        success: (res) => resolve({ latitude: res.latitude, longitude: res.longitude }),
        fail: () => resolve(null),
      });
      return;
    }
    wx.getLocation({
      type: 'gcj02',
      success: (res) => resolve({ latitude: res.latitude, longitude: res.longitude }),
      fail: () => resolve(null),
    });
  });
}

/**
 * 确保定位已授权并返回当前坐标。首次调用先展示用途说明。
 * @returns {Promise<{latitude:number, longitude:number}>}
 */
export async function getCurrentLocation() {
  const granted = await new Promise((resolve) => {
    wx.getSetting({
      success(res) {
        resolve(res.authSetting && res.authSetting['scope.userLocation'] === true);
      },
      fail() {
        resolve(false);
      },
    });
  });

  if (!granted) {
    await askPurpose();
    await new Promise((resolve, reject) => {
      wx.authorize({
        scope: 'scope.userLocation',
        success: resolve,
        fail() {
          // 用户曾拒绝过系统权限，引导到设置页重新开启（M-07）。
          wx.showModal({
            title: '需要位置权限',
            content: '请在设置中允许「位置信息」，仅用于展示当前所在区域。',
            confirmText: '去设置',
            success(res) {
              if (res.confirm) wx.openSetting({});
            },
          });
          reject({ code: -2, message: '未获得位置权限，可在设置中开启' });
        },
      });
    });
  }

  return new Promise((resolve, reject) => {
    wx.getLocation({
      type: 'gcj02',
      success(res) {
        resolve({ latitude: res.latitude, longitude: res.longitude });
      },
      fail(err) {
        reject({ code: -2, message: (err && err.errMsg) || '获取位置失败' });
      },
    });
  });
}

/**
 * 上报当前点到服务端（服务端 90s 过期，不落轨迹）。
 * 接单人端只展示「已出发/已到达/服务中 + 当前点文案」。
 */
export async function reportCurrentLocation() {
  const point = await getCurrentLocation();
  await request({
    url: '/api/v1/providers/location',
    method: 'POST',
    data: { latitude: point.latitude, longitude: point.longitude },
    silent: true,
  });
  return point;
}
