# 小程序端 BLE 配网 / 离线中继 Mock 测试说明

本文面向**无屏幕设备**（手环）的 BLE 配网联调，覆盖固件侧已实现的
`comm/ble_prov`（配网）与 `ble/ble_beacon` 的离线中继特征，供小程序 / 台架 Mock
按同一份协议验证。

- 固件入口：[ble_prov.c](../../firmware/src/comm/ble_prov.c)、[ble_beacon.c](../../firmware/src/ble/ble_beacon.c)
- 端口约定：[wifi_setup.c](../../firmware/src/comm/wifi_setup.c) 负责写 NVS、1s 重启

---

## 1. 设备处于哪种配网模式

| 场景 | 固件行为 | 手机侧该做什么 |
| --- | --- | --- |
| NVS 有 `wifi_ssid`，15s 内连上 | STA 已连接，启动自定义信标 `ElderBand`（0xFFF0） | 无需配网 |
| NVS 无凭据 / STA 超时 | `WIFI_PROV_BLE_ENABLE=1`（默认）→ BLE 配网广播 `ElderCall-XXXX` | 走本文 2~4 节 |
| BLE 配网启动失败 | 自动降级 AP 热点 `ElderCall-XXXX`（192.168.4.1 门户） | 浏览器打开门户 |
| `WIFI_PROV_BLE_ENABLE=0` | 直接进入 AP 门户 | 同上 |

`XXXX` = `deviceId` 后 4 位（台架未写入 `netcfg/deviceId` 时由蓝牙 MAC 派生，形如 `XIAO-A1B2C3` → 后缀 `1B2C`）。

---

## 2. BLE 配网 GATT 结构

服务使用 128 位 UUID，**特征 UUID = 服务 UUID 的第 12、13 字节替换为端点编号**：

```
服务 UUID       : b4df5a1c-3f6b-f34f-a28a-69690000   （小端字节序发送）
proto-ver  端点 : b4df5a1c-3f6b-f34f-a28a-6969feff   （只读，返回版本串）
wifi-config端点 : b4df5a1c-3f6b-f34f-a28a-6969ff01   （读/写，配网通道）
```

安全要求：两个特征均为 `READ_ENC | WRITE_ENC`（LE Secure Connections，Just Works）。
**未配对加密的连接写入会返回 ATT 错误（Insufficient Encryption）**，手机需先完成系统配对弹窗。

### 报文

- 一次写入必须是一条完整请求（protocomm 不跨写拼接），内容为 UTF-8 JSON：

```json
{"ssid":"MyHome-2.4G","password":"12345678"}
```

- 写完立刻读同一特征，得到响应（约 12 字节）：

```json
{"ok":true}
```

- 失败响应：`{"ok":false,"error":"ssid required"}` / `{"ok":false,"error":"nvs"}`。
- 收到 `{"ok":true}` 后设备 **1 秒内重启**并尝试连接该 Wi-Fi；连接失败会重新进入配网广播。

> 报文长度约 60 字节，Android 需先 `wx.setBLEMTU(deviceId, 185)`（默认 MTU 23 只能写 20 字节）；
> iOS 由系统自动协商 MTU，无需调用。

---

## 3. nRF Connect 手工验证（不写代码）

1. 串口确认固件日志：`BLE 配网广播中: ElderCall-1B2C`。
2. nRF Connect 扫描到 `ElderCall-1B2C` → CONNECT。
3. 展开服务 `b4df5a1c-...6969feff` 与 `...6969ff01`，确认特征属性含 `Write`（加密标志）。
4. 首次读写会触发配对请求，点「Pair」。
5. 在 `...6969ff01` 上点 ↑（Write），类型选 **Text (UTF-8)**，输入
   `{"ssid":"MyHome-2.4G","password":"12345678"}`，发送。
6. 点 ↓（Read）确认返回 `{"ok":true}`；约 1s 后设备断开重启。
7. 串口应出现：`已保存 Wi-Fi 配置: ssid=MyHome-2.4G，1s 后重启` → 重启后 `Wi-Fi 已连接`。

---

## 4. 微信小程序 Mock 流程

```js
// 1) 扫描并连接
wx.openBluetoothAdapter({ success: () => {
  wx.startBluetoothDevicesDiscovery({ allowDuplicatesKey: false });
}});

// 2) onBluetoothDeviceFound 中按 name === 'ElderCall-1B2C' 过滤，拿到 deviceId

// 3) 连接
wx.createBLEConnection({ deviceId, success: () => {
  // Android 先协商 MTU（固件已把 preferred MTU 设为 247）
  wx.setBLEMTU({ deviceId, mtu: 185, complete: () => {
    wx.getBLEDeviceServices({ deviceId, success: (res) => {
      // 找到 uuid 含 '6969FF01' 的服务
    }});
  }});
}});

// 4) 写 JSON（务必一次写完）
const payload = JSON.stringify({ ssid: 'MyHome-2.4G', password: '12345678' });
const buffer = new Uint8Array([...payload].map(c => c.charCodeAt(0))).buffer;
wx.writeBLECharacteristicValue({
  deviceId,
  serviceId: 'B4DF5A1C-3F6B-F34F-A28A-6969FF01',
  characteristicId: 'B4DF5A1C-3F6B-F34F-A28A-6969FF01',
  value: buffer,
  writeType: 'write',   // 需要响应，便于确认写入成功
});

// 5) 读响应
wx.readBLECharacteristicValue({ deviceId, serviceId, characteristicId });
// onBLECharacteristicValueChange 中把 ArrayBuffer 转字符串，期望 {"ok":true}
```

Mock 校验点：

| 检查项 | 期望 |
| --- | --- |
| 广播名 | `ElderCall-` + deviceId 后 4 位 |
| 未配对写 | 失败（Insufficient Encryption）→ 触发系统配对 |
| 配对后写 | 成功，读回 `{"ok":true}` |
| 缺 ssid | `{"ok":false,"error":"ssid required"}` |
| 重启后 | 串口 `Wi-Fi 已连接`，广播切换为 `ElderBand`（0xFFF0） |

> 说明：当前固件未启用 protocomm 的 Security0/1/2（会在链路上再套一层握手），
> 而是依赖 BLE 链路加密保护 SSID/密码；小程序侧无需实现 SRP/X25519。
> 若后续量产要求应用层加密，再切到 `protocomm_security1` 并同步更新小程序实现。

---

## 5. 离线数据 BLE 中继 Mock（固件已入网时）

入网成功后固件广播 `ElderBand`，服务 `0xFFF0` 下有三个特征：

| 特征 | 属性 | 用途 |
| --- | --- | --- |
| 0xFFF1 | READ_ENC | 在场校验令牌（32 位 hex） |
| 0xFFF2 | READ_ENC | 离线录音包分包读取 |
| 0xFFF3 | WRITE_ENC | 写入 eventId 作为 ACK，触发删除本地缓存 |

读取包格式（每次 Read 一个包，需 MTU ≥ 210，固件 preferred MTU 247）：

```
[flags:1][nameLen:1][eventId:nameLen][payload ≤ 160]
  flags bit0 = START：该文件首包（携带 eventId）
  flags bit1 = MORE ：本文件还有后续包
  队列空 / 等待 ACK：返回 2 字节 [0x00][0x00]
```

Mock 步骤：

1. 用 `adb shell` 或测试代码在设备 `/littlefs/q/` 放入 `evt-001.evt`（任意二进制内容）。
2. 连接 `ElderBand` 并完成配对，读取 0xFFF2：首包 `flags=0x03`、`eventId="evt-001"`、160 字节。
3. 循环读取直到 `flags` 不含 MORE，拼接成完整文件。
4. 再读一次应得到空包 `00 00`（等待 ACK）。
5. 向 0xFFF3 写入 ASCII `evt-001`，串口打印 `relay: evt-001 delivered, cache removed`。
6. 再次读取 0xFFF2，应进入下一个文件或返回空包；`ls /littlefs/q` 确认文件已删除。

---

## 6. AP 门户配网（备选路径）快速自测

1. 擦除 NVS（`idf.py erase-flash` 或长按复位后重新烧录）使设备无凭据。
2. 手机连 `ElderCall-XXXX`（无密码），浏览器访问任意 http 域名应自动跳到配网页。
3. 选择 Wi-Fi、输入密码、点「保存并重启」，1s 后设备重启并连接。
4. 也可直接用 `curl` 验证接口：

```bash
curl -X POST http://192.168.4.1/configure \
  -H "Content-Type: application/json" \
  -d '{"ssid":"MyHome-2.4G","password":"12345678"}'
# 期望 {"ok":true}，1s 后设备重启
```
