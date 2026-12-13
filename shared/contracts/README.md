# shared/contracts — 跨端契约唯一真源

固件（C）/ 后端（TS）/ 小程序与 H5（JS/TS）共用的字段与枚举都从这里生成，**禁止各端重复定义**（B-03/C-01）。

```text
shared/contracts/
├── schemas/
│   ├── device-event.schema.json   # MQTT 设备事件（C-06/G-07/E-19/E-20）
│   ├── order.schema.json          # 订单 API（C-10/C-11/C-12）
│   └── device-config.schema.json  # 设备配置（C-08/E-23，仅契约，不参与代码生成）
├── enums.json                     # 全部枚举集中定义（G-17）
├── generate.mjs                   # 代码生成器（Node 18+，仅内置模块）
├── lint.mjs                       # schema 合规 + 生成物一致性校验
└── generated/                     # 生成物，禁止手改（C-05/G-06）
    ├── device_event.h             # 固件 C 头文件
    ├── device_event.ts            # 设备事件 TS 类型与枚举
    ├── order.ts                   # 订单 TS 接口与联合类型
    └── enums.ts                   # 集中枚举常量与类型
```

## 1. 使用流程

```bash
npm --prefix shared/contracts run generate   # 改完 schema/enums 后重新生成
npm --prefix shared/contracts run check      # 校验（等价 lint）
node lint.mjs --schemas-only                 # 只校验 schema，跳过生成物比对
```

1. **先改 schema 或 `enums.json`**；字段只增不删，删除需先标 `deprecated` 并保留至少一个大版本（G-05/C-03）。
2. 重新生成 → `generated/` 四个文件整体重写（固定 LF、末尾换行、首行 banner）。
3. `check` 必须通过：schema 合规 + 生成物逐字节一致 + 无 CRLF。

**禁止**手改 `generated/` 下任何文件；`npm run check` 会判定不一致并使 CI 失败。
设备事件音频只允许存对象存储 key（`audioRef`），禁止 base64 内联与二进制入库（B-06/G-08）。

---

## 2. `device-event.schema.json` 字段详解

draft-07，`title=DeviceEvent`，顶层与 `nfc` / `battery` 三处均 `additionalProperties: false`。

| 字段 | 类型 | 必填 | 约束 | 含义 |
|---|---|---|---|---|
| `schemaVersion` | integer | ✅ | `minimum 1` + `const 1` | 契约版本；后端先校验再入库（B-04） |
| `eventId` | string | ✅ | `maxLength 36` | 事件唯一 ID；后端唯一索引 + `ON CONFLICT` 幂等（B-05） |
| `deviceId` | string | ✅ | `maxLength 32` | 设备 ID，运行时从 NVS 读取（E-25） |
| `firmwareVersion` | string | ✅ | `maxLength 16` | 固件版本，运行时读取（E-25） |
| `timestampMs` | integer | ✅ | `minimum 0` | UTC epoch 毫秒（G-09） |
| `type` | string | ✅ | enum 5 值 | 事件类型（E-19），见下表 |
| `audioRef` | string \| null | ✅ | `maxLength 128` | 音频对象存储 key；禁止 base64/二进制（B-06/G-08） |
| `audioManifest` | string \| null | ❌ | `maxLength 256` | 分片 manifest 的 key |
| `nfc` | object | ✅ | `additionalProperties false`，必填 `state` | NFC 容器 |
| `nfc.state` | string | ✅ | `NONE` / `VERIFIED` / `FAILED` | NFC 校验状态（E-20） |
| `battery` | object | ✅ | `additionalProperties false`，必填 `mv` | 电量容器 |
| `battery.mv` | integer | ✅ | `0 ~ 5000` | 电池电压 mV |
| `errorCode` | integer | ✅ | `0 ~ 99` | 统一错误码，0=无错误（E-09） |

`type` 枚举（`enums.json.eventType`）：

| 值 | 触发场景 |
|---|---|
| `CALL_TRIGGERED` | 老人按键发起呼叫 |
| `HEARTBEAT` | 定时心跳 |
| `NFC_VERIFIED` | NFC 校验完成 |
| `LOW_BATTERY` | 电量低 |
| `OFFLINE_BACKFILL` | 离线缓存补传（与 CALL_TRIGGERED 走同一建单逻辑） |

示例：

```json
{
  "schemaVersion": 1,
  "eventId": "XIAO-A1B2C3-0001",
  "deviceId": "XIAO-A1B2C3",
  "firmwareVersion": "0.1.0",
  "timestampMs": 1765500000000,
  "type": "CALL_TRIGGERED",
  "audioRef": "audio/XIAO-A1B2C3/XIAO-A1B2C3-0001.opus",
  "audioManifest": null,
  "nfc": { "state": "NONE" },
  "battery": { "mv": 3980 },
  "errorCode": 0
}
```

---

## 3. `order.schema.json` 字段详解

`additionalProperties: false`，共 17 个属性、13 个必填。

| 字段 | 类型 | 必填 | 约束 / 枚举 | 含义 |
|---|---|---|---|---|
| `id` | string | ✅ | `maxLength 36` | 订单唯一标识 |
| `status` | string | ✅ | 11 值枚举 | 订单状态（C-11/G-20），迁移由 `server/src/domain/stateMachine.ts` 约束 |
| `category` | string | ✅ | `陪诊 / 代取药 / 代缴费 / 代取送 / 上门协助 / 陪同办事 / 其他` | 服务类别（C-10） |
| `categoryConfidence` | number | ✅ | `0 ~ 1` | 意图置信度，G-27 阈值分流 |
| `priceRef` | number | ✅ | `≥ 0` | 参考价；子女出价 ±5%（G-21） |
| `priceFinal` | number | ✅ | `≥ 0` | 成交价；超 ±5% 需理由 + 审核（B-19） |
| `paidBy` | string | ✅ | `ELDER` / `CHILD` / `OTHER` | 支付方（G-31） |
| `elderAuthorizedVoice` | boolean | ✅ | default false | 老人语音授权；未授权时过滤 `audioRef`/ASR（G-18） |
| `notifiedElder` | boolean | ✅ | default false | 代下单必须为 true 才能提交（G-22） |
| `completionType` | string | ❌ | `MEDICAL` / `ERRAND` | 完成类型（G-28），未完成时缺省 |
| `completionEvidence` | array \| null | ❌ | items: string `maxLength 256` | 履约证据 objectKey 列表（B-20） |
| `scheduleType` | string | ✅ | `IMMEDIATE` / `SCHEDULED` | 立即单 / 预约单（C-12） |
| `scheduledStartTime` | integer \| null | ❌ | `≥ 0` | 预约开始 UTC ms（立即单为 null） |
| `scheduledEndTime` | integer \| null | ❌ | `≥ 0` | 预约结束 UTC ms |
| `scheduleStatus` | string | ✅ | `SCHEDULED` / `PENDING_ACCEPT` / `ACCEPTED` / `CANCELLED` / `EXPIRED` | 预约子状态（C-12） |
| `reminderSent` | boolean | ✅ | default false | 24h/2h 提醒是否已发送（G-34） |
| `appointmentFee` | number | ✅ | `0 ~ 20`，default 0 | 预约服务费（G-36，前端需明示） |

`status` 枚举（`enums.json.orderStatus`）：
`PENDING_PAY`、`PENDING_ACCEPT`、`ACCEPTED`、`DEPARTED`、`ARRIVED`、`IN_SERVICE`、
`PENDING_CONFIRM`、`COMPLETED`、`CANCELLED`、`EXCEPTION`、`DISPUTED`。

> 金额统一为 JSON `number`（浮点，非「分」），契约未声明币种，默认人民币。

---

## 4. `device-config.schema.json` 字段详解

`additionalProperties: false`，15 个字段全部必填；仅作为设备配置契约（拉取实现为 TODO）。

| 字段 | 类型 | 范围 | 含义 |
|---|---|---|---|
| `configVersion` | integer | `≥ 1` | 配置版本 |
| `heartbeatIntervalSec` | integer | 60–86400 | 心跳间隔 |
| `uploadRetryLimit` | integer | 0–10 | 上传重试上限 |
| `nfcEnabled` | boolean | — | 是否启用 NFC |
| `logLevel` | string | `ERROR/WARN/INFO/DEBUG` | 日志级别（release 关 DEBUG，E-24） |
| `maxRecordSeconds` | integer | 60–600 | 单次录音上限 |
| `silenceStopSeconds` | integer | 3–15 | 静音自动结束 |
| `maxTotalRecordSeconds` | integer | 300–1800 | 总录音强制上限 |
| `cancelWindowSeconds` | integer | 3–10 | 误触取消窗口 |
| `nfcFallbackEnabled` | boolean | — | NFC 失败是否降级 |
| `scheduleLeadHours` | integer | 1–72 | 预约单提前进入抢单池的小时数 |
| `scheduleReminderHoursBefore` | string | `maxLength 32` | 逗号分隔，如 `"24,2"` |
| `scheduleCancelCutoffHours` | integer | 0–24 | 取消计费截止 |
| `maxScheduleDays` | integer | 1–30 | 最远可预约天数 |
| `appointmentFeeMax` | number | `≥ 0` | 预约服务费上限 |

---

## 5. `enums.json`（8 个枚举）

| 枚举键 | 值 | 使用方 |
|---|---|---|
| `orderStatus` | PENDING_PAY, PENDING_ACCEPT, ACCEPTED, DEPARTED, ARRIVED, IN_SERVICE, PENDING_CONFIRM, COMPLETED, CANCELLED, EXCEPTION, DISPUTED | 后端状态机、全部前端 |
| `eventType` | CALL_TRIGGERED, HEARTBEAT, NFC_VERIFIED, LOW_BATTERY, OFFLINE_BACKFILL | 固件事件、MQTT 消费 |
| `nfcState` | NONE, VERIFIED, FAILED | 固件、事件契约 |
| `scheduleStatus` | SCHEDULED, PENDING_ACCEPT, ACCEPTED, CANCELLED, EXPIRED | 预约单 |
| `completionType` | MEDICAL, ERRAND | 履约证据 |
| `paidBy` | ELDER, CHILD, OTHER | 支付方 |
| `orderCategory` | 陪诊, 代取药, 代缴费, 代取送, 上门协助, 陪同办事, 其他 | 下单/派单 |
| `logLevel` | ERROR, WARN, INFO, DEBUG | 设备配置 |

> 说明：`transport` 与 `actorRole` **不在**契约内。角色定义在 `server/src/domain/actor.ts`
> （`CHILD|ELDER|PROVIDER|OPS`），传输枚举在 `firmware/src/comm/net_transport.h`（`WIFI|MODEM_4G`）。

---

## 6. 生成器与校验规则

### 6.1 `generate.mjs`

| 输入 | 输出 |
|---|---|
| `schemas/device-event.schema.json` | `generated/device_event.h`（`renderDeviceEventHeader`）、`generated/device_event.ts`（`renderDeviceEventTs`） |
| `schemas/order.schema.json` | `generated/order.ts`（`renderOrderTs`） |
| `enums.json` | `generated/enums.ts`（`renderEnumsTs`） |
| `schemas/device-config.schema.json` | 仅加载校验，不生成代码 |

导出 `loadContracts()` / `buildOutputs()`（lint 复用）/ `writeOutputs()`；内置 `assertSameEnum` 保证
schema 内枚举与 `enums.json` **逐项同序**一致；硬编码 `DEVICE_EVENT_REQUIRED`（10 项顺序）、
`.h` 结构体字段顺序与 `DEVICE_EVENT_JSON_MAX_BYTES 512`。

### 6.2 `lint.mjs` 六类规则

1. schema 公共约束（C-02）：数字 `schemaVersion`、非空 `title`、`type==='object'`、非空 `required`、`additionalProperties===false`。
2. device-event（C-06/G-07）：required 恰好 10 项且集合精确；`audioManifest` 可选存在；`schemaVersion const 1`；type/nfcState 与 enums 一致；各 `maxLength`；`battery.mv 0–5000`；`errorCode 0–99`。
3. order（C-10/C-11/C-12）：17 字段齐全；status/category/paidBy/completionType/scheduleStatus 与 enums 一致；`scheduleType` 固定两值；`categoryConfidence 0–1`；价格 `≥0`；`appointmentFee 0/20/default 0`。
4. device-config（C-08/E-23）：15 字段 + 数值范围 + `logLevel` 与 enums 一致。
5. enums.json（G-17）：8 键非空、无重复、全字符串数组。
6. 生成物一致性（C-05/G-06）：与 `buildOutputs()` 逐字节相同、含 banner、无 CRLF、以 `\n` 结尾（`--schemas-only` 跳过）。

### 6.3 生成物导出符号

| 文件 | 导出 |
|---|---|
| `generated/device_event.h` | `DEVICE_EVENT_SCHEMA_VERSION`、`DEVICE_EVENT_JSON_MAX_BYTES`、`device_event_type_t`（`DEVICE_EVENT_TYPE_*` 0–4）、`device_nfc_state_t`（`DEVICE_NFC_STATE_*` 0–2）、`device_event_v1_t` |
| `generated/device_event.ts` | `DEVICE_EVENT_SCHEMA_VERSION`、`enum DeviceEventType`、`enum DeviceNfcState`、`interface DeviceEventV1` |
| `generated/order.ts` | `SCHEDULE_TYPE`、`ScheduleType/OrderStatus/OrderCategory/PaidBy/CompletionType/ScheduleStatus/Order`，并 re-export 枚举常量 |
| `generated/enums.ts` | `ORDER_STATUS/EVENT_TYPE/NFC_STATE/SCHEDULE_STATUS/COMPLETION_TYPE/PAID_BY/ORDER_CATEGORY/LOG_LEVEL` 及同名类型 |
