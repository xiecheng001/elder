# Tasks

> 交付深度：可运行骨架 + 核心业务逻辑 + 契约（外部服务以适配器 + 本地 Mock，真实对接留配置位与 TODO）。
> 每个任务完成后，须回写 `tasks.md` 勾选，并保持 `.trae/rules` 中 G/E/B/M 系列规则可被对应检查脚本验证。

- [x] Task 1: 搭建契约唯一真源与代码生成（C-01~C-12、G-03/G-05/G-06/G-07/G-08）
  - [x] SubTask 1.1: 建 `shared/contracts/schemas/`，编写 `device-event.schema.json`（必填 schemaVersion/eventId/deviceId/firmwareVersion/timestampMs/type/audioRef/nfc/battery/errorCode，`additionalProperties=false`），type 枚举 CALL_TRIGGERED/HEARTBEAT/NFC_VERIFIED/LOW_BATTERY/OFFLINE_BACKFILL，nfc.state 枚举 NONE/VERIFIED/FAILED
  - [x] SubTask 1.2: 编写 `order.schema.json`，字段含 category、categoryConfidence、priceRef、priceFinal、paidBy、elderAuthorizedVoice、notifiedElder、completionType、completionEvidence 及预约字段 scheduleType/scheduledStartTime/scheduledEndTime/scheduleStatus/reminderSent/appointmentFee；状态枚举 PENDING_PAY…DISPUTED（C-11）
  - [x] SubTask 1.3: 编写 `device-config.schema.json` 预留契约（configVersion/heartbeatIntervalSec/uploadRetryLimit/nfcEnabled/logLevel/maxRecordSeconds/silenceStopSeconds/maxTotalRecordSeconds/cancelWindowSeconds/nfcFallbackEnabled/scheduleLeadHours/scheduleReminderHoursBefore/scheduleCancelCutoffHours/maxScheduleDays/appointmentFeeMax），仅保留契约不实现
  - [x] SubTask 1.4: 编写 `shared/contracts/enums.json` 集中定义订单状态、事件类型、NFC 状态、预约状态、完成类型、支付方（G-17）
  - [x] SubTask 1.5: 实现生成器 `shared/contracts/generate.mjs`，产出 `generated/device_event.h`、`generated/device_event.ts`、`generated/order.ts`、`generated/enums.ts`，文件头写入「禁止手改」标记
  - [x] SubTask 1.6: 增加 schema lint + 生成一致性校验脚本，校验上述约束与「schema 变更未重新生成即失败」

- [x] Task 2: 搭建后端骨架与基础设施（B-01、B-02、B-16、G-09/G-11/G-12）
  - [x] SubTask 2.1: 初始化 `server/`（Node.js + TypeScript），目录 `api/domain/infra/workers`，配置 tsconfig/eslint/vitest
  - [x] SubTask 2.2: 实现配置分区（环境变量），MQTT 三元组/支付密钥/ASR 密钥仅从环境变量读取，缺失即启动失败（G-12/B-16）
  - [x] SubTask 2.3: 建立 DB 连接与可回滚迁移（device_event、order、order_event、audit_log、elder_child_binding、dispatch、completion_evidence 等表），时间列统一 UTC 毫秒（G-09）
  - [x] SubTask 2.4: 统一错误码与集中日志脱敏模块（掩码三元组/手机号/地址/签名参数）（G-11）
  - [x] SubTask 2.5: 统一 zod 校验中间件，所有外部输入先校验（B-02）

- [x] Task 3: 设备事件链路（B-04、B-05、B-06、B-07、E-12 后端侧、G-08）
  - [x] SubTask 3.1: 实现 MQTT 消费者（订阅 `v1/devices/+/events`，QoS1），先按 schemaVersion 校验，不支持版本拒绝并告警（B-04）
  - [x] SubTask 3.2: 实现 eventId 唯一索引与幂等落库，重复事件忽略（B-05）
  - [x] SubTask 3.3: 实现 audioRef → 短期签名 URL 生成（OSS 适配器 + Mock），禁止二进制入库（B-06/G-08）
  - [x] SubTask 3.4: 实现 ASR 回调适配器（Mock）与回调幂等，低置信度入人工复核队列（B-07）
  - [x] SubTask 3.5: 实现意图分类服务，输出类别 + 置信度，按 G-27 阈值分流（≥0.75 下单 / 0.5~0.75 待确认推子女 / <0.5 人工复核），分类与人工修正均落库（B-17）

- [x] Task 4: 订单域核心（G-20/G-21/G-22/G-28/G-30/G-31、B-09/B-15/B-18/B-19/B-20/B-23/B-24）
  - [x] SubTask 4.1: 在 domain 集中定义订单状态机与合法迁移，禁止跳状态（B-09/G-20）
  - [x] SubTask 4.2: 实现定价：参考价 = 基础服务费 + 难度系数×时长费 + 距离补贴；±5% 内生效，超出需理由进审核；老人端不可浮动；实际时长超预估 30% 加价需子女确认（B-19/G-21）
  - [x] SubTask 4.3: 实现代下单必填校验：notifiedElder=true 且记录勾选时间与操作人（G-22）
  - [x] SubTask 4.4: 实现绑定关系校验（子女查询/代下单、接单人接单归属）（B-15/B-24）；多子女各自可见老人全部订单、各自独立成单（G-30）；无子女绑定走老人自付与服务方紧急联系人（G-31）
  - [x] SubTask 4.5: 实现隐私过滤：子女端默认过滤 audioRef/ASR，授权后返回；接单人端强制剔除（B-08/B-18/G-10/G-18/G-19）
  - [x] SubTask 4.6: 实现地址与虚拟号：接单前区域级、接单后完整地址，虚拟号完成后失效（B-23/G-24）
  - [x] SubTask 4.7: 实现分类型完成条件校验（陪诊类 vs 跑腿类）与超时自动确认（仅跑腿类 24h 自动确认）（B-20/B-21/G-28）
  - [x] SubTask 4.8: 实现争议冻结结算与运营 48h 裁决，写审计日志并通知双方（B-22/G-29）
  - [x] SubTask 4.9: 实现微信支付适配器（Mock）：接口 `createPrepay(orderId,amount,openid)` / `handleCallback(payload)` / `refund(orderId,amount,reason)` / `close(orderId)`；Mock 返回可被小程序消费的假 `prepay` 参数（timeStamp/nonceStr/package/signType/paySign），`outTradeNo` 唯一，回调按 `outTradeNo` 幂等推进 PENDING_PAY→PENDING_ACCEPT；退款金额复用预约取消规则（G-35）；真实对接留配置位与 TODO（M-06/B-16）
  - [x] SubTask 4.10: 实现虚拟号适配器（Mock）：接口 `allocate(elderId)` / `bind(orderId,virtualNo)` / `resolveElderNumber(orderId)` / `release(orderId)`；Mock 返回固定测试号码，绑定关系落库，订单 COMPLETED/CANCELLED 时释放，释放后解析返回失效（G-24/B-23）
  - [x] SubTask 4.11: 实现履约证据 OSS 直传接口：`POST /orders/:id/evidence/presign` 签发 presigned PUT（限定 `evidence/<orderId>/` 前缀、内容类型 image/*、过期 10 分钟），`POST /orders/:id/evidence` 校验对象存在与大小后写入 `completion_evidence`（只存 object key），读取走短期签名 GET URL；接单人证据上传对接此接口（G-28/B-20/B-06）
  - [x] SubTask 4.12: 实现 Mock 支付回调测试路由 `POST /api/mock/pay-callback`（body `{outTradeNo,result}`），内部投递到与真实回调同一 `handleCallback` 链路；仅 `NODE_ENV!=production` 时挂载，生产启动时显式拒绝挂载并记录日志（M-06/B-14）

- [x] Task 5: 预约单生命周期与定时任务（B-25~B-28、G-32~G-36）
  - [x] SubTask 5.1: 订单表与接口支持预约字段，创建校验开始时间在未来且 ≤30 天，状态 SCHEDULED
  - [x] SubTask 5.2: 定时任务扫描 SCHEDULED 且 `scheduledStartTime-leadHours<=now`，幂等转 PENDING_ACCEPT 并广播
  - [x] SubTask 5.3: 定时任务发送执行前 24h/2h 提醒，记录发送日志并失败重试
  - [x] SubTask 5.4: 取消接口按 G-35 计费退款（>2h 全额；≤2h 扣 20% 上限 30 元；已出发按上门费），置 CANCELLED 并通知接单人
  - [x] SubTask 5.5: 预约单参考价同即时单，可选预约服务费默认 0、上限 20，子女端明示

- [x] Task 6: 派单、位置与消息（B-10~B-14）
  - [x] SubTask 6.1: 实现 Redis 锁抢单（TTL 5s），重复接单拒绝
  - [x] SubTask 6.2: 广播 3 分钟无响应转人工调度池，30 分钟无响应通知子女取消或改约
  - [x] SubTask 6.3: 位置写 Redis GEO，key 90s 过期，不留连续轨迹
  - [x] SubTask 6.4: 状态变更先写 DB 再发消息，发送失败不阻塞；同一订单同一状态只推一次（Redis 去重 + 发送日志）

- [x] Task 7: 固件工程（E-01~E-29、E-11~E-17、E-22/E-23/E-25/E-31）
  - [x] SubTask 7.1: 初始化 `firmware/` PlatformIO 工程（board=XIAO ESP32-S3 标准版，`framework = espidf` 以便用 libopus），分层 `src/app/board/comm/nfc/power/contracts`；`platformio.ini` 声明 PSRAM 与分区表
  - [x] SubTask 7.2: 将生成物 `device_event.h` 纳入固件 `src/contracts/`，仅通过该头文件使用事件结构，禁止解析 TS/JSON（E-03/E-04）
  - [x] SubTask 7.3: 实现单一序列化模块（固定 512B 缓冲，超长拒绝发送）与事件字段/枚举一致（E-18~E-21）
  - [x] SubTask 7.4: 实现音频采集与压缩：ICS-43434 I2S（16kHz/16bit/单声道）→ PSRAM 环形缓冲 → libopus 编码（`opus_encoder_create(16000,1,OPUS_APPLICATION_VOIP)`，20ms 帧、24kbps、complexity=3、丢包率 5%），编码器录音期创建/结束销毁，逐帧零 malloc（E-27）
  - [x] SubTask 7.5: 实现分片落盘与清单：每 30s 或 1500 packet 切分片，写 LittleFS `rec/<eventId>/chunk_<n>.opus`（`[uint16 length][packet]` 流），维护 `manifest.json`（codec=opus/sampleRate=16000/channels=1/bitrate=24000/chunks[]/durationMs/totalBytes）（E-27/E-29/C-09）
  - [x] SubTask 7.6: 实现录音时长控制：180s 上限、8s 静音自动结束、600s 总时长强制结束并播报「已记录，正在发送」（E-27/G-26）
  - [x] SubTask 7.7: 实现误触取消：5s 内再次短按或长按 3s 取消，删除该 eventId 分片与 manifest、不上传，播报固定提示集（E-28/E-31/G-25）
  - [x] SubTask 7.8: 实现通信：MQTT topic `v1/devices/{deviceId}/events`、QoS1、clientId 前缀、发送后立即休眠不等下行（E-22/E-11）；失败写入 SPIFFS/LittleFS 文件队列（含事件 JSON 与待传分片），下次触发或心跳补传并以 OFFLINE_BACKFILL 上报、按 eventId 幂等去重；RTC/NVS 仅存状态量（E-12/E-17）
  - [x] SubTask 7.9: 实现低功耗结构：麦克风仅录音上电、NFC 物理断电、仅按键中断与心跳唤醒、看门狗、深度睡眠前保存 RTC/NVS（E-10/E-13/E-14/E-17），禁用 5V 升压（E-15）
  - [x] SubTask 7.10: 统一 error_code_t 与 Doxygen 注释（E-09），设备 ID/固件版本从 NVS/配置初始化读取（E-25），release 关闭 DEBUG（E-24），预留 device-config 拉取常量（E-23）
  - [x] SubTask 7.11: 实现 4G 模组抽象 `comm/modem_4g.c/.h`：接口 `modem_4g_init` / `modem_4g_power_on` / `modem_4g_dial`（AT 拨号与 PDP 激活）/ `modem_4g_enter_psm` / `modem_4g_get_status` / `modem_4g_reset`；默认用 ESP_LOG 模拟并打印 AT 交互与状态迁移，真实 AT 实现位留 TODO，业务层不得直接拼 AT（E-08/E-11）
  - [x] SubTask 7.12: 实现统一传输接口 `comm/net_transport`（`connect/publish/close`），支持 `netTransport = WIFI | MODEM_4G` 配置切换；Wi-Fi 路径用于局域网/HIL 联调，4G 路径走 SubTask 7.11 抽象（E-08/E-22）
  - [x] SubTask 7.13: 实现设备配网：启动读取 NVS 中 Wi-Fi SSID/密码、4G APN、MQTT host/port；未配置时进入串口 CLI 依次输入 SSID 与密码并写 NVS 后重启；凭据不硬编码、日志不打印完整值（E-12/E-25/G-12）

- [x] Task 8: 固件主机单元测试（CI-03/CI-10、E-07）
  - [x] SubTask 8.1: 序列化测试：字段完整、超 512B 拒发、枚举一致
  - [x] SubTask 8.2: 录音时长/静音/强制结束与取消窗口测试（180s/8s/600s/5s/长按 3s）
  - [x] SubTask 8.3: Opus 编解码验证：编码 20ms 帧后解码首包校验采样率 16000/单声道/帧长 320；分片 packet 流按 2 字节长度前缀可逐包切分
  - [x] SubTask 8.4: 补传文件队列幂等测试（SPIFFS/LittleFS 落盘、重复 eventId 去重）；确认热路径无 malloc（E-07）
  - [x] SubTask 8.5: 4G 抽象与配网测试：模拟实现状态迁移顺序断言；NVS 空配置进入 CLI 分支、写入后可读回（可用 host 桩实现）

- [x] Task 9: 微信小程序工程（M-01~M-19）
  - [x] SubTask 9.1: 初始化 `miniprogram/`（原生），统一 request 封装（登录态、超时、错误码），类型从 `shared/contracts/generated` 引入（M-04/M-05）
  - [x] SubTask 9.2: 实现绑定老人流程与独立语音授权页；未授权时订单详情隐藏语音入口（M-12/M-03/G-18）
  - [x] SubTask 9.3: 实现子女代下单页：告知老人勾选（未勾选禁用提交）、立即/预约切换（日期时间+预计时长）、±5% 出价控件（超出弹理由并提示进审核）、预约费明示（M-13/M-14/M-18/G-21/G-22）
  - [x] SubTask 9.4: 实现支付调起：下单后调服务端 `createPrepay` 获取参数，调用 `wx.requestPayment`；success/fail/cancel 均回调服务端查询订单状态，不本地改状态；取消时提示可重新支付；老人自付引导亲属卡（M-06/G-31）
  - [x] SubTask 9.5: 实现订单列表/详情：状态时间线、预约时间/提醒状态/取消截止倒计时、分类型完成留证展示与确认/提异议（M-15/M-17/M-19）
  - [x] SubTask 9.6: 实现接单人端页面，只渲染字段白名单（禁 audioRef/ASR/子女备注敏感内容）；上传履约证据走 `wx.uploadFile` 到服务端返回的预签名 PUT URL，再回调确认接口（M-16/G-19/B-20）
  - [x] SubTask 9.7: 实现位置离散展示与后台定位类目声明、权限用途说明、订阅失败兜底、缓存不存敏感信息（M-07~M-11）
  - [x] SubTask 9.8: 老人端仅辅助查看、不提供预约入口、不要求操作小程序（M-02/M-18）

- [x] Task 10: 运行与校验基础设施（CI-01~CI-11）
  - [x] SubTask 10.1: 编写根级 `docker-compose.yml`（PostgreSQL + Redis）与 `.env.example`
  - [x] SubTask 10.2: 编写校验脚本：契约 lint + 生成一致性（CI-01/CI-02）
  - [x] SubTask 10.3: 编写后端 lint/类型/单测/迁移校验脚本（CI-04）
  - [x] SubTask 10.4: 编写隐私过滤测试（未授权无语音字段、接单人端无语音/ASR、地址接单前区域级）（CI-07）
  - [x] SubTask 10.5: 编写费用浮动、状态机与完成条件、预约流程、支付回调幂等（同一 outTradeNo 两次回调仅推进一次）与虚拟号释放测试脚本（CI-08/CI-09/CI-11）
  - [x] SubTask 10.6: 编写固件编译 + 单测（含 Opus 编解码与 LittleFS 补传队列）脚本与功耗/HIL 预留脚本骨架（CI-03/CI-06/CI-10，标注 TODO）
  - [x] SubTask 10.7: 端到端脚本在支付环节调用 `POST /api/mock/pay-callback`（`{outTradeNo,result:SUCCESS}`）模拟支付成功，并断言重复回调不重复推进；生产环境挂载检查失败即测试失败
  - [x] SubTask 10.8: 增加注释规范检查脚本：扫描核心服务/状态机/适配器是否含 `@rule` 标注、Mock 适配器是否含 `TODO: 接入真实`、隐私/状态机/±5% 拦截处是否有行内说明、锁与幂等是否注释 TTL 与防重键（对应「实现约定」条款）

- [x] Task 11: 端到端自检与规则符合性复核
  - [x] SubTask 11.1: 跑通「设备 CALL_TRIGGERED → 事件入库 → 分类 → 生成订单 → 子女代下单/预约 → 支付（createPrepay + /api/mock/pay-callback）→ 抢单 → 证据直传 → 完成 → 确认」主链路（Mock 外部服务）
  - [x] SubTask 11.2: 逐条复核 G/E/B/M 阻断级规则的实现点，输出核对结论并补齐缺口
  - [x] SubTask 11.3: 复核注释规范落地（`@rule` 溯源、防御性注释、Mock TODO、锁与幂等说明）

# Task Dependencies
- Task 2、Task 3、Task 7、Task 9 均依赖 Task 1（契约与生成物）
- Task 4 依赖 Task 2；Task 3 依赖 Task 2（DB/配置/校验）
- Task 5、Task 6 依赖 Task 4（订单状态机与表结构）
- Task 8 依赖 Task 7；Task 7 依赖 Task 1（device_event.h）
- Task 9 依赖 Task 1（生成类型）与 Task 4（订单接口定义）
- Task 10 依赖 Task 1~Task 9 的产出；Task 11 依赖全部
- 可并行：Task 3 与 Task 7（契约就绪后）；Task 5 与 Task 6；Task 8 与 Task 9
