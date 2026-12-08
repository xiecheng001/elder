/**
 * 契约层：仅 re-export `shared/contracts/generated` 的类型与常量。
 * @rule C-01 契约唯一真源
 * @rule G-17 枚举集中定义，禁止在服务端重复定义订单状态/事件枚举
 *
 * 说明：generated/order.ts 的 `ScheduleType` 类型别名在 TS 5.7 下存在
 * TS2537（对象无 number 索引签名），且生成物禁止手改，因此服务端不直接
 * import 该文件；订单相关类型以 domain/order.ts 基于本文件枚举派生。
 */
export * from '../../../shared/contracts/generated/enums';
export * from '../../../shared/contracts/generated/device_event';
