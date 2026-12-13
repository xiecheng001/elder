# 微信小程序（miniprogram）— 开发者详细设计

微信原生小程序（WXML/WXSS/JS），单包承载 **子女 / 老人 / 接单人** 三种角色。

```text
miniprogram/
├── app.js / app.json / app.wxss        全局入口与样式（无 tabBar，全部 navigateTo/reLaunch）
├── pages/                              12 个页面，见 §2
├── services/                           order.js / elder.js / pay.js —— 后端调用
├── utils/                              request.js / auth.js / format.js / location.js / …
├── components/                         status-timeline / evidence-uploader / price-stepper
└── docs/ble-provisioning-mock.md       固件 BLE 配网与离线中继 Mock 联调说明
```

## 1. 运行

1. 微信开发者工具导入本目录（AppID 可用测试号）。
2. 启动后端（`http://localhost:3000`）。
3. 真机调试把请求地址改为电脑局域网 IP：`utils/request.js` 的 `DEFAULT_BASE_URL`，或运行期 `setBaseUrl('http://192.168.x.x:3000')`。
4. 编译预览。

`utils/request.js` 约定：`content-type: application/json`；有 token 时注入 `Authorization: Bearer <token>`；
`TIMEOUT_MS=10000`；响应含 `code` 时 `0|200` 视为成功并返回 `body.data`；401 触发 `relogin()` 并自动重试一次；
`uploadFile` 同样注入 Bearer。

## 2. 页面与路由（app.json）

`app.json` **没有 tabBar**；角色首页由 `utils/auth.js` 的 `ROLE_HOME` 决定：
`CHILD → /pages/order-list/index`、`ELDER → /pages/elder-home/index`、`PROVIDER → /pages/provider-orders/index`。

| 页面路径 | 角色 | 页面职责 |
|---|---|---|
| `/pages/role/index` | 公共 | 冷启动首屏：三张角色卡片；选择后 `login(role)` → `wx.reLaunch(ROLE_HOME)` |
| `/pages/profile/index` | 公共 | 个人信息：头像/昵称/当前身份；「切换身份」ActionSheet 仅列出其他角色；绑定管理/设备配网入口（子女） |
| `/pages/ble-provisioning/index` | 子女 | 设备配网：AP 热点配网（默认，POST `192.168.4.1/configure`）+ BLE 配网（备用，0xFF01 分包写入） |
| `/pages/bind/index` | 子女 | 绑定老人（姓名/手机号/区域/地址/关系）→ `bindElder` → 跳语音授权；入口在下单页「去绑定」与个人信息页 |
| `/pages/voice-auth/index` | 子女/老人 | 语音授权开关（默认 false）→ `updateVoiceAuthorization` |
| `/pages/order-create/index` | 子女/老人 | 三种模式：为长辈下单（默认）/ 为自己下单 / `?mode=elder` 老人自助（隐藏 Tab 与出价等复杂参数） |
| `/pages/order-list/index` | 子女 | 左上角个人信息入口；全部/进行中/已完成三 tab，下拉刷新 |
| `/pages/order-detail/index` | 子女/老人 | 状态时间线、预约倒计时、语音回放、证据墙、取消/确认/异议 |
| `/pages/pay/index` | 子女 | `prepay → wx.requestPayment`，结果以服务端订单状态为准 |
| `/pages/provider-orders/index` | 接单人 | 左上角个人信息入口；订单大厅：区域下拉 + 定位提示 + 直接接单 |
| `/pages/provider-order-detail/index` | 接单人 | 履约详情（白名单字段）+ 接单 + 证据上传 |
| `/pages/elder-home/index` | 老人 | 大字订单状态列表 + 顶部「我要找人帮忙」大按钮（跳 `order-create?mode=elder`） |

组件：

| 组件 | 作用 |
|---|---|
| `components/status-timeline` | 消费 `status` + `events`，用 `buildTimeline` 渲染 `done/current/todo` 节点 |
| `components/evidence-uploader` | 按 `completionType` 生成槽位（MEDICAL：医嘱摘要/报告照片/身体状况；ERRAND：物品照片/完成照片），`chooseMedia → uploadEvidence` |
| `components/price-stepper` | 参考价 ±5% 步进（每次 1%），超范围只标红不拦截 |

## 3. 页面与 API 的调用关系

### 3.1 services 一览

| 文件 · 函数 | 方法 + 路径 | 主要字段 |
|---|---|---|
| `services/order.js` `createOrder` | POST `/api/v1/orders` | 见 3.2 |
| `listOrders` | GET `/api/v1/orders` | query `params`（页面传 `{role:'CHILD'}`）→ `items` |
| `getOrder` | GET `/api/v1/orders/{id}` | — |
| `cancelOrder` | POST `/api/v1/orders/{id}/cancel` | `{reason}` |
| `confirmOrder` | POST `/api/v1/orders/{id}/confirm` | — |
| `disputeOrder` | POST `/api/v1/orders/{id}/dispute` | `{reason}` |
| `acceptOrder` | POST `/api/v1/orders/{id}/accept` | — |
| `listProviderOrders` | GET `/api/v1/orders` | `{role:'PROVIDER', city}` → `toProviderViews` 裁剪 |
| `getProviderOrder` | GET `/api/v1/orders/{id}` | → `toProviderView` 裁剪 |
| `presignEvidence` | POST `/api/v1/orders/{id}/evidence/presign` | `{fileName, contentType}` |
| `confirmEvidence` | POST `/api/v1/orders/{id}/evidence` | `{objectKey, uploadType, contentType, kind}` |
| `getEvidenceUrls` | GET `/api/v1/orders/{id}/evidence/urls` | 后端未实现，页面已兜底（见 §6） |
| `getVoice` | GET `/api/v1/orders/{id}/audio` | 归一为 `{audioUrl, asrText, expiresAt}` |
| `services/elder.js` `listBindings` | GET `/api/v1/elders` | — |
| `bindElder` | POST `/api/v1/elders/{elderId}/bind` | `{voiceAuthorized, childId?}` |
| `updateVoiceAuthorization` | POST `/api/v1/elders/{elderId}/voice-authorization` | `{authorized}` |
| `listElderOrders` | GET `/api/v1/orders` | `{role:'ELDER'}` |
| `services/pay.js` `createPrepay` | POST `/api/v1/orders/{id}/pay/prepay` | `{platform:'MINIPROGRAM'}` |
| `requestPayment` | 本地 `wx.requestPayment` | prepay 参数 |
| `triggerMockPayment` | POST `/api/mock/pay-callback` | `{outTradeNo, result}` |
| `uploadEvidence` | presign → OSS `action` → 确认 | presign `{fileName, contentType:'image/jpeg', uploadType:'FORM'}`；确认 `{objectKey, uploadType, contentType, kind}` |
| `saveTextEvidence` | POST `/api/v1/orders/{id}/evidence` | `{evidenceType, text, contentType:'text/plain'}` |
| `utils/location.js` `reportCurrentLocation` | POST `/api/v1/providers/location`（后端未实现，见 §6） | `{latitude, longitude}` |
| `utils/auth.js` `login` | POST `/api/v1/auth/wx-login` | `{code, role}` |

证据 `kind` 映射（`evidenceKind()`）：`MEDICAL_ORDER/REPORT_PHOTO/BODY_CONDITION → MEDICAL`，
`ITEM_PHOTO/FINISH_PHOTO → ERRAND`，其余 `OTHER`。

### 3.2 典型交互：子女下单 → 支付

```text
pages/order-create/index  onSubmit()
 └─ services/order.js createOrder({
      elderId, category, categoryConfidence:1, serviceTask?,
      estimatedMinutes, difficulty:1, distanceKm:0,
      paidBy:'CHILD', notifiedElder:true, scheduleType,
      priceFinal, childNote,
      scheduledStartTime?, scheduledEndTime?, appointmentFee?,   // 预约单
      priceReason?                                               // 超 ±5% 时
    })
     → POST /api/v1/orders
     → wx.redirectTo('/pages/pay/index?orderId=..&autoPay=1')

pages/pay/index  onPay()
 ├─ services/pay.js createPrepay(orderId) → POST /pay/prepay {platform:'MINIPROGRAM'}
 ├─ wx.requestPayment(prepay 参数)
 └─ afterPayment(result) → 一律 refreshOrder()，以服务端 status 判定成功/失败
```

### 3.3 典型交互：订单详情时间线

```text
pages/order-detail  applyOrder(order)
 ├─ timelineEvents = order.events || order.statusHistory
 ├─ <status-timeline status="{{order.status}}" events="{{timelineEvents}}">
 │     └─ buildTimeline() → [{key,label,done|current|todo}]
 ├─ statusTone(order.status) → tag--danger/ok/warn
 └─ 预约单 1s 定时器 → formatCountdown(cancelDeadline)
```

### 3.4 接单人流程（当前仅接单 + 上传证据）

```text
provider-orders / provider-order-detail
 └─ services/order.js acceptOrder(id) → POST /api/v1/orders/{id}/accept
     └─ canUpload = status ∈ [IN_SERVICE, PENDING_CONFIRM] 时展示 <evidence-uploader>
```

> ⚠ 已知差异：小程序**尚未实现** `depart / arrive / start / complete` 调用，也没有 BLE 到达打卡按钮；
> 状态推进依赖服务端或运营端。BLE 相关代码仅存在于固件与 `docs/ble-provisioning-mock.md`（配网/中继 Mock）。

## 4. 字段与状态映射

`utils/format.js`：

```text
STATUS_LABEL  → statusLabel(status)    订单状态中文
STATUS_TONE   → statusTone(status)     标签颜色
FULFILLMENT_FLOW                       正常履约链路
ABNORMAL_STATUS                        异常态集合
```

| 枚举 | 文案 | tone |
|---|---|---|
| `PENDING_PAY` | 待支付 | warn |
| `PENDING_ACCEPT` | 待接单 | info |
| `ACCEPTED` | 已接单 | info |
| `DEPARTED` | 已出发 | info |
| `ARRIVED` | 已到达 | info |
| `IN_SERVICE` | 服务中 | info |
| `PENDING_CONFIRM` | 待确认 | warn |
| `COMPLETED` | 已完成 | ok |
| `CANCELLED` | 已取消 | muted |
| `EXCEPTION` | 异常处理中 | danger |
| `DISPUTED` | 有争议 | danger |

- `FULFILLMENT_FLOW`：`PENDING_ACCEPT → ACCEPTED → DEPARTED → ARRIVED → IN_SERVICE → PENDING_CONFIRM → COMPLETED`
- `ABNORMAL_STATUS`：`CANCELLED / EXCEPTION / DISPUTED`
- 其他标签：`COMPLETION_LABEL`（MEDICAL 陪诊类 / ERRAND 跑腿类）、`PAID_BY_LABEL`（ELDER 老人自付 / CHILD 子女支付 / OTHER 其他支付）
- `pages/pay/index.js` 内另有一份局部 `statusLabel()`（仅 3 个状态），与 `format.js` 重复。

## 5. 角色与守卫

```text
pages/role → wx.login(code) → services/auth.login(code, role)
  → POST /api/v1/auth/wx-login {code, role}
  → applySession(): globalData + 缓存 token（不缓存身份与敏感信息）
  → wx.reLaunch(ROLE_HOME[role])
```

所有页面入口 `ensureRole(ROLE.X)`，不匹配直接 `reLaunch` 回角色选择页；401 由 `request.js` 统一重登录。

## 6. 已知差异

| 项 | 现状 |
|---|---|
| `GET /orders/:id/evidence/urls` | 小程序保留调用，后端未实现；页面已捕获异常并回退为按 `completionEvidence` key 顺序展示标签 |
| 位置上报 | 小程序调 `POST /api/v1/providers/location`，后端仅有 `POST /api/v1/orders/:id/location`；上报失败被 `silent` 忽略，不影响大厅浏览 |
| 子女评价 | 小程序无入口，仅 H5 子女端实现 |
| 接单人履约动作 | 仅接单；出发/到达/开始/完成未接入 |
| BLE 配网 | 固件已实现，小程序侧仅有 Mock 说明文档，无实际 BLE 代码 |

## 7. 适老化与隐私

- 老人端字号 ≥32rpx、按钮高度 ≥96rpx、高对比配色，减少装饰性图标。
- 位置仅前台获取，权限申请前说明用途；不申请后台定位、不记录轨迹。
- 本地只缓存 token；地址、健康信息不落本地缓存。
