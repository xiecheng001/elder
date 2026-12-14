import { z } from 'zod';
import {
  COMPLETION_TYPE,
  ORDER_CATEGORY,
  ORDER_STATUS,
  PAID_BY,
} from '../../contracts';

/**
 * 请求体/查询参数 zod 校验。
 * @rule B-02 入参严格校验，未知字段直接拒绝
 */

const categorySchema = z.enum(ORDER_CATEGORY as unknown as [string, ...string[]]);
const paidBySchema = z.enum(PAID_BY as unknown as [string, ...string[]]);
const completionTypeSchema = z.enum(COMPLETION_TYPE as unknown as [string, ...string[]]);
const orderStatusSchema = z.enum(ORDER_STATUS as unknown as [string, ...string[]]);

export const actorRoleSchema = z.enum(['CHILD', 'ELDER', 'PROVIDER', 'OPS']);

/** 手机号统一格式校验（中国大陆 11 位）。 */
const phoneSchema = z.string().regex(/^1[3-9]\d{9}$/, '手机号格式不正确');
const otpSchema = z.string().regex(/^\d{6}$/, '验证码为 6 位数字');

export const smsSendSchema = z
  .object({
    phone: phoneSchema,
  })
  .strict();

export const phoneOtpLoginSchema = z
  .object({
    phone: phoneSchema,
    otp: otpSchema,
    role: actorRoleSchema.default('CHILD'),
    // 注册场景可同时设置密码；已存在账号不会被覆盖
    password: z.string().min(6).max(64).optional(),
  })
  .strict();

export const passwordLoginSchema = z
  .object({
    phone: phoneSchema,
    password: z.string().min(6).max(64),
  })
  .strict();

export const wechatLoginSchema = z
  .object({
    code: z.string().min(1).max(128),
    // 小程序端不传 role：由身份选择页通过 /auth/set-role 写入
    role: actorRoleSchema.optional(),
    platform: z.enum(['MINIPROGRAM', 'APP', 'H5']).default('MINIPROGRAM'),
    // 微信手机号快速验证 code（getPhoneNumber 回调）
    phoneCode: z.string().min(1).max(256).optional(),
    // 拒绝授权后的降级路径：手机号 + 短信验证码
    phone: phoneSchema.optional(),
    otp: otpSchema.optional(),
  })
  .strict()
  .refine((value) => Boolean(value.phone) === Boolean(value.otp), {
    message: '手机号与验证码必须同时提供',
  });

/** 选择身份：只允许业务角色，OPS 不开放自助设置。 */
export const setRoleSchema = z
  .object({
    role: z.enum(['CHILD', 'ELDER', 'PROVIDER']),
  })
  .strict();

/** 微信绑定手机号：手机号+验证码，或小程序 getPhoneNumber 下发的 code。 */
export const bindPhoneSchema = z
  .object({
    bindingToken: z.string().min(1).max(2048),
    phone: phoneSchema.optional(),
    otp: otpSchema.optional(),
    code: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.code) || Boolean(value.phone && value.otp), {
    message: '需提供手机号 + 验证码，或微信手机号授权 code',
  });

export const bindElderSchema = z
  .object({
    // 语音默认开启：老人求助语音默认上传并允许子女查看
    voiceAuthorized: z.boolean().default(true),
    childId: z.string().min(1).max(64).optional(),
    // 长辈姓名：仅用于「我的长辈」列表展示
    elderName: z.string().trim().min(1).max(32).optional(),
  })
  .strict();

export const voiceAuthorizationSchema = z
  .object({
    authorized: z.boolean(),
    childId: z.string().min(1).max(64).optional(),
  })
  .strict();

export const createOrderSchema = z
  .object({
    // 子女为自己下单时可省略；服务端会回填为当前用户 ID
    elderId: z.string().min(1).max(64).optional(),
    category: categorySchema,
    categoryConfidence: z.number().min(0).max(1).default(1),
    // 服务任务详情为可选项，最长 255 字符（与 service_task 列一致）
    serviceTask: z.string().trim().min(1).max(255).optional(),
    estimatedMinutes: z.number().int().min(1).max(600),
    difficulty: z.number().min(0).max(3).default(1),
    distanceKm: z.number().min(0).max(200).default(0),
    priceFinal: z.number().min(0).optional(),
    priceReason: z.string().max(200).optional(),
    paidBy: paidBySchema.optional(),
    // 为自己下单时不涉及告知老人，允许不传
    notifiedElder: z.boolean().optional(),
    scheduleType: z.enum(['IMMEDIATE', 'SCHEDULED']).default('IMMEDIATE'),
    scheduledStartTime: z.number().int().nonnegative().nullable().optional(),
    scheduledEndTime: z.number().int().nonnegative().nullable().optional(),
    appointmentFee: z.number().min(0).max(20).default(0),
    addressRegion: z.string().max(64).optional(),
    addressFull: z.string().max(200).optional(),
    childNote: z.string().max(200).optional(),
    emergencyContact: z.string().max(64).optional(),
    displayName: z.string().max(32).optional(),
    audioRef: z.string().max(128).optional(),
  })
  .strict();

export const listOrdersSchema = z
  .object({
    role: actorRoleSchema.optional(),
    status: orderStatusSchema.optional(),
    // timeout=true：OPS 超时待接单视图（进入 PENDING_ACCEPT 超过 3 分钟）
    timeout: z.enum(['true', 'false']).optional(),
    // asrConfidence 映射 orders.category_confidence，支持 <0.5 / 0.5 / lt:0.5
    asrConfidence: z.string().trim().min(1).max(16).optional(),
    // 接单人区域派单：按城市/区域关键字过滤（匹配 address_region / address_full）
    city: z.string().trim().min(1).max(32).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

/** 人工派单：指定在线接单人。 */
export const assignOrderSchema = z
  .object({
    providerId: z.string().min(1).max(64),
  })
  .strict();

/** ASR 人工复核：类别必须来自契约枚举，operatorId 需与 JWT 身份一致。 */
export const updateCategorySchema = z
  .object({
    category: categorySchema,
    operatorId: z.string().min(1).max(64),
  })
  .strict();

/** 接单人列表查询：当前仅支持 online=true（人工派单只要在线接单人）。 */
export const listProvidersSchema = z
  .object({
    online: z.enum(['true']).optional(),
  })
  .strict();

export const cancelOrderSchema = z
  .object({
    reason: z.string().max(200).optional(),
  })
  .strict();

/** 接单人无责拒单：必须说明原因（5 分钟窗口由服务层校验）。 */
export const cancelByProviderSchema = z
  .object({
    reason: z.string().trim().min(1).max(200),
  })
  .strict();

/** 子女评价：1-5 星，标签与文字可选。 */
export const reviewSchema = z
  .object({
    rating: z.number().int().min(1).max(5),
    tags: z.array(z.string().trim().min(1).max(20)).max(10).optional(),
    content: z.string().trim().max(500).optional(),
  })
  .strict();

/** 运营强制取消异常订单：原因可选。 */
export const forceCancelSchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

export const paymentPlatformSchema = z.enum(['MINIPROGRAM', 'H5', 'APP']);

export const prepaySchema = z
  .object({
    openid: z.string().max(64).optional(),
    // 默认 MINIPROGRAM，兼容未传 platform 的旧调用方
    platform: paymentPlatformSchema.default('MINIPROGRAM'),
  })
  .strict();

export const completeOrderSchema = z
  .object({
    completionType: completionTypeSchema,
    actualMinutes: z.number().int().min(0).max(1440).optional(),
    medicalSummary: z.string().max(1000).optional(),
    reportPhotos: z.array(z.string().max(256)).optional(),
    conditionNote: z.string().max(1000).optional(),
    itemPhoto: z.string().max(256).optional(),
    completionPhoto: z.string().max(256).optional(),
    // 至少一张；服务层会再校验非空
    completionEvidence: z.array(z.string().max(256)).optional(),
  })
  .strict();

export const disputeSchema = z
  .object({
    reason: z.string().min(1).max(500),
  })
  .strict();

export const resolveDisputeSchema = z
  .object({
    decision: z.enum(['COMPLETE', 'REFUND', 'CANCEL']),
    note: z.string().max(500).optional(),
  })
  .strict();

const evidenceUploadTypeSchema = z.enum(['FORM', 'PUT']);

export const presignEvidenceSchema = z
  .object({
    contentType: z.string().min(1).max(128),
    fileName: z.string().max(128).optional(),
    // 默认 PUT 兼容旧调用；小程序 wx.uploadFile 只能走 FORM
    uploadType: evidenceUploadTypeSchema.default('PUT'),
  })
  .strict();

export const confirmEvidenceSchema = z
  .object({
    objectKey: z.string().min(1).max(256),
    fileName: z.string().max(256).optional(),
    // FORM 模式可不回传 size，服务端以 HeadObject 结果为准
    size: z.number().int().min(1).max(10 * 1024 * 1024).optional(),
    // 兼容旧调用参数名
    sizeBytes: z.number().int().min(1).max(10 * 1024 * 1024).optional(),
    contentType: z.string().min(1).max(128).optional(),
    uploadType: evidenceUploadTypeSchema.optional(),
    kind: z.enum(['MEDICAL', 'ERRAND', 'OTHER']).default('OTHER'),
  })
  .strict();

export const locationSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();

/**
 * 到达打卡：BLE 物理在场 + 可选的基站信息（多源交叉验证）。
 * @rule B-02 未知字段拒绝；bleVerified 必须显式为 true（服务层再校验）
 */
const networkCellInfoSchema = z
  .object({
    // 运营商与基站标识；不同 Android 机型字段命名略有差异，统一收口为可选
    mcc: z.union([z.string(), z.number()]).optional(),
    mnc: z.union([z.string(), z.number()]).optional(),
    lac: z.union([z.string(), z.number()]).optional(),
    cid: z.union([z.string(), z.number()]).optional(),
    // 客户端可携带基站解析出的城市名，供服务端做城市级比对
    city: z.string().trim().max(32).optional(),
  })
  .strict();

export const arriveSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    // BLE 物理在场校验结果；未连接/未读到令牌时必须为 false
    bleVerified: z.boolean(),
    // 连接时的 RSSI（dBm），弱信号仅告警不阻断
    bleRssi: z.number().int().min(-127).max(0),
    networkCellInfo: networkCellInfoSchema.optional(),
  })
  .strict();

export type ArriveInput = z.infer<typeof arriveSchema>;

export const mockPayCallbackSchema = z
  .object({
    outTradeNo: z.string().min(1).max(64),
    result: z.enum(['SUCCESS', 'FAIL']),
  })
  .strict();

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type CompleteOrderInput = z.infer<typeof completeOrderSchema>;
