# 固件端（firmware）— 开发者详细设计

面向 **Seeed XIAO ESP32-S3**（8MB Flash / 8MB PSRAM）的 ESP-IDF 6.1.1 + PlatformIO 固件。
本文按「启动顺序 → 引脚 → 模块调用关系 → 数据字段 → 配网 → 构建验证」组织，可直接对照源码阅读。

> 固件已完成 **四层架构重构**（`app` / `domain` / `service` / `driver`），`app_main` 只做初始化编排，
> 业务闭环由 `app/app_state.c` 的状态机驱动：`INIT → IDLE → PROMPTING → RECORDING → UPLOADING → OFFLINE_STORE → IDLE`。

---

## 1. 启动顺序（Boot Sequence）

### 1.1 `app_main` 实测顺序

| 步骤 | 调用 | 文件 | 作用 / 失败处理 |
|---|---|---|---|
| 1 | `ESP_LOGI` 版本横幅 | `app/main.c` | 打印固件版本与四层架构标识 |
| 2 | `nvs_boot()` | `app/main.c` | `nvs_flash_init()`；`NO_FREE_PAGES` / `NEW_VERSION_FOUND` 时 `nvs_flash_erase()` 后重试 |
| 3 | `resolve_device_id()` | `app/main.c` | 读 `netcfg/deviceId`；缺失时用蓝牙 MAC 生成 `XIAO-XXXXXX` |
| 4 | `provisioning_boot()` | `app/main.c` | 入网决策（下表 4.1~4.3），返回 `WIFI / PROVISION / OFFLINE` |
| 4.1 | `wifi_setup_connect_sta()` | `service/wifi_setup.c` | NVS 有 `wifi_ssid` → STA 连接，**15s 超时** |
| 4.2 | `wifi_setup_start_portal()` | `service/wifi_setup.c` | 无凭据/超时 → **AP 优先**：热点 `ElderCall-XXXX` + DNS 劫持 + HTTP 门户 |
| 4.3 | `ble_prov_start()` | `service/ble_prov.c` | **BLE 辅助通道**：与 AP 同时开启（Wi-Fi/BLE 共存），供小程序蓝牙 Tab 或 AP 不可用时兜底 |
| 5 | `ble_boot()` → `ble_service_start()` | `app/main.c` → `service/ble_service.c` | **仅入网成功时**启动身份信标 + 离线中继（NimBLE 与 BLE 配网互斥） |
| 5.1 | `xTaskCreate(app_task)` | `app/main.c` | 业务任务，栈 8192B，优先级 5 |
| 5.2 | `prov_sync_wait_configured(0)` | `app/main.c` → `service/prov_sync.c` | **配网模式**：主任务阻塞等待配置；BLE 广播/AP 热点保持开启，收到后 1s `esp_restart()` |
| 6 | `app_state_init()` | `app/app_state.c` | 正常启动：`board_gpio_init` → `audio_service_init` → `fs_littlefs_mount` → `recorder_init` → `net_service_init` → `net_service_start`（后台拨号）；配网模式直接进入 `PROVISIONING`，跳过音频/录音/4G |
| 7 | 主循环 `app_state_tick(now)` | `app/app_state.c` | 每 **20ms** 驱动状态机；4G 拨号在 `net_worker` 中按退避节奏执行，不阻塞按键 |

### 1.2 四层目录与状态机

```text
firmware/src/
├── app/                  【应用层】编排
│   ├── main.c            系统入口：NVS/deviceId/入网决策/建任务
│   └── app_state.c       业务状态机（INIT/IDLE/PROMPTING/RECORDING/UPLOADING/OFFLINE_STORE/PROVISIONING）
├── domain/               【领域层】纯逻辑，零 ESP-IDF 依赖（可主机单测）
│   ├── call_flow.c       按键触发/5s 取消窗口/长按 3s 取消/录音状态
│   ├── recorder_timing.c 静音 8s、单次 180s、总时长 600s 判定
│   ├── event_serializer.c 设备事件 JSON（固定字段序，≤512B）
│   ├── opus_chunk.c      [uint16 len][packet] 分片格式
│   ├── offline_queue.c   离线队列纯逻辑（可注入后端）
│   └── error_codes.h     统一错误码
├── service/              【服务层】协调外设完成功能
│   ├── audio_service.c   I2S 采集/放音 + 提示音门面
│   ├── recorder.c        PCM → Opus → LittleFS 分片
│   ├── prompt_player.c / voice_pcm.c  固定提示音
│   ├── net_service.c     MQTT/HTTP 上传 + 离线队列 + 补传 + 4G 指数退避/APN 轮换
│   ├── prov_sync.c       配网完成事件组（BLE/AP 置位，app_main 阻塞等待）
│   ├── ble_service.c     信标广播 + 离线中继 GATT（0xFFF1~0xFFF3）
│   ├── ble_prov.c        BLE 配网（protocomm）
│   ├── wifi_setup.c      STA 优先 + AP 门户配网
│   ├── device_mqtt_client.c / net_transport.c  MQTT 发布与传输抽象
│   ├── http_uploader.c / oss_client.c          音频上传
│   ├── offline_queue_littlefs.c                队列后端
│   └── provisioning.c    NVS 读取 + 串口 CLI
├── driver/               【驱动/BSP 层】
│   ├── board_gpio.c      引脚/功放/模组电源
│   ├── i2s_audio.c       I2S DMA 配置（TX/RX 分时复用）
│   ├── modem_4g.c        Air780E AT 指令
│   ├── button.c          去抖 + 短按/长按
│   ├── fs_littlefs.c     LittleFS 挂载
│   ├── power_mgmt.c      深睡/看门狗
│   └── nfc_st25r3916.c   NFC 抽象
└── contracts/            共享契约生成物（device_event.h）
```

```text
INIT ──成功──► IDLE ──按键──► PROMPTING ──播报完──► RECORDING
                 ▲                                     │ 静音/180s/按键
                 │                                     ▼
                 └────────── UPLOADING ◄───────────────┘
                                │ 网络失败
                                ▼
                          OFFLINE_STORE ──► IDLE

无 Wi-Fi 凭据 / STA 超时 ──► PROVISIONING（录音、4G 全挂起；BLE/AP 常开）
        配网写入 NVS ──► prov_sync 置位 ──► app_main 1s 后 esp_restart()
```

> 4G 不再在 IDLE 里同步拨号：`net_worker` 独立任务按 **5 → 15 → 30 → 60 分钟**
> 指数退避重试；退避窗口内 `net_service_warmup()` 直接返回，绝不发任何 AT。


---

## 2. 引脚与硬件连接

### 2.1 主控与供电

| 项目 | 参数 / 说明 |
|---|---|
| 主控 | Seeed XIAO ESP32-S3（Octal PSRAM 8MB / Flash 8MB） |
| 框架 | ESP-IDF 6.1.1 + PlatformIO（`ESP-IDF` builder，`sdkconfig.release`） |
| 日志 | USB-Serial/JTAG，115200（独立于模组 UART，烧录/看日志与 4G 互不影响） |
| 电池 | 3.7V 锂电经 XIAO 的 BAT+ / BAT-，板载充电；`BOARD_BATTERY_ADC_GPIO=-1` 暂不采样 |
| 4G 供电 | DCDC 常开，无 EN 控制脚（`E-10` 说明见 `driver/power_mgmt.c`） |
| 3V3 | XIAO 3V3 供音频板 VCC；4G 模组建议独立 DCDC（峰值电流 >2A） |

### 2.2 完整引脚分配（XIAO ESP32-S3）

| XIAO 丝印 | GPIO | 方向 | 功能 | 连接对象 | 备注 |
|---|---|---|---|---|---|
| D0 | GPIO1 | 输出 | I2S BCLK（= SCK） | 音频板 bclk | 麦克风/功放共用 |
| D1 | GPIO2 | 输出 | I2S LRCLK（= WS） | 音频板 lrclk | 共用声道时钟 |
| D2 | GPIO3 | 输出 | I2S DOUT | 音频板 din → MAX98357 | 放音数据（TX） |
| D3 | GPIO4 | 输入 | I2S DIN | ICS-43434 sd → MCU | 录音数据（RX） |
| D4 | GPIO5 | 输出 | UART1 TX | Air780E RXD | 115200 8N1 |
| D5 | GPIO6 | 输入 | UART1 RX | Air780E TXD | AT 响应/URC |
| D6 | GPIO43 | — | 空闲 | — | 原 PWRKEY 已取消（核心板未引出该脚） |
| D7 | GPIO44 | 输入 | UART0 RX | USB-Serial/JTAG | 仅调试，不接外设 |
| D8 | GPIO7 | 输出 | 功放 SD_MODE | MAX98357 SD | **高有效**，默认拉低静音 |
| D9 | GPIO8 | 输出 | 4G DTR | Air780E DTR | 默认输出**低电平**=保持唤醒，禁止模组休眠 |
| D10 | GPIO9 | — | 空闲（可选 RST） | — | 默认 `BOARD_MODEM_RST_GPIO=-1`；接 RST 时改为 GPIO9（BOOT 组合键脚） |
| — | GPIO0 | 输入 | 按键 | 轻触开关 → GND | 低有效 + 内部上拉（`E-01` 唯一输入） |
| — | -1 | — | 4G PWRKEY / RDY / 电池 ADC | 未接 | 模组上电自动开机；`board_battery_read_mv()` 返回 0 |

### 2.3 音频板接线（一体化 8 脚：ICS-43434 + MAX98357）

| 音频板引脚 | 接到 | 说明 |
|---|---|---|
| VCC | XIAO 3V3 | 3.3V 供电 |
| GND | XIAO GND | 共地 |
| BCLK（= SCK） | GPIO1 (D0) | 位时钟，主模式输出 |
| LRCLK（= WS） | GPIO2 (D1) | 帧时钟 |
| DIN | GPIO3 (D2) | MCU → 功放数据 |
| SD | GPIO4 (D3) | 麦克风 → MCU 数据 |
| SD_MODE | GPIO7 (D8) | 功放使能，高有效 |
| GND | XIAO GND | 若板子有第二 GND |

- 单控制器 `I2S_NUM_0`，**TX/RX 不同时存在**：放音建 TX 通道，录音建 RX 通道，ESP32 始终 master。
- ICS-43434 为 32bit slot（24bit 左对齐），`i2s_audio_read()` 内部右移 16 位得到 int16 PCM。
- 放音前 `board_speaker_enable(true)`（GPIO7=1）；录音前 `audio_service_capture_begin()` 会先拉低 SD_MODE，避免录进提示音尾音。
- 采样参数：16kHz / 16bit / 单声道 / 20ms 帧（320 样本）。

### 2.4 Air780E Cat.1（4G）接线与时序

| 模组引脚 | 接到 | 说明 |
|---|---|---|
| TXD | GPIO6 (D5) | 模组 → MCU，UART1 RX |
| RXD | GPIO5 (D4) | MCU → 模组，UART1 TX |
| DTR | GPIO8 (D9) | 低电平=保持唤醒；不接线时悬空也不影响自动开机 |
| RST | （可选）D10/GPIO9 | 未接则走软复位；接线后把 `BOARD_MODEM_RST_GPIO` 改为 `GPIO_NUM_9` |
| PWRKEY | 未引出 | 核心板仅 nc/rdy/rst/dtr/txd/rxd/gnd/vcc，**上电自动开机** |
| VIN / VBAT | 独立 DCDC 3.8~4.2V | 峰值 >2A，与 MCU 电源分离 |
| GND | 共地 | 必须与 XIAO GND 相连 |

上电时序（`driver/modem_4g.c`，无 PWRKEY）：

```text
UART1 初始化 → 静默等待 4s（模组自动开机/RDY）→ 发一次 "AT" 期望 "OK"
     └─ 失败：AT+RESET → AT+CFUN=1,1（若接 RST 则硬件复位）→ 再等 4s 重试一次
     └─ 仍失败 → ERROR_CODE_NETWORK（交给 net_worker 指数退避，不循环拨号）
```

> DTR 由 `board_gpio_init()` 初始化为输出低电平，避免 Air780E 进入休眠；
> 如需硬件复位，把 `BOARD_MODEM_RST_GPIO` 设为 `GPIO_NUM_9` 并接到模组 RST。

### 2.5 接线示意

```text
                 ┌──────────────────────┐
   按键 ─────────┤ GPIO0          GPIO1 ├─── BCLK ─┐
   (→GND)        │                GPIO2 ├─── LRCLK ─┤  音频板
                 │                GPIO3 ├─── DIN ───┤ (ICS-43434
                 │                GPIO4 ├─── SD ◄───┤  + MAX98357)
                 │                GPIO7 ├─── SD_MODE┘
                 │  XIAO ESP32-S3        │
                 │                GPIO5 ├─── TX ───► Air780E RXD
                 │                GPIO6 ├─── RX ◄─── Air780E TXD
                 │                GPIO8 ├─── DTR ──► Air780E DTR（低=唤醒）
                 │               3V3   ├───► 音频板 VCC
                 │               GND   ├───► 公共地
                 └──────────────────────┘
```

> PWRKEY 未引出：4G 模组与 MCU 同时上电，模组自动开机；`D6/GPIO43` 空出。

---

## 3. 核心函数与调用关系

### 3.1 `app_main` 调用树

```text
app_main()                                    app/main.c
├── nvs_boot()                                → nvs_flash_init / nvs_flash_erase
├── resolve_device_id()                       → nvs_open("netcfg","deviceId") / esp_read_mac
├── provisioning_boot()
│   ├── wifi_setup_connect_sta()              → service/wifi_setup.c（STA，15s 超时）
│   ├── ble_prov_start()                      → service/ble_prov.c（protocomm + NimBLE）
│   └── wifi_setup_start_portal()             → APSTA + dns_hijack_task + httpd
├── ble_boot() → ble_service_start()          → service/ble_service.c（入网成功才启动）
└── xTaskCreate(app_task, 栈 8192B)
    ├── app_state_init()                      app/app_state.c
    │   ├── board_gpio_init()                 driver/board_gpio.c
    │   ├── audio_service_init()              service/audio_service.c（i2s_audio + prompt_player）
    │   ├── fs_littlefs_mount()               driver/fs_littlefs.c
    │   ├── recorder_init()                   service/recorder.c（PSRAM 环形缓冲）
    │   ├── net_service_init()                service/net_service.c（离线队列/APN 列表/topic/互斥量）
    │   └── net_service_start()               → xTaskCreate(net_worker)
    │        └── net_worker 每 60s：warmup（受退避约束）→ 成功后 flush_offline
    └── 主循环：app_state_tick(now) 每 20ms
        ├── button_poll()                     driver/button.c（30ms 去抖 + 3s 长按）
        ├── call_flow_*()                     domain/call_flow.c（取消窗口/录音判定）
        ├── audio_service_*()                 service/audio_service.c（播报/采集/读数）
        ├── recorder_*()                      service/recorder.c（编码/分片）
        └── net_service_deliver()             service/net_service.c（上传/离线入队）
```

> 配网模式（`PROVISIONING`）：`app_state_init` 只切换状态即返回，
> 音频/录音/4G 全部不初始化；`app_main` 阻塞在 `prov_sync_wait_configured()`。

### 3.2 录音链路（`app_state` 驱动，已接线）

```text
[app 任务 20ms 周期] app_state_tick(now)                      app/app_state.c
        │ s_state == IDLE
        ├─ button_poll(&btn, board_button_pressed(), now)      driver/button.c：30ms 去抖 + 3s 长按
        │      └ BUTTON_EVENT_PRESSED
        │          ├ make_event_id() → "evt<8hex><4hex>"
        │          ├ enter_state(PROMPTING)
        │          └ call_flow_button_down(&flow, now)         domain/call_flow.c
        │                ├ notify_prompt(PLEASE_SPEAK)
        │                │    → audio_service_prompt() → prompt_player_play()（I2S TX 播「请说」）
        │                └ on_record_start()
        ▼
on_record_start()                                              app/app_state.c
 ├─ recorder_start(&rec, event_id, now)                        service/recorder.c：建 Opus 编码器 + chunk_0.opus
 ├─ audio_service_capture_begin()                              service/audio_service.c → board_speaker_enable(false)
 │                                                            → i2s_audio_rx_enable(true)（driver/i2s_audio.c）
 └─ enter_state(RECORDING)
        │
        ▼  [每 tick] tick_recording(now)
audio_service_read(frame, 320, &got, 5ms)                      → 32bit slot 右移 16 位
recorder_push_pcm(&rec, frame, got)                            → PSRAM 环形缓冲（满则 overflow）
recorder_process(&rec, now)                                    → 320 样本 → opus_encode → 2B 长度前缀
                                                                 → staging 攒 10 帧 → PSRAM spool
call_flow_audio_frame(&flow, now, audio_service_has_voice())   → 8s 静音 / 180s / 600s 判定
        │  录音结束（静音/上限/手动短按/长按取消）
        ▼
call_flow → finish_and_upload() / cancel_recording()
 ├── on_record_stop() → audio_service_capture_end() + recorder_stop()（写 manifest.json + spool 落盘）
 ├── on_prompt(RECORDED_SENDING)
 └── on_upload() → s_upload_pending = true, enter_state(UPLOADING)
        │
        ▼  [下一 tick] tick_uploading(now)
prepare_event() → net_service_deliver(&event, rec.event_dir)   service/net_service.c
 ├─ Wi-Fi 在线 → oss_upload_audio() 回填 audio_ref
 ├─ 4G → modem_mqtt_publish(topic, json)
 ├─ 成功 → recorder_discard() 删除音频 + call_flow_upload_done(true) → IDLE
 └─ 失败 → offline_queue_enqueue() → call_flow_upload_done(false) → OFFLINE_STORE → IDLE
```

取消路径：`recorder_timing_in_cancel_window()`（5s 内再次短按）或 `recorder_timing_long_press_cancels()`（长按 3s）
→ `cancel_recording()` → `on_discard` → `recorder_discard()` 删除全部分片，**绝不调用 `on_upload`**（`G-25`）。

### 3.3 4G 通信链路（后台任务 + 指数退避）

```text
net_worker_task（栈 8192B，优先级 4，每 60s 一轮）      service/net_service.c
├── !modem_online → net_service_warmup()
│   ├── next_attempt_ms > now → 直接返回（退避窗口内 0 条 AT）
│   ├── 选APN：apn_list[apn_index]（主用 NVS apn → 备用 apn2 → 3GNET/CTNET）
│   └── modem_4g_power_on() + modem_connect_network()     driver/modem_4g.c
│       ├── 等待 4s（无 PWRKEY，模组上电自动开机）→ at_send_command("AT", "OK")
│       │    └─ 失败 → AT+RESET / AT+CFUN=1,1（或硬件 RST）→ 再等 4s 重试一次
│       ├── at_send_command_ex("AT+CPIN?", "+CPIN: READY", 3s)   最多 15 次 × 2s
│       ├── at_send_command_ex("AT+CSQ", "+CSQ:", …)            CSQ=99 重试
│       ├── at_send_command_ex("AT+CREG?", "+CREG:", …)         stat∈{1,5}
│       ├── at_send_command("AT+CGATT=1", "OK", …)
│       ├── at_send_command("AT+CSTT=\"<apn>\"", "OK", …)       失败识别 +CME ERROR
│       ├── at_send_command("AT+CIICR", "OK", 30s)
│       └── at_send_command_ex("AT+CIFSR", "", …) + extract_ipv4
└── 失败 → schedule_retry()：5 → 15 → 30 → 60 分钟退避，并轮换下一个 APN

AT 日志默认关闭逐条收发：仅 release 保留里程碑（SIM READY/网络已注册/IP/失败），
定义 CONFIG_MODEM_DEBUG_AT 后恢复 AT>/AT< 全量日志（debug 环境已开启）。
```

AT 原语（`driver/modem_4g.c`，导出给 `service/http_uploader`）：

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
| `app/main.c` | `app_main` | 启动编排、入网决策、创建业务任务 |
| `app/app_state.c` | `app_state_init/tick/current/name` | 业务状态机（INIT/IDLE/PROMPTING/RECORDING/UPLOADING/OFFLINE_STORE/PROVISIONING） |
| `domain/call_flow.c` | `call_flow_*` | 按键/取消/长按/录音状态（纯逻辑 + ops 注入） |
| `domain/recorder_timing.c` | `recorder_timing_*` | 静音/时长/取消窗口判定（主机可测） |
| `domain/event_serializer.c` | `event_serialize` | 固定字段序 JSON，>512B 整体拒发 |
| `domain/opus_chunk.c` | `opus_chunk_begin/append_packet/should_cut` | `[uint16 len][packet]` 分片格式 |
| `domain/offline_queue.c` | `offline_queue_init/enqueue/dequeue/ack` | 离线队列纯逻辑（可注入后端） |
| `service/audio_service.c` | `audio_service_init/prompt/capture_*/read/has_voice` | I2S 采集/放音与提示音门面 |
| `service/recorder.c` | `recorder_init/start/push_pcm/process/stop/discard` | PCM → Opus → LittleFS 分片 |
| `service/prompt_player.c` | `prompt_player_play` | 固定提示音（E-31） |
| `service/net_service.c` | `net_service_init/start/warmup/deliver/flush_offline` | MQTT/HTTP 上传 + 离线队列 + 后台拨号与指数退避 |
| `service/prov_sync.c` | `prov_sync_init/signal_configured/wait_configured` | 配网完成事件组（BLE/AP → app_main） |
| `service/ble_service.c` | `ble_service_start/stop/token` | 身份信标 + 离线中继（0xFFF1~0xFFF3） |
| `service/ble_prov.c` | `ble_prov_start/stop/active` | BLE 配网（protocomm + NimBLE） |
| `service/wifi_setup.c` | `wifi_setup_*` | STA 优先 + AP 门户配网 |
| `service/device_mqtt_client.c` | `mqtt_client_init/publish_event` | topic/clientId 构造 + 短连接发布 |
| `service/net_transport.c` | `net_transport_connect/publish/close` | Wi-Fi / 4G 统一传输接口 |
| `service/http_uploader.c` | `upload_file_via_http` | HTTP 文件上传，成功删文件 |
| `service/oss_client.c` | `oss_upload_audio` | 分片上传 OSS，输出 `audioRef` |
| `service/offline_queue_littlefs.c` | `offline_queue_littlefs_backend` | 队列的 LittleFS 后端 |
| `service/provisioning.c` | `provisioning_load/ensure_configured` | NVS 读取 + 串口 CLI 配网（主机可测） |
| `driver/board_gpio.c` | `board_gpio_init`、`board_speaker_enable`、`board_modem_power_enable` | 引脚与电源控制 |
| `driver/button.c` | `button_poll` | 去抖 + 短按/长按事件 |
| `driver/i2s_audio.c` | `i2s_audio_init/read/write/rx_enable` | I2S 分时复用 |
| `driver/modem_4g.c` | `modem_4g_*`、`modem_mqtt_publish`、`modem_at_*` | 4G AT + MQTT/HTTP 通道 |
| `driver/fs_littlefs.c` | `fs_littlefs_mount/unmount/mounted` | LittleFS 挂载 |
| `driver/power_mgmt.c` | `power_mgmt_enter_deep_sleep` | 看门狗、状态保存、EXT1/定时唤醒 |
| `driver/nfc_st25r3916.c` | `nfc_init/verify/power_off` | ST25R3916 抽象（当前为模拟实现） |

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

### 5.1 BLE 配网（辅助通道，`service/ble_prov.c`）

| 项 | 实现 |
|---|---|
| 协议栈 | `protocomm` + `protocomm_ble`（NimBLE transport） |
| 广播名 | `ElderCall-` + deviceId 后 4 位 |
| 服务 UUID | `b4df5a1c-3f6b-f34f-a28a-69690000`，特征 UUID 第 12/13 字节替换为端点号 |
| 小程序可见 UUID | `0000FF01-6969-8AA2-4FF3-6B3F1C5ADFB4`（wifi-config，服务与特征同 UUID） |
| 端点 | `proto-ver`(0xFEFF) / `wifi-config`(0xFF01) |
| 入参 | JSON `{"ssid":"...","password":"..."}` |
| 分片 | 微信单次写入 ≤20 字节；固件按会话累计，收齐完整 JSON 后回 `{"ok":true}` |
| 安全 | 特征 `READ_ENC|WRITE_ENC`，必须完成 LE Secure Connections 配对 |
| 落盘 | `wifi_setup_save_credentials()` → NVS `netcfg/wifi_ssid|wifi_password` |
| 收尾 | `prov_sync_signal_configured()` 置位 → `app_main` 阻塞解除 → 1s 后 `esp_restart()`（广播在重启前保持） |
| 核心函数 | `ble_prov_start()` / `wifi_config_handler()` / `ble_prov_stop()` |

调试说明见 [miniprogram/docs/ble-provisioning-mock.md](../miniprogram/docs/ble-provisioning-mock.md)。

### 5.2 AP 门户配网（优先，`service/wifi_setup.c`）

| 项 | 实现 |
|---|---|
| SSID | `ElderCall-` + deviceId 后 4 位，开放网络 |
| 模式 | `WIFI_MODE_APSTA`（AP 供连接，STA 仅用于扫描） |
| 网关 | `192.168.4.1` |
| DNS | `dns_hijack_task()` 监听 UDP 53，所有 A 记录应答 `192.168.4.1` |
| HTTP | `esp_http_server` :80；`GET /` 返回内嵌 HTML；`POST /configure` 解析 JSON |
| 落盘与重启 | `wifi_setup_save_credentials()` + `prov_sync_signal_configured()` → 主任务 1s 后重启 |
| 核心函数 | `wifi_setup_start_portal()` / `portal_configure_handler()` / `build_portal_html()` |

> 并发：`provisioning_boot` 先启动 AP 门户，再启动 BLE 配网（`CONFIG_ESP_COEX_SW_COEXIST_ENABLE=y`），
> 两条通道同时可用；小程序默认走 AP Tab，蓝牙 Tab 作为无热点环境的后备。

### 5.3 身份信标与离线中继（`service/ble_service.c`）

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
| `release` | 发布构建（INFO 日志，剔除逐条 AT 与 I2S 引脚明细） |
| `debug` | 调试构建（`-DCONFIG_MODEM_DEBUG_AT=1 -DFIRMWARE_VERBOSE_LOG=1`，恢复 AT 收发与引脚日志） |
| `native` | 主机单测，仅编译 `domain/offline_queue.c`、`domain/recorder_timing.c`、`domain/call_flow.c` 等可移植模块 |

启动日志关键行：

```text
main: ==== elder call device firmware v0.1.0 (4-layer) ====
main: deviceId=XIAO-A1B2C3
wifi_setup: STA 已连接，可进入业务主循环              # 或
ble_prov: BLE 配网广播中: ElderCall-1B2C，加密连接后写入 wifi-config 特征提交 SSID/密码
main: 业务已挂起，等待配网完成（BLE/AP 保持开启）     # 配网模式
app_state: INIT -> PROVISIONING
ble_service: BLE beacon started, svc=0xFFF0 token=0xFFF1 relay=0xFFF2 ack=0xFFF3
fs_littlefs: LittleFS mounted at /littlefs
net_service: deviceId=XIAO-A1B2C3 topic=v1/devices/XIAO-A1B2C3/events apn=CMNET（备用 2 个）
net_service: 网络任务已启动（失败退避 5/15/30/60 分钟）
modem_4g: SIM READY
modem_4g: 网络已注册 (CREG=1)
modem_4g: 4G 联网成功，IP: 10.x.x.x
net_service: 4G 已联网（APN=CMNET）
app_state: INIT -> IDLE
app_state: INIT 完成 -> IDLE（Wi-Fi=离线，4G=在线，离线积压 0 条）
app_state: IDLE -> PROMPTING                          # 按键触发
app_state: PROMPTING -> RECORDING
app_state: RECORDING -> UPLOADING
app_state: UPLOADING -> IDLE                          # 成功
# 4G 失败示例（不再每分钟重拨）：
# net_service: 4G 离线：拨号失败（SIM 欠费 / APN 不匹配 / 信号弱）；5 分钟后重试（连续失败 1 次，APN=CMNET）
# net_service: 下次重试改用 APN: 3GNET
# 或失败：app_state: UPLOADING -> OFFLINE_STORE / net_service: 事件已离线保存: evtxxxxxxxx
```

状态机全流程（串口可直接观察）：

```text
INIT ─► IDLE ─按键─► PROMPTING ─播报─► RECORDING ─结束─► UPLOADING ─成功─► IDLE
                                                   │失败
                                                   └─► OFFLINE_STORE ─► IDLE

无凭据/STA 超时 ─► PROVISIONING（BLE/AP 常开）─配网写入─► 1s 重启 ─► INIT
```

约束提示：`src/CMakeLists.txt` 用 `FILE(GLOB_RECURSE src/*.*)` 收集源文件，新增 `.c` 无需登记；
新增 ESP-IDF 依赖必须写入 `REQUIRES`（当前含 `mqtt/esp_http_client/esp_http_server/littlefs/esp_wifi/esp_netif/esp_event/lwip/protocomm/bt/...`）。
