# 老年人一键呼叫与本地履约平台

多端协作平台，各端均为**独立可用的工程**，通过后端 `server/` 的 HTTP API（及固件的 MQTT）互联互通。

## 目录结构（根目录下 5 个端 + 后端 + 共享契约）

```
.
├─ firmware/            # ① 固件端：ESP32-S3 一键呼叫设备（ESP-IDF / C）
├─ apps/
│  ├─ child-app/         # ② App 子女端（Vue3 + Vite，H5 / 可套壳 App）
│  └─ provider-app/      # ③ App 接单人端（Vue3 + Vite，H5 / 可套壳 App）
├─ miniprogram/         # ④ 微信小程序端（原生 WXML/WXSS/JS）
├─ admin-web/           # ⑤ 后台运营网页端（Vue3 + Element Plus）
├─ server/              # 后端 API 网关（Node + Express + TS，各端共用）
└─ shared/              # 共享契约（枚举 / JSON Schema / 生成物）
```

## 各端说明

| 端 | 目录 | 技术栈 | 角色 | 通信 |
|---|---|---|---|---|
| 固件 | `firmware/` | ESP-IDF / C | 设备 | MQTT 上报事件 + HTTP |
| 子女端 | `apps/child-app/` | Vue3 + Vite | `CHILD` | REST `/api/v1` |
| 接单人端 | `apps/provider-app/` | Vue3 + Vite | `PROVIDER` | REST `/api/v1` |
| 小程序 | `miniprogram/` | 原生 | `CHILD/ELDER/PROVIDER` | REST `/api/v1` |
| 运营后台 | `admin-web/` | Vue3 + Element Plus | `OPS` | REST `/api/v1` |
| 后端 | `server/` | Express + TS | — | 提供 API / MQTT 消费 / 定时 Worker |

## 本地联调（各端通过 API 互通）

1. 启动后端（默认 `http://localhost:3000`）：

   ```bash
   npm run dev:server
   ```

2. 分别启动各前端端（各自独立，Vite 已把 `/api` 代理到后端）：

   ```bash
   npm run dev:child-app      # http://localhost:5173  子女端
   npm run dev:provider-app   # http://localhost:5174  接单人端
   npm run dev:admin-web      # http://localhost:5175  运营后台
   ```

3. 小程序端见 `miniprogram/README.md`（微信开发者工具导入）。
4. 固件端见 `firmware/` 的 PlatformIO/ESP-IDF 工程说明。

各前端端独立部署时可设置 `VITE_API_BASE_URL` 指向线上网关，不再依赖本地代理：

```bash
VITE_API_BASE_URL=https://api.example.com npm run build
```

## 鉴权约定（JWT）

后端使用 JWT 鉴权：业务接口必须携带 `Authorization: Bearer <token>`，身份与角色以 token 载荷为准；不再信任 `x-role` / `x-user-id` 请求头。
登录：`POST /api/v1/auth/wx-login { code, role }`，返回 `{ token, userId, role }`；token 默认 7 天有效（`JWT_EXPIRES_IN` 可覆盖）。

## 共享契约

`shared/contracts/` 是枚举与数据结构的唯一真源，改动后：

```bash
npm run check:contracts   # 或 node shared/contracts/generate.mjs 重新生成
```

各前端端为独立工程，类型定义各自维护但字段与契约保持一致（通过 HTTP 与服务端互通，不共享运行时）。
