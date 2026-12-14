import type { CompletionType, OrderStatus } from '../contracts';
import type { ActorRole } from './actor';
import type { OrderMutation, OrderRecord, PendingAcceptOrder, TransitionActor } from './order';

/**
 * 领域服务依赖端口定义。
 * domain/services 仅依赖这些接口，infra 提供 pg / Mock 实现，便于单测替换。
 * @rule B-01 分层边界：domain 不得直接依赖 pg/Redis 实现
 */

export interface BindingRecord {
  elderId: string;
  childId: string;
  voiceAuthorized: boolean;
  /** 长辈姓名（绑定时由子女填写，可为空） */
  elderName: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface BindingStore {
  find(elderId: string, childId: string): Promise<BindingRecord | null>;
  listByChild(childId: string): Promise<BindingRecord[]>;
  listByElder(elderId: string): Promise<BindingRecord[]>;
  upsert(
    elderId: string,
    childId: string,
    voiceAuthorized: boolean,
    elderName?: string | null,
  ): Promise<BindingRecord>;
  /** 解绑：返回是否真的删除了记录 */
  remove(elderId: string, childId: string): Promise<boolean>;
  elderHasAnyBinding(elderId: string): Promise<boolean>;
  setVoiceAuthorization(
    elderId: string,
    childId: string,
    authorized: boolean,
  ): Promise<BindingRecord | null>;
}

export interface DeviceBindingRecord {
  deviceId: string;
  elderId: string;
  createdAt: number;
  updatedAt: number;
}

/** 设备-老人在激活流程中绑定；生产中由设备激活写入（TODO）。 */
export interface DeviceBindingStore {
  upsert(deviceId: string, elderId: string): Promise<DeviceBindingRecord>;
  findByDevice(deviceId: string): Promise<DeviceBindingRecord | null>;
}

export interface OrderStore {
  insert(order: OrderRecord): Promise<OrderRecord>;
  findById(id: string): Promise<OrderRecord | null>;
  /** 按来源事件查单，AutoOrder 幂等（B-17/B-05） */
  findByDeviceEventId(deviceEventId: string): Promise<OrderRecord | null>;
  appendEvent(orderId: string, status: OrderStatus, actor: string, reason?: string): Promise<void>;
  listByElderIds(elderIds: string[]): Promise<OrderRecord[]>;
  listByElder(elderId: string): Promise<OrderRecord[]>;
  listByProvider(providerId: string, city?: string): Promise<OrderRecord[]>;
  listAll(limit?: number): Promise<OrderRecord[]>;
  update(id: string, mutation: OrderMutation): Promise<OrderRecord>;
  transition(
    id: string,
    to: OrderStatus,
    mutation: OrderMutation,
    actor: TransitionActor,
    reason?: string,
  ): Promise<OrderRecord>;
  setElderVoiceAuthorization(elderId: string, authorized: boolean): Promise<number>;
  listDueScheduled(now: number, leadMs: number): Promise<OrderRecord[]>;
  listPendingAccept(limit?: number, city?: string): Promise<OrderRecord[]>;
  listPendingConfirmErrand(limit?: number): Promise<OrderRecord[]>;
  /** 超时待接单：进入 PENDING_ACCEPT 时间早于 cutoff（B-11） */
  listPendingAcceptBefore(
    cutoff: number,
    limit: number,
    offset: number,
  ): Promise<PendingAcceptOrder[]>;
  countPendingAcceptBefore(cutoff: number): Promise<number>;
  /** 异常履约：已接单但超过 30 分钟仍未出发的订单 */
  listAbnormalAcceptedBefore(cutoff: number, limit: number): Promise<OrderRecord[]>;
  /** ASR 低置信度：category_confidence 严格小于 threshold（G-27） */
  listByCategoryConfidenceBelow(
    threshold: number,
    limit: number,
    offset: number,
  ): Promise<OrderRecord[]>;
  countByCategoryConfidenceBelow(threshold: number): Promise<number>;
}

/**
 * 接单人目录视图。
 * @rule G-27 字段缺失时返回 null，禁止伪造评分/服务区域
 */
export interface ProviderSummary {
  id: string;
  displayName: string | null;
  online: boolean | null;
  rating: number | null;
  serviceAreas: string[] | null;
}

export interface ProviderDirectory {
  findEmergencyProvider(region: string | null): Promise<{ id: string; name: string } | null>;
  /** 人工派单校验：接单人必须存在且在线（B-22） */
  findById(providerId: string): Promise<ProviderSummary | null>;
  /** 在线接单人列表，供人工派单弹窗选择 */
  listOnline(): Promise<ProviderSummary[]>;
}

export interface OpsStore {
  insertAudit(input: {
    actorId: string;
    actorRole: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    details?: unknown;
  }): Promise<void>;
  insertNotification(input: {
    orderId: string;
    status: string;
    channel: string;
    dedupeKey: string;
    payload?: unknown;
  }): Promise<boolean>;
  insertReview(input: {
    source: string;
    refId: string;
    category?: string | null;
    confidence?: number | null;
    status?: string;
    payload?: unknown;
  }): Promise<boolean>;
  insertEvidence(input: {
    orderId: string;
    kind: string;
    objectKey: string;
    sizeBytes: number;
    contentType: string | null;
    uploadedBy: string;
  }): Promise<boolean>;
  listEvidence(orderId: string): Promise<Record<string, unknown>[]>;
  insertDispatchPool(orderId: string, reason: string): Promise<boolean>;
  findDispatchPool(orderId: string): Promise<{ orderId: string; createdAt: number } | null>;
}

export interface PaymentSummary {
  outTradeNo: string;
  orderId: string;
  amount: number;
  status: string;
}

export interface VirtualNumberSummary {
  virtualNo: string;
  status: string;
}

export interface PaymentStore {
  insertPayment(input: {
    outTradeNo: string;
    orderId: string;
    amount: number;
    status: string;
    resultRaw?: unknown;
  }): Promise<void>;
  findPayment(outTradeNo: string): Promise<PaymentSummary | null>;
  findLatestPaymentByOrder(orderId: string): Promise<PaymentSummary | null>;
  updatePaymentStatus(outTradeNo: string, status: string, resultRaw: unknown): Promise<void>;
  bindVirtualNumber(
    elderId: string,
    orderId: string,
    virtualNo: string,
    providerNo: string | null,
  ): Promise<unknown>;
  findVirtualNumber(orderId: string): Promise<VirtualNumberSummary | null>;
  releaseVirtualNumber(orderId: string): Promise<boolean>;
}

/** 订单评价记录：一单一评，用于接单人服务质量统计。 */
export interface ReviewRecord {
  id: string;
  orderId: string;
  providerId: string | null;
  childId: string | null;
  rating: number;
  tags: string[];
  content: string | null;
  createdAt: number;
}

export interface ReviewStore {
  findByOrderId(orderId: string): Promise<ReviewRecord | null>;
  insert(review: ReviewRecord): Promise<ReviewRecord>;
}

export interface OssPort {
  signedGetUrl(
    objectKey: string,
    ttlSeconds: number,
  ): Promise<{ url: string; objectKey: string; expiresAt: number }>;
  presignPut(
    objectKey: string,
    contentType: string,
    expiresInSeconds: number,
  ): Promise<{
    uploadType: 'PUT';
    url: string;
    method: 'PUT';
    headers: { 'Content-Type': string };
    objectKey: string;
    expiresAt: number;
  }>;
  /** OSS V1 POST policy：客户端用 multipart/form-data 直传（小程序 wx.uploadFile）。 */
  presignPost(
    objectKey: string,
    contentType: string,
    expiresInSeconds: number,
    maxBytes: number,
  ): Promise<{
    uploadType: 'FORM';
    method: 'POST';
    action: string;
    fields: {
      key: string;
      policy: string;
      signature: string;
      OSSAccessKeyId: string;
      success_action_status: string;
      'Content-Type': string;
    };
    objectKey: string;
    expiresAt: number;
  }>;
  headObject(
    objectKey: string,
  ): Promise<{ exists: boolean; size: number; contentType: string | null }>;
}

/** 支付发起端：不同端返回的调起参数不同。 */
export type PaymentPlatform = 'MINIPROGRAM' | 'H5' | 'APP';

export interface PrepayParamsPort {
  timeStamp: string;
  nonceStr: string;
  package: string;
  signType: 'RSA';
  paySign: string;
}

/** 小程序：wx.requestPayment 直接消费。 */
export interface MiniProgramPrepayPort extends PrepayParamsPort {
  outTradeNo: string;
  platform: 'MINIPROGRAM';
}

/** H5：跳转微信 H5 收银台，由收银台接管支付。 */
export interface H5PrepayPort {
  outTradeNo: string;
  platform: 'H5';
  mweb_url: string;
}

/** APP：微信 SDK 调起参数。 */
export interface AppPrepayPort {
  outTradeNo: string;
  platform: 'APP';
  appid: string;
  partnerid: string;
  prepayid: string;
  package: 'Sign=WXPay';
  noncestr: string;
  timestamp: string;
  sign: string;
}

export type PrepayResultPort = MiniProgramPrepayPort | H5PrepayPort | AppPrepayPort;

export interface CreatePrepayCommand {
  orderId: string;
  amount: number;
  openid?: string;
  platform: PaymentPlatform;
}

export interface PaymentPort {
  createPrepay(input: CreatePrepayCommand): Promise<PrepayResultPort>;
  refund(orderId: string, amount: number, reason: string): Promise<{ amount: number }>;
}

export interface VirtualNumberPort {
  allocate(elderId: string): Promise<{ elderId: string; virtualNo: string; providerNo: string }>;
  bind(orderId: string, virtualNo: string): Promise<{ orderId: string; virtualNo: string }>;
  resolveElderNumber(
    orderId: string,
  ): Promise<{ valid: boolean; virtualNo: string | null; reason?: string }>;
  release(orderId: string): Promise<{ released: boolean }>;
}

export interface KvPort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { nx?: boolean; ttlSeconds?: number }): Promise<boolean>;
  del(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<boolean>;
  geoAdd(key: string, lng: number, lat: number, member: string): Promise<number>;
}

export interface LockHandle {
  acquired: boolean;
  release: () => Promise<void>;
}

export interface LockPort {
  acquire(key: string, ttlSeconds: number): Promise<LockHandle>;
}

export interface NotificationPort {
  /** 返回 false 表示发送失败（可重试）；去重跳过视为成功。 */
  send(orderId: string, status: string, payload: Record<string, unknown>): Promise<boolean>;
}

export interface ClassificationSink {
  saveClassification(
    eventId: string,
    category: string,
    confidence: number,
    route: string,
  ): Promise<void>;
  enqueueReview(input: {
    source: string;
    refId: string;
    category?: string | null;
    confidence?: number | null;
    payload?: unknown;
  }): Promise<boolean>;
}

export interface CompletionTypeResolver {
  (category: OrderRecord['category']): CompletionType;
}

/**
 * 用户账号：手机号 / 密码 / 微信 unionid 多端统一。
 * @rule B-15 身份以 users 表为准，JWT 仅承载 userId + role
 */
export interface UserRecord {
  id: string;
  phone: string | null;
  passwordHash: string | null;
  wxUnionid: string | null;
  wxOpenid: string | null;
  /** null 表示已注册但未选择身份（微信一键登录新用户） */
  role: ActorRole | null;
  createdAt: number;
  updatedAt: number;
}

export type UserUpdate = Partial<
  Pick<UserRecord, 'phone' | 'passwordHash' | 'wxUnionid' | 'wxOpenid' | 'role'>
>;

export interface UserStore {
  findById(id: string): Promise<UserRecord | null>;
  findByPhone(phone: string): Promise<UserRecord | null>;
  findByUnionid(unionid: string): Promise<UserRecord | null>;
  findByOpenid(openid: string): Promise<UserRecord | null>;
  insert(user: UserRecord): Promise<UserRecord>;
  update(id: string, patch: UserUpdate): Promise<UserRecord>;
}

/** 鉴权缓存端口：验证码、发送频率限制、绑定临时态。 */
export interface AuthCachePort {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options?: { nx?: boolean; ttlSeconds?: number },
  ): Promise<boolean>;
  del(key: string): Promise<number>;
  /** 原子自增，键首次创建时写入 TTL；频率限制依赖该语义。 */
  incr(key: string, ttlSeconds?: number): Promise<number>;
}

export type WechatPlatform = 'MINIPROGRAM' | 'APP' | 'H5';

export interface WechatSession {
  openid: string;
  /** H5/部分 App 场景微信不返回 unionid，此时以 openid 作为账号维度兜底 */
  unionid: string | null;
}

/** 微信服务端能力适配器（真实 code2Session / 手机号解密）。 */
export interface WechatAuthPort {
  code2Session(code: string, platform: WechatPlatform): Promise<WechatSession>;
  /** 小程序 getPhoneNumber 下发的 code 换取手机号；不可用时返回 null。 */
  getPhoneNumber(code: string): Promise<string | null>;
}
