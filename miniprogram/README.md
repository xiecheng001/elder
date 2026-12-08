# 小程序端（微信原生）

老人一键呼叫与本地履约平台的微信小程序端，原生 WXML/WXSS/JS，无 npm 依赖，无 Taro/uni-app。

## 目录

```
miniprogram/
├─ app.js / app.json / app.wxss
├─ project.config.json / sitemap.json
├─ pages/
│  ├─ role/                 角色选择与切换（子女 / 老人 / 接单人）
│  ├─ bind/                 绑定老人
│  ├─ voice-auth/           独立语音授权（默认关闭）
│  ├─ order-create/         子女代下单（告知勾选 / 立即-预约 / ±5% 出价）
│  ├─ order-list/           子女端订单列表
│  ├─ order-detail/         订单详情（时间线 / 预约倒计时 / 留证 / 确认异议）
│  ├─ pay/                  支付（prepay + wx.requestPayment + Mock 兜底）
│  ├─ provider-orders/      接单人订单大厅（白名单字段）
│  ├─ provider-order-detail/接单人履约与证据上传
│  └─ elder-home/           老人端只读首页
├─ components/
│  ├─ status-timeline/      状态时间线
│  ├─ price-stepper/        ±5% 出价控件
│  └─ evidence-uploader/    证据 presign → 直传 → confirm
├─ services/                order / elder / pay
├─ utils/                   request / auth / format / mock / location / notify
│  └─ contracts/            shared/contracts/generated 的 JS 镜像（禁止手改）
└─ scripts/
   ├─ sync-contracts.mjs    生成契约镜像
   └─ check.mjs             静态检查
```

## 微信开发者工具导入

1. 打开微信开发者工具 → 「导入项目」。
2. 项目目录选择本 `miniprogram/` 目录（`project.config.json` 的 `miniprogramRoot` 为 `./`）。
3. AppID 可选「测试号」；`project.config.json` 默认使用 `touristappid`。
4. 首次编译前执行 `node miniprogram/scripts/sync-contracts.mjs`（仓库已提交镜像，一般无需重复执行，改动 schema 后才需要）。
5. 详情 → 本地设置 → 勾选「不校验合法域名」（本地联调 HTTP 后端时需要）。

## 后端地址配置

统一在 `utils/request.js` 中配置，默认 `http://localhost:3000`：

- 运行期可在调试器执行：`getApp().setBaseUrl('http://192.168.1.10:3000')`
- 或直接修改 `utils/request.js` 顶部的 `DEFAULT_BASE_URL`。

基址不写入本地缓存（`M-10`）。登录后所有请求自动注入：

- `Authorization: Bearer <token>`

角色由 token 载荷决定，不再发送 `x-role` / `x-user-id`。

## 登录与角色

角色页 `pages/role/index` 提供三种身份入口，登录调用：

```
POST /api/v1/auth/wx-login  { code, role }
```

登录成功后只缓存 `token`，角色保存在运行内存。后端不可达时 `utils/mock.js` 提供本地假登录（方便页面预览），真实环境以服务端为准。

## 支付与 Mock 联调

正常链路：

```
POST /api/v1/orders/:id/pay/prepay   → { prepay: {timeStamp,nonceStr,package,signType,paySign}, outTradeNo }
wx.requestPayment(...)                → success / fail / cancel
GET  /api/v1/orders/:id               → 以服务端状态为准刷新（三种结果都会刷新）
```

取消时订单保持 `PENDING_PAY`，页面提示可重新支付，不回滚订单。

无真机/无商户号时：

1. `utils/mock.js` 中 `payFallback: true`（默认开启）→ 后端 prepay 不可达时返回假参数并跳过 `wx.requestPayment`。
2. 支付页会显示「无真机联调：模拟支付成功」按钮，点击后调用：

```
POST /api/mock/pay-callback  { outTradeNo, result: "SUCCESS" }
```

该路由仅非生产环境挂载，与真实支付回调走同一 `handleCallback` 幂等链路。

若仍要验证 `wx.requestPayment` 的真实弹窗，需把 `payFallback` 设为 `false` 并配置真实商户参数（当前仓库无真实支付，相关位置均标注 `TODO`）。

## 契约类型镜像

小程序不能直接 import npm 包，`shared/contracts/generated/*.ts` 由脚本转成运行时 JS 镜像到 `utils/contracts/`：

```
node miniprogram/scripts/sync-contracts.mjs
```

镜像文件头部标注「镜像自 shared/contracts/generated，禁止手改」。页面只从 `utils/contracts/enums.js` 读取枚举，避免各端硬编码（G-17）。

## 静态检查

```
node miniprogram/scripts/check.mjs
```

校验内容：

1. `app.json` 声明的页面文件（js/json/wxml/wxss）全部存在；
2. 除 `utils/request.js` 外无任何 `wx.request` 调用（M-04）；
3. 契约镜像与 `shared/contracts/generated` 源内容一致；
4. 接单人页面不出现 `audioRef`/`asrText`/`childNote`（M-16/G-19）；
5. `app.json` 已声明 `requiredPrivateInfos: getLocation` 与位置用途说明（M-07/M-09）。

退出码 0 视为通过。

## 隐私与规则落点

| 约束 | 落点 |
|---|---|
| 统一请求 | `utils/request.js`（超时 10s、错误码提示、401 重登） |
| 语音授权默认关 | `pages/voice-auth`、`pages/order-detail`（未授权整块隐藏） |
| 未告知老人拦截 | `pages/order-create` 勾选 + 按钮 disabled |
| ±5% 出价 | `components/price-stepper`、`utils/format.js`、`pages/order-create` 理由校验 |
| 预约 30 天 / 费用上限 20 | `pages/order-create` 校验与明示 |
| 支付不本地改状态 | `pages/pay`、`services/pay.js` |
| 接单人白名单 | `services/order.js` `toProviderView`，仅 7 个字段 |
| 证据直传 | `services/pay.js` `uploadEvidence`（presign → uploadFile → confirm） |
| 离散位置 | 订单详情只展示「已出发/已到达/服务中 + 文案」，无地图轨迹 |
| 订阅失败兜底 | `utils/notify.js` + 详情页站内提示 |
| 本地缓存 | 仅 `token` 与导航所需 orderId；不存语音 URL、完整地址、健康信息 |

## 已知未验证项

- 未安装微信开发者工具 / CLI，未做真机编译与 `wx.requestPayment` 弹窗验证；仅完成 Node 静态检查。
- OSS 预签名当前按 `wx.uploadFile` 表单直传；若后端签发 PUT URL，需要改为 `wx.request` + ArrayBuffer，代码内已标 TODO。
- 真实订阅消息模板 ID 未配置（`utils/notify.js` 为空数组），页面走站内兜底提示。
- `mock.js` 的假登录/假参考价仅用于无后端预览，生产必须关闭。
