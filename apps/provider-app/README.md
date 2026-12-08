# 接单人端 App

老年人一键呼叫平台的**接单人端**，独立可用的前端工程（Vue3 + Vite）。

- H5 直接在浏览器运行，可用 Capacitor/Cordova 套壳为 Android/iOS。
- 通过 HTTP 与后端 `server/` 互通，鉴权角色 `PROVIDER`。
- 提供：登录、订单大厅、履约动作（接单 → 出发 → 到达 → 开始 → 完成）。

## 运行

```bash
cd apps/provider-app
npm install
npm run dev        # http://localhost:5174
```

独立部署时：

```bash
VITE_API_BASE_URL=https://api.example.com npm run build
```

## 与后端互通

| 功能 | 接口 |
|---|---|
| 登录 | `POST /api/v1/auth/wx-login {code, role:'PROVIDER'}` |
| 订单大厅 | `GET /api/v1/orders?role=PROVIDER` |
| 订单详情 | `GET /api/v1/orders/:id` |
| 接单 | `POST /api/v1/orders/:id/accept` |
| 出发 | `POST /api/v1/orders/:id/depart` |
| 到达 | `POST /api/v1/orders/:id/arrive` |
| 开始服务 | `POST /api/v1/orders/:id/start` |
| 完成 | `POST /api/v1/orders/:id/complete` |

鉴权：`Authorization: Bearer <token>`（PROVIDER 角色由 token 载荷决定）。接单人可见字段由后端白名单裁剪，不含语音/完整地址。
