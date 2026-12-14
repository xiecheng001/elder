# 子女端 H5（apps/child-app）— 开发者详细设计

Vue 3 + Vite + TypeScript + axios，角色 `CHILD`。负责代下单、支付、证据查看、确认完成、异议与评价。

```text
apps/child-app/src
├── main.ts        挂载 App + router
├── App.vue        布局 / 退出登录
├── router.ts      createWebHashHistory + 登录守卫
├── api.ts         axios 实例 + 全部后端调用
├── style.css
└── views/         LoginView / RegisterView / ProfileView / OrderListView / OrderCreateView / OrderDetailView
```

## 1. 运行

```bash
cd apps/child-app
npm install
npm run dev      # http://localhost:5173
npm run build
```

`baseURL = import.meta.env.VITE_API_BASE_URL || ''`；开发态由 `vite.config.ts` 把 `/api` 代理到 `http://localhost:3000`。
请求拦截器注入 `Authorization: Bearer <localStorage.child_token>`；401 清理 token 并跳 `#/login`。
微信公众号授权需配置 `VITE_WX_APPID`；未配置时微信内也走模拟 code 联调。

## 2. 路由与页面关系

路由为 **hash 模式**，地址形如 `http://localhost:5173/#/orders/create`。

| 路径 | name | 页面组件 | 说明 |
|---|---|---|---|
| `/` | — | — | 重定向 `/orders` |
| `/login` | `login` | `views/LoginView.vue` | 密码登录（默认）/ 验证码登录 / 微信登录 + 绑定手机号弹窗，`meta.public` |
| `/register` | `register` | `views/RegisterView.vue` | 手机号 + 密码 + 验证码注册，成功后回登录页，`meta.public` |
| `/orders` | `orders` | `views/OrderListView.vue` | 我的订单列表 + 新建入口（`?mode=self` 为自己下单），右上角「个人中心」 |
| `/profile` | `profile` | `views/ProfileView.vue` | 个人中心：账号资料、切换身份、我的长辈（列表/解绑/添加）、设备配网指引、退出登录 |
| `/orders/create` | `order-create` | `views/OrderCreateView.vue` | 代下单表单 |
| `/orders/:id` | `order-detail` | `views/OrderDetailView.vue` | 详情、支付、证据、确认/异议、评价（`props: true`） |

`router.beforeEach`：非 `meta.public` 路由校验 `api.isLoggedIn()`，未登录跳 `login`。

## 3. 页面与 API 的调用关系

`api.ts` 导出对象 `api`（全部方法）：

| 函数 | 方法 + 路径 | 请求字段 | 返回 |
|---|---|---|---|
| `sendSmsCode(phone)` | POST `/api/v1/auth/sms/send` | `{phone}` | `{expiresIn}` |
| `loginWithOtp(phone, otp, password?)` | POST `/api/v1/auth/login/phone-otp` | `{phone, otp, role:'CHILD', password?}` | `{token, user}` → 写 `localStorage.child_token/child_user_id` |
| `loginWithPassword(phone, password)` | POST `/api/v1/auth/login/password` | `{phone, password}` | `{token, user}` |
| `loginWithWechat(code)` | POST `/api/v1/auth/login/wechat` | `{code, role:'CHILD', platform:'H5'}` | `{token, user}` 或 `{needsBinding, bindingToken}` |
| `bindPhone(bindingToken, phone, otp)` | POST `/api/v1/auth/bind-phone` | `{bindingToken, phone, otp}` | `{token, user}` |
| `getMe()` | GET `/api/v1/users/me` | — | `{id, phone, role}`（role 为空表示未选身份） |
| `setRole(role)` | POST `/api/v1/auth/set-role` | `{role}` | `{token, user, role}` |
| `listElders()` | GET `/api/v1/elders` | — | `data.items`（`elderId/elderName/voiceAuthorized`） |
| `bindElder(elderId, elderName)` | POST `/api/v1/elders/{elderId}/bind` | `{elderName, voiceAuthorized:true}` | 绑定记录 |
| `unbindElder(elderId)` | DELETE `/api/v1/elders/{elderId}/unbind` | — | `{elderId, removed}` |
| `listOrders()` | GET `/api/v1/orders` | query `{role:'CHILD'}` | `data.items` |
| `getOrder(id)` | GET `/api/v1/orders/{id}` | — | `Order` |
| `createOrder(payload)` | POST `/api/v1/orders` | `CreateOrderPayload`（见 3.1） | 新订单 |
| `cancelOrder(id, reason?)` | POST `/api/v1/orders/{id}/cancel` | `{reason}` | 订单 |
| `confirmOrder(id)` | POST `/api/v1/orders/{id}/confirm` | — | 订单 |
| `disputeOrder(id, reason)` | POST `/api/v1/orders/{id}/dispute` | `{reason}` | 订单 |
| `reviewOrder(id, payload)` | POST `/api/v1/orders/{id}/review` | `{rating, tags?, content?}` | 评价 |
| `prepay(id)` | POST `/api/v1/orders/{id}/pay/prepay` | `{platform:'H5'}` | `{mweb_url?}` |
| `pay(id)` | 组合：`prepay` → 跳收银台 | — | 前端不改状态，回跳后 `getOrder` 刷新 |

### 3.1 典型交互：子女下单

```text
OrderCreateView「提交」(@click="submit")
 └─ 校验：非自单需 elderId + notifiedElder；预约单 end > start
     └─ api.createOrder(payload)                    src/api.ts
         POST /api/v1/orders
         {
           elderId?: string,            // 自下单不传
           category,                    // 陪诊/代取药/…
           categoryConfidence: 1,
           serviceTask,                 // 服务任务（卡片加粗展示）
           estimatedMinutes,
           paidBy,                      // 自单固定 CHILD
           notifiedElder,               // 自单不传
           scheduleType,                // IMMEDIATE | SCHEDULED
           scheduledStartTime?,         // Date.getTime()
           scheduledEndTime?,
           appointmentFee,              // SCHEDULED ? 10 : 0
           addressFull, childNote, displayName
         }
     └─ 成功后 router.replace({name:'order-detail', params:{id}})
```

### 3.2 典型交互：支付

`OrderDetailView` 仅当 `order.status === 'PENDING_PAY'` 显示支付按钮：

```text
@click="act(() => api.pay(order.id).then(() => api.getOrder(order.id)))"
 └─ api.prepay(id) → POST /orders/{id}/pay/prepay {platform:'H5'}
     └─ 返回 mweb_url → window.location.href 跳微信 H5 收银台（M-06：前端不改订单状态）
         └─ 回跳后 api.getOrder(id) 以服务端 status 为准（PENDING_PAY 可重试）
```

### 3.3 页面 → API 一览

| 页面 | 调用的 api |
|---|---|
| `LoginView.vue` | `api.login` |
| `OrderListView.vue` | `api.listOrders`、`api.getUserId` |
| `OrderCreateView.vue` | `api.createOrder` |
| `OrderDetailView.vue` | `api.getOrder`、`api.pay`、`api.confirmOrder`、`api.disputeOrder`、`api.cancelOrder`、`api.reviewOrder`、`api.getUserId` |

### 3.4 其他页面行为

- **订单列表**：状态 pill（`statusClass()` 着色）+ 自单来源标签；「为长辈下单」跳 `/orders/create`，「为自己下单」跳 `/orders/create?mode=self`。
- **详情页**：证据照片墙 + lightbox 放大；地址点击唤起高德 URI
  `https://uri.amap.com/search?keyword=<encodeURIComponent(address)>&city=<城市>`（无需 Key）。
- **取消/异议**：`PENDING_PAY`、`PENDING_ACCEPT` 可取消（`cancelOrder(id,'子女取消')`）；`PENDING_CONFIRM` 可确认或异议。
- **评价**：`COMPLETED` 后弹窗，1-5 星 + 标签 + 文字；重复提交返回 409。

## 4. 字段与状态映射

`STATUS_TEXT`（`OrderListView.vue`、`OrderDetailView.vue` 各一份，覆盖全部 11 个状态）：

| 枚举 | UI 文案 | 列表 pill 颜色（`statusClass`） |
|---|---|---|
| `PENDING_PAY` | 待支付 | orange |
| `PENDING_ACCEPT` | 待接单 | blue |
| `ACCEPTED` | 已接单 | 默认 |
| `DEPARTED` | 已出发 | 默认 |
| `ARRIVED` | 已到达 | 默认 |
| `IN_SERVICE` | 服务中 | green |
| `PENDING_CONFIRM` | 待确认 | 默认 |
| `COMPLETED` | 已完成 | gray |
| `CANCELLED` | 已取消 | red |
| `EXCEPTION` | 异常 | red |
| `DISPUTED` | 异议中 | red |

其他字段：`completionEvidenceUrls`（证据签名 URL 数组）、`virtualNumber`（接单后可见）、
`isSelfOrder`（服务端回填，前端据此隐藏「已告知老人」）、`scheduleStatus` 仅透传原值（无中文映射）。
