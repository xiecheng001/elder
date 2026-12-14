# 接单人端 H5（apps/provider-app）— 开发者详细设计

Vue 3 + Vite + TypeScript + axios + Web Bluetooth，角色 `PROVIDER`。负责抢单、GPS+蓝牙到达打卡、证据上传、完成与无责拒单。

```text
apps/provider-app/src
├── main.ts / App.vue / style.css
├── router.ts            createWebHashHistory + 登录守卫
├── api.ts               axios 实例 + 履约接口
├── ble/bleArrival.ts    Web Bluetooth 在场校验（ElderBand）
└── views/               LoginView / RegisterView / ProfileView / OrderHallView / OrderDetailView
```

## 1. 运行

```bash
cd apps/provider-app
npm install
npm run dev      # http://localhost:5174
npm run build
```

开发态 `vite.config.ts` 将 `/api` 代理到 `http://localhost:3000`；生产用 `VITE_API_BASE_URL`。
请求拦截器注入 `Authorization: Bearer <localStorage.provider_token>`。
微信公众号授权需配置 `VITE_WX_APPID`；未配置时微信内也走模拟 code 联调。

## 2. 路由与页面关系

hash 模式，地址形如 `http://localhost:5174/#/hall`。

| 路径 | name | 页面组件 | 说明 |
|---|---|---|---|
| `/` | — | — | 重定向 `/hall` |
| `/login` | `login` | `views/LoginView.vue` | 密码登录（默认）/ 验证码登录 / 微信登录 + 绑定手机号弹窗，`role=PROVIDER` |
| `/register` | `register` | `views/RegisterView.vue` | 手机号 + 密码 + 验证码注册 |
| `/hall` | `hall` | `views/OrderHallView.vue` | 订单大厅：区域筛选、20s 轮询、新单「叮咚」、抢单，顶部「个人中心」 |
| `/profile` | `profile` | `views/ProfileView.vue` | 个人中心：账号资料、切换身份、退出登录 |
| `/orders/:id` | `order-detail` | `views/OrderDetailView.vue` | 履约详情：接单/出发/到达/开始/证据/完成/无责取消 |

## 3. 页面与 API 的调用关系

| 函数 | 方法 + 路径 | 请求字段 |
|---|---|---|
| `sendSmsCode(phone)` | POST `/api/v1/auth/sms/send` | `{phone}` |
| `loginWithOtp(phone, otp, password?)` | POST `/api/v1/auth/login/phone-otp` | `{phone, otp, role:'PROVIDER', password?}` |
| `loginWithPassword(phone, password)` | POST `/api/v1/auth/login/password` | `{phone, password}` |
| `loginWithWechat(code)` | POST `/api/v1/auth/login/wechat` | `{code, role:'PROVIDER', platform:'H5'}` |
| `bindPhone(bindingToken, phone, otp)` | POST `/api/v1/auth/bind-phone` | `{bindingToken, phone, otp}` |
| `getMe()` | GET `/api/v1/users/me` | —（`{id, phone, role}`） |
| `setRole(role)` | POST `/api/v1/auth/set-role` | `{role}` |
| `listOrders(city?)` | GET `/api/v1/orders` | query `{role:'PROVIDER', city?}` |
| `getOrder(id)` | GET `/api/v1/orders/{id}` | — |
| `accept(id)` | POST `/api/v1/orders/{id}/accept` | — |
| `depart(id)` | POST `/api/v1/orders/{id}/depart` | — |
| `arrive(id, payload)` | POST `/api/v1/orders/{id}/arrive` | `ArrivePayload`（见 3.2） |
| `start(id)` | POST `/api/v1/orders/{id}/start` | — |
| `cancelByProvider(id, reason)` | POST `/api/v1/orders/{id}/cancel-by-provider` | `{reason}` |
| `complete(id, payload)` | POST `/api/v1/orders/{id}/complete` | `CompletePayload`（见 3.3），返回 `data.order ?? data` |
| `presignEvidence(id, payload)` | POST `/api/v1/orders/{id}/evidence/presign` | `{contentType, fileName, uploadType:'PUT'}` |
| `confirmEvidence(id, payload)` | POST `/api/v1/orders/{id}/evidence` | `{objectKey, fileName, size, contentType, uploadType:'PUT', kind:'MEDICAL'\|'ERRAND'}` |

| 页面 | 调用的 api |
|---|---|
| `OrderHallView.vue` | `api.listOrders`、`api.accept` |
| `OrderDetailView.vue` | `api.getOrder`、`api.accept`、`api.depart`、`api.arrive`、`api.start`、`api.cancelByProvider`、`api.presignEvidence`、`api.confirmEvidence`、`api.complete` |

### 3.1 典型交互：抢单

```text
OrderHallView.onAction(order)
 ├─ status !== 'PENDING_ACCEPT' → openDetail(order.id)
 └─ api.accept(order.id) → POST /orders/{id}/accept（无 body）
     └─ 成功 → router.push({name:'order-detail', params:{id}})
```

大厅细节：区域下拉写 `localStorage.provider_region/provider_city`，列表请求带 `city`；
每 20s 轮询，发现新 `PENDING_ACCEPT` 用 Web Audio 合成「叮咚」+ Toast（首次需用户点击解锁音频）。

### 3.2 典型交互：GPS + BLE 到达打卡

仅 `status === 'DEPARTED'` 显示按钮，`arriveWithVerification()` 严格按序执行：

```text
1) 前置校验
   navigator.geolocation 不存在 → alert 中止
   !order.deviceId            → 报错「订单缺少手环设备标识」，不发起请求

2) 定位
   navigator.geolocation.getCurrentPosition({enableHighAccuracy:true, timeout:8000, maximumAge:0})
   → lat / lng

3) 蓝牙在场校验  src/ble/bleArrival.ts  verifyBandPresence(expectedDeviceId)
   navigator.bluetooth.requestDevice({filters:[{namePrefix:'ElderBand'}], optionalServices:[0xFFF0]})
   → watchAdvertisements 取 rssi 与 Manufacturer Data(Company 0xFFFF) 解析 deviceId
       deviceId 不一致 → BLE_DEVICE_MISMATCH
       取不到 rssi    → 回退 FALLBACK_RSSI=-60 且 rssiMeasured=false
   → gatt.connect()
   → getPrimaryService(0xFFF0).getCharacteristic(0xFFF1).readValue()
       期望 32 位十六进制令牌（/^[0-9a-f]{32}$/）
       读取失败 → BLE_READ_FAILED；格式不符 → BLE_TOKEN_INVALID
   ⚠ 令牌仅本地校验，不上报后端

4) 上报
   api.arrive(order.id, {lat, lng, bleVerified:true, bleRssi: ble.rssi})
   → POST /api/v1/orders/{id}/arrive
```

服务端：`bleVerified !== true` 直接 400；RSSI < -80 仅告警；基站城市与订单城市不一致标记 `HIGH_RISK` 入复核池。

环境限制：Web Bluetooth 仅 Android Chrome / 桌面 Chrome；iOS Safari 与微信内置浏览器不支持（需 Capacitor 壳接原生 BLE）。

### 3.3 典型交互：证据上传 + 完成

```text
onFilesPicked()   [仅 IN_SERVICE 显示上传框]
 └─ 逐张：api.presignEvidence(id, {contentType, fileName, uploadType:'PUT'})
     → fetch(presign.url, {method:'PUT', headers: presign.headers ?? {'Content-Type': type}, body:file})
     → api.confirmEvidence(id, {objectKey, fileName, size, contentType, uploadType:'PUT', kind: completionType})

complete()  canComplete = IN_SERVICE + 至少 1 张证据 + actualMinutes>0 + conditionNote 非空
 └─ api.complete(id, {
      completionType,                 // MEDICAL | ERRAND
      actualMinutes: Number(...),
      conditionNote,
      completionEvidence: keys,
      MEDICAL ? {reportPhotos:keys, medicalSummary:note}
              : {itemPhoto:keys[0], completionPhoto:keys[1] ?? keys[0]}
    })
    → POST /api/v1/orders/{id}/complete → 订单进入 PENDING_CONFIRM
```

### 3.4 无责拒单

仅 `ACCEPTED` 且接单 ≤5 分钟显示按钮；必填原因 → `cancelByProvider(id, reason)` → 订单回滚 `PENDING_ACCEPT` 并释放虚拟号。

## 4. 字段与状态映射

`STATUS_TEXT`（`OrderHallView.vue`、`OrderDetailView.vue` 各一份，共 10 项，**无 `PENDING_PAY`**——接单人看不到待支付订单）：

| 枚举 | UI 文案 |
|---|---|
| `PENDING_ACCEPT` | 待接单 |
| `ACCEPTED` | 已接单 |
| `DEPARTED` | 已出发 |
| `ARRIVED` | 已到达 |
| `IN_SERVICE` | 服务中 |
| `PENDING_CONFIRM` | 待确认 |
| `COMPLETED` | 已完成 |
| `CANCELLED` | 已取消 |
| `EXCEPTION` | 异常 |
| `DISPUTED` | 异议中 |

白名单字段（抢单池渲染）：类别、`serviceTask`（加粗）、脱敏地址、赏金 `priceFinal`、`estimatedMinutes`、状态；
接单后才出现 `addressFull`、`virtualNumber`，`DEPARTED/ARRIVED` 才出现 `deviceId`。

### 状态流转（前端可见）

```text
PENDING_ACCEPT ──accept──► ACCEPTED ──depart──► DEPARTED ──arrive(BLE+GPS)──► ARRIVED
      ▲                        │                                              │
      └──cancel-by-provider────┘                                    start ────┘
                                                                       ▼
                                                    IN_SERVICE ──complete──► PENDING_CONFIRM
```
