import type {
  CompletionType,
  OrderCategory,
  OrderStatus,
  PaidBy,
  ScheduleStatus,
} from '../contracts';

/**
 * 领域层订单记录：与 DB orders 表一一对应。
 * 时间字段统一 UTC epoch 毫秒（G-09）。
 * @rule B-09 状态字段只能经 stateMachine 迁移，禁止外部直接改写
 * @rule G-17 状态/类别枚举来自 contracts，不在此重复定义
 */
export interface OrderRecord {
  id: string;
  /** 来源设备事件；与 eventId 对应，唯一索引防重复成单（B-17） */
  deviceEventId: string | null;
  elderId: string;
  childId: string | null;
  providerId: string | null;
  status: OrderStatus;
  category: OrderCategory;
  categoryConfidence: number;
  priceRef: number;
  priceFinal: number;
  /** 超出 ±5% 的理由，进运营审核时必填（G-21） */
  priceReason: string | null;
  paidBy: PaidBy;
  elderAuthorizedVoice: boolean;
  notifiedElder: boolean;
  notifiedAt: number | null;
  notifiedBy: string | null;
  completionType: CompletionType | null;
  completionEvidence: string[] | null;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime: number | null;
  scheduledEndTime: number | null;
  scheduleStatus: ScheduleStatus;
  reminderSent: boolean;
  /** 24h / 2h 提醒已发送标记，避免重复推送（G-34） */
  reminderSent24h: boolean;
  reminderSent2h: boolean;
  appointmentFee: number;
  estimatedMinutes: number;
  actualMinutes: number | null;
  difficulty: number;
  distanceKm: number;
  /** 完整地址仅接单后对服务方开放（B-23） */
  addressFull: string | null;
  addressRegion: string | null;
  /** 音频对象 key，仅授权或服务端内部使用，绝不返回给服务方（G-19） */
  audioRef: string | null;
  /** ASR 全文，仅授权子女可见（G-18） */
  asrText: string | null;
  /** 子女备注，服务方不可见（G-19） */
  childNote: string | null;
  displayName: string | null;
  /** 是否已支付；预约单支付后仍需等待定时转单（B-27） */
  isPaid: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
  acceptedAt: number | null;
  departedAt: number | null;
  arrivedAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  completedAt: number | null;
  cancelledAt: number | null;
  /** 结算冻结标记：争议期间冻结（B-22） */
  settlementFrozen: boolean;
  disputeDeadlineAt: number | null;
}

/** 可变更字段白名单（仓储层据此生成动态 SQL）。 */
export interface OrderMutation {
  status?: OrderStatus;
  /** 人工修正 ASR 类别（G-27），仅 OPS 复核流程写入 */
  category?: OrderCategory;
  /** 人工确认后固定为 1，区分 ASR 原始置信度 */
  categoryConfidence?: number;
  scheduleStatus?: ScheduleStatus;
  providerId?: string | null;
  isPaid?: boolean;
  acceptedAt?: number | null;
  departedAt?: number | null;
  arrivedAt?: number | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  completedAt?: number | null;
  cancelledAt?: number | null;
  completionType?: CompletionType | null;
  completionEvidence?: string[] | null;
  priceReason?: string | null;
  settlementFrozen?: boolean;
  disputeDeadlineAt?: number | null;
  reminderSent?: boolean;
  reminderSent24h?: boolean;
  reminderSent2h?: boolean;
  actualMinutes?: number | null;
}

export interface TransitionActor {
  role: string;
  userId: string;
}

/**
 * 待接单超时项：enteredAt 为最近一次进入 PENDING_ACCEPT 的时间。
 * @rule B-11 以进入待接单时间为准判断 3 分钟无响应
 */
export interface PendingAcceptOrder {
  order: OrderRecord;
  enteredAt: number;
}

/** 订单仓储端口：domain 服务只依赖接口，infra 提供 pg 实现。 */
export interface OrderStore {
  insert(order: OrderRecord): Promise<OrderRecord>;
  findById(id: string): Promise<OrderRecord | null>;
  /** 按 eventId 查已生成订单，AutoOrder 幂等（B-17/B-05） */
  findByDeviceEventId(deviceEventId: string): Promise<OrderRecord | null>;
  appendEvent(orderId: string, status: OrderStatus, actor: string, reason?: string): Promise<void>;
  listByElderIds(elderIds: string[]): Promise<OrderRecord[]>;
  listByElder(elderId: string): Promise<OrderRecord[]>;
  listByProvider(providerId: string): Promise<OrderRecord[]>;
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
  listPendingAccept(limit?: number): Promise<OrderRecord[]>;
  listPendingConfirmErrand(limit?: number): Promise<OrderRecord[]>;
  /** 超时待接单：进入 PENDING_ACCEPT 时间早于 cutoff（B-11） */
  listPendingAcceptBefore(
    cutoff: number,
    limit: number,
    offset: number,
  ): Promise<PendingAcceptOrder[]>;
  countPendingAcceptBefore(cutoff: number): Promise<number>;
  /** ASR 低置信度：category_confidence 严格小于 threshold（G-27） */
  listByCategoryConfidenceBelow(
    threshold: number,
    limit: number,
    offset: number,
  ): Promise<OrderRecord[]>;
  countByCategoryConfidenceBelow(threshold: number): Promise<number>;
}

