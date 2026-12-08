# 老年人一键呼叫与本地履约平台 Spec

## Why
为独居/行动不便老人提供「按下手环即发起求助」到「本地服务人员上门履约」的闭环，并由子女远程代下单与跟踪。当前仓库只有 `.trae/rules/XXX_DM_GZ_full.xlsx`（139 条规则 + 接口字段字典 + 预留配置），无任何代码，需要从零搭建三端工程并把规则落成可执行的契约、代码与测试。

## What Changes
- 新建 `shared/contracts/` 作为跨端唯一真源，落地设备事件、订单、设备配置三类 JSON Schema，并提供代码生成器产出 `generated/device_event.h`、`generated/device_event.ts`、`generated/order.ts`、`generated/enums.ts`。
- 新建 `server/`（Node.js + TypeScript）：分层 `api/domain/infra/workers`，含 zod 输入校验、设备事件幂等入库、订单状态机、定价与 ±5% 浮动、分类置信度分流、隐私过滤、预约单生命周期、抢单 Redis 锁、定时任务；外部能力（MQTT/OSS/ASR/微信支付/虚拟号）以适配器 + 本地 Mock 实现，真实对接留配置位与 TODO。其中接单人履约证据走 OSS 预签名直传（服务端签发 presign → 客户端 PUT → 服务端校验对象元数据后写入 `completion_evidence`），微信支付走统一下单 + 回调幂等 + 退款，虚拟号走分配/绑定/完成后释放。
- 新建 `firmware/`（XIAO ESP32-S3 标准版，PlatformIO，ESP-IDF 框架）：分层 `src/app/board/comm/nfc/power/contracts`，仅通过生成的 `device_event.h` 使用事件结构，固定 512 字节序列化缓冲区，MQTT QoS1 短连接 + SPIFFS/LittleFS 离线补传队列 + 深度睡眠 + 看门狗；录音使用 libopus 实际编码（非仅留接口），录音与误触取消逻辑以主机单测覆盖。
- 新建 `miniprogram/`（微信小程序原生）：统一 request 封装与生成类型，含绑定老人（含独立语音授权页）、子女代下单（告知勾选、立即/预约、±5% 出价）、订单列表/详情状态时间线、接单人端字段白名单页面。
- 新建根级 `docker-compose.yml`（PostgreSQL + Redis）与端到端/隐私/状态机/费用 CI 校验脚本（对应 CI-01~CI-11）。
- **BREAKING** 无（仓库当前无既有代码，首次搭建）。
- 明确不在本次范围：真实 ASR/微信支付/OSS/4G 联网与硬件在环、功耗实测（E-26/CI-06 仅留测试脚本骨架与 TODO）。支付、虚拟号、OSS、ASR 全部以适配器 + Mock 可运行，接口与回调链路真实可用，仅外部服务端实现替换。

## Impact
- Affected specs：`device-event`、`order-api`、`device-config`（新建）
- Affected code：`shared/contracts/**`、`server/**`、`firmware/**`、`miniprogram/**`、`docker-compose.yml`、根级 CI 脚本
- 规则来源：`.trae/rules/XXX_DM_GZ_full.xlsx`（G-01~G-36、E-01~E-32、B-01~B-28、M-01~M-19、C-01~C-12、CI-01~CI-11）

## 关键工程参数（来自规则与字段字典，实现时不得偏离）
| 项 | 值 | 规则 |
|---|---|---|
| 设备事件必填 | schemaVersion,eventId,deviceId,firmwareVersion,timestampMs,type,audioRef,nfc,battery,errorCode | G-07/C-06 |
| 事件 type | CALL_TRIGGERED, HEARTBEAT, NFC_VERIFIED, LOW_BATTERY, OFFLINE_BACKFILL | E-19 |
| nfc.state | NONE, VERIFIED, FAILED | E-20 |
| 订单状态 | PENDING_PAY,PENDING_ACCEPT,ACCEPTED,DEPARTED,ARRIVED,IN_SERVICE,PENDING_CONFIRM,COMPLETED,CANCELLED,EXCEPTION,DISPUTED | G-20/C-11 |
| 预约状态 | SCHEDULED,PENDING_ACCEPT,ACCEPTED,CANCELLED,EXPIRED | C-12 |
| 录音 | 单次上限 180s；静音 8s 结束；总时长 600s 强制结束；5s 内再次短按取消；长按 3s 取消 | E-27/E-28/G-25/G-26 |
| 分类阈值 | ≥0.75 直接下单；0.5~0.75 待确认推子女；<0.5 人工复核队列 | G-27 |
| 价格浮动 | 子女端 ±5%；超出需理由并进审核；老人端不可浮动 | G-21/B-19 |
| 预约 | 提前 24h 进抢单池；提醒 24h/2h；2h 内取消扣 20%（上限 30 元）；预约费默认 0 上限 20；最远 30 天 | G-32~G-36/B-25~B-28 |
| 抢单 | Redis 锁 TTL 5s；3 分钟无响应转人工池；30 分钟无响应通知子女 | B-10/B-11 |
| 位置 | Redis GEO key 90s 过期，不留连续轨迹 | B-12 |
| 留存 | 订单 2 年；语音 90 天；审计日志 2 年；争议语音保留至处理完毕 | G-23 |
| 补传 | 失败写 SPIFFS/LittleFS 文件队列，下次触发/心跳补传，type=OFFLINE_BACKFILL，幂等；RTC/NVS 仅存状态量 | E-12/E-17 |
| 音频编码 | ICS-43434 I2S 采集 16kHz/16bit/单声道 → libopus 编码 20ms 帧、24kbps → 分片落 LittleFS 为 `.opus`（2 字节长度前缀的 packet 流） | E-27 |
| 序列化 | 单一模块，固定缓冲 512B，超长拒绝发送 | E-21 |
| 深度睡眠 | 整机 ≤50μA（本次仅代码结构与测试脚本，不实测） | E-10 |

## 音频压缩与分片执行方案（E-27/E-29/C-09）
本次实际执行，不是接口预留：
1. **采集**：ICS-43434 经 I2S 输出 16kHz、16bit、单声道 PCM，DMA 双缓冲读取，写入 PSRAM 预分配环形缓冲（约 256KB，热路径零 malloc）。
2. **编码**：PlatformIO `framework = espidf`，引入 `espressif/esp-libopus` 组件；`opus_encoder_create(16000, 1, OPUS_APPLICATION_VOIP)`，帧长 20ms（320 采样），码率 24kbps，complexity=3，VBR 关闭，丢包率 5%；编码器实例在录音开始时创建、结束时销毁，不在每帧分配。
3. **分片落盘**：每 30s 或累计 1500 个 Opus packet 切一个分片，写入 SPIFFS/LittleFS 文件 `rec/<eventId>/chunk_<n>.opus`；文件内容为连续 `[uint16 length][packet bytes]` 的 packet 流，避免依赖 Ogg 封装库；同时维护 `<eventId>/manifest.json`（codec=opus、sampleRate=16000、channels=1、bitrate=24000、chunks[]、durationMs、totalBytes）。
4. **事件与引用**：首包发 `CALL_TRIGGERED`，`audioRef` 与 `audioManifest` 均为 null 或指向已上传分片清单的 OSS key；分片全部上传后 `audioRef` 指向 manifest 的 OSS key；补传事件 `OFFLINE_BACKFILL` 携带同一 `eventId` 保证幂等。
5. **取消清理**：5s 内误触取消或长按 3s 取消时，删除该 `eventId` 目录下的分片与 manifest，不上传、事件不入库，仅播报「已取消」。
6. **解码与验证**：后端/测试用 `opus` 解码校验分片可还原（主机测试用 libopus 解码首包检查采样率/声道/帧长）。

## 实现约定（注释规范，所有任务必须遵守）
1. **规则溯源**：每个核心业务函数/类的头部使用 `/** @rule G-XX */`、`/** @rule B-XX */`、`/** @rule E-XX */`、`/** @rule M-XX */`（可多行多条），标明对应的 `.trae/rules` 规则编号；生成物与纯工具函数可省略，但服务/状态机/适配器必须写。
2. **防御性注释**：在任何拦截处用行内注释说明「为什么拦截」，至少覆盖：
   - 隐私过滤（移除 `audioRef`/ASR）：如 `// Rule G-19: 接单人端绝对禁止返回语音原声`
   - 状态机跳转限制：如 `// Rule B-09: 禁止跳过已接单直接完成`
   - 费用 ±5% 校验：如 `// Rule G-21: 超出 ±5% 必须理由并进审核`
   - 授权校验、地址分级、虚拟号释放同理。
3. **Mock 标记**：所有外部服务 Mock 适配器必须写 `// TODO: 接入真实微信支付 / OSS / 虚拟号 / ASR / 4G` 显式标记，真实实现替换点写在接口注释中。
4. **并发与锁说明**：Redis 抢单锁、支付/ASR 回调幂等、预约定时转单、消息去重等位置，注释必须写明锁 key、TTL、释放方式与防重键，如 `// Rule B-05/B-10: lock key=order:{id}:accept, TTL=5s, SETNX, 防重复接单；幂等键=outTradeNo/eventId`。
5. 注释语言使用中文，代码标识符遵循 E-05 命名规范（C/C++ snake_case / PascalCase / 宏全大写；TS 用 camelCase / PascalCase）。

## ADDED Requirements

### Requirement: 契约唯一真源与代码生成
系统 SHALL 以 `shared/contracts/` 为设备事件、订单 API、设备配置的唯一真源；每个 schema 必须含 `schemaVersion`、`title`、`type`、`required`、`additionalProperties=false`；修改 schema 后必须重新生成 `generated/` 下头文件与 TS 类型，禁止手改生成物。

#### Scenario: 修改字段后未重新生成
- **WHEN** CI 运行契约一致性检查且 `generated/` 与 schema 不一致
- **THEN** 检查失败并返回阻断级错误

#### Scenario: 字段破坏性变更
- **WHEN** 提交删除必填字段或修改字段类型
- **THEN** 兼容性检查失败；删除必须先标 `deprecated` 并保留至少一个大版本

### Requirement: 设备事件上报与幂等入库
系统 SHALL 接收 MQTT `v1/devices/{deviceId}/events`（QoS1）的设备事件，先按 `schemaVersion` 校验再落库；`eventId` 唯一索引，重复事件直接忽略；音频仅以 `audioRef` 生成短期签名 URL，不得二进制入库或 base64 内联。

#### Scenario: 重复事件
- **WHEN** 同一 `eventId` 第二次到达
- **THEN** 后端忽略该事件、返回成功且不产生重复订单

#### Scenario: 不支持版本
- **WHEN** `schemaVersion` 不在支持列表
- **THEN** 拒绝入库并记录告警

### Requirement: 订单状态机与业务规则
系统 SHALL 在 domain 层集中定义订单状态与合法迁移，禁止跳状态；覆盖定价（参考价 = 基础服务费 + 难度系数×时长费 + 距离补贴）、±5% 浮动审核、分类置信度分流、分类型完成条件、争议冻结结算、多子女独立成单。

#### Scenario: 非法状态跳转
- **WHEN** 订单从 PENDING_ACCEPT 直接置为 COMPLETED
- **THEN** 状态机抛错，接口返回 409

#### Scenario: 陪诊类缺证据完成
- **WHEN** 陪诊单未上传医嘱摘要/报告照片/身体状况简述就请求完成
- **THEN** 拒绝完成并返回缺失项

#### Scenario: 女儿出价超出 ±5%
- **WHEN** 子女端出价超出参考价 ±5% 且未填写理由
- **THEN** 拒绝提交；填写理由后进入运营审核

### Requirement: 隐私与授权过滤
系统 SHALL 对子女端默认过滤 `audioRef` 与 ASR 全文，仅当老人单独授权（`elderAuthorizedVoice=true`）时返回；接单人端任何情况下强制剔除 `audioRef`、ASR 全文与子女备注敏感内容，仅返回类别、时间、显示名、费用、区域、接单后完整地址；老人电话使用虚拟号，订单完成后失效。

#### Scenario: 未授权子女查询语音
- **WHEN** 子女未获语音授权却请求订单语音
- **THEN** 返回 403 或字段被过滤，且响应中断言无 `audioRef`

#### Scenario: 接单人越权字段
- **WHEN** 接单人查询订单列表/详情
- **THEN** 响应仅含白名单字段，绝不含 `audioRef` 与 ASR 全文

### Requirement: 预约单生命周期
系统 SHALL 支持子女代下单的立即/预约执行；预约单创建校验开始时间在未来且不超过 30 天，状态为 `SCHEDULED`；定时任务在 `scheduledStartTime - leadHours(24h) <= now` 时幂等转为 `PENDING_ACCEPT` 并广播；执行前 24h/2h 提醒；取消按截止时间计费退款。

#### Scenario: 预约转待接单
- **WHEN** 定时任务多次扫描到同一张已转单预约
- **THEN** 仅广播一次，不重复进入抢单池

### Requirement: 4G 模组抽象与设备配网
系统 SHALL 在固件 `comm/` 下提供 4G 模组抽象层 `comm/modem_4g.c/.h`，接口至少包含 `modem_4g_init`、`modem_4g_power_on`、`modem_4g_dial`（AT 拨号与 PDP 激活）、`modem_4g_enter_psm`、`modem_4g_get_status`、`modem_4g_reset`；默认实现为 ESP_LOG 打印的模拟实现（打印 AT 交互步骤与状态迁移），并预留真实 AT 指令实现位，不得在业务层直接拼接 AT 指令。传输层 SHALL 同时支持 Wi-Fi 替代路径（局域网/HIL 联调用），由配置项 `netTransport = WIFI | MODEM_4G` 选择，业务层只依赖统一的 `comm/net_transport` 接口。

设备配网 SHALL 通过 NVS 读取网络配置（Wi-Fi SSID/密码、4G APN、MQTT host/port）；若未配置，启动时进入串口 CLI 配置模式，提示用户依次输入 Wi-Fi SSID 与密码，写入 NVS 后重启生效；不得把 SSID/密码写入代码。密钥类信息写入 NVS 加密分区或外部安全存储，日志中不得输出完整凭据。

#### Scenario: 首次无配网配置
- **WHEN** 设备上电且 NVS 中无 Wi-Fi/4G 配置
- **THEN** 进入串口 CLI 配网提示，输入 SSID 与密码后写入 NVS 并重启联网

#### Scenario: 4G 模拟实现
- **WHEN** 配置 `netTransport=MODEM_4G` 且运行模拟实现
- **THEN** 日志按顺序打印模组上电、拨号、PDP 激活、PSM 进入各步骤，接口返回对应状态且业务层无感知

### Requirement: 设备固件一键呼叫
系统 SHALL 实现按键触发录音、5s 内再次短按取消且不上传、180s 上限、8s 静音结束、600s 总时长强制结束、语音提示固定集；事件序列化集中于单模块、固定 512 字节缓冲，超长拒发；音频由 ICS-43434（I2S 16kHz/16bit 单声道）采集，经 libopus 实时编码（20ms 帧、24kbps，按 30s 分片落 LittleFS 为 `.opus` packet 流，2 字节长度前缀，边录边压，不产生裸 PCM 长文件）；发送失败写入 SPIFFS/LittleFS 文件队列并以 `OFFLINE_BACKFILL` 补传；启用手表看门狗与深度睡眠，NFC 物理断电、麦克风仅录音期间上电。

#### Scenario: 误触取消
- **WHEN** 录音开始 5s 内再次短按
- **THEN** 不产生上传事件，设备播报「已取消」，已写分片被清理

#### Scenario: 超长序列化
- **WHEN** 序列化后超过 512 字节
- **THEN** 拒绝发送并返回参数错误码

### Requirement: 支付与虚拟号适配器（Mock）
系统 SHALL 定义支付适配器接口 `createPrepay / handleCallback / refund / close` 与虚拟号适配器接口 `allocate / bind / release / resolveElderNumber`，本期提供 Mock 实现（Mock 支付返回可被小程序消费的假 `prepay` 参数并支持本地回调投递；Mock 虚拟号返回固定测试号码并记录绑定生命周期），真实微信支付与运营商号码服务仅保留配置位与 TODO；支付回调必须幂等，退款金额与预约取消规则一致。
为使本地无外网时也能跑通端到端，系统 SHALL 提供专用 Mock 测试路由 `POST /api/mock/pay-callback`（仅非生产环境启用，生产启动时显式关闭），接收 `{outTradeNo, result}` 并投递到与真实回调相同的 `handleCallback` 处理链，用于模拟支付成功/失败。

#### Scenario: 本地模拟支付成功
- **WHEN** 端到端脚本对小程序的订单调用 `POST /api/mock/pay-callback` 并传 `result=SUCCESS`
- **THEN** 该订单按真实回调逻辑幂等推进到 PENDING_ACCEPT，且重复调用不重复推进

#### Scenario: 支付回调重复到达
- **WHEN** 同一订单同一 `outTradeNo` 的支付回调到达两次
- **THEN** 订单仅置为 PENDING_ACCEPT 一次，不重复推进状态

#### Scenario: 虚拟号释放
- **WHEN** 订单进入 COMPLETED 或 CANCELLED
- **THEN** 虚拟号被释放，后续解析返回失效

### Requirement: 履约证据 OSS 直传
系统 SHALL 为接单人上传的完成证据提供 OSS 预签名直传：服务端签发 presigned PUT URL（限定 objectKey 前缀、内容类型、过期时间），客户端直传后回调服务端，服务端校验对象存在与大小后写入 `completion_evidence`；证据只保存对象 key，禁止二进制入库；接单人端读取走短期签名 GET URL。

#### Scenario: 证据对象越界
- **WHEN** 服务端签发的前缀与订单不匹配或对象不存在
- **THEN** 拒绝写入证据并返回校验错误

### Requirement: 小程序核心闭环
系统 SHALL 提供子女端「绑定老人 → 代下单 → 看状态 → 支付 → 看结果」不超过 3 次点击的核心路径；绑定流程含独立语音授权页；代下单强制「已告知老人」勾选；出价受 ±5% 约束；订单详情展示状态时间线；接单人端只渲染白名单字段；接单人上传证据走 `wx.uploadFile` 到预签名 URL；所有请求走统一封装，类型从生成物导入。支付流程 SHALL 由服务端返回 `prepay` 参数，小程序调用 `wx.requestPayment` 拉起，成功/失败/取消均回调服务端查询订单状态，不自行改状态；老人自付引导微信支付亲属卡，不自建代付钱包。

#### Scenario: 未勾选告知
- **WHEN** 子女未勾选「已告知老人」
- **THEN** 提交按钮禁用

#### Scenario: 支付取消
- **WHEN** `wx.requestPayment` 返回取消
- **THEN** 订单保持 PENDING_PAY，页面提示可重新支付，不回滚已创建订单

### Requirement: 运行与验证基础设施
系统 SHALL 提供 `docker-compose.yml` 启动 PostgreSQL + Redis，并提供契约校验、生成一致性、后端 lint/类型/单测、隐私过滤、费用浮动、状态机与预约流程的校验脚本，作为后续 CI 任务入口。

#### Scenario: 本地一键起依赖
- **WHEN** 执行 `docker compose up -d`
- **THEN** Postgres 与 Redis 健康可用，后端集成测试可连接

## MODIFIED Requirements
无（首次搭建）。

## REMOVED Requirements
无。
