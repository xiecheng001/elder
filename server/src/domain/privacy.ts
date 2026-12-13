import type { ActorRole } from './actor';
import type { OrderRecord } from './order';

/**
 * 隐私过滤与地址分级。
 * @rule B-08/B-18 子女端默认过滤 audioRef/ASR，授权后才返回
 * @rule G-19 服务方端强制白名单，绝不含 audioRef/ASR/子女备注
 * @rule G-10 最小披露原则
 * @rule B-23 接单前区域级地址、接单后完整地址
 */

/** 服务方可见白名单字段，其余一律剔除。 */
export const PROVIDER_WHITELIST_FIELDS = [
  'id',
  'status',
  'category',
  'serviceTask',
  'priceFinal',
  'displayName',
  'region',
  'address',
  'scheduleType',
  'scheduledStartTime',
  'scheduledEndTime',
  'estimatedMinutes',
  'createdAt',
  'acceptedAt',
] as const;

/** 服务端内部字段，任何对外响应都必须剔除。 */
const INTERNAL_FIELDS = [
  'audioRef',
  'asrText',
  'childNote',
  'addressFull',
  'addressRegion',
  'priceReason',
  'settlementFrozen',
  'version',
] as const;

function isAccepted(order: OrderRecord): boolean {
  return order.providerId !== null && order.acceptedAt !== null;
}

/**
 * 门牌号脱敏：保留省/市/区/道路/路段，门牌号统一替换为 `**号`。
 * 例如：四川省成都市武侯区人民南路四段 88 号 3 单元 501
 *    → 四川省成都市武侯区人民南路四段**号
 * 无法识别道路/路段时返回 null，由调用方回退到区域级地址。
 * @rule B-23 接单前不得向服务方泄露具体门牌号
 */
const DOOR_NUMBER_PATTERN =
  /^(.+?(?:路|街|巷|道|段|村|镇|小区|社区|广场|大厦|公寓|花园|苑))[\s\dA-Za-z\-—号栋幢单元室楼层弄]+.*$/;

export function maskDoorNumber(address: string | null): string | null {
  if (!address) {
    return null;
  }
  const masked = address.replace(DOOR_NUMBER_PATTERN, '$1**号');
  return masked !== address ? masked : null;
}

/** 地址分级：未接单只给脱敏地址，接单后才给完整地址。 */
export function gradedAddress(order: OrderRecord): string | null {
  // Rule B-23: 接单前隐藏门牌号，仅保留到道路/路段
  if (!isAccepted(order)) {
    return maskDoorNumber(order.addressFull) ?? order.addressRegion;
  }
  return order.addressFull ?? order.addressRegion;
}

export type OrderView = Record<string, unknown>;

/**
 * 按角色过滤订单字段。
 * @rule G-10 仅返回该角色必需字段
 */
export function filterOrderForActor(order: OrderRecord, role: ActorRole): OrderView {
  if (role === 'PROVIDER') {
    return filterForProvider(order);
  }
  if (role === 'CHILD') {
    return filterForChild(order, order.elderAuthorizedVoice);
  }
  if (role === 'ELDER') {
    // 老人本人可查看自己的语音，但仍不带内部字段
    return filterForChild(order, true, false);
  }
  // OPS：运营需要完整地址、理由与证据以便裁决与人工派单
  return {
    ...toBaseView(order),
    address: order.addressFull ?? order.addressRegion,
    priceReason: order.priceReason,
    completionType: order.completionType,
    completionEvidence: order.completionEvidence,
    audioRef: order.audioRef,
    asrText: order.asrText,
    childNote: order.childNote,
    settlementFrozen: order.settlementFrozen,
    disputeDeadlineAt: order.disputeDeadlineAt,
    // 运营复核需要看到到达风控标记（服务方白名单不含该字段）
    riskLevel: order.riskLevel ?? 'NORMAL',
  };
}

function toBaseView(order: OrderRecord): OrderView {
  const base: OrderView = {
    id: order.id,
    status: order.status,
    // 子女端用 elderId 区分“给父母下单”与“给自己下单”
    elderId: order.elderId,
    category: order.category,
    categoryConfidence: order.categoryConfidence,
    serviceTask: order.serviceTask,
    priceRef: order.priceRef,
    priceFinal: order.priceFinal,
    paidBy: order.paidBy,
    notifiedElder: order.notifiedElder,
    // 受益人即下单人时视为“为自己下单”，前端据此隐藏“已告知老人”等代下单信息
    isSelfOrder: order.childId !== null && order.childId === order.elderId,
    scheduleType: order.scheduleType,
    scheduledStartTime: order.scheduledStartTime,
    scheduledEndTime: order.scheduledEndTime,
    scheduleStatus: order.scheduleStatus,
    reminderSent: order.reminderSent,
    appointmentFee: order.appointmentFee,
    estimatedMinutes: order.estimatedMinutes,
    actualMinutes: order.actualMinutes,
    completionNote: order.completionNote,
    displayName: order.displayName,
    serviceProvider: order.providerId,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    acceptedAt: order.acceptedAt,
  };
  return base;
}

/** 服务方视图：白名单裁剪 + 地址分级。 */
export function filterForProvider(order: OrderRecord): OrderView {
  const view: OrderView = {
    id: order.id,
    status: order.status,
    category: order.category,
    serviceTask: order.serviceTask,
    priceFinal: order.priceFinal,
    displayName: order.displayName,
    region: order.addressRegion,
    address: gradedAddress(order),
    scheduleType: order.scheduleType,
    scheduledStartTime: order.scheduledStartTime,
    scheduledEndTime: order.scheduledEndTime,
    estimatedMinutes: order.estimatedMinutes,
    createdAt: order.createdAt,
    acceptedAt: order.acceptedAt,
  };
  /* 到达窗口才披露手环 deviceId，用于接单人 App 做 BLE 物理在场校验；
   * 其余状态最小披露，避免设备标识长期暴露给服务方。 */
  if (order.status === 'DEPARTED' || order.status === 'ARRIVED') {
    view.deviceId = order.elderDeviceId ?? null;
  }
  // Rule G-19: 服务方端绝对禁止返回语音原声、ASR 全文与子女备注
  for (const key of INTERNAL_FIELDS) {
    delete view[key];
  }
  return view;
}

/** 子女视图：语音字段取决于老人是否单独授权。 */
export function filterForChild(
  order: OrderRecord,
  elderAuthorizedVoice: boolean,
  includeInternalNote = true,
): OrderView {
  const view = toBaseView(order);
  view.elderAuthorizedVoice = order.elderAuthorizedVoice;
  view.notifiedAt = order.notifiedAt;
  view.notifiedBy = order.notifiedBy;
  view.completionType = order.completionType;
  view.completionEvidence = order.completionEvidence;
  if (includeInternalNote && order.childId) {
    view.childNote = order.childNote;
  }
  view.address = order.addressFull ?? order.addressRegion;
  // Rule G-18: 未获老人单独授权时，子女端一律不返回语音原声与 ASR 全文
  if (elderAuthorizedVoice) {
    view.audioRef = order.audioRef;
    view.asrText = order.asrText;
  }
  return view;
}

/** 判定子女是否可以访问语音（订单级授权位）。 */
export function canChildAccessVoice(order: OrderRecord): boolean {
  // Rule G-18: 老人授权以 elderAuthorizedVoice 为准，默认 false
  return order.elderAuthorizedVoice === true;
}

/**
 * OPS 列表视图：保留完整地址等运营必要字段，但剔除语音原声与 ASR 全文。
 * @rule G-19 语音/ASR 属高敏数据，列表不批量下发，复核走专用接口并逐单审计
 */
export function filterOrderForOpsList(order: OrderRecord): OrderView {
  const view = filterOrderForActor(order, 'OPS');
  delete view.audioRef;
  delete view.asrText;
  return view;
}

/**
 * OPS 语音复核视图：补充 ASR 原文供人工判断，音频仍通过签名 URL 单独获取。
 * @rule G-19 只下发音文本，不下发对象 key
 */
export function filterOrderForOpsAsrReview(order: OrderRecord): OrderView {
  const view = filterOrderForActor(order, 'OPS');
  delete view.audioRef;
  view.asrText = order.asrText;
  return view;
}
