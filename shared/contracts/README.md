# shared/contracts

三端（ESP32-S3 固件 / Node+TS 后端 / 微信小程序）的**契约唯一真源**（C-01）。

## 目录

```
shared/contracts/
├── schemas/
│   ├── device-event.schema.json   # 设备事件（C-06/G-07/E-19/E-20）
│   ├── order.schema.json          # 订单 API（C-10/C-11/C-12）
│   └── device-config.schema.json  # 设备配置契约（C-08/E-23，仅保留契约，不实现拉取）
├── enums.json                     # 全部枚举集中定义（G-17）
├── generate.mjs                   # 代码生成器（仅 Node 内置模块，Node 18+）
├── lint.mjs                       # schema 校验 + 生成一致性校验
└── generated/                     # 生成物，禁止手改（G-06）
    ├── device_event.h             # 固件使用的 C 头文件
    ├── device_event.ts            # 设备事件 TS 类型
    ├── order.ts                   # 订单 TS 接口与联合类型
    └── enums.ts                   # 集中枚举常量与类型
```

## 使用方式

1. **先改 schema**（或 `enums.json`），字段只增不删，删除需先标 `deprecated` 并保留至少一个大版本（G-05/C-03）。
2. 重新生成：

   ```bash
   npm run generate
   ```

3. 校验（schema 合规 + 生成物与 schema 逐字节一致）：

   ```bash
   npm run check
   ```

## 禁止事项

- **禁止手改 `generated/` 下任何文件**。所有生成物文件头均带
  `// AUTO-GENERATED FILE. DO NOT EDIT.`，手改会被 `npm run check` 判定为不一致并使 CI 失败（C-05/G-06）。
- 禁止在 server / firmware / miniprogram 中重复定义契约字段或枚举，跨端类型只能从 `generated/` 导入（B-03）。
- 设备事件音频只允许存放对象存储 key（`audioRef`），禁止 base64 内联与二进制入库（B-06/G-08）。
