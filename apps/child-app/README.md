# 子女端 App

老年人一键呼叫平台的**子女端**，独立可用的前端工程（Vue3 + Vite）。

- H5 直接在浏览器运行，可用 Capacitor/Cordova 套壳为 Android/iOS。
- 通过 HTTP 与后端 `server/` 互通（REST API），鉴权角色 `CHILD`。
- 提供：登录、订单列表、代父母下单、订单详情（确认完成 / 发起异议 / 取消 / 支付）。

## 运行

```bash
cd apps/child-app
npm install
npm run dev        # http://localhost:5173
```

开发时 `vite.config.ts` 把 `/api` 代理到 `http://localhost:3000`（后端 server）。
独立部署时设置环境变量指向网关：

```bash
VITE_API_BASE_URL=https://api.example.com npm run build
```

## 与后端互通

| 功能 | 接口 |
|---|---|
| 登录 | `POST /api/v1/auth/wx-login {code, role:'CHILD'}` |
| 订单列表 | `GET /api/v1/orders?role=CHILD` |
| 创建订单 | `POST /api/v1/orders` |
| 订单详情 | `GET /api/v1/orders/:id` |
| 支付预下单 | `POST /api/v1/orders/:id/pay/prepay` |
| 确认完成 | `POST /api/v1/orders/:id/confirm` |
| 发起异议 | `POST /api/v1/orders/:id/dispute` |
| 取消 | `POST /api/v1/orders/:id/cancel` |

鉴权：登录后携带 `Authorization: Bearer <token>`，角色由 token 载荷决定（不再发送 `x-role` / `x-user-id`）。
