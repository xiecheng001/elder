# 后台运营网页端

老年人一键呼叫平台的**运营后台**，独立可用的 Web 工程（Vue3 + Element Plus）。

- 通过 HTTP 与后端 `server/` 互通，鉴权角色 `OPS`。
- 展示各端汇聚的全部订单信息，并对异议订单做裁决（判定完成 / 退款 / 取消）。

## 运行

```bash
cd admin-web
npm install
npm run dev        # http://localhost:5175
```

独立部署时：

```bash
VITE_API_BASE_URL=https://api.example.com npm run build
```

## 功能

- **数据总览**：订单总数、待接单、已完成、异议中、已完成金额、各状态分布。
- **全量订单**：表格展示所有订单（类别/状态/执行方式/支付方/金额/告知老人），支持搜索、点击查看详情抽屉。
- **异议裁决**：对 `DISPUTED` 订单执行 `POST /api/v1/orders/:id/resolve {decision}`。

## 与后端互通

鉴权：`Authorization: Bearer <token>`（OPS 角色由 token 载荷决定）。OPS 可列出全部订单：

- `GET /api/v1/orders?role=OPS`
- `GET /api/v1/orders/:id`
- `POST /api/v1/orders/:id/resolve`
