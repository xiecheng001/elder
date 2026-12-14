# 运营后台（admin-web）— 开发者详细设计

Vue 3 + Element Plus + TypeScript，角色 `OPS`。提供全局订单视图、异常预警、人工派单、争议仲裁与 ASR 复核。

```text
admin-web/src
├── router.ts      hash 路由 + 登录守卫
├── api.ts         axios 实例 + OPS 接口
├── utils/format.ts  orderStatusText / 金额 / 时间格式化
└── views/         Login / Dashboard / Orders / AbnormalOrders / Dispatch / AsrReview
```

## 1. 运行

```bash
cd admin-web
npm install
npm run dev      # http://localhost:5175
npm run build
```

`BASE_URL = import.meta.env.VITE_API_BASE_URL || ''`；开发态代理 `/api → http://localhost:3000`。
请求拦截器注入 `Authorization: Bearer <localStorage.ops_token>`；401 清 token 并跳 `#/login`。

## 2. 路由与页面关系

hash 模式，地址形如 `http://localhost:5175/#/orders`。

| 路径 | 页面组件 | 说明 |
|---|---|---|
| `/` | — | 重定向 `/dashboard` |
| `/login` | `views/LoginView.vue` | OPS 登录，存 `ops_token/ops_user_id` |
| `/dashboard` | `views/DashboardView.vue` | 数据总览（订单量、状态分布、类别分布、已完成金额） |
| `/orders` | `views/OrdersView.vue` | 全量订单 + 详情抽屉 + 证据预览 + 争议裁决 |
| `/abnormal` | `views/AbnormalOrdersView.vue` | 异常预警：`ACCEPTED` 超 30 分钟未出发 |
| `/dispatch` | `views/DispatchView.vue` | 超时待接单人工派单 |
| `/asr-review` | `views/AsrReviewView.vue` | ASR 低置信度人工复核 |

## 3. 页面与 API 的调用关系

`api.ts` 导出：

| 函数 | 方法 + 路径 | 字段 |
|---|---|---|
| `loginWithPassword(phone, password)` | POST `/api/v1/auth/login/password` | `{phone, password}`（OPS 账号不支持自助注册） |
| `listAllOrders(params)` | GET `/api/v1/orders` | `{role:'OPS', status?, keyword?, page?, pageSize?}` |
| `listTimeoutOrders(params)` | GET `/api/v1/orders` | `{status:'PENDING_ACCEPT', timeout:'true', page, pageSize}` |
| `listLowConfidenceOrders(params)` | GET `/api/v1/orders` | `{asrConfidence:'lt:0.5', page, pageSize}` |
| `listAbnormalOrders()` | GET `/api/v1/orders/abnormal` | — |
| `getOrder(id)` | GET `/api/v1/orders/{id}` | —（详情抽屉） |
| `resolve(id, payload)` | POST `/api/v1/orders/{id}/resolve` | `{decision:'COMPLETE'\|'REFUND'\|'CANCEL', note?}` |
| `remindProvider(id)` | POST `/api/v1/orders/{id}/remind-provider` | — |
| `forceCancelAbnormal(id, payload)` | POST `/api/v1/orders/{id}/force-cancel` | `{reason}` |
| `listProviders(params)` | GET `/api/v1/providers` | `{online:'true'}` |
| `assignOrder(id, payload)` | POST `/api/v1/orders/{id}/assign` | `{providerId}` |
| `updateCategory(id, payload)` | PUT `/api/v1/orders/{id}/category` | `{category, operatorId}` |
| `getOrderAudio(id)` | GET `/api/v1/orders/{id}/audio` | —（短期签名 URL） |
| `isLoggedIn()` / `logout()` | 本地 | token 判断与清理 |

页面映射：

| 页面 | 调用的 api |
|---|---|
| `DashboardView.vue` | `listAllOrders`（前端聚合统计） |
| `OrdersView.vue` | `listAllOrders`、`resolve` |
| `AbnormalOrdersView.vue` | `listAbnormalOrders`、`remindProvider`、`forceCancelAbnormal` |
| `DispatchView.vue` | `listTimeoutOrders`、`listProviders`、`assignOrder` |
| `AsrReviewView.vue` | `listLowConfidenceOrders`、`getOrderAudio`、`updateCategory` |

### 3.1 典型交互：争议裁决

```text
OrdersView 订单抽屉（DISPUTED 状态）
 ├─ 展示：异议原因、金额、支付/退款状态、completionEvidenceUrls 照片墙（点击放大）
 └─ 点击「裁定」→ resolve(id, {decision, note})
      decision: COMPLETE（判定完成、释放款项） / REFUND（退款） / CANCEL（取消并退款）
      → POST /api/v1/orders/{id}/resolve
      → 服务端 transition(COMPLETED|CANCELLED) + refund + 审计 + 通知双方
```

### 3.2 典型交互：异常催单 / 强制取消

```text
AbnormalOrdersView
 ├─ 数据源 GET /api/v1/orders/abnormal（ACCEPTED 且 >30min 未 DEPARTED）
 ├─ 提醒接单人 → remindProvider(id) → 通知 + 审计
 └─ 强制取消   → forceCancelAbnormal(id, {reason}) → 退款 + 释放虚拟号 + 通知双方
```

### 3.3 典型交互：人工派单

```text
DispatchView
 ├─ listTimeoutOrders({status:'PENDING_ACCEPT', timeout:'true'})
 ├─ listProviders({online:'true'}) 选择接单人
 └─ assignOrder(id, {providerId}) → 订单直接归属该接单人并写审计
```

### 3.4 典型交互：ASR 复核

```text
AsrReviewView
 ├─ listLowConfidenceOrders({asrConfidence:'lt:0.5'})
 ├─ getOrderAudio(id) 播放录音（签名 URL）
 └─ updateCategory(id, {category, operatorId}) → 置信度置 1，移出复核队列
```

## 4. 状态与格式化

`utils/format.ts` 的 `ORDER_STATUS_TEXT`：

| 枚举 | 文案 |
|---|---|
| `PENDING_PAY` | 待支付 |
| `PENDING_ACCEPT` | 待接单 |
| `ACCEPTED` | 已接单 |
| `DEPARTED` | 已出发 |
| `ARRIVED` | 已到达 |
| `IN_SERVICE` | 服务中 |
| `PENDING_CONFIRM` | 待确认 |
| `COMPLETED` | 已完成 |
| `CANCELLED` | 已取消 |
| `DISPUTED` | 争议中 |
| `EXCEPTION` | 异常 |

> 文案差异提示：小程序对 `DISPUTED/EXCEPTION` 使用「有争议 / 异常处理中」，运营台使用「争议中 / 异常」。
> 如需统一，改各端常量即可，不影响后端枚举。

金额、时间、地址统一格式化；自下单订单「已告知老人」显示 `—`。
