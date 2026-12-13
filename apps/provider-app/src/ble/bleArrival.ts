/**
 * Web Bluetooth 到达校验封装（Task 3）。
 * 手环 GATT：Service 0xFFF0 / Characteristic 0xFFF1（READ，需加密链路）。
 * 流程：选择手环 -> 尽量读取广播 RSSI 与 deviceId -> 连接 GATT -> 读取动态令牌。
 * 注意：Web Bluetooth 不保证暴露广播数据；不支持时 RSSI 回退 -60 并标记 rssiMeasured=false。
 */

export interface BleArrivalResult {
  /** 手环返回的 32 位十六进制动态令牌 */
  token: string;
  /** 连接/广播 RSSI（dBm），用于 /arrive 上报 */
  rssi: number;
  /** 是否真实采集到 RSSI（false 表示浏览器未暴露广播，使用回退值） */
  rssiMeasured: boolean;
  deviceName: string;
}

export class BleArrivalError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'BleArrivalError';
    this.code = code;
  }
}

const SERVICE_UUID = 0xfff0;
const TOKEN_CHARACTERISTIC_UUID = 0xfff1;
const BEACON_NAME_PREFIX = 'ElderBand';
const MANUFACTURER_COMPANY_ID = 0xffff;
/** 浏览器不暴露广播时的 RSSI 回退值（服务端仅弱信号告警，不阻断） */
const FALLBACK_RSSI = -60;

interface BleGattServer {
  connected: boolean;
  connect(): Promise<BleGattServer>;
  disconnect(): void;
  getPrimaryService(service: number): Promise<BleService>;
}

interface BleService {
  getCharacteristic(characteristic: number): Promise<BleCharacteristic>;
}

interface BleCharacteristic {
  value?: DataView | null;
  readValue(): Promise<DataView>;
}

interface BleDevice extends EventTarget {
  id: string;
  name?: string | null;
  gatt?: BleGattServer;
  watchAdvertisements?: () => Promise<void>;
  stopWatchingAdvertisements?: () => void;
}

interface BleAdvertisementEvent extends Event {
  rssi?: number;
  manufacturerData?: Map<number, DataView>;
}

interface BluetoothNavigator extends Navigator {
  bluetooth?: {
    requestDevice(options: {
      filters: Array<{ namePrefix?: string }>;
      optionalServices?: number[];
    }): Promise<BleDevice>;
  };
}

/** 当前环境是否支持 Web Bluetooth（Android Chrome / 桌面 Chrome）。 */
export function isBleArrivalSupported(): boolean {
  return typeof navigator !== 'undefined' && !!(navigator as BluetoothNavigator).bluetooth;
}

/** 从广播 Manufacturer Data（Company 0xFFFF）解析手环 deviceId ASCII。 */
function readAdvertisedDeviceId(data?: Map<number, DataView>): string | null {
  const view = data?.get(MANUFACTURER_COMPANY_ID);
  if (!view) return null;
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let text = '';
  for (const byte of bytes) {
    if (byte === 0) break;
    if (byte >= 0x20 && byte <= 0x7e) text += String.fromCharCode(byte);
  }
  return text || null;
}

/** 等待一帧广播，拿到 RSSI 与 deviceId；不支持或超时则返回空对象。 */
function waitForAdvertisement(
  device: BleDevice,
  timeoutMs = 1200,
): Promise<{ rssi?: number; deviceId?: string | null }> {
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: { rssi?: number; deviceId?: string | null }) => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      device.removeEventListener('advertisementreceived', onAdvertisement);
      try {
        device.stopWatchingAdvertisements?.();
      } catch {
        /* 忽略停止失败 */
      }
      resolve(value);
    };
    const onAdvertisement = (event: Event) => {
      const adv = event as BleAdvertisementEvent;
      finish({ rssi: adv.rssi, deviceId: readAdvertisedDeviceId(adv.manufacturerData) });
    };
    device.addEventListener('advertisementreceived', onAdvertisement);
    timer = setTimeout(() => finish({}), timeoutMs);
    device.watchAdvertisements?.().catch(() => finish({}));
  });
}

/**
 * 连接目标手环并读取验证令牌，成功即代表 BLE 物理在场。
 * @param expectedDeviceId 订单关联的 deviceId；广播可见时做一致性校验
 */
export async function verifyBandPresence(
  expectedDeviceId?: string | null,
): Promise<BleArrivalResult> {
  const nav = navigator as BluetoothNavigator;
  if (!nav.bluetooth) {
    throw new BleArrivalError(
      'BLE_UNSUPPORTED',
      '当前环境不支持蓝牙校验，请使用 Android Chrome 打开，或安装接单人 App 后重试',
    );
  }

  let device: BleDevice;
  try {
    device = await nav.bluetooth.requestDevice({
      filters: [{ namePrefix: BEACON_NAME_PREFIX }],
      optionalServices: [SERVICE_UUID],
    });
  } catch {
    throw new BleArrivalError('BLE_CANCELLED', '未选择手环或蓝牙权限被拒绝');
  }

  let rssi: number | undefined;
  if (typeof device.watchAdvertisements === 'function') {
    const advertisement = await waitForAdvertisement(device);
    rssi = advertisement.rssi;
    const expected = expectedDeviceId?.trim();
    if (expected && advertisement.deviceId && advertisement.deviceId !== expected) {
      throw new BleArrivalError(
        'BLE_DEVICE_MISMATCH',
        `扫描到的手环 ${advertisement.deviceId} 与订单 ${expected} 不一致，请确认到达了正确地址`,
      );
    }
  }

  const gatt = device.gatt;
  if (!gatt) {
    throw new BleArrivalError('BLE_GATT_UNAVAILABLE', '该手环不支持 GATT 连接');
  }

  let server: BleGattServer;
  try {
    server = await gatt.connect();
  } catch {
    throw new BleArrivalError('BLE_CONNECT_FAILED', '连接手环失败，请靠近老人手环后重试');
  }

  try {
    const service = await server.getPrimaryService(SERVICE_UUID);
    const characteristic = await service.getCharacteristic(TOKEN_CHARACTERISTIC_UUID);
    // 未配对时浏览器会先触发配对；readValue 失败通常代表加密链路未建立
    const value = await characteristic.readValue();
    const token = new TextDecoder().decode(value).trim();
    if (!/^[0-9a-f]{32}$/.test(token)) {
      throw new BleArrivalError('BLE_TOKEN_INVALID', '手环返回的验证令牌无效，请重试');
    }
    const rssiMeasured = typeof rssi === 'number';
    return {
      token,
      rssi: rssiMeasured ? (rssi as number) : FALLBACK_RSSI,
      rssiMeasured,
      deviceName: device.name || BEACON_NAME_PREFIX,
    };
  } catch (error) {
    if (error instanceof BleArrivalError) throw error;
    throw new BleArrivalError('BLE_READ_FAILED', '读取验证令牌失败，请同意配对后重试');
  } finally {
    try {
      server.disconnect();
    } catch {
      /* 忽略断开失败 */
    }
  }
}
