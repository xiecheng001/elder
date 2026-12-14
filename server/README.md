# 后端服务（server）— 开发者详细设计

Node.js + Express + TypeScript API 网关：REST API、PostgreSQL 持久化、Redis（锁/GEO/幂等）、MQTT 设备事件消费、
支付 / OSS / 虚拟号 / ASR 适配，以及定时 Worker。

```text
server/src
├── server.ts                 进程入口：装配依赖、启动 HTTP + MQTT + Workers
├── api/
│   ├── app.ts                Express 应用与路由挂载（/api/v1、/api/mock、/health）
│   ├── middleware/index.ts   鉴权（Bearer JWT）+ 角色守卫 + 错误映射
│   ├── routes/               auth / elders / orders / providers / mockDevice / mockPay / health
│   └── schemas/index.ts      请求体 zod 校验（createOrderSchema、arriveSchema…）
├── domain/                   纯业务：order / pricing / schedule / completion / classification
│   ├── stateMachine.ts       订单状态迁移表 + assertTransition
│   ├── privacy.ts            地址脱敏 / 字段过滤 / 虚拟号披露
│   ├── actor.ts              ACTOR_ROLES = CHILD|ELDER|PROVIDER|OPS
│   └── services/             orderService / bindingService / autoOrderService / notificationService / authService
├── infra/
│   ├── db/                   pg 连接、migrations、repos/、sql/
│   ├── mqtt/                 consumer.ts / deviceEventSchema.ts / transport.ts
│   ├── redis/ payment/ oss/ virtual-number/ wechat/ asr/ classifier/
└── workers/                  预约转单、提醒、自动确认、派单升级、留存清理
```

---

## 1. 运行与校验

```bash
npm --prefix server install
npm --prefix server run migrate      # 执行 src/infra/db/migrations/*.sql
npm --prefix server run seed         # 可选：演示订单
npm --prefix server run dev          # http://localhost:3000
npm --prefix server test             # Vitest
npm --prefix server run typecheck
```

---

## 2. API 访问路径与调用链

鉴权：除 `/health`、`/api/v1/auth/*` 与 Mock 外，均需 `Authorization: Bearer <JWT>`；
`requireRole('OPS'|'PROVIDER'|'CHILD'|'ELDER')` 在路由层拦截（`api/middleware`）。

调用链统一为 **Route(handler) → Domain Service → Repository → SQL → PostgreSQL**，下表给出每一跳的实际符号。

### 2.1 鉴权 / 健康 / 绑定

| 方法与路径 | Handler 所在 | 调用链 |
|---|---|---|
| POST `/api/v1/auth/sms/send` | `routes/auth.ts` | `AuthService.sendSmsCode` → Redis `sms:code/{cooldown}/{daily}`（5 分钟有效，手机号 + IP 双限流）|
| POST `/api/v1/auth/login/phone-otp` | `routes/auth.ts` | `AuthService.loginWithPhoneOtp` → 校验并消费验证码 → `PgUserRepository.findByPhone/insert` → `jwt.sign` |
| POST `/api/v1/auth/login/password` | `routes/auth.ts` | `AuthService.loginWithPassword` → `findByPhone` → `bcrypt.compare` → `jwt.sign` |
| POST `/api/v1/auth/login/wechat` | `routes/auth.ts` | `AuthService.loginWithWechat` → `code2Session` + 手机号（`phoneCode` 或 `phone`+`otp`）→ 有角色发 token，未选身份发 token+`needsRoleSelection`，无手机号发 10 分钟 `bindingToken` |
| POST `/api/v1/auth/bind-phone` | `routes/auth.ts` | `AuthService.bindPhone` → 校验 `bindingToken` + 验证码/微信手机号 code → `users.update/insert` → `jwt.sign` |
| GET `/health` | `routes/health.ts` | 直接返回 `{status,now}` |
| GET `/api/v1/elders` | `routes/elders.ts` | `BindingService.listBindings` → `PgBindingRepository.listByChild/listByElder` → `sql/ops.ts` `SQL_LIST_BINDINGS_*` |
| POST `/api/v1/elders/:elderId/bind` | `routes/elders.ts` | `BindingService.bind` → `bindingStore.upsert`(`SQL_INSERT_BINDING`) + `ops.insertAudit` |
| POST `/api/v1/elders/:elderId/voice-authorization` | `routes/elders.ts` | `BindingService.authorizeVoice` → `SQL_UPDATE_BINDING_VOICE` + `SQL_SET_ELDER_VOICE_AUTHORIZATION` |

### 2.2 订单主流程

| 方法与路径 | 权限 | 领域调用链 |
|---|---|---|
| POST `/api/v1/orders` | CHILD/ELDER/OPS | `OrderService.createOrder` → `pricing.priceOrder` → `orders.insert`(`SQL_INSERT_ORDER`) → 审计/通知 |
| GET `/api/v1/orders` | 登录用户 | `OrderService.list*` → `SQL_LIST_ORDERS_BY_ELDER(_IDS)` / `_BY_PROVIDER(_CITY)` / `SQL_LIST_ALL_ORDERS` / `SQL_LIST_PENDING_ACCEPT_BEFORE` / `SQL_LIST_LOW_CONFIDENCE_ORDERS` |
| GET `/api/v1/orders/abnormal` | OPS | `listAbnormalOrders` → `SQL_ABNORMAL_ACCEPTED_ORDERS`（ACCEPTED 超 30 分钟未出发） |
| GET `/api/v1/orders/:id` | 参与者/OPS | `OrderService.getOrder` → `SQL_FIND_ORDER` → `privacy.filterOrderForActor` |
| POST `/api/v1/orders/:id/assign` | OPS | `assignOrder` → `providers.findById` → `PgOrderRepository.transition` → `SQL_INSERT_ORDER_EVENT` + 审计 |
| PUT `/api/v1/orders/:id/category` | OPS | `updateCategory` → `orders.transition/update` + `SQL_INSERT_DISPATCH_POOL` |
| POST `/api/v1/orders/:id/remind-provider` | OPS | `NotificationService.send` → Redis 去重 + `SQL_INSERT_NOTIFICATION` |
| POST `/api/v1/orders/:id/force-cancel` | OPS | `forceCancelAbnormal` → `transition(CANCELLED)` + `payment.refund` + `SQL_RELEASE_VIRTUAL_NUMBER` |
| POST `/api/v1/orders/:id/cancel` | CHILD/ELDER/OPS | `cancelOrder` → `computeCancelRefund` → `transition(CANCELLED)` → `refund` |
| POST `/api/v1/orders/:id/cancel-by-provider` | PROVIDER | `cancelByProvider` → `transition(PENDING_ACCEPT)` + 释放虚拟号 |
| POST `/api/v1/orders/:id/pay/prepay` | CHILD/ELDER | `MockPaymentAdapter.createPrepay` → `SQL_INSERT_PAYMENT` |
| POST `/api/v1/orders/:id/accept` | PROVIDER | Redis 锁 → `transition(ACCEPTED)` → `virtualNumbers.allocate/bind` → `SQL_UPSERT_VIRTUAL_NUMBER` |
| POST `/api/v1/orders/:id/depart` | PROVIDER | `providerTransition(DEPARTED)` |
| POST `/api/v1/orders/:id/arrive` | PROVIDER | `arriveOrder`：校验 `bleVerified`/坐标 → `transition(ARRIVED)` + 审计；基站城市不符标记 `HIGH_RISK` |
| POST `/api/v1/orders/:id/start` | PROVIDER | `transition(IN_SERVICE)` |
| POST `/api/v1/orders/:id/complete` | PROVIDER | `validateCompletion` → `transition(PENDING_CONFIRM)` |
| POST `/api/v1/orders/:id/confirm` | CHILD/ELDER | `transition(COMPLETED)` + 释放虚拟号 |
| POST `/api/v1/orders/:id/dispute` | CHILD/ELDER | `transition(DISPUTED)` + 冻结结算（48h） |
| POST `/api/v1/orders/:id/resolve` | OPS | `resolveDispute` → `transition(COMPLETED/CANCELLED)` + 退款 + 审计 |
| POST `/api/v1/orders/:id/review` | CHILD | `PgReviewRepository.insert` → `sql/reviews.ts` `SQL_INSERT_REVIEW`（一单一评，409） |
| POST `/api/v1/orders/:id/evidence/presign` | PROVIDER | `oss.presignPost/presignPut` |
| POST `/api/v1/orders/:id/evidence` | PROVIDER | `oss.headObject` 校验 → `SQL_INSERT_EVIDENCE` |
| GET `/api/v1/orders/:id/audio` | 参与者/OPS | `oss.signedGetUrl`（OPS 访问写审计） |
| POST `/api/v1/orders/:id/location` | PROVIDER | Redis `geo:order:<id>`，90s 过期，不留轨迹 |

### 2.3 接单人目录与 Mock

| 方法与路径 | 说明 |
|---|---|
| GET `/api/v1/providers?online=true` | OPS 人工派单选人 → `SQL_ONLINE_PROVIDERS` |
| POST `/api/v1/mock/device-binding` | 设备↔老人绑定 → `SQL_UPSERT_DEVICE_BINDING` |
| POST `/api/mock/device-event` | 模拟设备事件 → `DeviceEventConsumer.handle('v1/devices/<id>/events', …)` |
| POST `/api/mock/pay-callback` | 模拟支付回调 → `MockPaymentAdapter.handleCallback` → `OrderService.onPaymentSuccess` |
| PUT `/api/mock/oss/upload?key=evidence/...` | 证据直传（原始字节） |
| GET `/api/mock/oss/object?key=...` | 证据回读（无二进制时返回占位 SVG） |

---

## 3. 核心数据表字段（Schema）

迁移文件：`001_init` `002_device_bindings` `003_ops_dispatch` `004_completion_note` `005_service_task` `006_reviews` `007_order_risk` `008_order_elder_device`。

### 3.1 `orders`（订单主表）

| 字段 | 类型 / 约束 | 含义 |
|---|---|---|
| `id` | TEXT PK | `ord_<uuid>` |
| `device_event_id` | TEXT NULL，部分唯一索引 | 来源事件幂等键（同一事件只建一单） |
| `elder_id` | TEXT NOT NULL | 受益人 |
| `child_id` | TEXT NULL | 下单子女（自下单时等于受益人） |
| `provider_id` | TEXT NULL | 接单人，未接单为 NULL |
| `status` | TEXT NOT NULL | 状态机当前态（见 §4） |
| `category` | TEXT NOT NULL | 服务类别（陪诊/代取药/…） |
| `category_confidence` | NUMERIC(5,4) DEFAULT 0 | ASR 分类置信度，G-27 分流 |
| `service_task` | VARCHAR(255) NULL | 服务任务描述（各端加粗展示） |
| `price_ref` / `price_final` / `price_reason` | NUMERIC(10,2) / NUMERIC(10,2) / TEXT NULL | 参考价 / 成交价 / 改价理由 |
| `paid_by` | TEXT NOT NULL | `CHILD` / `ELDER` / `OTHER` |
| `elder_authorized_voice` | BOOLEAN DEFAULT FALSE | 语音授权位（G-18） |
| `notified_elder` / `notified_at` / `notified_by` | BOOLEAN / BIGINT / TEXT | 已告知老人（G-22）及时间与操作人 |
| `completion_type` | TEXT NULL | `MEDICAL` / `ERRAND` |
| `completion_evidence` | JSONB NULL | 证据 objectKey 数组（只存 key） |
| `completion_note` | TEXT NULL | 情况说明 |
| `schedule_type` / `schedule_status` | TEXT DEFAULT `IMMEDIATE` / `PENDING_ACCEPT` | 立即/预约；预约子状态 |
| `scheduled_start_time` / `scheduled_end_time` | BIGINT NULL | 预约窗口（UTC ms） |
| `reminder_sent` / `_24h` / `_2h` | BOOLEAN DEFAULT FALSE | 预约提醒去重 |
| `appointment_fee` | NUMERIC(10,2) DEFAULT 0 | 预约服务费 |
| `estimated_minutes` / `actual_minutes` | INTEGER DEFAULT 30 / INTEGER NULL | 预估 / 实际时长 |
| `difficulty` / `distance_km` | NUMERIC(5,2) DEFAULT 1 / NUMERIC(6,2) DEFAULT 0 | 服务难度 / 距离 |
| `address_full` / `address_region` | TEXT NULL | 完整地址 / 区域级地址（脱敏回退） |
| `elder_device_id` | TEXT NULL | 手环 deviceId，仅到达窗口披露 |
| `audio_ref` / `asr_text` | TEXT NULL | 录音对象 key / ASR 文本 |
| `child_note` / `display_name` | TEXT NULL | 子女备注 / 显名 |
| `is_paid` / `version` | BOOLEAN DEFAULT FALSE / INTEGER DEFAULT 1 | 支付标记 / 乐观锁 |
| `created_at` / `updated_at` | BIGINT NOT NULL | UTC 毫秒（G-09） |
| `accepted_at` `departed_at` `arrived_at` `started_at` `finished_at` `completed_at` `cancelled_at` | BIGINT NULL | 各阶段时间戳（脱敏判定依赖 `accepted_at`） |
| `settlement_frozen` / `dispute_deadline_at` | BOOLEAN DEFAULT FALSE / BIGINT NULL | 争议冻结 / 48h 截止 |
| `risk_level` | TEXT DEFAULT `NORMAL` | `NORMAL` / `HIGH_RISK`（基站城市不符） |

### 3.2 `device_event`（设备事件，幂等表）

| 字段 | 类型 / 约束 | 含义 |
|---|---|---|
| `event_id` | TEXT PK + 唯一索引 | 事件 ID，`ON CONFLICT DO NOTHING` 去重 |
| `device_id` | TEXT NOT NULL | 设备 ID |
| `firmware_version` | TEXT NOT NULL | 固件版本 |
| `timestamp_ms` | BIGINT NOT NULL | 设备侧 UTC ms |
| `type` | TEXT NOT NULL | CALL_TRIGGERED / HEARTBEAT / NFC_VERIFIED / LOW_BATTERY / OFFLINE_BACKFILL |
| `audio_ref` | TEXT NULL | OSS object key（禁止 base64） |
| `audio_manifest` | TEXT NULL | 分片 manifest key |
| `nfc_state` | TEXT NOT NULL | NONE / VERIFIED / FAILED |
| `battery_mv` | INTEGER NOT NULL | 电池 mV |
| `error_code` | INTEGER NOT NULL | 0~99 |
| `payload` | JSONB NOT NULL | 整包事件 + 后续回填 `classification` |
| `received_at` | BIGINT NOT NULL | 服务端接收时间 |

索引：`ix_device_event_timestamp`。

### 3.3 其他重要表

| 表 | 关键字段 | 作用 |
|---|---|---|
| `order_events` | `id BIGSERIAL`, `order_id`, `status`, `actor`, `reason`, `created_at` | 每次状态迁移留痕 |
| `device_bindings` | `device_id PK`, `elder_id`, `created_at/updated_at` | 手环与老人绑定 |
| `elder_child_bindings` | `elder_id + child_id` 唯一, 语音授权 | 子女-老人关系 |
| `virtual_numbers` | `order_id UNIQUE`, `virtual_no`, `provider_no`, `status`, `bound_at/released_at` | 虚拟号绑定与释放 |
| `payments` | `out_trade_no UNIQUE`, `order_id`, `amount`, `status`, `result_raw` | 支付单 |
| `reviews` | `order_id UNIQUE`, `rating 1..5`, `tags JSONB`, `content` | 一单一评 |
| `providers` | `id`, `name`, `region`, `skills JSONB`, `status`, `online` | 接单人档案 |
| `audit_logs` / `dispatch_pool` / `completion_evidence` / `notification_logs` / `review_queue` / `asr_callbacks` | — | 审计、人工派单、证据、通知去重、复核队列、ASR 回调 |

关系：

```text
elder_child_bindings.elder_id ─┬─► orders.elder_id
providers.id ──────────────────┘   orders.provider_id
orders.id ──► order_events / completion_evidence / payments / virtual_numbers / reviews
device_bindings.device_id ──► orders.elder_device_id（到达窗口披露）
device_event.event_id ─────► orders.device_event_id（建单幂等）
```

---

## 4. `stateMachine.ts`：状态流转拦截器

导出 `ORDER_TRANSITIONS`、`TERMINAL_STATUSES`、`allowedTransitions`、`canTransition`、`isTerminal`、`assertTransition`。

| 当前状态 | 允许迁移到 |
|---|---|
| `PENDING_PAY` | `PENDING_ACCEPT`, `CANCELLED` |
| `PENDING_ACCEPT` | `ACCEPTED`, `CANCELLED`, `EXCEPTION` |
| `ACCEPTED` | `DEPARTED`, `CANCELLED`, `EXCEPTION`, `PENDING_ACCEPT`（接单人 5 分钟无责拒单回池） |
| `DEPARTED` | `ARRIVED`, `CANCELLED`, `EXCEPTION` |
| `ARRIVED` | `IN_SERVICE`, `CANCELLED`, `EXCEPTION` |
| `IN_SERVICE` | `PENDING_CONFIRM`, `EXCEPTION` |
| `PENDING_CONFIRM` | `COMPLETED`, `DISPUTED`, `EXCEPTION` |
| `EXCEPTION` | `DISPUTED`, `CANCELLED`, `IN_SERVICE` |
| `DISPUTED` | `COMPLETED`, `CANCELLED` |
| `COMPLETED` / `CANCELLED` | 终态（`isTerminal`） |

作用与调用点：

1. **唯一拦截点**：`PgOrderRepository.transition()` 在事务中执行
   `BEGIN` → `SELECT … FOR UPDATE` → `assertTransition(current, next)` → `UPDATE orders` → `SQL_INSERT_ORDER_EVENT` → `COMMIT`；
   非法迁移抛 `StateTransitionError`，API 层映射为 **409**。
2. **前置断言**：`OrderService.acceptOrder` 等入口先 `canTransition` 做快速失败，避免无谓加锁。
3. **定时任务过滤**：`workers/scheduleReminders.ts` 用 `isTerminal` 跳过终态订单。
4. 业务守卫（归属、绑定、证据权限）不在本文件，位于 `OrderService`：
   `assertCanView` / `assertProviderOwner` / `requireChildBinding` / `assertCanUploadEvidence`。

---

## 5. `privacy.ts`：地址脱敏与字段过滤

导出：`maskDoorNumber`、`gradedAddress`、`filterOrderForActor`、`filterForProvider`、`filterForChild`、
`filterOrderForOpsList`、`filterOrderForOpsAsrReview`、`canChildAccessVoice`、`PROVIDER_WHITELIST_FIELDS`。

### 5.1 脱敏算法

```text
DOOR_NUMBER_PATTERN =
  /^(.+?(?:路|街|巷|道|段|村|镇|小区|社区|广场|大厦|公寓|花园|苑))[\s\dA-Za-z\-—号栋幢单元室楼层弄]+.*$/
maskDoorNumber(addr) = addr.replace(PATTERN, '$1**号')
  未匹配（返回值与入参相同）→ 返回 null
gradedAddress(order) = maskDoorNumber(order.addressFull) ?? order.addressRegion
```

示例：`四川省成都市武侯区人民南路四段12号3栋2单元501` → `四川省成都市武侯区人民南路四段**号`。

### 5.2 调用时机

| 时机 | 函数 | 结果 |
|---|---|---|
| 订单所有响应（列表/详情/各流转返回） | `OrderService.present` → `filterOrderForActor` | 按角色裁剪字段 |
| 接单人抢单池 / 我的订单 | `filterForProvider` | `isAccepted(order)` 为 false 时地址走 `gradedAddress`；已接单（`providerId && acceptedAt`）返回 `addressFull`；仅 `DEPARTED/ARRIVED` 时附加 `deviceId` |
| 子女 / 老人 | `filterForChild` | 始终完整地址；未授权语音时过滤 `audioRef`/ASR（`canChildAccessVoice`） |
| 运营列表 / ASR 复核 | `filterOrderForOpsList` / `filterOrderForOpsAsrReview` | 保留运营所需字段，隐藏无关隐私字段 |
| 虚拟号 | `OrderService.present` | 仅当 `actor.role==='PROVIDER' && order.providerId===actor.userId && acceptedAt!==null` 且 `virtual_numbers.status==='BOUND'` 时返回 `virtualNumber`；**老人真实号码从不查询/返回** |

`isAccepted` 以「接单事实」（`providerId` + `acceptedAt`）判断，而不是 `status`，避免状态回滚造成地址泄露。

---

## 6. MQTT 设备事件

| 项 | 实现 |
|---|---|
| Topic | 订阅 `v1/devices/+/events`，QoS1；消费正则 `^v1/devices/([^/]+)/events$` |
| 校验顺序 | `JSON.parse` → `schemaVersion` → `parseDeviceEvent`（zod `.strict()`）→ `deviceId === topicDeviceId` |
| 错误码 | `INVALID_PAYLOAD` / `UNSUPPORTED_VERSION` / `DEVICE_MISMATCH` / `IGNORED_TOPIC` / `DUPLICATE` |
| 落库 | `PgDeviceEventRepository.insertIfAbsent`（`ON CONFLICT (event_id) DO NOTHING`） |
| 分类回填 | `saveClassification` 用 `jsonb_set(payload,'{classification}')` |
| 自动建单 | `CALL_TRIGGERED` 与 `OFFLINE_BACKFILL` 同样处理：`AutoOrderService.handle`（按 `deviceEventId` 幂等 → 绑定校验 → 分类分流 → 建单 → 虚拟号 → 通知/审计） |
| 分类分流 | 置信度 ≥0.75 `AUTO_ORDER`；0.5~0.75 `CHILD_CONFIRM`（仍建单并推子女确认）；<0.5 `MANUAL_REVIEW` |
| 传输层 | `transport.ts` 定义 `MqttTransport`，当前实现为 `MemoryMqttTransport`（真实 mqtt.js 为 TODO） |

---

## 7. 定时 Worker（`workers/index.ts`，默认 60s 一轮，`unref`）

| Worker | 触发 | 作用 |
|---|---|---|
| `scheduleToPendingAccept` | 每分钟 | 预约单提前 `leadHours`(默认 24h) 转 `PENDING_ACCEPT` 并通知（幂等） |
| `scheduleReminders` | 每分钟 | 执行前 24h / 2h 提醒，成功才写 `reminder_sent_24h/2h` |
| `autoConfirmErrand` | 每分钟 | `PENDING_CONFIRM` + `ERRAND` 满 24h 自动 `COMPLETED` 并释放虚拟号 |
| `dispatchEscalation` | 每分钟 | `PENDING_ACCEPT` 3 分钟进人工派单池，30 分钟通知子女（Redis 去重） |
| `retentionCleanup` | 每分钟 | 语音/ASR 90 天清空（`DISPUTED` 除外）、审计 2 年、终态订单 2 年连带清理 |

---

## 8. 环境变量（.env）

参考根目录 `.env.example`。

| 变量 | 必填 | 说明 |
|---|---|---|
| `NODE_ENV` | 是 | `development` / `production`；生产禁用 Mock |
| `PORT` | 是 | 默认 3000 |
| `DATABASE_URL` | 是 | PostgreSQL 连接串 |
| `REDIS_URL` | 是 | 锁、GEO、幂等键 |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | 是 / 否 | 至少 8 位；默认 `7d` |
| `MQTT_URL` / `MQTT_USERNAME` / `MQTT_PASSWORD` | 是 | 设备事件接入 |
| `OSS_ENDPOINT` / `OSS_BUCKET` / `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` | 证据功能必填 | 音频/证据只存 object key |
| `API_PUBLIC_BASE_URL` | 否 | Mock OSS 拼绝对图片 URL 用的对外基址；留空自动取本机局域网 IPv4（真机/开发者工具必须可访问） |
| `ASR_ENDPOINT` / `ASR_API_KEY` | 语音识别必填 | ASR 服务 |
| `WXPAY_*` | 真实支付必填 | 微信支付 v3 |
| `WX_APPID` / `WX_SECRET` | 真实微信登录必填 | code2Session 与手机号解密；留空时非生产环境按 code 派生 Mock 身份，生产启动后调用即失败 |
| `MOCK_PAY_ENABLED` / `MOCK_DEVICE_ENABLED` | 否 | 本地联调开关 |

---

## 9. 安全与业务要点

- **地址脱敏**：统一在 `domain/privacy.ts`，抢单池仅路段级，接单后完整。
- **证据权限**：`presign` / `evidence` / `complete` 仅 `PROVIDER`；其他角色只读签名 URL。
- **虚拟号**：接单后返回，取消/完成释放，绝不返回老人真实号码。
- **状态机**：所有状态写入必须经 `PgOrderRepository.transition`，禁止直接 `UPDATE status`。
- **审计**：派单、争议裁决、GPS 打卡、异常提醒/强制取消均写 `audit_logs`。
- **通知**：`notificationService` 预留微信订阅消息与短信兜底（TODO）。
