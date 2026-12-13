# 老年人一键呼叫与本地履约平台

多端协作平台：老人通过硬件一键呼叫，子女远程代下单，接单人上门履约，运营后台负责调度与仲裁。
各端独立工程，通过后端 REST API（固件另有 MQTT）互联，字段契约由 `shared/contracts` 统一生成。

## 1. 六端架构

```text
                    ┌────────────────────────────────────┐
                    │           server/ (:3000)          │
                    │ Express + TS + PostgreSQL + Redis  │
                    │ MQTT 消费 / 支付 / OSS / ASR        │
                    └───┬──────────┬──────────┬──────────┘
        REST /api/v1    │          │          │      MQTT v1/devices/+/events
   ┌────────────┬───────┴──┐  ┌────┴─────┐ ┌──┴──────────┐  ┌──────────────┐
   │ 子女 H5    │ 接单人 H5 │  │ 运营台   │ │ 微信小程序  │  │ 固件 ESP32-S3│
   │ child-app  │provider-app│  │admin-web │ │ miniprogram │  │ firmware     │
   │ :5173      │ :5174     │  │ :5175    │ │ DevTools    │  │ BLE/4G/Wi-Fi │
   └────────────┘           └───────────┘ └─────────────┘  └──────────────┘
```

| 端 | 目录 | 技术栈 | 角色 | 入口 | 详细设计 |
|---|---|---|---|---|---|
| 后端 | `server/` | Node + Express + TS + pg + Redis | 全部 | `http://localhost:3000` | [server/README.md](server/README.md) |
| 子女 H5 | `apps/child-app/` | Vue 3 + Vite + axios | `CHILD` | `http://localhost:5173` | [apps/child-app/README.md](apps/child-app/README.md) |
| 接单人 H5 | `apps/provider-app/` | Vue 3 + Vite + Web Bluetooth | `PROVIDER` | `http://localhost:5174` | [apps/provider-app/README.md](apps/provider-app/README.md) |
| 运营台 | `admin-web/` | Vue 3 + Element Plus | `OPS` | `http://localhost:5175` | [admin-web/README.md](admin-web/README.md) |
| 小程序 | `miniprogram/` | 微信原生 WXML/WXSS/JS | `CHILD/ELDER/PROVIDER` | 微信开发者工具 | [miniprogram/README.md](miniprogram/README.md) |
| 固件 | `firmware/` | ESP-IDF 6.1.1 + PlatformIO | 设备 | USB-Serial/JTAG | [firmware/README.md](firmware/README.md) |
| 契约 | `shared/contracts/` | JSON Schema + 生成器 | — | `npm run generate` | [shared/contracts/README.md](shared/contracts/README.md) |

## 2. 启动顺序

### 2.1 本地一键启动

```bash
# 1) 基础设施
docker compose up -d

# 2) 后端（先迁移，再启动）
npm --prefix server install
npm --prefix server run migrate
npm --prefix server run seed        # 可选：演示订单
npm run dev:server                  # :3000

# 3) 三个 H5（另开终端）
npm run dev:child-app               # :5173
npm run dev:provider-app            # :5174
npm run dev:admin-web               # :5175
```

### 2.2 各端内部启动顺序

| 端 | 顺序 |
|---|---|
| 后端 | 加载配置 → 连接 PostgreSQL/Redis → 执行迁移校验 → 挂载 `/api/v1`、`/api/mock`、`/health` → 启动 MQTT 消费（`v1/devices/+/events`）→ 启动 5 个 Worker（60s 一轮） |
| 子女 H5 | 挂载 Vue → `router.beforeEach` 校验 `child_token` → 未登录跳 `#/login` → 进入 `#/orders` |
| 接单人 H5 | 同上校验 `provider_token` → 进入 `#/hall`（区域筛选 + 20s 轮询） |
| 运营台 | 校验 `ops_token` → 进入 `#/dashboard` |
| 小程序 | `app.js` 冷启动 → `pages/role` 选角色 → `wx.login` 换 token → `reLaunch` 角色首页 |
| 固件 | `nvs_boot` → `resolve_device_id` → `provisioning_boot`（STA 15s → BLE 配网 → AP 门户）：<br>入网成功 → `ble_service_start` → `app_state_init`（GPIO/音频/LittleFS/录音器）→ 20ms `app_state_tick`；<br>进入配网 → `PROVISIONING`（业务/录音/4G 全挂起）→ `prov_sync` 事件组阻塞等待 → 配置写入后 1s 重启 |

### 2.3 固件联网顺序（无屏场景）

```text
NVS(netcfg) 有 wifi_ssid?
 ├─ 是 → STA 连接（15s）
 │        ├─ 成功 → 启动 BLE 信标 ElderBand（0xFFF0）+ 离线中继（0xFFF2/0xFFF3）
 │        └─ 超时 → BLE 配网
 └─ 否 → BLE 配网广播 ElderCall-XXXX（小程序写 wifi-config）
          └─ 初始化失败 → AP 热点 ElderCall-XXXX + DNS 劫持 → http://192.168.4.1 门户
配网成功 → 保存 NVS netcfg/wifi_ssid|wifi_password → prov_sync 置位 → app_main 1s 后 esp_restart()
```

> 4G 由 `net_worker` 后台任务拨号，失败按 5/15/30/60 分钟指数退避，退避窗口内不发任何 AT；
> 配网期间业务与 4G 全部挂起，BLE 广播/AP 热点保持开启直至配置写入。

## 3. 数据流

```text
① 老人按键
   固件 事件(type=CALL_TRIGGERED, eventId, deviceId) + 录音 → OSS
        └─ MQTT v1/devices/<deviceId>/events ──► server DeviceEventConsumer
             ├─ device_event 表幂等落库（event_id 唯一）
             └─ AutoOrderService：绑定校验 → 分类分流 → 建单(order.device_event_id)

② 子女下单 / 支付
   child-app 或小程序 → POST /api/v1/orders → orders(PENDING_PAY)
        → POST /pay/prepay → Mock 支付回调 → PENDING_ACCEPT

③ 接单人履约
   provider-app → accept(ACCEPTED) → depart(DEPARTED)
        → arrive(lat,lng,bleVerified,bleRssi)  ← BLE 在场校验（0xFFF1 令牌）
        → start(IN_SERVICE) → evidence → complete(PENDING_CONFIRM)

④ 子女确认 / 争议
   confirm → COMPLETED；dispute → DISPUTED → 运营 resolve → COMPLETED|CANCELLED
```

## 4. 核心业务规则

### 4.1 双向取消

| 发起方 | 路由 | 约束 | 结果 |
|---|---|---|---|
| 子女 / 老人 | `POST /api/v1/orders/:id/cancel` | 未完成、未争议；已支付按规则退款 | `CANCELLED` |
| 接单人 | `POST /api/v1/orders/:id/cancel-by-provider` | 仅 `ACCEPTED` 且接单 ≤5 分钟；原因必填 | 回滚 `PENDING_ACCEPT`，释放虚拟号 |
| 运营 | `POST /api/v1/orders/:id/force-cancel` | 仅异常预警中的 `ACCEPTED` 订单 | `CANCELLED` + 退款 + 通知双方 |

### 4.2 地址脱敏

- 抢单池（未接单）只看到路段级地址，门牌号统一替换为 `**号`：
  `四川省成都市武侯区人民南路四段**号`。
- 接单后（`providerId && acceptedAt`）返回完整地址；子女/老人/运营始终完整。
- 统一由 `server/src/domain/privacy.ts` 在响应组装时执行（详见 [server/README.md §5](server/README.md)）。

### 4.3 虚拟号 / 评价 / 其他

- 接单人接单后订单详情返回 `virtualNumber`，取消/完成释放；**不暴露老人真实号码**。
- `COMPLETED` 后子女可评价 `{rating 1-5, tags[], content}`，一单一评（重复 409）。
- 为自己下单：不传 `elderId` 时受益人回填本人，`isSelfOrder=true`，隐藏「已告知老人」。
- GPS 打卡：必须提交 `{lat,lng,bleVerified:true,bleRssi}`；越界 `ARRIVE_LOCATION_MISMATCH`，基站城市不符标 `HIGH_RISK`。
- 异常预警：`ACCEPTED` 超 30 分钟未出发进入运营看板；`PENDING_ACCEPT` 3 分钟进人工派单池。
- 实时提醒：接单大厅轮询发现新单播放 Web Audio「叮咚」并 Toast。

## 5. 目录与文档索引

| 目录 | 内容 |
|---|---|
| `firmware/` | ESP32-S3 固件：I2S 音频、Air780E 4G、BLE 信标/中继、BLE 与 AP 配网、MQTT/HTTP |
| `server/` | REST API、迁移、Worker、Mock 支付/设备/OSS |
| `apps/child-app/` | 子女 H5（下单、支付、确认、评价） |
| `apps/provider-app/` | 接单人 H5（抢单、GPS+BLE 打卡、证据、完成） |
| `admin-web/` | 运营台（看板、异常、派单、仲裁、ASR 复核） |
| `miniprogram/` | 微信小程序（三角色）+ BLE 配网 Mock 说明 |
| `shared/contracts/` | JSON Schema、枚举、生成器与生成物（禁止手改） |
| `scripts/` | `verify-all.ps1` 与各端检查脚本 |

## 6. 常用校验命令

```bash
npm run check:contracts     # 契约 lint + 生成物一致性
npm run check:server        # 后端 typecheck + 单测
npm run check:miniprogram   # 小程序静态检查
npm run check:firmware      # 固件主机单测（Unity / native）
npm run comment:lint        # 注释规范
npm run build:apps          # 三个 H5 构建
npm run verify              # 五项汇总（契约/服务端/小程序/固件/注释规范）
```

## 7. 当前实现状态（重要）

| 模块 | 状态 |
|---|---|
| 后端 | 订单全流程、状态机、脱敏、MQTT 自动建单、Worker、Mock 支付/设备/OSS 均已实现并测试 |
| 子女 H5 | 下单/支付/证据/确认/异议/评价完整 |
| 接单人 H5 | 接单/出发/到达（GPS+BLE）/开始/证据/完成/无责拒单完整 |
| 运营台 | 看板/订单/异常/派单/仲裁/ASR 复核完整 |
| 小程序 | 子女下单、支付、详情、接单、证据上传已接入；**未实现** depart/arrive/start/complete 与 BLE 打卡 |
| 固件 | 四层架构（app/domain/service/driver）完成；配网（BLE/AP）经 `PROVISIONING` 阻塞等待后重启；4G 独立后台任务 + 5/15/30/60 分钟指数退避（含备用 APN），录音→上传→离线队列闭环已接线，`app_state` 状态机驱动 |
