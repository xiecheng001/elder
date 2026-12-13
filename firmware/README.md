# 固件端（firmware）— 开发者详细设计

面向 **Seeed XIAO ESP32-S3**（8MB Flash / 8MB PSRAM）的 ESP-IDF 6.1.1 + PlatformIO 固件。
本文按「启动顺序 → 引脚 → 模块调用关系 → 数据字段 → 配网 → 构建验证」组织，可直接对照源码阅读。

> 当前 `src/app/main.c` 为 **4G + BLE 联调固件**：已完成 WiFi/BLE 配网、BLE 身份信标与离线中继、MQTT/HTTP 通道，
> 录音业务链路（`call_flow` / `recorder` / `i2s_audio`）代码已就绪，但 `app_main` 尚未把它们串起来（见 §3.2 正式业务接线）。

---

## 1. 启动顺序（Boot Sequence）

### 1.1 当前 `app_main` 实测顺序

| 步骤 | 调用 | 文件 | 作用 / 失败处理 |
|---|---|---|---|
| 1 | `ESP_LOGI` 版本横幅 | `app/main.c` | 打印 `UART1: TX=GPIO5 RX=GPIO6, PWRKEY=GPIO43, APN=CMNET` |
| 2 | `nvs_boot()` | `app/main.c` | `nvs_flash_init()`；`NO_FREE_PAGES` / `NEW_VERSION_FOUND` 时 `nvs_flash_erase()` 后重试 |
| 3 | `resolve_device_id()` | `app/main.c` | 读 `netcfg/deviceId`；缺失时用蓝牙 MAC 生成 `XIAO-XXXXXX`，写入全局 `s_device_id` |
| 4 | `provisioning_boot()` | `app/main.c` | 入网决策，见下表 4.1~4.3 |
| 4.1 | `wifi_setup_connect_sta()` | `comm/wifi_setup.c` | NVS 有 `wifi_ssid` → STA 连接，**15s 超时** |
| 4.2 | `ble_prov_start(s_device_id)` | `comm/ble_prov.c` | 无凭据/超时 → BLE 配网广播 `ElderCall-XXXX`，等待小程序下发 |
| 4.3 | `wifi_setup_start_portal(s_device_id)` | `comm/wifi_setup.c` | BLE 配网启动失败 → AP 热点 + DNS 劫持 + HTTP 门户 |
| 5 | `ble_beacon_boot()` | `app/main.c` → `ble/ble_beacon.c` | **仅入网成功时**启动身份信标 + 离线中继（NimBLE 与 BLE 配网互斥） |
| 6 | `fs_mount()` | `app/main.c` | 挂载 LittleFS 到 `/littlefs`（分区标签 `littlefs`，失败自动格式化） |
| 7 | `xTaskCreate(test_button_task)` | `app/main.c` | 按键轮询任务（10Hz），按下触发 `test_network_pipeline()` |
| 8 | 主循环 | `app/main.c` | `vTaskDelay(10s)` 保活（业务固件此处替换为休眠/心跳循环） |

调试宏（`app/main.c` 顶部）：`MODEM_AT_TEST_ON_BOOT=0`（开机不联网）、`AUDIO_TEST_ENABLE=0`、`WIFI_PROV_BLE_ENABLE=1`（1=BLE 配网，0=直接 AP 门户）。

### 1.2 正式业务固件的目标顺序（代码已就绪，待接线）

```text
app_main()
 ├─1. board_gpio_init()          防御性 GPIO：按键上拉、PWRKEY 空闲高、功放 SD=0
 ├─2. i2s_audio_init()           建立 I2S_NUM_0（RX/TX 分时复用）
 ├─3. prompt_player_init()       提示音（依赖 I2S）
 ├─4. modem_4g_init() + modem_4g_power_on()   PWRKEY 低脉冲 1.5s → 等 2s → AT 握手
 ├─5. provisioning_boot()        网络选择：NVS 凭据 → STA；否则 BLE/AP 配网
 ├─6. recorder_init()            一次性分配 256KB PSRAM 环形缓冲
 ├─7. call_flow_init()           注入 ops（录音/播报/上传/休眠回调）
 ├─8. power_mgmt_watchdog_init() 任务看门狗
 └─9. 主循环                     button_poll → call_flow_* → 空闲进入 deep sleep
```

---

## 2. 引脚与硬件连接

### 2.1 主控与供电

| 项目 | 参数 |
|---|---|
| 主控 | Seeed XIAO ESP32-S3（Octal PSRAM 8MB） |
| 框架 | ESP-IDF 6.1.1 + PlatformIO（`ESP-IDF` builder，`sdkconfig.release`） |
| 日志 | USB-Serial/JTAG，115200（**不走 UART0**，以便 GPIO43 复用为 PWRKEY） |
| 4G 供电 | DCDC 常开，无 EN 控制脚（`E-10` 说明见 `power_mgmt.c`） |

### 2.2 音频（一体化 8 脚音频板：ICS-43434 + MAX98357）

| XIAO | GPIO | 网络 | 方向 | 说明 |
|---|---|---|---|---|
| D0 | GPIO1 | BCLK / SCK | 输出 | 麦克风与功放共用位时钟 |
| D1 | GPIO2 | WS / LRCLK | 输出 | 共用声道时钟 |
| D2 | GPIO3 | DOUT → 板 din | 输出 | I2S TX，喂 MAX98357 |
| D3 | GPIO4 | 板 sd → DIN | 输入 | I2S RX，接 ICS-43434 数据 |
| D8 | GPIO7 | SD_MODE | 输出 | MAX98357 使能，**高有效**；默认拉低 |

- 单控制器 `I2S_NUM_0`，**TX/RX 不同时存在**，谁用谁创建通道，ESP32 始终 master。
- ICS-43434 为 32bit slot（24bit 左对齐），`i2s_audio_read()` 内部右移 16 位得到 int16 PCM。
- 放音前 `board_speaker_enable(true)`（GPIO7=1），录音前拉低。

### 2.3 Air780E Cat.1（4G）

| XIAO | GPIO | 网络 | 说明 |
|---|---|---|---|
| D4 | GPIO5 | ESP_TX → RXD | UART1 TX，115200 8N1 |
| D5 | GPIO6 | ESP_RX ← TXD | UART1 RX |
| D6 | GPIO43 | PWRKEY | 低脉冲 1.5s 开机，空闲保持高 |
| — | -1 | RST/DTR/RDY | 本方案未接（`BOARD_MODEM_RST_GPIO=-1`） |

### 2.4 其他

| 功能 | GPIO | 说明 |
|---|---|---|
| 按键 | GPIO0 | 低有效 + 内部上拉，唯一用户输入（`E-01`） |
| 电池采样 | -1 | 未接；`board_battery_read_mv()` 返回 0 |

---

## 3. 核心函数与调用关系

### 3.1 `app_main` 调用树（当前固件）

```text
app_main()
├── nvs_boot()                         → nvs_flash_init / nvs_flash_erase
├── resolve_device_id()                → nvs_open("netcfg","deviceId") / esp_read_mac
├── provisioning_boot()
│   ├── wifi_setup_connect_sta()
│   │   ├── read_nvs_text(wifi_ssid/wifi_password)
│   │   ├── wifi_core_init()           → esp_netif_init / esp_event_loop_create_default
│   │   │                                / esp_wifi_init / 注册 WIFI_EVENT、IP_EVENT
│   │   └── wifi_try_sta()             → esp_wifi_set_mode(STA) → start → connect
│   │                                    → xEventGroupWaitBits(15s)
│   ├── ble_prov_start()               → protocomm_new / set_version / add_endpoint
│   │                                    / protocomm_ble_start(NimBLE)
│   └── wifi_setup_start_portal()      → esp_wifi_set_mode(APSTA) / esp_wifi_start
│       ├── build_portal_html()        → esp_wifi_scan_start + 内嵌 HTML
│       ├── portal_start_http()        → httpd_start + /、/configure、/*
│       └── xTaskCreate(dns_hijack_task)
├── ble_beacon_boot() → ble_beacon_start()   → nimble_port_init / GATT 注册 / 广播
├── fs_mount()                         → esp_vfs_littlefs_register
└── xTaskCreate(test_button_task)      → gpio_config(GPIO0) + 轮询
    └── test_network_pipeline()
        ├── modem_ensure_online()      → modem_4g_init / power_on / modem_connect_network
        ├── modem_mqtt_publish()       → AT+MCONFIG…MPUB…MDISCONNECT
        └── upload_file_via_http()     → AT+HTTPINIT…HTTPACTION
```

### 3.2 录音链路（设计接线顺序）

```text
[按键任务 20~50ms 轮询]
button_poll(&btn, board_button_pressed(), now_ms)      board/button.c：30ms 去抖 + 3s 长按
        │  BUTTON_EVENT_PRESSED
        ▼
call_flow_button_down(&flow, now_ms)                   app/call_flow.c
        │  1) recorder_timing_begin_record()
        │  2) on_prompt(PLEASE_SPEAK)  → prompt_player_play()（I2S TX 播「请说」）
        │  3) on_record_start()
        ▼
recorder_start(&rec, event_id, now_ms)                 app/recorder.c：建 Opus 编码器 + chunk_0.opus
i2s_audio_rx_enable(true)                              board/i2s_audio.c：创建 RX 通道（SD_MODE=0）
        │
        ▼  [音频任务 20ms 周期]
i2s_audio_read(dst, 320, &n, timeout)                  → 32bit slot 右移 16 位
recorder_push_pcm(&rec, dst, n)                        → 写入 PSRAM 环形缓冲（满则 overflow）
call_flow_audio_frame(&flow, now_ms, has_voice)        → 8s 静音 / 180s / 600s 判定
recorder_process(&rec, now_ms)                         → 取 320 样本 → opus_encode → 2B 长度前缀
                                                         → staging 攒 10 帧 → PSRAM spool
        │  录音结束（静音/上限/手动按键）
        ▼
call_flow → finish_and_upload()
 ├── on_record_stop() → i2s_audio_rx_enable(false) + recorder_stop()（写 manifest.json + spool 落盘）
 ├── on_prompt(RECORDED_SENDING)
 └── on_upload()
     ├── modem_mqtt_publish(topic, json)        → CALL_TRIGGERED / OFFLINE_BACKFILL
     ├── oss_upload_audio() 或 upload_file_via_http()
     └── call_flow_upload_done(flow, now_ms, ok)
          └── 失败：offline_queue_enqueue() 落盘，下次心跳补传
```

取消路径：`recorder_timing_in_cancel_window()`（5s 内短按）或 `recorder_timing_long_press_cancels()`（长按 3s）
→ `cancel_recording()` → `on_discard` → `recorder_discard()` 删除全部分片，**绝不调用 `on_upload`**（`G-25`）。

### 3.3 4G 通信链路

```text
modem_connect_network(&modem)                          comm/modem_4g.c
├── at_send_command_ex("AT+CPIN?", "+CPIN: READY", 3s, resp, sizeof resp)   最多 15 次 × 2s
├── at_send_command_ex("AT+CSQ", "+CSQ:", …) + parse_int_after(resp,"+CSQ:",&csq)   CSQ=99 重试
├── at_send_command_ex("AT+CREG?", "+CREG:", …) + parse_creg_stat(resp,&stat)   stat∈{1,5}
├── at_send_command("AT+CGATT=1", "OK", …)
├── at_send_command("AT+CSTT=\"<apn>\"", "OK", …)
├── at_send_command("AT+CIICR", "OK", 30s)
└── at_send_command_ex("AT+CIFSR", "", …) + extract_ipv4(resp, ip, sizeof ip)
```

AT 原语（`comm/modem_4g.c`，导出给 `http_uploader`）：

| 函数 | 作用 | 关键行为 |
|---|---|---|
| `at_send_command_ex(cmd, expect, timeout, out, cap)` | 发指令并等待期望串（内部实现） | 自动追加 `\r\n`；超时/`ERROR` 返回 false；响应写入 `out`（CR/LF→空格） |
| `at_send_command(cmd, expect, timeout)` | 同上，不取响应 | 供连接流程使用 |
| `modem_at_send(cmd, expect, timeout, out, cap)` | 对外 AT 原语 | `http_uploader` 用它发 `HTTPINIT/HTTPPARA/HTTPDATA` |
| `modem_at_wait_for(expect, timeout, out, cap)` | 只等 URC 不发送 | 等 `+HTTPACTION: 1,200,…` |
| `modem_at_write_raw(data, len)` | 原始字节直写 UART | `HTTPDATA` 的文件体阶段 |
| `modem_at_flush_input()` | 清空接收环形缓冲 | 避免上一条命令响应污染 |
| `parse_int_after/parse_creg_stat/extract_ipv4` | 响应解析（内部） | CSQ、CREG、IP 提取 |

UART 底层：`uart_driver_install(UART_NUM_1, 2048, …)` + `modem_uart_rx_task` 把数据写入 2048B 软件环形缓冲（`rx_ring_push/pop`），AT 解析从环形缓冲读取。

MQTT 发布：`modem_mqtt_publish(topic, json)` → `AT+MCONFIG` → `AT+MIPSTART` → `AT+MCONNECT` → `AT+MPUB` → `AT+MDISCONNECT`（QoS1 短连接，`E-22`）。
HTTP 上传：`upload_file_via_http(url, filepath)` → `HTTPINIT` → `HTTPPARA(URL/CONTENT)` → `HTTPDATA`（512B 分块原始字节）→ `HTTPACTION=1`（30s 超时，最多 2 次）→ 200 才 `remove(filepath)`。

### 3.4 模块职责速查

| 文件 | 关键导出 | 职责 |
|---|---|---|
| `app/main.c` | `app_main` | 启动编排、按键测试任务 |
| `app/call_flow.c` | `call_flow_*` | 呼叫状态机（IDLE/RECORDING/UPLOADING/SLEEP），纯逻辑 + ops 注入 |
| `app/recorder_timing.c` | `recorder_timing_*` | 静音/时长/取消窗口判定（主机可测） |
| `app/recorder.c` | `recorder_init/start/push_pcm/process/stop/discard` | PCM → Opus → LittleFS 分片 |
| `app/opus_chunk.c` | `opus_chunk_begin/append_packet/should_cut` | `[uint16 len][packet]` 分片格式 |
| `app/prompt_player.c` | `prompt_player_play` | 固定提示音（E-31） |
| `board/board_gpio.c` | `board_gpio_init`、`board_speaker_enable`、`board_modem_power_enable` | 引脚与电源控制 |
| `board/button.c` | `button_poll` | 去抖 + 短按/长按事件 |
| `board/i2s_audio.c` | `i2s_audio_init/read/write/rx_enable` | I2S 分时复用 |
| `comm/modem_4g.c` | `modem_4g_*`、`modem_mqtt_publish`、`modem_at_*` | 4G AT + MQTT/HTTP 通道 |
| `comm/http_uploader.c` | `upload_file_via_http` | HTTP 文件上传，成功删文件 |
| `comm/wifi_setup.c` | `wifi_setup_*` | STA 优先 + AP 门户配网 |
| `comm/ble_prov.c` | `ble_prov_start/stop/active` | BLE 配网（protocomm + NimBLE） |
| `ble/ble_beacon.c` | `ble_beacon_start/stop/token` | 身份信标 + 离线中继（0xFFF1~0xFFF3） |
| `comm/event_serializer.c` | `event_serialize` | 固定字段序 JSON，>512B 整体拒发 |
| `comm/device_mqtt_client.c` | `mqtt_client_init/publish_event` | topic/clientId 构造 + 短连接发布 |
| `comm/net_transport.c` | `net_transport_connect/publish/close` | Wi-Fi / 4G 统一传输接口 |
| `comm/offline_queue.c` + `_littlefs.c` | `offline_queue_init/enqueue/dequeue/ack` | `<eventId>.evt` 落盘队列 |
| `comm/oss_client.c` | `oss_upload_audio` | 分片上传 OSS，输出 `audioRef` |
| `comm/provisioning.c` | `provisioning_load/ensure_configured` | NVS 读取 + 串口 CLI 配网（主机可测） |
| `power/power_mgmt.c` | `power_mgmt_enter_deep_sleep` | 看门狗、状态保存、EXT1/定时唤醒 |
| `nfc/nfc_st25r3916.c` | `nfc_init/verify/power_off` | ST25R3916 抽象（当前为模拟实现） |

---

## 4. 数据字段

### 4.1 设备事件（`contracts/device_event.h`，由 `shared/contracts` 生成）

| 字段 | C 类型 | 说明 |
|---|---|---|
| `schema_version` | `int` | 固定 1 |
| `event_id[37]` | char | 唯一事件 ID，≤36，后端幂等键 |
| `device_id[33]` | char | NVS 读取，禁止硬编码 |
| `firmware_version[16]` | char | 运行时读取 |
| `timestamp_ms` | `int64_t` | UTC epoch 毫秒 |
| `type` | `device_event_type_t` | CALL_TRIGGERED / HEARTBEAT / NFC_VERIFIED / LOW_BATTERY / OFFLINE_BACKFILL |
| `audio_ref[128]` | char | OSS object key，空串=null；禁止 base64 |
| `audio_manifest[256]` | char | 分片 manifest key |
| `nfc_state` | `device_nfc_state_t` | NONE / VERIFIED / FAILED |
| `battery_mv` | `int` | 0~5000 |
| `error_code` | `int` | 0~99，0=无错误 |

### 4.2 本地存储布局（LittleFS `/littlefs`）

| 路径 | 内容 |
|---|---|
| `/littlefs/rec/<eventId>/chunk_N.opus` | Opus 分片，`[uint16 length][packet]` 连续流，30s 或 1500 packet 轮转 |
| `/littlefs/rec/<eventId>/manifest.json` | 分片清单（时长、包数、字节数） |
| `/littlefs/q/<eventId>.evt` | 离线队列条目：`[uint8 originalType][3B reserved][uint32 payloadLen LE][JSON]` |

### 4.3 关键常量

| 常量 | 值 | 出处 |
|---|---|---|
| 采样率 / 帧长 | 16000Hz / 320 samples（20ms） | `recorder.h` |
| Opus | 24kbps、complexity 3、丢包 5%、VBR 关 | `recorder.h` |
| 静音结束 / 单次上限 / 总上限 | 8s / 180s / 600s | `recorder_timing.h` |
| 取消窗口 / 长按 | 5s / 3s | `call_flow.h` |
| 事件 JSON 上限 | 512B | `event_serializer.h` |
| PSRAM 环形缓冲 / spool | 256KB / 2MB | `recorder.h` |

---

## 5. 配网逻辑

### 5.1 BLE 配网（无屏首选，`comm/ble_prov.c`）

| 项 | 实现 |
|---|---|
| 协议栈 | `protocomm` + `protocomm_ble`（NimBLE transport） |
| 广播名 | `ElderCall-` + deviceId 后 4 位 |
| 服务 UUID | `b4df5a1c-3f6b-f34f-a28a-69690000`，特征 UUID 第 12/13 字节替换为端点号 |
| 端点 | `proto-ver`(0xFEFF) / `wifi-config`(0xFF01) |
| 入参 | JSON `{"ssid":"...","password":"..."}` |
| 安全 | 特征 `READ_ENC|WRITE_ENC`，必须完成 LE Secure Connections 配对 |
| 落盘 | `wifi_setup_save_credentials()` → NVS `netcfg/wifi_ssid|wifi_password` |
| 收尾 | `wifi_setup_schedule_restart()` → `esp_timer` 1s → `esp_restart()` |
| 核心函数 | `ble_prov_start()` / `wifi_config_handler()` / `ble_prov_stop()` |

调试说明见 [miniprogram/docs/ble-provisioning-mock.md](../miniprogram/docs/ble-provisioning-mock.md)。

### 5.2 AP 门户配网（备选，`comm/wifi_setup.c`）

| 项 | 实现 |
|---|---|
| SSID | `ElderCall-` + deviceId 后 4 位，开放网络 |
| 模式 | `WIFI_MODE_APSTA`（AP 供连接，STA 仅用于扫描） |
| 网关 | `192.168.4.1` |
| DNS | `dns_hijack_task()` 监听 UDP 53，所有 A 记录应答 `192.168.4.1` |
| HTTP | `esp_http_server` :80；`GET /` 返回内嵌 HTML；`POST /configure` 解析 JSON |
| 落盘与重启 | `wifi_setup_save_credentials()` + `wifi_setup_schedule_restart()` |
| 核心函数 | `wifi_setup_start_portal()` / `portal_configure_handler()` / `build_portal_html()` |

### 5.3 身份信标与离线中继（`ble/ble_beacon.c`）

| 特征 | 属性 | 作用 |
|---|---|---|
| 0xFFF1 | READ_ENC | 32 位 hex 动态令牌（deviceId+随机数+读计数+uptime 的 FNV-1a 混合） |
| 0xFFF2 | READ_ENC | 分包读取 `/littlefs/q/*.evt`：`[flags][nameLen][eventId][payload≤160]`，flags bit0=START、bit1=MORE，空队列返回 `00 00` |
| 0xFFF3 | WRITE_ENC | 写入 eventId 作为 ACK → 删除对应 `.evt` 并解锁下一个 |

MTU 设为 247；断连自动 `relay_reset()`。

---

## 6. 构建、烧录与验证

```powershell
cd firmware
pio run -e release                                   # 编译
pio run -e release -t upload --upload-port COM6      # 烧录
pio device monitor -b 115200                         # USB-Serial/JTAG 日志
npm run check:firmware                               # 主机 Unity 单测（native 环境）
```

| 环境 | 用途 |
|---|---|
| `release` | 发布构建（INFO 日志，`sdkconfig.release`） |
| `debug` | 调试构建（详细日志） |
| `native` | 主机单测，仅编译 `comm/offline_queue.c`、`recorder_timing.c`、`call_flow.c` 等可移植模块 |

启动日志关键行：

```text
hw_test: deviceId=XIAO-A1B2C3
wifi_setup: Wi-Fi 已连接，可进入业务主循环          # 或
ble_prov: BLE 配网广播中: ElderCall-1B2C
ble_beacon: BLE beacon started, svc=0xFFF0 token=0xFFF1 relay=0xFFF2 ack=0xFFF3
hw_test: LittleFS mounted at /littlefs
```

约束提示：`src/CMakeLists.txt` 用 `FILE(GLOB_RECURSE src/*.*)` 收集源文件，新增 `.c` 无需登记；
新增 ESP-IDF 依赖必须写入 `REQUIRES`（当前含 `mqtt/esp_http_client/esp_http_server/littlefs/esp_wifi/esp_netif/esp_event/lwip/protocomm/bt/...`）。
