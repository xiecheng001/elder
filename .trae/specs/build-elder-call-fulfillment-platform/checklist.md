# Checklist

## 契约与生成
- [x] `shared/contracts/schemas` 下每个 schema 含 schemaVersion/title/type/required/additionalProperties=false（C-02）
- [x] 设备事件 schema 十项必填字段齐全，type/nfc.state 枚举与字段字典一致（G-07/C-06/E-19/E-20）
- [x] 订单 schema 含 C-10 全部补充字段与 C-11 状态枚举、C-12 预约字段
- [x] `device-config.schema.json` 仅保留契约、未实现拉取（C-08/E-23）
- [x] `generated/` 由生成器产出且文件头标注禁止手改；schema 变更未重新生成会使校验失败（G-06/CI-02）
- [x] 删除字段已标 deprecated 且保留，schema 只增不删（G-05/C-03）

## 后端
- [x] 目录为 api/domain/infra/workers 分层，状态机枚举集中在 domain（B-01/G-20）
- [x] 所有外部输入经 zod 校验；迁移可回滚（B-02）
- [x] 跨端类型仅从 generated 导入，无重复定义（B-03）
- [x] MQTT 消费先校验 schemaVersion 再落库，不支持版本拒绝并告警（B-04）
- [x] eventId 唯一索引，重复事件被忽略（B-05）
- [x] 音频只返回短期签名 URL，无二进制入库、无 base64（B-06/G-08）
- [x] ASR 回调幂等，低置信度进人工复核队列（B-07）
- [x] 分类置信度按 0.75/0.5 阈值分流，分类与人工修正落库（B-17/G-27）
- [x] 状态机禁止跳状态，非法迁移返回冲突（B-09/CI-09）
- [x] 定价公式正确；±5% 内生效、超出需理由进审核；老人端不可浮动；超 30% 加价需子女确认（B-19/G-21）
- [x] 代下单 notifiedElder 必填并记录勾选时间与操作人（G-22）
- [x] 子女绑定关系、接单人归属校验通过越权测试（B-15/B-24）
- [x] 子女未授权语音时接口返回 403 或不含 audioRef/ASR（B-08/B-18/G-18）
- [x] 接单人端响应仅含白名单字段（B-08/G-19/M-16）
- [x] 地址接单前区域级、接单后完整；虚拟号完成后失效（B-23/G-24）
- [x] 支付适配器 Mock 实现 createPrepay/handleCallback/refund/close，outTradeNo 唯一，回调幂等，退款遵循预约取消规则（M-06/G-35）
- [x] 提供 `POST /api/mock/pay-callback` 模拟支付回调，与真实回调共用 handleCallback 链路，且仅非生产环境挂载（M-06）
- [x] 虚拟号适配器 Mock 实现 allocate/bind/resolveElderNumber/release，订单完成后释放且解析失效（G-24）
- [x] 证据预签名接口限定 `evidence/<orderId>/` 前缀与 image/*，校验对象存在后写入 completion_evidence 且只存 key（B-20/G-28）
- [x] 陪诊/跑腿完成条件缺项被拒；跑腿 24h 自动确认生效、陪诊不自动确认（B-20/B-21）
- [x] 争议中冻结结算，48h 裁决写审计日志并通知双方（B-22/G-29）
- [x] 多子女各自可见全部订单且独立成单；无子女绑定走老人自付（G-30/G-31）
- [x] 抢单 Redis 锁 TTL 5s，重复接单被拒（B-10）
- [x] 3 分钟无响应转人工池、30 分钟通知子女（B-11）
- [x] 位置 Redis GEO 90s 过期，无连续轨迹（B-12）
- [x] 先写 DB 再发消息，状态推送幂等（B-13/B-14）
- [x] 密钥仅来自环境变量，不入库不入日志；日志脱敏生效（B-16/G-11/G-12）
- [x] 时间统一 UTC 毫秒存储（G-09）

## 预约
- [x] 预约单创建校验未来且 ≤30 天，状态 SCHEDULED（B-25/G-32）
- [x] 定时任务幂等转 PENDING_ACCEPT 并广播一次（B-26/G-33）
- [x] 24h/2h 提醒发送并记录日志（B-27/G-34）
- [x] 取消按 2h 截止：>2h 全额、≤2h 扣 20% 上限 30 元、已出发按上门费（B-28/G-35）
- [x] 预约费默认 0、上限 20 且子女端明示（B-36 对应 G-36/M-18）

## 固件
- [x] 工程为 XIAO ESP32-S3 标准版 + PlatformIO（`framework = espidf`），分层 src/app/board/comm/nfc/power/contracts（E-01/E-02）
- [x] 仅通过生成的 device_event.h 使用事件，禁止解析 TS/JSON（E-03/E-04）
- [x] 序列化集中单模块、固定 512B、超长拒发（E-21）
- [x] 音频链路实装 libopus：I2S 16kHz/16bit/单声道采集 → PSRAM 环形缓冲 → 20ms 帧/24kbps 编码，编码器非逐帧创建（E-27）
- [x] 分片为 LittleFS `rec/<eventId>/chunk_<n>.opus`，格式 `[uint16 length][packet]`，30s 或 1500 packet 切片，manifest.json 字段完整（E-27/E-29/C-09）
- [x] 录音 180s 上限、8s 静音结束、600s 强制结束（E-27）
- [x] 5s 内再次短按取消不上传并清理分片，长按 3s 取消，固定语音提示集（E-28/E-31/G-25）
- [x] MQTT topic/QoS1/clientId 符合规范，发送后立即休眠（E-22/E-11）
- [x] 离线事件与待传分片写入 SPIFFS/LittleFS 文件队列，以 OFFLINE_BACKFILL 幂等补传；NVS/RTC 仅存状态量（E-12/E-17）
- [x] 麦克风仅录音上电、NFC 物理断电、无 5V 升压、仅按键/心跳唤醒、看门狗启用（E-10/E-13/E-14/E-15/E-17）
- [x] 热路径无 malloc，ISR 短小（E-07/E-06）
- [x] 标识符命名符合 E-05，C/C++ 用 snake_case/PascalCase/宏全大写，TS 用 camelCase/PascalCase（E-05）
- [x] 统一 error_code_t、设备 ID/固件版本不硬编码、release 关 DEBUG（E-09/E-25/E-24）
- [x] 存在 `comm/modem_4g.c/.h` 抽象（init/power_on/dial/enter_psm/get_status/reset），默认 ESP_LOG 模拟并打印 AT 与状态迁移，业务层不直接拼 AT（E-08/E-11）
- [x] 存在 `comm/net_transport` 统一传输接口，可按 `netTransport=WIFI|MODEM_4G` 切换（E-08/E-22）
- [x] 设备配网：NVS 读 Wi-Fi/APN/MQTT 配置，缺失时串口 CLI 输入 SSID/密码写 NVS 后重启；凭据不硬编码、日志不打印完整值（E-12/E-25/G-12）

## 小程序
- [x] 所有请求走统一封装，类型从 generated 导入（M-04/M-05）
- [x] 绑定流程含独立语音授权页；未授权隐藏语音入口（M-12/M-03）
- [x] 代下单未勾选「已告知老人」时提交禁用（M-13/G-22）
- [x] 出价限制 ±5%，超出弹理由并提示进审核（M-14/G-21）
- [x] 订单详情含状态时间线、异常/争议单独标识（M-17）
- [x] 预约下单 UI 含立即/预约切换与日期时长；列表/详情显示预约时间、提醒状态、取消倒计时（M-18/M-19）
- [x] 接单人端只渲染白名单字段（M-16）
- [x] 支付调起走 `wx.requestPayment`，参数来自服务端 prepay；取消不本地改状态，订单保持 PENDING_PAY（M-06）
- [x] 接单人证据上传走 `wx.uploadFile` 到预签名 URL 并回调确认（B-20/G-28）
- [x] 分类型完成展示与确认/异议入口（M-15）
- [x] 老人端只辅助查看、无预约入口（M-02/M-18）
- [x] 位置离散展示、后台定位类目声明、权限用途说明、订阅失败兜底、缓存不存敏感信息（M-07~M-11）

## 运行与验证
- [x] `docker compose up -d` 可启动 Postgres + Redis 且健康（CI-04 前置）
- [x] 契约 lint/生成一致性脚本可运行（CI-01/CI-02）
- [x] 后端 lint/类型/单测/迁移校验脚本可运行（CI-04）
- [x] 隐私过滤测试脚本可运行并通过（CI-07）
- [x] 费用浮动/状态机/完成条件/预约/支付回调幂等/虚拟号释放测试脚本可运行并通过（CI-08/CI-09/CI-11）
- [x] 固件编译与单测（含 Opus 编解码、LittleFS 补传队列、4G 抽象状态迁移、NVS 配网分支）脚本可运行；功耗/HIL 脚本有明确 TODO 标注（CI-03/CI-06/CI-10）
- [x] 端到端脚本通过 `/api/mock/pay-callback` 完成支付，且重复回调不重复推进（M-06/B-14）
- [x] 主链路可端到端跑通（含支付与证据直传，Mock 外部服务）（Task 11）

## 注释规范
- [x] 核心业务函数/类头部含 `/** @rule G-XX|B-XX|E-XX|M-XX */` 规则溯源
- [x] 隐私过滤、状态机跳转限制、±5% 校验处有「为什么拦截」的行内注释
- [x] 所有外部服务 Mock 适配器含 `// TODO: 接入真实…` 标记
- [x] Redis 抢单锁、回调幂等、定时转单、消息去重处注释锁 key/TTL/防重键
- [x] 注释规范检查脚本可运行并通过（SubTask 10.8）

## 验证说明（本次执行环境）
- 已实际通过：`shared/contracts` 生成与 lint（118 项）、后端 `typecheck` + `npm test`（12 文件 / 55 tests 全通过，含真实 Postgres 迁移集成测试）、真实数据库端到端 `server/scripts/e2e.ts`（事件→自动成单→支付回调幂等→抢单→证据→完成）、小程序 `scripts/check.mjs`、固件 `scripts/test_native.ps1`（7 套 native 测试）、`scripts/comment-lint.mjs`、`scripts/verify-all.ps1` 五项全绿。
- Docker 已验证：`docker compose up -d` 启动 postgres:16-alpine 与 redis:7-alpine，均 healthy，端口仅绑定 127.0.0.1；迁移 `001_init`、`002_device_bindings` 已应用。
- 仍受环境限制未实测（非代码缺失）：无 PlatformIO/ESP-IDF → ESP32-S3 目标编译与 HIL 未执行；主机无 libopus → Opus 编解码 host 用例标记 SKIP（固件已实装 libopus 编码，`-WithOpus` 可启用）；无微信开发者工具 → 真机页面与 `wx.requestPayment` 未实测（静态检查通过）。
