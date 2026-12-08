# 老年人一键呼叫手环固件（firmware/）

目标硬件：**Seeed XIAO ESP32-S3**（8MB Flash / 8MB PSRAM），PlatformIO + ESP-IDF 6.1.1，
使用 **vendored `esp-opus`** 做真实 Opus 编码。本文覆盖固件工程、主机单测与真机联调现状。

## 1. 目录结构

```
firmware/
├── platformio.ini            # release/debug/native 三套环境
├── partitions.csv            # app + littlefs 自定义分区表
├── sdkconfig.defaults        # 基线配置
├── sdkconfig.release         # 发布配置（INFO 日志、48KB 主任务栈）
├── components/
│   └── esp-opus/             # vendored Opus（MIT，78/esp-opus，IDF 5.x/6.x 适配）
├── scripts/                  # build / test_native / provision_nvs
├── src/
│   ├── app/                  # call_flow、recorder、recorder_timing、opus_chunk、
│   │                         # prompt_player、error_codes、main
│   ├── board/                # board_gpio、button、i2s_audio（ICS-43434 RX + MAX98357 TX）
│   ├── comm/                 # event_serializer、device_mqtt_client、net_transport、
│   │                         # modem_4g、offline_queue(+littlefs)、oss_client、provisioning
│   ├── contracts/            # device_event.h（从 shared/contracts/generated 复制）
│   ├── nfc/                  # nfc_st25r3916（已搁置，main 不再调用；事件恒填 NONE）
│   └── power/                # power_mgmt（看门狗、深睡、唤醒原因）
└── test/                     # Unity 主机单测（10 套，其中 1 套需 libopus）
```

`src/contracts/device_event.h` 为生成物副本，**禁止手改**；契约变更请在
`shared/contracts` 修改 schema 并重新生成后复制过来（C-05/E-03/E-04）。

## 2. 安装与编译

```bash
python -m pip install platformio
pio --version

# 在 firmware/ 下：
pio run -e release          # 发布构建（INFO 日志）
pio run -e debug            # 调试构建（DEBUG 日志）
pio run -e release -t upload
pio device monitor -b 115200
```

Windows 若 `pio` 不在 PATH：

```powershell
cd firmware
& "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe" run -e release -t upload
& "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe" device monitor -b 115200
```

也可使用：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build.ps1
powershell -ExecutionPolicy Bypass -File scripts/build.ps1 -Environment debug -Upload
```

### Opus 依赖说明

组件仓库 `components-file.espressif.com` 对 `espressif/esp-libopus` 返回 403，
因此 Opus 以源码形式放在 `components/esp-opus/`，由 IDF 直接编译，无需 `idf_component.yml`。

该组件编译时定义了 **`-DUSE_ALLOCA`**：`opus_encode` 每次会把 CELT/SILK 工作区
（约 8–12KB）通过 `alloca` 放在调用者栈上。因此：

- `CONFIG_ESP_MAIN_TASK_STACK_SIZE=49152`（48KB），不可调小
- 录音开始 1 秒后会打印真实栈余量：
  `RECORDER: stack watermark after 1s encode: N bytes`（当前约 26KB，安全）
- 若后续要把编码挪到独立任务，该任务栈同样不得小于 32KB

## 3. 主机单元测试

无需 PlatformIO/ESP-IDF，仅需主机 gcc：

```bash
./scripts/test_native.sh
# 或 Windows:
powershell -ExecutionPolicy Bypass -File scripts/test_native.ps1
```

最近一次结果：**9 套通过 / 1 套跳过（0 失败）**。

| 套件 | 内容 |
|---|---|
| `test_event_serializer` | 字段完整、枚举与契约一致、超 512B 拒发、非法字段拒绝 |
| `test_recorder_timing` | 180s 上限、8s 静音、600s 总时长、5s 取消窗口、长按 3s、30s/1500 packet 分片 |
| `test_call_flow` | IDLE→RECORDING→UPLOADING→SLEEP、取消不上传、上传失败提示、提示集固定 |
| `test_chunk_stream` | `[uint16 length][packet]` 流可逐包切分、截断/零长/溢出拒绝 |
| `test_offline_queue` | 落盘、重复 eventId 去重、补传改写为 OFFLINE_BACKFILL、ack 删除 |
| `test_modem_4g` | 模拟 4G 状态迁移顺序（POWERED→DIALED→PDP_ACTIVE→PSM）与 AT 顺序 |
| `test_provisioning` | NVS 空配置进入 CLI、写入可读回、日志脱敏、端口/APN 校验、空 SSID 拒绝 |
| `test_net_transport` | 发布成功、失败自动入补传队列、非法参数拒绝 |
| `test_oss_client` | 对象 key 确定性生成、输出缓冲不足拒绝、非法参数拒绝 |
| `test_opus_codec` | 16000Hz/单声道/320 样本编解码往返（需主机 libopus，默认 SKIP） |

安装 libopus 后可用 `test_native.sh --with-opus` / `test_native.ps1 -WithOpus` 执行真实编解码。

## 4. 配网与工厂预置

1. 首次烧录（或 NVS 无配置）后复位，串口出现「未找到配网配置，进入串口配网模式」。
2. 输入 Wi-Fi SSID 回车；输入密码回车，**密码输入不回显**（`termios` 关闭 ECHO，
   失败时降级为普通读取，不会因 UART 驱动未安装导致日志递归崩溃）。
3. 写入 NVS（SSID/密码/`net_transport=WIFI`）后自动重启联网。
4. 日志只打印脱敏值（如 `H*****`），不输出完整凭据。

工厂预置见 [scripts/provision_nvs.md](scripts/provision_nvs.md) 与 `scripts/provision_nvs.ps1`。

其他 NVS 键：`modem_apn`、`mqtt_host`、`mqtt_port`、`net_transport`
（`WIFI`/`MODEM_4G`）、`device_id`、`fw_version`。缺失 `mqtt_host` 时使用编译期默认值
`PROVISIONING_DEFAULT_MQTT_HOST`（非密钥，可用 `-D` 覆盖），不硬编码凭据。

## 5. 音频链路（真机已验证）

**分时复用**：同一时刻只存在 TX 或 RX 一个通道，且始终为 master。

```
按键 → 播报「请说」(TX master) → 关功放 → 麦克风上电并等待 500ms
→ 创建 RX master → I2S DMA 启动 → Opus 编码 → PSRAM 暂存
→ 停止条件命中 → 关闭 RX → 切回 TX 播报结果 → 上传/深睡
```

- 不采用全双工：IDF 会把共存时的 TX 自动降为 slave，而播报阶段 RX 未使能，
  TX 没有 BCLK/WS，`i2s_channel_write` 会直接超时（真机表现为 `play failed: 4`）。
- ICS-43434：16kHz / 16bit / 单声道，DMA 4×320 帧；仅录音期间上电。
- MAX98357：同一 I2S0 的 TX，提示音为运行时合成的提示音序列，不是录音回放。
- 编码：`opus_encoder_create(16000, 1, OPUS_APPLICATION_VOIP)`，20ms 帧、24kbps、
  complexity=3、VBR 关闭、丢包率 5%。
- **录音期间不访问 Flash**：编码包带 `[uint16 LE length]` 头先追加到
  **2MB PSRAM spool**（600s@24kbps 约 1.8MB），停止录音后再一次性切分落盘。
  这样避免 SPI Flash 编程（关 cache + 跨核 IPC）与 I2S DMA/PSRAM 活动叠加。
- 落盘：`/littlefs/rec/<eventId>/chunk_<n>.opus`，30s 或 1500 packet 一个分片；
  同时写 `manifest.json`（codec/sampleRate/channels/bitrate/chunks/durationMs/totalBytes）。
- 停止条件：静音 8s、单次 180s、用户短按、长按 3s 取消；取消会删除全部分片与 manifest。
- 看门狗：主任务 10s 超时并在主循环喂狗；Wi-Fi/MQTT 等阻塞等待改为 **1s 切片喂狗**，
  且 Wi-Fi 关联超时收紧为 3s，失败即停 WiFi，避免 `task_wdt` 复位与按键卡顿。

真机日志判定录音成功：

```
I recorder: spool mode: 2048 KB PSRAM (no flash access while recording)
I i2s_audio: TX channel ready (master, 16000 Hz)
I PROMPT: "请说" played (real I2S TX tone)
I i2s_audio: RX channel ready (master, 16000 Hz)
I recorder: opus encoder ready: 16000Hz mono 24000bps complexity=3
I recorder: chunk opened: /littlefs/rec/<eventId>/chunk_0.opus
I CALL_FLOW: State -> RECORDING
I RECORDER: stack watermark after 1s encode: 26420 bytes
...
I recorder: spool flushed: 17670 bytes, 1 chunks
I recorder: manifest written: ... (chunks=1, packets=285, bytes=17670)
I RECORDER: Recording finished, total chunks: 1, total size: 17670 bytes
```

## 6. 网络与上传

- Wi-Fi：`esp_wifi` + `esp-mqtt`，QoS1 发布 `v1/devices/{deviceId}/events`，
  只等 `MQTT_EVENT_PUBLISHED`（传输层确认），不等业务下行。
  **连接超时 3s**：`WIFI_CONNECT_TIMEOUT_MS=3000`，超时立即 `esp_wifi_disconnect()` +
  `esp_wifi_stop()` 并返回 `ERROR_CODE_NETWORK`，绝不阻塞按键主循环（此前等待 15s 导致卡顿）。
- 4G：`modem_4g.c` 为 **Air780E 真实实现**：UART1（TX=GPIO5 / RX=GPIO6，115200）收发 AT，
  `modem_4g_power_on()` 拉高 PWRKEY(GPIO43) 1.5s → 拉低 → 等 2s → 发 `AT` 校验 `OK`；
  拨号（`AT+CGDCONT`/`AT+CGACT=1,1`）与 PSM 均按 `OK` 校验，失败返回 `ERROR_CODE_NETWORK`。
- 上传：`oss_client` 需要后端 `POST /orders/:id/evidence/presign` 返回的预签名 URL；
  未配置时明确失败（不伪造成功）并写入离线补传队列，随后播报「网络不可用」并深睡。
- 上传失败不会阻塞按键流程；下次唤醒可继续补传。

## 7. 已知 Mock / TODO（真实对接替换点）

| 位置 | 现状 | TODO |
|---|---|---|
| `comm/modem_4g.c` | Air780E 真实 UART AT：开机/拨号/PSM 已接 | 补 SIM 就绪/网络注册 URC 重试与 PPP netif 出网 |
| `comm/net_transport.c` | Wi-Fi MQTT 已真实发送，3s 超时快速失败 | 4G PPP netif + MQTT 客户端 |
| `comm/oss_client.c` | 使用后端预签名 URL 直传，未配置则失败入队 | 接入现场可用的 OSS 预签名地址 |
| `nfc/nfc_st25r3916.c` | **已搁置**：main 不再调用，事件恒填 `DEVICE_NFC_STATE_NONE` | 后续接回时再恢复 init/verify |
| `app/main.c` utc_ms | `time(NULL)`，未校时 | SNTP 校时（G-09 时间戳） |
| 主机 `test_opus_codec` | 无主机 libopus 时 SKIP | 安装 libopus 后跑真实编解码往返 |

## 8. 电路/功耗约束

- 引脚分配（`board_gpio.h`）：

| 功能 | GPIO | 说明 |
|---|---|---|
| 按键 | 0 | 低有效，内部上拉，另一端 GND |
| I2S BCLK | 1 | 音频板 bclk(=sck)，TX/RX 共用 |
| I2S LRCLK | 2 | 音频板 lrclk(=ws)，TX/RX 共用 |
| I2S DIN（功放） | 3 | MCU → 板 din（I2S TX） |
| I2S SD（麦克风） | 4 | 板 sd → MCU（I2S RX） |
| 4G UART TX | 5 | → Air780E rxd |
| 4G UART RX | 6 | ← Air780E txd |
| 4G PWRKEY | 43 | 高脉冲 1.5s 开机，空闲保持低 |

  > GPIO43 同时是 UART0 TXD；日志请走 USB-Serial-JTAG，避免与 PWRKEY 冲突。

- **禁止 5V 升压**（E-15）：整机仅 3.3V LDO；音频板常供，无独立 shutdown 脚。
- **NFC 已搁置**：不初始化读卡器、不打印 "NFC not present"，事件恒填 `DEVICE_NFC_STATE_NONE`。
- 深睡仅保留按键 EXT1（低电平）与心跳定时器唤醒；麦克风断电、功放关闭。
- 看门狗 10s；主循环每轮喂狗，网络等待按 1s 切片喂狗。
- 目标深睡 ≤50μA 为设计目标，尚未实测。

## 9. 验证现状

- PlatformIO 已安装；`release` 构建通过（Flash 约 39%，静态 RAM 约 17%）。
- 真机（XIAO ESP32-S3）已验证：按键 → 提示音 → 录音 → Opus 编码 → PSRAM spool
  → 停止 → LittleFS 落盘 → manifest → 上传失败入队 → 深睡。
- 已知外部条件：需现场可用的 Wi-Fi AP 与后端 OSS 预签名 URL；否则上传按设计失败入队。
- 待验证：ESP32-S3 目标 HIL 长时间稳定性、4G 模组、NFC、深睡电流、主机 Opus 编解码。
