/**
 * BLE 配网客户端（适配固件 protocomm 的 wifi-config 端点）。
 *
 * 协议要点（与 firmware/src/service/ble_prov.c 对齐）：
 * - 设备名：ElderCall-XXXX（广播名）；
 * - 服务/特征 UUID：0000FF01-6969-8AA2-4FF3-6B3F1C5ADFB4；
 * - 写入内容：UTF-8 JSON {"ssid":"...","password":"..."}；
 * - 微信单次写入上限 20 字节，固件端按会话累计分片直到收齐 JSON；
 * - 特征要求 LE Secure Connections 加密，首次写入会触发系统配对（Just Works）。
 */

export const PROV_DEVICE_PREFIX = 'ElderCall-';
export const PROV_SERVICE_UUID = '0000FF01-6969-8AA2-4FF3-6B3F1C5ADFB4';
export const PROV_CHAR_UUID = PROV_SERVICE_UUID;
/** 微信小程序单次 BLE 写入建议上限（字节） */
export const MAX_CHUNK_BYTES = 20;

/** 字符串 → UTF-8 字节（不使用 TextEncoder，兼容低版本基础库） */
export function utf8Encode(text) {
  const str = String(text == null ? '' : text);
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      const point = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f)
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

/** UTF-8 字节 → 字符串（用于解析固件回包） */
export function utf8Decode(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else if (b >= 0xc0 && b < 0xe0) {
      out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[++i] & 0x3f));
    } else if (b >= 0xe0 && b < 0xf0) {
      out += String.fromCharCode(
        ((b & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f)
      );
    } else if (b >= 0xf0) {
      const point =
        ((b & 0x07) << 18) |
        ((bytes[++i] & 0x3f) << 12) |
        ((bytes[++i] & 0x3f) << 6) |
        (bytes[++i] & 0x3f);
      const offset = point - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
    }
  }
  return out;
}

/** UUID 归一化：统一大写，兼容 Android 返回的小写形式 */
export function normalizeUuid(uuid) {
  return String(uuid || '').toUpperCase();
}

/** 设备名是否属于本项目的配网广播 */
export function isProvisioningDevice(name) {
  return !!name && name.indexOf(PROV_DEVICE_PREFIX) === 0;
}

/** 构造写入固件的配网 JSON（密码可为空=开放网络） */
export function buildProvisionPayload(ssid, password) {
  return JSON.stringify({
    ssid: String(ssid || '').trim(),
    password: String(password || ''),
  });
}

/**
 * 解析固件回包；未收齐（不是完整 JSON）返回 null。
 * @returns {{ok:boolean,error?:string}|null}
 */
export function parseProvisionResult(buffer) {
  let parsed;
  try {
    const text = utf8Decode(buffer).trim();
    if (!text || text[0] !== '{' || text[text.length - 1] !== '}') return null;
    parsed = JSON.parse(text);
  } catch (err) {
    return null;
  }
  if (!parsed || typeof parsed.ok !== 'boolean') return null;
  return { ok: parsed.ok, error: parsed.error || '' };
}

/**
 * 按 20 字节分片写入特征。
 * @param {object} options deviceId/serviceId/characteristicId/text
 * @returns {Promise<number>} 实际写入字节数
 */
export function writeInChunks(options) {
  const bytes = utf8Encode(options.text);
  const chunkSize = options.chunkSize || MAX_CHUNK_BYTES;
  const delay = typeof options.delayMs === 'number' ? options.delayMs : 20;
  let offset = 0;

  return new Promise((resolve, reject) => {
    const next = () => {
      if (offset >= bytes.length) {
        resolve(bytes.length);
        return;
      }
      const end = Math.min(offset + chunkSize, bytes.length);
      const chunk = bytes.slice(offset, end).buffer;
      wx.writeBLECharacteristicValue({
        deviceId: options.deviceId,
        serviceId: options.serviceId,
        characteristicId: options.characteristicId,
        value: chunk,
        success: () => {
          offset = end;
          setTimeout(next, delay);
        },
        fail: reject,
      });
    };
    next();
  });
}

/** 微信 BLE 错误码 → 可读提示 */
export function bleErrorMessage(err) {
  const code = err && (err.errCode || err.errno || err.code);
  const map = {
    10000: '蓝牙适配器未初始化',
    10001: '蓝牙不可用，请检查手机蓝牙是否开启',
    10002: '未找到指定设备，请靠近设备后重试',
    10003: '连接设备失败，请重试',
    10004: '未找到配网服务，请确认设备处于配网模式',
    10005: '未找到可写特征，请更新设备固件',
    10006: '连接已断开，请重试',
    10007: '特征不支持该操作',
    10008: '系统蓝牙异常，请关闭再打开蓝牙',
    10009: '系统版本过低，不支持 BLE',
    10012: '连接超时，请重试',
  };
  if (code && map[code]) return map[code];
  return (err && (err.errMsg || err.message)) || '蓝牙操作失败，请重试';
}
