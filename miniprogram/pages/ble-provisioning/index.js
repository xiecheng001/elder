/**
 * 设备配网页：AP 热点配网（默认推荐） + BLE 配网（备用）。
 *
 * AP 配网：手机连上设备热点 ElderCall-XXXX（无密码）后，
 *          向 http://192.168.4.1/configure POST {"ssid","password"}，
 *          固件保存 NVS 并重启，AP 与热点随之消失。
 * BLE 配网：适配固件 protocomm wifi-config 端点（0xFF01），需真机与定位权限；
 *          蓝牙适配器改为「切到 BLE Tab 时才初始化」，避免 already opened 状态锁死。
 *
 * @rule G-12 密码只在配网报文内传输，不落日志
 */
import { ensureRole, ROLE } from '../../utils/auth.js';
import { request } from '../../utils/request.js';
import {
  PROV_SERVICE_UUID,
  bleErrorMessage,
  buildProvisionPayload,
  isProvisioningDevice,
  normalizeUuid,
  utf8Decode,
  writeInChunks,
} from '../../utils/ble-provision.js';

const AP_CONFIGURE_URL = 'http://192.168.4.1/configure';
const BLE_RESULT_TIMEOUT_MS = 20000;

function promisify(api, options) {
  return new Promise((resolve, reject) => {
    api(Object.assign({}, options, { success: resolve, fail: reject }));
  });
}

Page({
  data: {
    tab: 'ap', // ap | ble
    showPassword: false,
    // 部分安卓机连续点击 input 不弹键盘：先置 false 再延时置 true 强制聚焦
    isSsidFocus: false,
    isPwdFocus: false,

    // AP 配网
    apSsid: '',
    apPassword: '',
    apSending: false,
    apError: '',
    apSuccess: false,

    // BLE 配网
    adapterReady: false,
    scanning: false,
    devices: [],
    deviceId: '',
    deviceName: '',
    ssid: '',
    password: '',
    connecting: false,
    resultState: '',
    errorText: '',
  },

  onLoad() {
    ensureRole(ROLE.CHILD);
    this._devices = {};
    this._notifyResolve = null;
    this._resultText = '';
    this._adapterOpened = false;
    this.handleDeviceFound = this.handleDeviceFound.bind(this);
    this.handleConnectionState = this.handleConnectionState.bind(this);
    this.handleNotify = this.handleNotify.bind(this);

    // 只注册回调，不主动打开蓝牙（避免安卓权限弹窗与 already opened 锁死）
    if (wx.onBluetoothDeviceFound) wx.onBluetoothDeviceFound(this.handleDeviceFound);
    if (wx.onBLEConnectionStateChange) wx.onBLEConnectionStateChange(this.handleConnectionState);
    if (wx.onBLECharacteristicValueChange) {
      wx.onBLECharacteristicValueChange(this.handleNotify);
    }
  },

  onUnload() {
    this.cleanup();
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab || tab === this.data.tab) return;
    this.setData({ tab, isSsidFocus: false, isPwdFocus: false });
    if (wx.hideKeyboard) wx.hideKeyboard({ complete: () => {} });
    if (tab === 'ble') {
      this.ensureAdapterThenScan();
    } else {
      this.stopScan();
    }
  },

  /** 点击输入框容器时强制唤起键盘（解决安卓连续点击不弹） */
  onFocusSsid() {
    this.focusInput('isSsidFocus');
  },

  onFocusPwd() {
    this.focusInput('isPwdFocus');
  },

  focusInput(field) {
    if (this._focusTimer) {
      clearTimeout(this._focusTimer);
      this._focusTimer = null;
    }
    this.setData({ isSsidFocus: false, isPwdFocus: false });
    this._focusTimer = setTimeout(() => {
      this._focusTimer = null;
      this.setData({ [field]: true });
    }, 100);
  },

  /* ---------------- AP 热点配网 ---------------- */

  onApSsidInput(e) {
    this.setData({ apSsid: e.detail.value });
  },

  onApPasswordInput(e) {
    this.setData({ apPassword: e.detail.value });
  },

  onTogglePassword() {
    this.setData({ showPassword: !this.data.showPassword });
  },

  onSendAp() {
    const ssid = String(this.data.apSsid || '').trim();
    if (!ssid) {
      wx.showToast({ title: '请填写家里的 Wi-Fi 名称', icon: 'none' });
      return;
    }
    if (this.data.apSending) return;

    this.setData({ apSending: true, apError: '', apSuccess: false });
    wx.showLoading({ title: '发送配置…', mask: true });
    // AP 配网走设备本地网关，统一经 utils/request 出口（M-04）
    request({
      url: AP_CONFIGURE_URL,
      method: 'POST',
      header: { 'content-type': 'application/json' },
      data: { ssid, password: String(this.data.apPassword || '') },
      silent: true,
    })
      .then((body) => {
        if (body && body.ok === false) {
          throw { code: -2, message: body.error || '设备拒绝了 Wi-Fi 配置' };
        }
        wx.hideLoading();
        this.setData({ apSending: false, apSuccess: true });
        wx.showModal({
          title: '配置已发送',
          content: `设备将在 1 秒内重启并连接「${ssid}」。请回到手机系统设置，重新连接家里的 Wi-Fi；若设备连接失败，重新上电会再次进入配网模式。`,
          showCancel: false,
        });
      })
      .catch((err) => {
        let message = (err && err.message) || '发送失败，请重试';
        if (err && typeof err.code === 'number' && err.code >= 400) {
          message = `设备返回错误（HTTP ${err.code}），请重试`;
        } else if (!err || err.code === -1) {
          message = '发送失败，请确认手机已连接 ElderCall 热点（无密码），并暂时关闭移动数据';
        }
        this.failAp(message);
      });
  },

  failAp(message) {
    wx.hideLoading();
    this.setData({ apSending: false, apError: message });
    wx.showToast({ title: message, icon: 'none', duration: 2500 });
  },

  /* ---------------- BLE 配网 ---------------- */

  async ensureAdapterThenScan() {
    if (this.data.adapterReady) {
      this.startScan();
      return;
    }
    wx.showLoading({ title: '初始化蓝牙…', mask: true });
    try {
      await promisify(wx.openBluetoothAdapter);
      this._adapterOpened = true;
      this.setData({ adapterReady: true, errorText: '' });
      wx.hideLoading();
      this.startScan();
    } catch (err) {
      wx.hideLoading();
      const message = (err && err.errMsg) || '';
      // 已打开按成功处理，修复 openBluetoothAdapter:fail already opened 导致的锁死
      if (message.indexOf('already opened') !== -1) {
        this._adapterOpened = true;
        this.setData({ adapterReady: true, errorText: '' });
        this.startScan();
        return;
      }
      this.setData({ adapterReady: false, errorText: bleErrorMessage(err) });
      wx.showModal({
        title: '蓝牙不可用',
        content: '请打开手机蓝牙与定位服务后重试；也可直接使用 AP 热点配网。',
        showCancel: false,
      });
    }
  },

  onRescan() {
    if (this.data.connecting) return;
    if (!this.data.adapterReady) {
      this.ensureAdapterThenScan();
      return;
    }
    this.startScan();
  },

  startScan() {
    this._devices = {};
    this.setData({
      scanning: true,
      devices: [],
      deviceId: '',
      deviceName: '',
      resultState: '',
      errorText: '',
    });
    wx.startBluetoothDevicesDiscovery({
      allowDuplicatesKey: true,
      fail: (err) => {
        this.setData({ scanning: false, errorText: bleErrorMessage(err) });
      },
    });
  },

  stopScan() {
    if (!this.data.scanning) return;
    wx.stopBluetoothDevicesDiscovery({ complete: () => {} });
    this.setData({ scanning: false });
  },

  /** 只保留 ElderCall- 前缀设备，并按信号强度排序 */
  handleDeviceFound(res) {
    const found = (res && res.devices) || [];
    let changed = false;
    found.forEach((device) => {
      const name = device.name || device.localName || '';
      if (!isProvisioningDevice(name)) return;
      const prev = this._devices[device.deviceId];
      if (!prev || prev.rssi !== device.RSSI) {
        this._devices[device.deviceId] = {
          deviceId: device.deviceId,
          name,
          rssi: device.RSSI || 0,
        };
        changed = true;
      }
    });
    if (!changed) return;
    const devices = Object.keys(this._devices)
      .map((key) => this._devices[key])
      .sort((a, b) => b.rssi - a.rssi);
    this.setData({ devices });
  },

  onSelectDevice(e) {
    const id = e.currentTarget.dataset.id;
    const device = this._devices[id];
    if (!device) return;
    this.stopScan();
    this.setData({
      deviceId: device.deviceId,
      deviceName: device.name,
      resultState: '',
      errorText: '',
    });
  },

  onSsidInput(e) {
    this.setData({ ssid: e.detail.value });
  },

  onPasswordInput(e) {
    this.setData({ password: e.detail.value });
  },

  handleConnectionState(res) {
    if (!res || res.deviceId !== this.data.deviceId) return;
    if (!res.connected && this.data.connecting) {
      this.finishFail('设备连接已断开，请靠近设备后重试');
    }
  },

  /** 固件回包可能分片到达，收齐完整 JSON 后再解析 */
  handleNotify(res) {
    if (!this._notifyResolve) return;
    this._resultText += utf8Decode(res.value);
    const text = this._resultText.trim();
    if (!text || text[text.length - 1] !== '}') return;
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return;
    }
    if (!parsed || typeof parsed.ok !== 'boolean') return;
    const resolve = this._notifyResolve;
    this._notifyResolve = null;
    resolve(parsed);
  },

  waitProvisionResult() {
    return new Promise((resolve) => {
      this._resultText = '';
      this._notifyResolve = resolve;
      this._notifyTimer = setTimeout(() => {
        if (this._notifyResolve) {
          this._notifyResolve({ timeout: true });
          this._notifyResolve = null;
        }
      }, BLE_RESULT_TIMEOUT_MS);
    });
  },

  async onConnect() {
    const { deviceId, deviceName, ssid, password, connecting } = this.data;
    if (connecting) return;
    if (!deviceId) {
      wx.showToast({ title: '请先选择 ElderCall 设备', icon: 'none' });
      return;
    }
    if (!String(ssid || '').trim()) {
      wx.showToast({ title: '请填写家里的 Wi-Fi 名称', icon: 'none' });
      return;
    }

    this.setData({ connecting: true, resultState: '', errorText: '' });
    wx.showLoading({ title: '连接设备…', mask: true });
    try {
      await promisify(wx.createBLEConnection, { deviceId, timeout: 12000 });

      wx.showLoading({ title: '发现配网服务…', mask: true });
      const services = await promisify(wx.getBLEDeviceServices, { deviceId });
      const service = (services.services || []).find(
        (item) => normalizeUuid(item.uuid) === PROV_SERVICE_UUID
      );
      if (!service) {
        throw { errMsg: '未找到配网服务', errCode: 10004 };
      }

      const chars = await promisify(wx.getBLEDeviceCharacteristics, {
        deviceId,
        serviceId: service.uuid,
      });
      const characteristic = (chars.characteristics || []).find(
        (item) => item.properties && (item.properties.write || item.properties.writeNoResponse)
      );
      if (!characteristic) {
        throw { errMsg: '未找到可写特征', errCode: 10005 };
      }

      await promisify(wx.notifyBLECharacteristicValueChange, {
        deviceId,
        serviceId: service.uuid,
        characteristicId: characteristic.uuid,
        state: true,
      });

      // 安卓请求更大 MTU 以减少分包次数；iOS 由系统自动协商，失败可忽略
      if (wx.setBLEMTU) {
        try {
          await promisify(wx.setBLEMTU, { deviceId, mtu: 256 });
        } catch (err) {
          console.warn('[ble-provision] setBLEMTU 忽略', err);
        }
      }

      const resultPromise = this.waitProvisionResult();
      wx.showLoading({ title: '正在写入 Wi-Fi…', mask: true });
      await writeInChunks({
        deviceId,
        serviceId: service.uuid,
        characteristicId: characteristic.uuid,
        text: buildProvisionPayload(ssid, password),
      });

      wx.showLoading({ title: '等待设备确认…', mask: true });
      const result = await resultPromise;
      if (result && result.ok) {
        this.finishSuccess(deviceName);
        return;
      }
      if (result && result.timeout) {
        this.finishFail('等待设备响应超时，请确认设备仍在配网模式');
        return;
      }
      this.finishFail((result && result.error) || '设备拒绝了 Wi-Fi 配置');
    } catch (err) {
      this.finishFail(bleErrorMessage(err));
    }
  },

  finishSuccess(deviceName) {
    this.clearResultWaiter();
    wx.hideLoading();
    this.setData({ connecting: false, resultState: 'success' });
    wx.showToast({ title: '配网成功', icon: 'success' });
    wx.showModal({
      title: '配网成功',
      content: `${deviceName || '设备'} 已保存 Wi-Fi，正在重启并尝试联网。重启后可在设备状态中查看在线情况。`,
      showCancel: false,
      success: () => {
        wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/profile/index' }) });
      },
    });
  },

  finishFail(message) {
    this.clearResultWaiter();
    wx.hideLoading();
    this.setData({ connecting: false, resultState: 'fail', errorText: message });
    wx.showToast({ title: message, icon: 'none', duration: 2500 });
    if (this.data.deviceId) {
      wx.closeBLEConnection({ deviceId: this.data.deviceId, complete: () => {} });
    }
  },

  clearResultWaiter() {
    if (this._notifyTimer) {
      clearTimeout(this._notifyTimer);
      this._notifyTimer = null;
    }
    this._notifyResolve = null;
    this._resultText = '';
  },

  cleanup() {
    if (this._focusTimer) {
      clearTimeout(this._focusTimer);
      this._focusTimer = null;
    }
    this.clearResultWaiter();
    if (wx.offBluetoothDeviceFound) wx.offBluetoothDeviceFound(this.handleDeviceFound);
    if (wx.offBLEConnectionStateChange) {
      wx.offBLEConnectionStateChange(this.handleConnectionState);
    }
    if (wx.offBLECharacteristicValueChange) {
      wx.offBLECharacteristicValueChange(this.handleNotify);
    }
    if (this.data.deviceId && wx.closeBLEConnection) {
      wx.closeBLEConnection({ deviceId: this.data.deviceId, complete: () => {} });
    }
    if (wx.stopBluetoothDevicesDiscovery) {
      wx.stopBluetoothDevicesDiscovery({ complete: () => {} });
    }
    if (wx.closeBluetoothAdapter) {
      wx.closeBluetoothAdapter({ complete: () => {} });
    }
    this._adapterOpened = false;
  },
});
