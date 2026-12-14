# 项目状态快照（Project Status Snapshot）

- 生成日期：2026-12-07
- 依据：当前工作区真实代码与文档，不采用最初 Spec 的描述。
- 本次实测：后端 `tsc --noEmit` 通过；共享契约校验 118 项通过；小程序静态检查通过；固件当前为纯音频测试版本。

## 总览结论

| 维度 | 结论 |
|---|---|
| 后端 | 架构与业务闭环代码完整，可运行；所有外部服务（支付/OSS/ASR/MQTT/微信登录/虚拟号）仍为 Mock |
| 前端 | 子女端、接单人端、运营台已接真实 REST API，基本可用；小程序接口未与后端对齐，多处页面会报错 |
| 固件 | 功放播放（I2S TX）成功；麦克风采集（I2S RX）失败，当前硬件疑似无麦克风 |
| 开发阶段 | 固件硬件音频 bring-up 调试中；当前 `main.c` 为纯音频测试固件，业务功能未接入 |

---

## 1. 当前架构图与端口

```text
                         +---------------------------+
                         |   server (Express+TS)     |
[固件 ESP32-S3] --MQTT-->|   :3000                   |--> Postgres :5432
   (当前仅内存 transport) |   OrderService / Workers  |--> Redis    :6379
        |                +---------------------------+
        | HTTP(OSS 预签名，当前 Mock)      ^
        +---------------------------------+
                                          |
[小程序] ----------- REST /api/v1 --------+
[子女端 H5 :5173] --- /api 代理 ----------+
[接单人端 :5174] ---- /api 代理 ----------+
[运营台 :5175] ------ /api 代理 ----------+
```

### 1.1 六个端的启动方式与端口

| 端 | 目录 | 启动命令 | 端口 | 说明 |
|---|---|---|---|---|
| 后端 | `server/` | `docker compose up -d` → `npm --prefix server run migrate` → `npm run dev:server` | 3000 | 依赖 Postgres 5432、Redis 6379 |
| 子女端 | `apps/child-app/` | `npm run dev:child-app` | 5173 | Vite，`/api` 代理到 3000 |
| 接单人端 | `apps/provider-app/` | `npm run dev:provider-app` | 5174 | Vite，`/api` 代理到 3000 |
| 运营台 | `admin-web/` | `npm run dev:admin-web` | 5175 | Vite + Element Plus，`/api` 代理到 3000 |
| 小程序 | `miniprogram/` | 微信开发者工具导入目录 | 无端口 | 默认后端 `http://localhost:3000`，可 `setBaseUrl` 改地址 |
| 固件 | `firmware/` | `cd firmware` → `pio run -e release -t upload` → `pio device monitor -b 115200` | 串口 115200 | MQTT 配置默认 1883，但当前未真实连接 |

### 1.2 数据流

1. **设备上报**：按键 → 录音 → Opus 编码 → LittleFS 落盘 → MQTT `v1/devices/{deviceId}/events`。当前 MQTT transport 为进程内内存实现，固件无法真正连到后端。
2. **设备事件入库**：`DeviceEventConsumer` → `AutoOrderService` → `MockIntentClassifier` → 自动成单/待确认/人工复核 → `OrderService` → Postgres。
3. **用户端请求**：小程序/两个 App/运营台 → REST `/api/v1` → JWT 鉴权 → `OrderService` → Postgres（接单并发用 Redis 锁）。
4. **支付**：`POST /orders/:id/pay/prepay` → `MockPaymentAdapter` → `POST /api/mock/pay-callback` → `onPaymentSuccess` → 状态机推进。
5. **证据/语音**：`presign → 客户端直传 → confirm`，其中 OSS 为 Mock，返回的是假签名 URL。

---

## 2. 功能完成度矩阵

### 2.1 后端 API：真实实现 vs Mock

| 能力/接口 | 实现位置 | 状态 |
|---|---|---|
| `GET /health` | `server/src/api/routes/health.ts` | 已完成，真实 |
| `POST /api/v1/auth/sms/send`、`/login/phone-otp`、`/login/password`、`/login/wechat`、`/bind-phone` | `auth.ts` + `AuthService` + `PgUserRepository` | 真实鉴权：Redis 验证码限流、bcrypt 密码、JWT 签发；微信 code2Session 已接入（未配 `WX_APPID/WX_SECRET` 时非生产走 Mock 派生） |
| `POST /elders/:id/bind`、`POST /elders/:id/voice-authorization` | `elders.ts` + `BindingService` | 已完成，落 Postgres |
| 订单创建/列表/详情/取消/接单/出发/到达/开始/完成/确认/争议/裁决 | `orders.ts` + `OrderService` | 已完成，落 Postgres，状态机校验 |
| 人工派单、ASR 低置信度复核、超时单查询 | `orders.ts` + `PgOpsRepository` | 已完成，OPS 角色限制 |
| `GET /api/v1/providers` | `providers.ts` | 已完成，OPS 专用 |
| 证据 `presign`/`confirm` | `OrderService` + `MockOssAdapter` | 业务流程真实；OSS 为 Mock，实际无法上传 |
| `POST /orders/:id/pay/prepay` | `OrderService` + `MockPaymentAdapter` | 流程真实；微信支付为 Mock |
| `POST /api/mock/pay-callback` | `mockPay.ts` | Mock，仅非生产挂载 |
| `POST /api/v1/mock/device-binding`、`POST /api/mock/device-event` | `mockDevice.ts` | Mock，仅非生产挂载 |
| MQTT 订阅消费 | `infra/mqtt/consumer.ts` + `transport.ts` | 消费逻辑真实；transport 为内存实现，未连 broker |
| ASR 回调 | `infra/asr/index.ts` | Mock 适配器；未挂载 HTTP 回调路由 |
| 意图分类 | `infra/classifier/index.ts` | MockIntentClassifier |
| 虚拟号 | `infra/virtual-number/index.ts` | Mock，返回固定测试号码 |

**结论**：业务逻辑、数据库、鉴权、状态机为真实实现；支付、OSS、ASR、微信登录、虚拟号、MQTT 传输六个外部能力全部为 Mock，生产不可直接使用。

### 2.2 状态机闭环

| 链路 | 当前流转 | 结论 |
|---|---|---|
| 订单主状态 | `PENDING_PAY → PENDING_ACCEPT → ACCEPTED → DEPARTED → ARRIVED → IN_SERVICE → PENDING_CONFIRM → COMPLETED` | 已闭环，非法跳转抛 409 |
| 取消/异常/争议 | `CANCELLED`、`EXCEPTION`、`DISPUTED`；争议冻结结算，48h 内 OPS 裁决 | 已闭环 |
| 支付 | `PENDING_PAY` 发起 prepay；Mock 回调幂等推进到 `PENDING_ACCEPT`；预约单先置 `is_paid`，由 Worker 提前 24h 转单 | 代码闭环，真实支付未接 |
| 履约 | 接单人完成需通过证据校验进入 `PENDING_CONFIRM`；子女/老人/运营确认后 `COMPLETED`；跑腿类可 Worker 自动确认 | 代码闭环 |
| 数据表 | `orders`、`payments`、`completion_evidence`、`virtual_numbers`、`notification_logs`、`review_queue`、`asr_callbacks` 均已建表 | 已完成 |

**缺口**：设备事件链路只能通过 `/api/mock/device-event` 触发，真实 MQTT 设备接入未打通；支付闭环完全依赖 Mock 回调。

### 2.3 前端页面可用性

| 端 | 页面 | 状态 | 说明 |
|---|---|---|---|
| 子女端 | 登录、订单列表、创建订单、订单详情 | 基本可用 | 全部调用真实 API；创建订单需手工填写“老人 ID”，没有绑定/老人列表页面；证据上传依赖 Mock OSS，实际直传会失败；H5 支付跳转的是 Mock 收银台 URL |
| 接单人端 | 登录、订单大厅、订单详情 | 可用 | 接单/出发/到达/开始/完成均调用真实 API |
| 运营台 | 登录、Dashboard、订单列表、人工派单、ASR 复核 | 可用 | 全部调用真实 API；Dashboard 由订单列表实时统计 |
| 小程序 | 角色、绑定、语音授权、下单、订单列表/详情、支付、老人首页、接单人订单/详情 | 部分可用，多处阻断 | 静态检查通过，但接口路径与响应结构与后端不一致，见第 4 节 |

---

## 3. 固件（firmware）调试现状

### 3.1 最新测试代码位置

当前最新测试代码是：

- [firmware/src/app/main.c](firmware/src/app/main.c)：纯音频测试固件，已移除按键、4G、NFC、MQTT、配网、LittleFS、正常录音上传等全部业务初始化。
- [firmware/src/app/voice_pcm.c](firmware/src/app/voice_pcm.c)、[firmware/src/app/voice_pcm.h](firmware/src/app/voice_pcm.h)：内嵌中文 TTS PCM（16kHz 单声道 int16，约 4.2 秒）。
- [firmware/src/board/i2s_audio.c](firmware/src/board/i2s_audio.c)：I2S TX/RX 分时复用驱动，含测试用引脚覆盖接口。

当前 `main.c` 行为：每轮先把 SD(GPIO4) 推挽拉高，再从 DOUT=GPIO3 播放内嵌语音，间隔 3 秒循环。

### 3.2 接线

| 板脚 | GPIO | 功能 |
|---|---|---|
| D0 | GPIO1 | BCLK |
| D1 | GPIO2 | LRCLK / WS |
| D2 | GPIO3 | DIN（MCU → 功放） |
| D3 | GPIO4 | SD（功放使能，高有效） |

### 3.3 I2S 播放（TX）与录入（RX）结果

| 项目 | 结果 | 证据 |
|---|---|---|
| I2S TX | **成功** | SD(GPIO4) 拉高、DOUT=GPIO3 时，440Hz 测试音与内嵌中文语音均能正常听见；`release` 构建成功（Flash 约 11.6%，RAM 约 5.2%） |
| I2S RX | **失败** | 单声道读取全 0；立体声读取为噪声/0x8000；GPIO4 加 45k 下拉仍无有效输出，判断麦克风未工作 |
| 硬件判断 | 大概率无麦克风 | 模块仅 6 个有效引脚（VCC/GND/BCLK/LRCLK/DIN/SD），疑似 MAX98357 纯功放板；录音需外接 I2S 麦克风（INMP441 / ICS-43434） |
| 待确认 | D2/D3 是否短路 | 此前两种交叉接法（DOUT=GPIO3 与 DOUT=GPIO4）都能出声，尚未用万用表确认 |

**注意**：[firmware/src/board/board_gpio.h](firmware/src/board/board_gpio.h) 中 `BOARD_SPK_SD_GPIO` 仍为 `-1`，生产播放路径不会主动拉高 GPIO4；测试固件是在 `main.c` 里手动 `pin_drive(4, true)`。恢复业务固件前需要修正该配置，否则功放使能缺失。

---

## 4. 核心痛点与未解决 Bug

### 4.1 会直接报错或阻断流程的问题

| # | 问题 | 位置 | 影响 |
|---|---|---|---|
| 1 | 小程序订单列表把 `{items}` 当数组用：服务端返回对象，页面直接 `.map` | [miniprogram/services/order.js](miniprogram/services/order.js#L66-L68)、[miniprogram/pages/order-list/index.js](miniprogram/pages/order-list/index.js#L64-L69) | 子女订单列表 `TypeError: res.map is not a function` |
| 2 | 小程序接单人列表同样把 `{items}` 当数组 | [miniprogram/services/order.js](miniprogram/services/order.js#L108-L113)、[miniprogram/pages/provider-orders/index.js](miniprogram/pages/provider-orders/index.js#L53-L59) | 接单人订单大厅崩溃 |
| 3 | 小程序调用了后端不存在的接口 | [miniprogram/services/elder.js](miniprogram/services/elder.js#L13-L46)、[miniprogram/services/order.js](miniprogram/services/order.js#L49-L56) | `/elders/bindings`、`/elders/bind`、`GET /elders/:id`、`GET voice-authorization`、`/orders/quote`、`/orders/:id/reschedule`、`/orders/:id/evidence/urls`、`/orders/:id/voice` 均未实现，绑定/语音/证据/改约/报价页面不可用。后端实际只有 `POST /elders/:id/bind`、`POST /elders/:id/voice-authorization`、`GET /orders/:id/audio` |
| 4 | MQTT 传输是进程内内存实现 | [server/src/infra/mqtt/transport.ts](server/src/infra/mqtt/transport.ts#L82-L89) | 固件无法真正上报事件；当前只能用 `/api/mock/device-event` 模拟 |
| 5 | 固件 I2S 录音无数据 | [firmware/src/board/i2s_audio.c](firmware/src/board/i2s_audio.c)、[firmware/src/board/board_gpio.h](firmware/src/board/board_gpio.h) | 当前硬件疑似无麦克风，录音链路不可用 |
| 6 | 证据上传是假 OSS | [server/src/infra/oss/index.ts](server/src/infra/oss/index.ts#L94-L183) | 返回假签名 URL，对象元数据仅在内存；真实图片无法上传/校验 |

### 4.2 TODO / 占位清单

**后端**

| 位置 | 现状 | TODO |
|---|---|---|
| [server/src/infra/payment/index.ts](server/src/infra/payment/index.ts#L59-L62) | MockPaymentAdapter | 接入真实微信支付统一下单/回调验签/退款/关单 |
| [server/src/infra/oss/index.ts](server/src/infra/oss/index.ts#L94-L183) | MockOssAdapter | 接入真实 OSS/S3 签名与 HeadObject |
| [server/src/infra/asr/index.ts](server/src/infra/asr/index.ts#L31-L42) | Mock ASR | 接入真实 ASR、回调验签，并挂载回调路由 |
| [server/src/infra/classifier/index.ts](server/src/infra/classifier/index.ts#L20-L45) | 关键词规则分类 | 接入真实意图分类模型 |
| [server/src/infra/wechat/index.ts](server/src/infra/wechat/index.ts) | 微信 code2Session 已实现；未配置凭据时非生产派生 Mock 身份 | 生产配置 `WX_APPID/WX_SECRET` |
| [server/src/infra/virtual-number/index.ts](server/src/infra/virtual-number/index.ts#L43) | Mock 虚拟号 | 接入运营商 AXB |
| [server/src/infra/mqtt/transport.ts](server/src/infra/mqtt/transport.ts#L82-L89) | 内存 MQTT | 接入真实 mqtt.js、QoS1、断线重连、遗嘱消息 |
| [server/src/api/routes/mockDevice.ts](server/src/api/routes/mockDevice.ts#L14-L18) | Mock 设备绑定 | 接入真实设备激活流程 |
| [server/src/server.ts](server/src/server.ts#L45-L54) | Mock 能力装配 | 按环境注入真实适配器 |

**固件**

| 位置 | 现状 | TODO |
|---|---|---|
| [firmware/src/comm/modem_4g.c](firmware/src/comm/modem_4g.c#L38) | Air780E AT 收发已接，PPP 未接 | 补 SIM 就绪/网络注册 URC 重试与 PPP netif 出网 |
| [firmware/src/comm/net_transport.c](firmware/src/comm/net_transport.c#L332-L335) | Wi-Fi MQTT 可发送 | 4G PPP + MQTT 客户端 |
| [firmware/src/comm/oss_client.c](firmware/src/comm/oss_client.c#L135-L138) | 使用后端预签名 URL，未配置则失败入队 | 接入现场可用 OSS 预签名地址、multipart 合并 |
| [firmware/src/nfc/nfc_st25r3916.c](firmware/src/nfc/nfc_st25r3916.c#L8-L65) | NFC 已搁置，事件恒为 NONE | 后续接回时恢复 SPI 读卡 |
| [firmware/src/board/board_gpio.c](firmware/src/board/board_gpio.c#L148) | ADC 估算 | 增加 ADC 校准 |
| [firmware/src/app/main.c](firmware/src/app/main.c) | 使用 `time(NULL)`，未校时 | 接入 SNTP |
| [firmware/test/test_opus_codec](firmware/test/test_opus_codec/opus_codec_test.c#L6-L10) | 主机无 libopus 时跳过 | CI 安装 libopus 后跑真实编解码 |

**前端/小程序**

| 位置 | 现状 | TODO |
|---|---|---|
| [miniprogram/utils/mock.js](miniprogram/utils/mock.js#L11-L18) | `loginFallback`/`payFallback`/`payCallback` 默认开启 | 接入真实环境时关闭 |
| [miniprogram/services/pay.js](miniprogram/services/pay.js#L29-L45) | Mock 支付直接返回 SUCCESS | 接入真实微信支付 |
| [miniprogram/utils/notify.js](miniprogram/utils/notify.js#L7) | 订阅消息模板 ID 未配置 | 配置公众平台模板 |
| [apps/child-app/src/views/OrderDetailView.vue](apps/child-app/src/views/OrderDetailView.vue#L77) | 证据上传未处理分片/重试/过期重签 | 接入真实 OSS 后补齐 |

### 4.3 其他风险

- 配置校验强制要求 `ASR_ENDPOINT`、`ASR_API_KEY`、`WXPAY_*`，即使当前实现是 Mock；本地缺少 `.env` 会启动失败。
- 小程序静态检查只校验文件完整性、请求封装、契约镜像与字段白名单，不校验 API 路径和响应结构，因此 4.1 中的接口/结构错误未被发现。
- 后端 17 个 Vitest 测试文件、固件 10 套主机测试（9 通过 / 1 跳过）均存在；本次实际执行的是后端 typecheck、契约校验、小程序静态检查，均通过。

---

## 5. 最近一次 Git 提交与当前开发阶段

### 5.1 Git 状态

- 项目根目录没有 `.git`。在根目录执行 `git log` 会向上找到 `C:\Users\75043\.git`，其 `master` 分支当前没有任何提交。
- 因此本项目**没有可用的 Git 提交历史、分支或最近提交信息**。

### 5.2 按文件修改时间判断的最新改动（2026-12-07）

| 时间 | 文件 |
|---|---|
| 16:23 | `firmware/src/app/main.c` |
| 16:23 | `firmware/src/app/voice_pcm.c` / `voice_pcm.h` |
| 15:54 | `firmware/src/board/i2s_audio.c` / `i2s_audio.h` |
| 11:52 | `firmware/README.md` |
| 11:49 | `firmware/src/comm/modem_4g.c` / `modem_4g.h` |
| 11:48 | `firmware/src/board/board_gpio.h` |

### 5.3 当前阶段判断

**正在做固件硬件音频 bring-up 调试**，不是页面 UI 重构：

- 最新改动集中在 `firmware/src/app/main.c`、`voice_pcm.*`、`i2s_audio.*`，当前固件是“纯音频测试版本”。
- 功放播放已验证成功；麦克风采集尚未打通，下一步依赖硬件确认（是否有麦克风、D2/D3 是否短路）。
- 后端与三个 Web 端代码处于可运行/可联调状态；小程序接口对齐和外部服务真实化是其主要待办。
