import { randomUUID } from 'node:crypto';
import type { CompletionType, OrderCategory, PaidBy, ScheduleStatus } from '../../contracts';
import type { Actor, ActorRole } from '../actor';
import type { Logger } from '../../infra/logger';
import {
  assertImageContentType,
  assertEvidenceObjectKey,
  EVIDENCE_MAX_BYTES,
  EVIDENCE_URL_TTL_SECONDS,
  AUDIO_URL_TTL_SECONDS,
  type EvidenceUploadType,
} from '../../infra/oss';
import { resolveCompletionType, validateCompletion } from '../completion';
import { AppError, badRequest, conflict, forbidden, notFound, StateTransitionError } from '../errors';
import type { OrderMutation, OrderRecord, RiskLevel } from '../order';
import { filterOrderForActor, filterOrderForOpsAsrReview, filterOrderForOpsList } from '../privacy';
import { calcReferencePrice, evaluateOvertime, evaluateQuote, roundMoney } from '../pricing';
import { computeCancelRefund, validateScheduleCreate } from '../schedule';
import { assertTransition } from '../stateMachine';
import type {
  BindingStore,
  CreatePrepayCommand,
  KvPort,
  LockPort,
  NotificationPort,
  OpsStore,
  OrderStore,
  OssPort,
  PaymentPlatform,
  PaymentPort,
  PaymentStore,
  ProviderDirectory,
  ProviderSummary,
  ReviewRecord,
  ReviewStore,
  VirtualNumberPort,
} from '../ports';

/** 接单人无责拒单窗口：接单后 5 分钟内可取消并回滚抢单池。 */
const PROVIDER_CANCEL_WINDOW_MS = 5 * 60 * 1000;

/** 进入待接单超过 3 分钟仍无人接单，转人工派单（B-11）。 */
const PENDING_ACCEPT_TIMEOUT_MS = 3 * 60 * 1000;

/** 已接单超过 30 分钟仍未出发，进入运营异常预警看板。 */
const ABNORMAL_ACCEPTED_TIMEOUT_MS = 30 * 60 * 1000;

/** 到达打卡的城市级校验范围（用于识别明显跨城作弊）。 */
const CITY_CHECK_BOUNDS: Array<{
  keyword: string;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}> = [
  { keyword: '成都市', minLat: 30.0, maxLat: 31.5, minLng: 102.9, maxLng: 104.9 },
  { keyword: '北京市', minLat: 39.4, maxLat: 41.1, minLng: 115.4, maxLng: 117.5 },
  { keyword: '上海市', minLat: 30.6, maxLat: 31.9, minLng: 120.8, maxLng: 122.0 },
];

/** 到达弱信号告警阈值：低于 -80 dBm 只记录告警，不阻断打卡。 */
const BLE_RSSI_WARN_THRESHOLD = -80;

/** 到达打卡坐标；由接单人端定位后随 /arrive 提交。 */
export interface ArriveCheckinLocation {
  lat: number;
  lng: number;
}

/** 基站信息（Android TelephonyManager / iOS 近似字段），仅城市名参与城市级比对。 */
export interface NetworkCellInfo {
  mcc?: string | number;
  mnc?: string | number;
  lac?: string | number;
  cid?: string | number;
  city?: string;
}

/** 到达打卡入参：GPS + BLE 物理在场 + 可选基站多源信息。 */
export interface ArriveCheckinInput extends ArriveCheckinLocation {
  /** BLE 是否已连接并成功读取验证令牌；非 true 一律拒绝 */
  bleVerified: boolean;
  /** 连接时的 RSSI（dBm） */
  bleRssi: number;
  networkCellInfo?: NetworkCellInfo;
}

export interface CreateOrderCommand {
  /** 子女为自己下单时可省略，服务端回填为当前用户 ID */
  elderId?: string;
  category: OrderCategory;
  categoryConfidence: number;
  /** 服务任务详情：子女填写的具体任务描述 */
  serviceTask?: string;
  estimatedMinutes: number;
  difficulty: number;
  distanceKm: number;
  priceFinal?: number;
  priceReason?: string;
  paidBy?: PaidBy;
  notifiedElder: boolean;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  appointmentFee: number;
  addressRegion?: string;
  addressFull?: string;
  childNote?: string;
  displayName?: string;
  audioRef?: string;
  emergencyContact?: string;
  /** 来源设备事件 ID；唯一索引保证同一事件不重复成单 */
  deviceEventId?: string;
  /** 来源手环 deviceId（由自动成单从设备事件带入，供到达 BLE 校验） */
  elderDeviceId?: string;
  /** 语音授权位：老人求助默认 true，显式传参可覆盖 */
  elderAuthorizedVoice?: boolean;
}

export interface CompleteOrderCommand {
  completionType: CompletionType;
  actualMinutes?: number;
  medicalSummary?: string;
  reportPhotos?: string[];
  conditionNote?: string;
  itemPhoto?: string;
  completionPhoto?: string;
  /** 通用证据 key 列表；至少一张，前端上传成功后回传 */
  completionEvidence?: string[];
}

/** 子女评价：星级、标签与文字内容。 */
export interface CreateReviewCommand {
  rating: number;
  tags?: string[];
  content?: string;
}

export interface OrderServiceDeps {
  orders: OrderStore;
  bindings: BindingStore;
  providers: ProviderDirectory;
  ops: OpsStore;
  payments: PaymentStore;
  reviews: ReviewStore;
  oss: OssPort;
  payment: PaymentPort;
  virtualNumbers: VirtualNumberPort;
  locks: LockPort;
  notifications: NotificationPort;
  geoStore: KvPort;
  logger: Logger;
  now?: () => number;
  leadHours?: number;
}

/**
 * 订单应用服务：串联状态机、定价、隐私、支付、虚拟号与通知。
 * @rule B-09 状态写入统一走状态机 + 仓储 transition
 * @rule B-15 绑定关系与接单人归属在此校验
 * @rule B-19 ±5% 浮动由 domain/pricing 统一裁决
 */
export class OrderService {
  private readonly now: () => number;

  constructor(private readonly deps: OrderServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  private async orderOf(id: string): Promise<OrderRecord> {
    const order = await this.deps.orders.findById(id);
    if (!order) {
      throw notFound('ORDER_NOT_FOUND', '订单不存在');
    }
    return order;
  }

  private async requireChildBinding(actor: Actor, elderId: string): Promise<void> {
    if (actor.role !== 'CHILD') {
      return;
    }
    // 自己给自己下的单无需绑定关系
    if (elderId === actor.userId) {
      return;
    }
    const binding = await this.deps.bindings.find(elderId, actor.userId);
    if (!binding) {
      // Rule B-15: 未绑定老人不得查询/代下单
      throw forbidden('NOT_BOUND_TO_ELDER', '当前用户未绑定该老人');
    }
  }

  private async assertCanView(actor: Actor, order: OrderRecord): Promise<void> {
    switch (actor.role) {
      case 'OPS':
        return;
      case 'ELDER':
        if (order.elderId !== actor.userId) {
          throw forbidden('ORDER_FORBIDDEN', '无权查看该订单');
        }
        return;
      case 'CHILD': {
        // 自己的订单（elderId === 当前用户）直接可见
        if (order.elderId === actor.userId) {
          return;
        }
        const binding = await this.deps.bindings.find(order.elderId, actor.userId);
        if (!binding) {
          throw forbidden('ORDER_FORBIDDEN', '无权查看该订单');
        }
        return;
      }
      case 'PROVIDER':
        // 已接单订单本人可看；未指派的 PENDING_ACCEPT 抢单池订单允许查看区域级详情
        if (
          order.providerId !== actor.userId &&
          !(order.providerId === null && order.status === 'PENDING_ACCEPT')
        ) {
          // Rule B-24: 接单人只能查看自己接的单或抢单池订单
          throw forbidden('ORDER_FORBIDDEN', '无权查看该订单');
        }
        return;
      default:
        throw forbidden('ORDER_FORBIDDEN', '无权查看该订单');
    }
  }

  private async assertProviderOwner(actor: Actor, order: OrderRecord): Promise<void> {
    if (actor.role !== 'PROVIDER' || order.providerId !== actor.userId) {
      // Rule B-24: 接单归属校验，禁止越权推进他人订单
      throw forbidden('ORDER_NOT_ASSIGNED', '当前服务人员不是该订单接单人');
    }
  }

  private async present(order: OrderRecord, actor: Actor): Promise<Record<string, unknown>> {
    const view = filterOrderForActor(order, actor.role);
    if (
      actor.role === 'PROVIDER' &&
      order.providerId === actor.userId &&
      order.acceptedAt !== null
    ) {
      try {
        const virtual = await this.deps.payments.findVirtualNumber(order.id);
        if (virtual && virtual.status === 'BOUND') {
          // Rule G-24: 接单后展示虚拟号，绝不暴露老人真实号码
          view.virtualNumber = virtual.virtualNo;
        }
      } catch (error) {
        this.deps.logger.warn('读取虚拟号失败', {
          orderId: order.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    // 子女/老人/运营查看订单评价（一单一评）
    if (actor.role === 'CHILD' || actor.role === 'ELDER' || actor.role === 'OPS') {
      try {
        const review = await this.deps.reviews.findByOrderId(order.id);
        if (review) {
          view.review = review;
        }
      } catch (error) {
        this.deps.logger.warn('读取订单评价失败', {
          orderId: order.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    // 子女/老人/运营查看履约证据：把 object key 换成短期签名 URL
    if (
      (actor.role === 'CHILD' || actor.role === 'ELDER' || actor.role === 'OPS') &&
      order.completionEvidence &&
      order.completionEvidence.length > 0
    ) {
      view.completionEvidenceUrls = await Promise.all(
        order.completionEvidence.map(async (objectKey) => {
          const signed = await this.deps.oss.signedGetUrl(objectKey, 3600);
          return { objectKey, url: signed.url };
        }),
      );
    }
    return view;
  }

  private async audit(
    actor: Actor,
    action: string,
    orderId: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.deps.ops.insertAudit({
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      targetType: 'ORDER',
      targetId: orderId,
      details,
    });
  }

  /**
   * 创建/代下单。
   * @rule G-22 代下单必须勾选已告知老人，并记录时间与操作人
   * @rule G-31 无子女绑定走老人自付 + 紧急联系人
   * @rule G-30 各子女独立成单
   */
  async createOrder(actor: Actor, input: CreateOrderCommand): Promise<Record<string, unknown>> {
    if (actor.role !== 'CHILD' && actor.role !== 'ELDER' && actor.role !== 'OPS') {
      throw forbidden('ORDER_CREATE_FORBIDDEN', '当前角色不能创建订单');
    }
    const requestedElderId = input.elderId?.trim() || undefined;
    // 子女不传 elderId 或传自己的 ID 时，视为“为自己下单”
    const isSelfOrder =
      actor.role === 'CHILD' &&
      (requestedElderId === undefined || requestedElderId === actor.userId);
    const elderId =
      actor.role === 'CHILD'
        ? isSelfOrder
          ? actor.userId
          : requestedElderId
        : actor.role === 'ELDER'
          ? requestedElderId ?? actor.userId
          : requestedElderId;
    if (!elderId) {
      throw badRequest('ELDER_ID_REQUIRED', '缺少老人 ID');
    }
    if (actor.role === 'CHILD' && !isSelfOrder && input.notifiedElder !== true) {
      // Rule G-22: 代下单必须勾选已告知老人；自己给自己下单无需告知
      throw badRequest('NOTIFIED_ELDER_REQUIRED', '代下单必须勾选已告知老人');
    }
    let childId: string | null = null;
    // 老人本人求助的订单默认开启语音，子女侧可直接查看；显式传参可覆盖
    let voiceAuthorized = actor.role === 'ELDER' ? input.elderAuthorizedVoice !== false : false;
    if (actor.role === 'CHILD') {
      childId = actor.userId;
      if (isSelfOrder) {
        voiceAuthorized = true;
      } else {
        const binding = await this.deps.bindings.find(elderId, actor.userId);
        if (!binding) {
          throw forbidden('NOT_BOUND_TO_ELDER', '当前用户未绑定该老人');
        }
        // Rule G-18: 语音授权以绑定关系为准，请求体不可伪造
        voiceAuthorized = binding.voiceAuthorized;
      }
    }
    if (actor.role === 'ELDER' && actor.userId !== elderId) {
      throw forbidden('ORDER_FORBIDDEN', '老人只能为自己下单');
    }

    const hasBinding = isSelfOrder
      ? true
      : await this.deps.bindings.elderHasAnyBinding(elderId);
    const emergency = hasBinding
      ? null
      : await this.deps.providers.findEmergencyProvider(input.addressRegion ?? null);
    // Rule G-31: 无子女绑定时老人自付，并指定紧急联系人作为服务方
    const paidBy: PaidBy = isSelfOrder
      ? 'CHILD'
      : hasBinding
        ? (input.paidBy ?? (childId ? 'CHILD' : 'ELDER'))
        : 'ELDER';
    const serviceProvider = hasBinding
      ? null
      : emergency?.id ?? (input.emergencyContact ? `emergency:${input.emergencyContact}` : null);

    const priceRef = calcReferencePrice({
      difficulty: input.difficulty,
      estimatedMinutes: input.estimatedMinutes,
      distanceKm: input.distanceKm,
    });
    const requestedFinal = input.priceFinal ?? priceRef;
    const quote = evaluateQuote({
      role: actor.role,
      priceRef,
      priceFinal: requestedFinal,
      reason: input.priceReason,
    });
    if (!quote.allowed) {
      if (quote.code === 'ELDER_PRICE_IMMUTABLE') {
        // Rule G-21: 老人端不可浮动，直接拒绝改价
        throw badRequest('ELDER_PRICE_IMMUTABLE', '老人端不可调整价格');
      }
      // Rule G-21: 超出 ±5% 必须理由并进运营审核
      throw badRequest('PRICE_REASON_REQUIRED', '出价超出参考价 ±5%，必须填写理由');
    }
    const priceFinal = roundMoney(requestedFinal);

    const scheduleCheck = validateScheduleCreate({
      scheduleType: input.scheduleType,
      scheduledStartTime: input.scheduledStartTime ?? null,
      scheduledEndTime: input.scheduledEndTime ?? null,
      now: this.now(),
    });
    if (!scheduleCheck.ok) {
      throw badRequest(scheduleCheck.code ?? 'SCHEDULE_INVALID', scheduleCheck.message ?? '预约时间非法');
    }
    const scheduleStatus: ScheduleStatus =
      input.scheduleType === 'SCHEDULED' ? 'SCHEDULED' : 'PENDING_ACCEPT';
    const now = this.now();

    const order: OrderRecord = {
      id: `ord_${randomUUID()}`,
      deviceEventId: input.deviceEventId ?? null,
      elderDeviceId: input.elderDeviceId ?? null,
      elderId,
      childId,
      providerId: serviceProvider,
      status: 'PENDING_PAY',
      category: input.category,
      categoryConfidence: input.categoryConfidence,
      serviceTask: input.serviceTask?.trim() || null,
      priceRef,
      priceFinal,
      priceReason: quote.requiresReview ? (input.priceReason ?? null) : null,
      paidBy,
      elderAuthorizedVoice: voiceAuthorized,
      notifiedElder: actor.role === 'CHILD' ? !isSelfOrder : input.notifiedElder,
      // 为自己下单不存在“告知老人”环节，相关字段保持为空
      notifiedAt: actor.role === 'CHILD' && !isSelfOrder ? now : null,
      notifiedBy: actor.role === 'CHILD' && !isSelfOrder ? actor.userId : null,
      completionType: null,
      completionEvidence: null,
      completionNote: null,
      scheduleType: input.scheduleType,
      scheduledStartTime: input.scheduledStartTime ?? null,
      scheduledEndTime: input.scheduledEndTime ?? null,
      scheduleStatus,
      reminderSent: false,
      reminderSent24h: false,
      reminderSent2h: false,
      appointmentFee: input.appointmentFee,
      estimatedMinutes: input.estimatedMinutes,
      actualMinutes: null,
      difficulty: input.difficulty,
      distanceKm: input.distanceKm,
      addressFull: input.addressFull ?? null,
      addressRegion: input.addressRegion ?? null,
      audioRef: input.audioRef ?? null,
      asrText: null,
      childNote: input.childNote ?? null,
      displayName: input.displayName ?? null,
      isPaid: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
      acceptedAt: null,
      departedAt: null,
      arrivedAt: null,
      startedAt: null,
      finishedAt: null,
      completedAt: null,
      cancelledAt: null,
      settlementFrozen: false,
      disputeDeadlineAt: null,
    };
    const created = await this.deps.orders.insert(order);

    if (quote.requiresReview) {
      await this.deps.ops.insertReview({
        source: 'PRICE_REVIEW',
        refId: created.id,
        category: created.category,
        confidence: created.categoryConfidence,
        payload: {
          priceRef: created.priceRef,
          priceFinal: created.priceFinal,
          reason: input.priceReason ?? null,
        },
      });
    }

    return {
      ...(await this.present(created, actor)),
      priceRef: created.priceRef,
      priceFinal: created.priceFinal,
      reviewRequired: quote.requiresReview,
    };
  }

  /** 列表：子女看绑定老人的全部订单，服务方看自己的订单，运营看全部。 */
  async listOrders(
    actor: Actor,
    requestedRole?: ActorRole,
    city?: string,
  ): Promise<Record<string, unknown>[]> {
    const role = requestedRole ?? actor.role;
    if (role !== actor.role && actor.role !== 'OPS') {
      throw forbidden('ROLE_FORBIDDEN', '无权以其他角色查询订单');
    }
    const viewActor: Actor = { role, userId: actor.userId };
    let orders: OrderRecord[] = [];
    switch (role) {
      case 'CHILD': {
        const bindings = await this.deps.bindings.listByChild(actor.userId);
        const elderIds = new Set(bindings.map((item) => item.elderId));
        // 自己给自己下的单：受益人 elderId 就是当前用户
        elderIds.add(actor.userId);
        orders = await this.deps.orders.listByElderIds([...elderIds]);
        break;
      }
      case 'ELDER':
        orders = await this.deps.orders.listByElder(actor.userId);
        break;
      case 'PROVIDER': {
        const assigned = await this.deps.orders.listByProvider(actor.userId, city);
        // 抢单池：未指派且处于 PENDING_ACCEPT 的订单，仅展示区域级地址（B-23）
        const pool = (await this.deps.orders.listPendingAccept(200, city)).filter(
          (order) => order.providerId === null,
        );
        const seen = new Set(assigned.map((order) => order.id));
        orders = [...assigned, ...pool.filter((order) => !seen.has(order.id))];
        break;
      }
      case 'OPS':
        orders = await this.deps.orders.listAll();
        break;
    }
    const cityKeyword = city?.trim();
    if (cityKeyword) {
      // 区域派单：城市/区域关键字匹配地址，接单人默认只看自己所在区域
      orders = orders.filter((order) =>
        `${order.addressRegion ?? ''} ${order.addressFull ?? ''}`.includes(cityKeyword),
      );
    }
    return Promise.all(orders.map((order) => this.present(order, viewActor)));
  }

  async getOrder(actor: Actor, id: string): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    await this.assertCanView(actor, order);
    return this.present(order, actor);
  }

  /**
   * 异常预警：已接单超过 30 分钟仍未出发（ACCEPTED）。
   * @rule V2 异常预警看板
   */
  async listAbnormalOrders(actor: Actor): Promise<Record<string, unknown>[]> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可查看异常预警');
    }
    const now = this.now();
    const cutoff = now - ABNORMAL_ACCEPTED_TIMEOUT_MS;
    const rows = await this.deps.orders.listAbnormalAcceptedBefore(cutoff, 100);
    return rows.map((order) => ({
      ...filterOrderForOpsList(order),
      providerId: order.providerId,
      acceptedAt: order.acceptedAt,
      stalledMinutes: order.acceptedAt
        ? Math.max(0, Math.floor((now - order.acceptedAt) / 60000))
        : 0,
    }));
  }

  /** 运营提醒接单人尽快出发（通知 + 审计）。 */
  async remindProvider(actor: Actor, id: string): Promise<{ ok: true }> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可提醒接单人');
    }
    const order = await this.orderOf(id);
    if (order.status !== 'ACCEPTED') {
      throw conflict('ORDER_NOT_ACCEPTED', '仅已接单未出发的订单可提醒');
    }
    await this.deps.notifications.send(id, 'PROVIDER_REMIND', {
      orderId: id,
      providerId: order.providerId,
      message: '订单已接单较久，请尽快出发',
    });
    await this.audit(actor, 'ABNORMAL_REMIND', id, { providerId: order.providerId });
    return { ok: true };
  }

  /** 运营强制取消异常订单（退款/释放虚拟号/通知）。 */
  async forceCancelAbnormal(
    actor: Actor,
    id: string,
    reason?: string,
  ): Promise<Record<string, unknown>> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可强制取消');
    }
    const order = await this.orderOf(id);
    if (order.status !== 'ACCEPTED') {
      throw conflict('ORDER_NOT_ACCEPTED', '仅已接单未出发的订单可强制取消');
    }
    const now = this.now();
    const updated = await this.deps.orders.transition(
      id,
      'CANCELLED',
      { cancelledAt: now },
      actor,
      reason ?? 'ABNORMAL_FORCE_CANCEL',
    );
    if (order.isPaid) {
      try {
        await this.deps.payment.refund(
          id,
          roundMoney(order.priceFinal + order.appointmentFee),
          'ABNORMAL_FORCE_CANCEL',
        );
      } catch (error) {
        this.deps.logger.warn('异常订单强制取消失败', {
          orderId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.releaseVirtualNumber(id);
    await this.audit(actor, 'ABNORMAL_FORCE_CANCEL', id, { reason: reason ?? null });
    await this.deps.notifications.send(id, 'CANCELLED', {
      orderId: id,
      reason: reason ?? 'ABNORMAL_FORCE_CANCEL',
    });
    return this.present(updated, actor);
  }

  /**
   * 超时待接单列表（人工派单）。
   * @rule B-11 进入 PENDING_ACCEPT 超过 3 分钟仍无人接单，转人工派单
   * @rule G-19 列表不批量下发语音原声与 ASR 全文
   */
  async listTimeoutOrders(
    actor: Actor,
    page: number,
    pageSize: number,
  ): Promise<{
    items: Record<string, unknown>[];
    page: number;
    pageSize: number;
    total: number;
  }> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可查看超时派单');
    }
    const now = this.now();
    const cutoff = now - PENDING_ACCEPT_TIMEOUT_MS;
    const offset = (page - 1) * pageSize;
    const [rows, total] = await Promise.all([
      this.deps.orders.listPendingAcceptBefore(cutoff, pageSize, offset),
      this.deps.orders.countPendingAcceptBefore(cutoff),
    ]);
    return {
      items: rows.map(({ order, enteredAt }) => ({
        ...filterOrderForOpsList(order),
        // 运营需要知道「已等待多久」，避免再次错过 3 分钟窗口
        enteredPendingAcceptAt: enteredAt,
        timeoutMinutes: Math.max(0, Math.floor((now - enteredAt) / 60000)),
      })),
      page,
      pageSize,
      total,
    };
  }

  /**
   * 人工指派接单人。
   * @rule B-09 状态迁移统一走状态机，禁止路由直接改状态
   * @rule B-10 复用 order:<id>:accept 锁（TTL 5s，SETNX），防人工指派与抢单并发
   * @rule B-22 人工派单必须写审计日志，记录操作人与目标接单人
   */
  async assignOrder(
    actor: Actor,
    id: string,
    providerId: string,
  ): Promise<Record<string, unknown>> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可人工派单');
    }
    // 与接单人抢单共用锁 key：人工指派和抢单只能有一个成功
    let lock: Awaited<ReturnType<LockPort['acquire']>> | null = null;
    try {
      lock = await this.deps.locks.acquire(`order:${id}:accept`, 5);
      if (!lock.acquired) {
        throw conflict('ORDER_ASSIGN_LOCKED', '该订单正在被其他操作处理，请稍后重试');
      }
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      // 锁不可用（无 Redis）时降级：仓储 transition 使用 SELECT ... FOR UPDATE + 状态断言兜底
      this.deps.logger.warn('人工派单获取锁失败，降级为数据库条件迁移', {
        orderId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      lock = null;
    }
    try {
      const order = await this.orderOf(id);
      if (order.status !== 'PENDING_ACCEPT') {
        // PENDING_PAY 未支付、ACCEPTED 已接单等一律拒绝，避免绕过支付/重复指派
        throw conflict('ORDER_NOT_PENDING_ACCEPT', '仅待接单状态的订单可人工指派');
      }
      const provider = await this.deps.providers.findById(providerId);
      if (!provider) {
        throw notFound('PROVIDER_NOT_FOUND', '接单人不存在');
      }
      // Rule B-22: 只允许指派在线接单人，避免把订单推给离线服务方
      if (provider.online !== true) {
        throw conflict('PROVIDER_OFFLINE', '接单人当前不在线，无法指派');
      }
      const now = this.now();
      const updated = await this.deps.orders.transition(
        id,
        'ACCEPTED',
        { providerId, acceptedAt: now },
        actor,
        'MANUAL_ASSIGN',
      );
      await this.audit(actor, 'MANUAL_ASSIGN', id, { providerId });
      try {
        // 通知失败不阻塞派单结果，运营可在列表中看到已接单
        await this.deps.notifications.send(id, 'ACCEPTED', {
          orderId: id,
          providerId,
          assignedBy: actor.userId,
        });
      } catch (error) {
        this.deps.logger.warn('人工派单通知失败', {
          orderId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return this.present(updated, actor);
    } finally {
      // Rule B-10: 释放锁时校验 token，TTL 5s 兜底防止死锁
      if (lock) {
        await lock.release();
      }
    }
  }

  /**
   * ASR 低置信度订单复核列表。
   * @rule G-27 category_confidence 低于阈值必须人工复核
   * @rule G-19 ASR 全文仅运营可见，且每次访问写审计
   */
  async listLowConfidenceOrders(
    actor: Actor,
    threshold: number,
    page: number,
    pageSize: number,
  ): Promise<{
    items: Record<string, unknown>[];
    page: number;
    pageSize: number;
    total: number;
  }> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可查看语音复核队列');
    }
    const offset = (page - 1) * pageSize;
    const [orders, total] = await Promise.all([
      this.deps.orders.listByCategoryConfidenceBelow(threshold, pageSize, offset),
      this.deps.orders.countByCategoryConfidenceBelow(threshold),
    ]);
    const items: Record<string, unknown>[] = [];
    for (const order of orders) {
      // Rule G-19: 每返回一条 ASR 原文都留痕，便于事后追溯谁查看过
      await this.audit(actor, 'VIEW_ASR', order.id, { asrConfidence: threshold });
      items.push(filterOrderForOpsAsrReview(order));
    }
    return { items, page, pageSize, total };
  }

  /**
   * 人工修正 ASR 类别并重新进入派单池。
   * @rule G-27 人工确认后置信度固定为 1，后续不再触发复核
   * @rule B-09 状态只经状态机迁移（PENDING_PAY -> PENDING_ACCEPT）
   * @rule B-22 类别变更、操作人、旧值全部写入审计
   */
  async updateCategory(
    actor: Actor,
    id: string,
    input: { category: OrderRecord['category']; operatorId: string },
  ): Promise<Record<string, unknown>> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可修正订单类别');
    }
    if (input.operatorId !== actor.userId) {
      // 防冒用：请求体 operatorId 必须与 JWT 身份一致
      throw forbidden('OPERATOR_MISMATCH', '操作人与当前登录身份不一致');
    }
    const order = await this.orderOf(id);
    if (order.status !== 'PENDING_PAY' && order.status !== 'PENDING_ACCEPT') {
      throw conflict('CATEGORY_UPDATE_NOT_ALLOWED', '仅待支付或待接单订单可修正类别并重新派单');
    }
    let updated: OrderRecord;
    if (order.status === 'PENDING_PAY') {
      // 未支付订单需先进入待接单才可被派单；状态机允许 PENDING_PAY -> PENDING_ACCEPT
      updated = await this.deps.orders.transition(
        id,
        'PENDING_ACCEPT',
        { category: input.category, categoryConfidence: 1, providerId: null },
        actor,
        'CATEGORY_REVIEW',
      );
    } else {
      // 已在待接单：保持状态，仅刷新类别/置信度并清空旧接单人
      updated = await this.deps.orders.update(id, {
        category: input.category,
        categoryConfidence: 1,
        providerId: null,
      });
      // update 不写事件流，这里补一条便于派单时间线追溯
      await this.deps.orders.appendEvent(
        id,
        'PENDING_ACCEPT',
        `${actor.role}:${actor.userId}`,
        'CATEGORY_REVIEW',
      );
    }
    // 重新广播：dispatch_pool 对 order_id 唯一，重复提交天然幂等
    await this.deps.ops.insertDispatchPool(id, 'CATEGORY_REVIEW_REQUEUE');
    await this.audit(actor, 'UPDATE_CATEGORY', id, {
      oldCategory: order.category,
      newCategory: input.category,
      operatorId: input.operatorId,
    });
    return this.present(updated, actor);
  }

  /**
   * 在线接单人列表（人工派单）。
   * @rule G-27 缺失字段返回 null，不伪造评分/服务区域
   */
  async listProviders(actor: Actor): Promise<ProviderSummary[]> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可查看接单人列表');
    }
    return this.deps.providers.listOnline();
  }

  /** 取消订单并按预约规则退款。 */
  async cancelOrder(
    actor: Actor,
    id: string,
    reason?: string,
  ): Promise<{ order: Record<string, unknown>; refund: ReturnType<typeof computeCancelRefund> }> {
    const order = await this.orderOf(id);
    if (actor.role === 'CHILD') {
      await this.requireChildBinding(actor, order.elderId);
    } else if (actor.role === 'ELDER') {
      if (order.elderId !== actor.userId) {
        throw forbidden('ORDER_FORBIDDEN', '老人只能取消自己的订单');
      }
    } else if (actor.role !== 'OPS') {
      throw forbidden('ORDER_FORBIDDEN', '当前角色不能取消订单');
    }
    const now = this.now();
    const departed = ['DEPARTED', 'ARRIVED', 'IN_SERVICE'].includes(order.status);
    const refund = computeCancelRefund({
      amountPaid: roundMoney(order.priceFinal + order.appointmentFee),
      scheduledStartTime: order.scheduledStartTime,
      now,
      departed,
      visitFee: 30,
    });
    const updated = await this.deps.orders.transition(
      id,
      'CANCELLED',
      { cancelledAt: now },
      actor,
      reason,
    );
    if (order.isPaid && refund.refundAmount > 0) {
      try {
        // Rule G-35: 退款金额与预约取消规则一致
        await this.deps.payment.refund(id, refund.refundAmount, reason ?? 'USER_CANCEL');
      } catch (error) {
        this.deps.logger.warn('退款失败，转人工处理', {
          orderId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.releaseVirtualNumber(id);
    await this.audit(actor, 'ORDER_CANCELLED', id, { reason: reason ?? null, refund });
    await this.deps.notifications.send(id, 'CANCELLED', {
      orderId: id,
      refundAmount: refund.refundAmount,
    });
    return { order: await this.present(updated, actor), refund };
  }

  /**
   * 支付预下单：按终端返回不同调起参数 + outTradeNo。
   * @rule M-06 订单归属与可支付状态在服务层校验，支付结果只由回调推进
   */
  async payPrepay(
    actor: Actor,
    id: string,
    openid?: string,
    platform: PaymentPlatform = 'MINIPROGRAM',
  ): Promise<{
    orderId: string;
    amount: number;
    outTradeNo: string;
    platform: PaymentPlatform;
    prepay?: Record<string, unknown>;
    mweb_url?: string;
    appid?: string;
    partnerid?: string;
    prepayid?: string;
    package?: string;
    noncestr?: string;
    timestamp?: string;
    sign?: string;
  }> {
    const order = await this.orderOf(id);
    if (actor.role === 'CHILD') {
      await this.requireChildBinding(actor, order.elderId);
    } else if (actor.role === 'ELDER') {
      if (order.elderId !== actor.userId) {
        throw forbidden('ORDER_FORBIDDEN', '只能支付自己的订单');
      }
    } else if (actor.role !== 'OPS') {
      throw forbidden('ORDER_FORBIDDEN', '当前角色不能支付');
    }
    if (order.status !== 'PENDING_PAY') {
      throw conflict('ORDER_NOT_PAYABLE', '订单当前状态不可支付');
    }
    if (order.isPaid) {
      throw conflict('ORDER_ALREADY_PAID', '订单已支付');
    }
    const amount = roundMoney(order.priceFinal + order.appointmentFee);
    if (amount <= 0) {
      throw badRequest('ORDER_AMOUNT_INVALID', '订单金额必须大于 0');
    }
    const command: CreatePrepayCommand = { orderId: id, amount, openid, platform };
    const prepay = await this.deps.payment.createPrepay(command);
    await this.deps.payments.insertPayment({
      outTradeNo: prepay.outTradeNo,
      orderId: id,
      amount,
      status: 'CREATED',
    });
    const base = {
      orderId: id,
      amount,
      outTradeNo: prepay.outTradeNo,
      platform: prepay.platform,
    };
    // 小程序侧仍消费 prepay 包裹对象（与 wx.requestPayment 入参一致）
    if (prepay.platform === 'MINIPROGRAM') {
      return {
        ...base,
        prepay: {
          timeStamp: prepay.timeStamp,
          nonceStr: prepay.nonceStr,
          package: prepay.package,
          signType: prepay.signType,
          paySign: prepay.paySign,
        },
      };
    }
    // H5 返回收银台跳转地址，APP 返回三方 SDK 调起参数
    if (prepay.platform === 'H5') {
      return { ...base, mweb_url: prepay.mweb_url };
    }
    return {
      ...base,
      appid: prepay.appid,
      partnerid: prepay.partnerid,
      prepayid: prepay.prepayid,
      package: prepay.package,
      noncestr: prepay.noncestr,
      timestamp: prepay.timestamp,
      sign: prepay.sign,
    };
  }

  /**
   * 支付成功回调（由 Mock/真实支付适配器调用）。
   * @rule B-14 同一 outTradeNo 幂等，重复回调不重复推进状态
   */
  async onPaymentSuccess(orderId: string): Promise<void> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      this.deps.logger.warn('支付回调订单不存在', { orderId });
      return;
    }
    const now = this.now();
    let payment: Awaited<ReturnType<PaymentStore['findLatestPaymentByOrder']>> = null;
    try {
      payment = await this.deps.payments.findLatestPaymentByOrder(orderId);
    } catch (error) {
      this.deps.logger.warn('读取支付记录失败', {
        orderId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (payment && payment.status === 'PAID') {
      this.deps.logger.info('支付回调重复，已忽略', { orderId, outTradeNo: payment.outTradeNo });
      return;
    }
    if (payment) {
      try {
        await this.deps.payments.updatePaymentStatus(payment.outTradeNo, 'PAID', { paidAt: now });
      } catch (error) {
        this.deps.logger.warn('更新支付记录失败', {
          orderId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (order.scheduleType === 'SCHEDULED') {
      // 预约单支付后仅标记已支付，等待定时任务提前 24h 转单（B-27）
      if (!order.isPaid) {
        await this.deps.orders.update(orderId, { isPaid: true });
      }
      return;
    }
    try {
      const updated = await this.deps.orders.transition(
        orderId,
        'PENDING_ACCEPT',
        { isPaid: true },
        { role: 'SYSTEM', userId: 'payment' },
      );
      await this.deps.notifications.send(orderId, 'PENDING_ACCEPT', {
        orderId,
        category: updated.category,
      });
    } catch (error) {
      if (error instanceof StateTransitionError) {
        // 已经推进过（并发重复回调），仅补齐 is_paid
        await this.deps.orders.update(orderId, { isPaid: true }).catch(() => undefined);
        this.deps.logger.info('支付回调重复，状态已推进', { orderId });
        return;
      }
      throw error;
    }
  }

  /**
   * 接单：Redis 锁防并发，接单人归属/预约放行校验。
   * @rule B-10 lock key=order:<id>:accept，TTL=5s，SETNX，防重复接单
   * @rule B-24 接单人只能接自己可接的订单
   */
  async acceptOrder(actor: Actor, id: string): Promise<Record<string, unknown>> {
    if (actor.role !== 'PROVIDER') {
      throw forbidden('ORDER_ACCEPT_FORBIDDEN', '仅服务人员可接单');
    }
    const lock = await this.deps.locks.acquire(`order:${id}:accept`, 5);
    if (!lock.acquired) {
      throw conflict('ORDER_ACCEPT_LOCKED', '该订单正在被其他服务人员接单');
    }
    try {
      const order = await this.orderOf(id);
      if (order.providerId !== null && order.providerId !== actor.userId) {
        throw forbidden('NOT_ASSIGNED_PROVIDER', '该订单已指定其他服务人员');
      }
      if (order.scheduleType === 'SCHEDULED' && order.scheduleStatus !== 'PENDING_ACCEPT') {
        throw conflict('SCHEDULE_NOT_RELEASED', '预约单尚未进入抢单池');
      }
      if (order.status !== 'PENDING_ACCEPT') {
        // Rule B-09: 非待接单状态执行接单，状态机抛 409
        assertTransition(order.status, 'ACCEPTED');
      }
      const now = this.now();
      const patch: OrderMutation = { providerId: actor.userId, acceptedAt: now };
      if (order.scheduleType === 'SCHEDULED') {
        patch.scheduleStatus = 'ACCEPTED';
      }
      const updated = await this.deps.orders.transition(id, 'ACCEPTED', patch, actor);
      await this.bindVirtualNumber(updated);
      await this.deps.notifications.send(id, 'ACCEPTED', {
        orderId: id,
        providerId: actor.userId,
      });
      return this.present(updated, actor);
    } finally {
      // Rule B-10: 释放锁（校验 token），TTL 5s 兜底
      await lock.release();
    }
  }

  async departOrder(actor: Actor, id: string): Promise<Record<string, unknown>> {
    return this.providerTransition(actor, id, 'DEPARTED', { departedAt: this.now() });
  }

  /**
   * 到达打卡：BLE 物理在场是硬门槛；RSSI 弱仅告警；基站城市与订单城市
   * 明显不一致时标记 HIGH_RISK 并进入运营人工复核池。
   * @rule B-23 打卡坐标落审计，便于异常追溯与轨迹风控
   */
  async arriveOrder(
    actor: Actor,
    id: string,
    checkin: ArriveCheckinInput,
  ): Promise<Record<string, unknown>> {
    // 1) BLE 物理在场：接单人必须已连接手环并成功读取验证令牌
    if (checkin.bleVerified !== true) {
      throw badRequest('BLE_NOT_VERIFIED', '未检测到设备蓝牙信号，无法完成到达打卡');
    }
    const order = await this.orderOf(id);
    // 2) 保留 GPS 城市级强校验（明显跨城直接拒绝）
    this.assertArriveCity(order, checkin);

    // 3) 弱信号只告警，不阻断打卡（阈值 -80 dBm）
    if (checkin.bleRssi < BLE_RSSI_WARN_THRESHOLD) {
      this.deps.logger.warn('BLE_RSSI_WEAK', {
        orderId: id,
        bleRssi: checkin.bleRssi,
        threshold: BLE_RSSI_WARN_THRESHOLD,
      });
    }

    // 4) 多源交叉验证：基站解析城市 vs 订单地址城市
    const risk = this.evaluateArriveRisk(order, checkin);
    const mutation: OrderMutation = { arrivedAt: this.now() };
    if (risk.highRisk) {
      mutation.riskLevel = 'HIGH_RISK';
    }
    const updated = await this.providerTransition(actor, id, 'ARRIVED', mutation);

    // 5) 打卡证据落审计（含 BLE 与基站信息，便于事后复核）
    await this.deps.ops.insertAudit({
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'ARRIVE_CHECKIN',
      targetType: 'ORDER',
      targetId: id,
      details: {
        lat: checkin.lat,
        lng: checkin.lng,
        addressRegion: order.addressRegion,
        bleVerified: checkin.bleVerified,
        bleRssi: checkin.bleRssi,
        networkCellInfo: checkin.networkCellInfo ?? null,
        riskLevel: risk.highRisk ? 'HIGH_RISK' : 'NORMAL',
        riskReason: risk.reason,
      },
    });

    // 6) 高风险订单进入运营人工复核池（source+refId 唯一，天然幂等）
    if (risk.highRisk) {
      await this.deps.ops.insertReview({
        source: 'ARRIVE_RISK',
        refId: id,
        status: 'HIGH_RISK',
        payload: {
          orderId: id,
          orderCity: risk.orderCity,
          cellCity: risk.cellCity,
          bleRssi: checkin.bleRssi,
          networkCellInfo: checkin.networkCellInfo ?? null,
        },
      });
      await this.deps.ops.insertAudit({
        actorId: 'SYSTEM',
        actorRole: 'SYSTEM',
        action: 'ARRIVE_RISK_FLAGGED',
        targetType: 'ORDER',
        targetId: id,
        details: { orderCity: risk.orderCity, cellCity: risk.cellCity },
      });
      this.deps.logger.warn('ARRIVE_RISK_HIGH', {
        orderId: id,
        orderCity: risk.orderCity,
        cellCity: risk.cellCity,
      });
    }
    return updated;
  }

  /**
   * 多源风险判定（Mock）：仅当基站城市与订单城市都能识别且不一致时判高风险。
   * 缺少任一城市信息时不误判，避免误伤。
   */
  private evaluateArriveRisk(
    order: OrderRecord,
    checkin: ArriveCheckinInput,
  ): {
    highRisk: boolean;
    reason: string | null;
    orderCity: string | null;
    cellCity: string | null;
  } {
    const orderCity = this.detectCity(order.addressRegion ?? order.addressFull ?? '');
    const cellCity = this.detectCity(checkin.networkCellInfo?.city ?? '');
    if (orderCity && cellCity && orderCity !== cellCity) {
      return { highRisk: true, reason: 'CELL_CITY_MISMATCH', orderCity, cellCity };
    }
    return { highRisk: false, reason: null, orderCity, cellCity };
  }

  /** 从文本中识别已知城市关键字；识别不到返回 null。 */
  private detectCity(text: string): string | null {
    if (!text) {
      return null;
    }
    const matched = CITY_CHECK_BOUNDS.find((item) => text.includes(item.keyword));
    return matched ? matched.keyword : null;
  }

  /** 订单城市已知时，校验打卡坐标是否落在该城市范围内。 */
  private assertArriveCity(order: OrderRecord, location: ArriveCheckinLocation): void {
    const region = order.addressRegion ?? order.addressFull ?? '';
    const bounds = CITY_CHECK_BOUNDS.find((item) => region.includes(item.keyword));
    if (!bounds) {
      return;
    }
    const outOfRange =
      location.lat < bounds.minLat ||
      location.lat > bounds.maxLat ||
      location.lng < bounds.minLng ||
      location.lng > bounds.maxLng;
    if (outOfRange) {
      throw badRequest('ARRIVE_LOCATION_MISMATCH', '打卡位置与订单城市不一致，请开启定位后重试');
    }
  }

  async startOrder(actor: Actor, id: string): Promise<Record<string, unknown>> {
    return this.providerTransition(actor, id, 'IN_SERVICE', { startedAt: this.now() });
  }

  /**
   * 接单人无责拒单：接单后 5 分钟内可取消，订单回滚至抢单池。
   * @rule V2 双向取消：取消原因写入事件流与审计，不计接单人违规
   */
  async cancelByProvider(actor: Actor, id: string, reason: string): Promise<Record<string, unknown>> {
    if (actor.role !== 'PROVIDER') {
      throw forbidden('ORDER_CANCEL_FORBIDDEN', '仅接单人可以取消订单');
    }
    const order = await this.orderOf(id);
    await this.assertProviderOwner(actor, order);
    if (order.status !== 'ACCEPTED') {
      throw conflict('PROVIDER_CANCEL_NOT_ALLOWED', '当前状态不允许接单人取消');
    }
    if (this.now() - (order.acceptedAt ?? 0) > PROVIDER_CANCEL_WINDOW_MS) {
      throw badRequest('PROVIDER_CANCEL_EXPIRED', '接单超过 5 分钟，无法无责取消');
    }
    const updated = await this.deps.orders.transition(
      id,
      'PENDING_ACCEPT',
      {
        providerId: null,
        acceptedAt: null,
        // 预约单回滚到待放号状态，避免预约时间被锁死
        scheduleStatus: order.scheduleType === 'SCHEDULED' ? 'SCHEDULED' : 'PENDING_ACCEPT',
      },
      actor,
      reason,
    );
    // 释放虚拟号，避免解绑后仍可回拨
    await this.deps.payments.releaseVirtualNumber(id).catch(() => false);
    await this.deps.notifications.send(id, 'PENDING_ACCEPT', {
      orderId: id,
      reason,
      releasedBy: actor.userId,
    });
    await this.audit(actor, 'PROVIDER_CANCEL', id, { reason });
    return this.present(updated, actor);
  }

  /**
   * 子女评价：订单完成后一单一评。
   * @rule V2 评价体系：rating 1-5，标签与文字可选
   */
  async reviewOrder(
    actor: Actor,
    id: string,
    input: CreateReviewCommand,
  ): Promise<ReviewRecord> {
    if (actor.role !== 'CHILD') {
      throw forbidden('ORDER_REVIEW_FORBIDDEN', '仅子女可评价订单');
    }
    const order = await this.orderOf(id);
    await this.assertCanView(actor, order);
    if (order.status !== 'COMPLETED') {
      throw badRequest('REVIEW_NOT_ALLOWED', '订单完成后才能评价');
    }
    if (!order.providerId) {
      throw badRequest('REVIEW_PROVIDER_MISSING', '订单缺少接单人，无法评价');
    }
    const existing = await this.deps.reviews.findByOrderId(id);
    if (existing) {
      throw conflict('REVIEW_EXISTS', '该订单已评价');
    }
    const review = await this.deps.reviews.insert({
      id: `rev_${randomUUID()}`,
      orderId: id,
      providerId: order.providerId,
      childId: order.childId ?? actor.userId,
      rating: input.rating,
      tags: input.tags ?? [],
      content: input.content?.trim() || null,
      createdAt: this.now(),
    });
    await this.audit(actor, 'ORDER_REVIEWED', id, {
      reviewId: review.id,
      rating: review.rating,
    });
    return review;
  }

  private async providerTransition(
    actor: Actor,
    id: string,
    to: 'DEPARTED' | 'ARRIVED' | 'IN_SERVICE',
    mutation: OrderMutation,
  ): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    await this.assertProviderOwner(actor, order);
    // Rule B-09: 状态机集中断言，非法跳转 409
    const updated = await this.deps.orders.transition(id, to, mutation, actor);
    await this.deps.notifications.send(id, to, { orderId: id });
    return this.present(updated, actor);
  }

  /**
   * 完成履约：按类别校验证据。
   * @rule B-20/B-21 陪诊/跑腿完成条件
   */
  async completeOrder(
    actor: Actor,
    id: string,
    input: CompleteOrderCommand,
  ): Promise<{ order: Record<string, unknown>; overtime: Record<string, unknown> | null }> {
    const order = await this.orderOf(id);
    await this.assertProviderOwner(actor, order);
    const completionType = input.completionType ?? resolveCompletionType(order.category);
    const check = validateCompletion({
      completionType,
      medicalSummary: input.medicalSummary,
      reportPhotos: input.reportPhotos,
      conditionNote: input.conditionNote,
      itemPhoto: input.itemPhoto,
      completionPhoto: input.completionPhoto,
    });
    if (!check.ok) {
      // Rule G-28: 缺项直接拒绝，返回缺失清单
      throw new AppError(400, 'COMPLETION_EVIDENCE_MISSING', '完成证据不足', {
        missing: check.missing,
      });
    }
    const evidenceKeys = [
      ...new Set(
        [
          ...(input.completionEvidence ?? []),
          ...(input.reportPhotos ?? []),
          input.itemPhoto,
          input.completionPhoto,
        ].filter((key): key is string => typeof key === 'string' && key.length > 0),
      ),
    ];
    if (evidenceKeys.length === 0) {
      // 显式兜底：无论完成类型，至少上传一张现场凭证
      throw new AppError(400, 'COMPLETION_EVIDENCE_MISSING', '请至少上传一张完成凭证', {
        missing: ['completionEvidence'],
      });
    }
    const now = this.now();
    const updated = await this.deps.orders.transition(
      id,
      'PENDING_CONFIRM',
      {
        completionType,
        completionEvidence: evidenceKeys,
        completionNote: input.conditionNote ?? null,
        finishedAt: now,
        actualMinutes: input.actualMinutes ?? null,
      },
      actor,
    );
    const overtime = input.actualMinutes
      ? evaluateOvertime(order.estimatedMinutes, input.actualMinutes)
      : null;
    if (overtime?.requiresChildConfirm) {
      // Rule B-19: 实际时长超预估 30%，需子女确认后方可结算
      await this.deps.notifications.send(id, 'PENDING_CONFIRM', {
        orderId: id,
        requiresChildConfirm: true,
        overtimePercent: overtime.percent,
      });
    } else {
      await this.deps.notifications.send(id, 'PENDING_CONFIRM', { orderId: id });
    }
    return {
      order: await this.present(updated, actor),
      overtime: overtime
        ? { ratio: overtime.ratio, percent: overtime.percent, requiresChildConfirm: overtime.requiresChildConfirm }
        : null,
    };
  }

  /** 子女/老人确认完成；跑腿类 24h 未确认由 worker 自动确认。 */
  async confirmOrder(actor: Actor, id: string): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    if (actor.role === 'CHILD') {
      await this.requireChildBinding(actor, order.elderId);
    } else if (actor.role === 'ELDER') {
      if (order.elderId !== actor.userId) {
        throw forbidden('ORDER_FORBIDDEN', '只能确认自己的订单');
      }
    } else if (actor.role !== 'OPS') {
      throw forbidden('ORDER_FORBIDDEN', '当前角色不能确认订单');
    }
    const now = this.now();
    const updated = await this.deps.orders.transition(
      id,
      'COMPLETED',
      { completedAt: now, settlementFrozen: false },
      actor,
    );
    await this.releaseVirtualNumber(id);
    await this.audit(actor, 'ORDER_CONFIRMED', id);
    await this.deps.notifications.send(id, 'COMPLETED', { orderId: id });
    return this.present(updated, actor);
  }

  /**
   * 发起争议：冻结结算，48h 内运营裁决。
   * @rule B-22/G-29 争议冻结结算 + 48h 裁决
   */
  async disputeOrder(actor: Actor, id: string, reason: string): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    if (actor.role === 'CHILD') {
      await this.requireChildBinding(actor, order.elderId);
    } else if (actor.role === 'ELDER') {
      if (order.elderId !== actor.userId) {
        throw forbidden('ORDER_FORBIDDEN', '只能对自己的订单提异议');
      }
    } else if (actor.role === 'PROVIDER') {
      await this.assertProviderOwner(actor, order);
    }
    const now = this.now();
    const updated = await this.deps.orders.transition(
      id,
      'DISPUTED',
      { settlementFrozen: true, disputeDeadlineAt: now + 48 * 3600 * 1000 },
      actor,
      reason,
    );
    await this.audit(actor, 'ORDER_DISPUTED', id, { reason });
    await this.deps.notifications.send(id, 'DISPUTED', { orderId: id, reason });
    return this.present(updated, actor);
  }

  /** 运营 48h 裁决：完成/退款/取消，写审计日志。 */
  async resolveDispute(
    actor: Actor,
    id: string,
    input: { decision: 'COMPLETE' | 'REFUND' | 'CANCEL'; note?: string },
  ): Promise<Record<string, unknown>> {
    if (actor.role !== 'OPS') {
      throw forbidden('OPS_REQUIRED', '仅运营可裁决争议');
    }
    const order = await this.orderOf(id);
    const now = this.now();
    const to = input.decision === 'COMPLETE' ? 'COMPLETED' : 'CANCELLED';
    const updated = await this.deps.orders.transition(
      id,
      to,
      {
        settlementFrozen: false,
        disputeDeadlineAt: null,
        ...(to === 'COMPLETED' ? { completedAt: now } : { cancelledAt: now }),
      },
      actor,
      input.note,
    );
    if (to === 'CANCELLED' && order.isPaid) {
      try {
        await this.deps.payment.refund(
          id,
          roundMoney(order.priceFinal + order.appointmentFee),
          'DISPUTE_REFUND',
        );
      } catch (error) {
        this.deps.logger.warn('争议退款失败', {
          orderId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.releaseVirtualNumber(id);
    await this.audit(actor, 'DISPUTE_RESOLVED', id, {
      decision: input.decision,
      note: input.note ?? null,
    });
    await this.deps.notifications.send(id, to, {
      orderId: id,
      decision: input.decision,
    });
    return this.present(updated, actor);
  }

  /** 证据上传人：接单人本人、绑定子女（陪诊资料）或运营；未绑定子女与老人不可写入。 */
  private async assertCanUploadEvidence(actor: Actor, order: OrderRecord): Promise<void> {
    if (actor.role === 'OPS') {
      return;
    }
    if (actor.role === 'PROVIDER' && order.providerId === actor.userId) {
      return;
    }
    if (actor.role === 'CHILD') {
      // 陪诊类医药资料通常由子女提供；必须校验与订单老人的绑定关系，防止跨家庭写入
      const binding = await this.deps.bindings.find(order.elderId, actor.userId);
      if (binding) {
        return;
      }
      throw forbidden('ORDER_NOT_BOUND', '未绑定该订单老人，不可上传证据');
    }
    // Rule B-24/B-20: 证据写入必须绑定订单归属，防止跨订单或越低权限上传
    throw forbidden('ORDER_NOT_ASSIGNED', '仅订单接单人、绑定子女或运营可上传证据');
  }

  /**
   * 签发证据直传参数（限定前缀 / image 类型 / 10 分钟）。
   * @rule B-20 证据走后端签发、客户端直传、后端确认三步
   */
  async presignEvidence(
    actor: Actor,
    id: string,
    input: { contentType: string; fileName?: string; uploadType?: EvidenceUploadType },
  ): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    await this.assertCanUploadEvidence(actor, order);
    if (!['ACCEPTED', 'DEPARTED', 'ARRIVED', 'IN_SERVICE', 'PENDING_CONFIRM'].includes(order.status)) {
      throw conflict('EVIDENCE_NOT_ALLOWED', '当前订单状态不可上传证据');
    }
    assertImageContentType(input.contentType);
    const safeName = (input.fileName ?? 'evidence.jpg').replace(/[^A-Za-z0-9._-]/g, '_');
    const objectKey = `evidence/${id}/${randomUUID()}-${safeName}`;
    // 为什么限定前缀：objectKey 会回传给客户端直传，必须锁定在 evidence/<orderId>/
    // 内，否则可借签名写入其他订单目录（Rule B-20）。
    assertEvidenceObjectKey(id, objectKey);
    const uploadType: EvidenceUploadType = input.uploadType ?? 'PUT';
    const presigned =
      uploadType === 'FORM'
        ? await this.deps.oss.presignPost(
            objectKey,
            input.contentType,
            EVIDENCE_URL_TTL_SECONDS,
            EVIDENCE_MAX_BYTES,
          )
        : await this.deps.oss.presignPut(objectKey, input.contentType, EVIDENCE_URL_TTL_SECONDS);
    return {
      ...presigned,
      expiresInSeconds: EVIDENCE_URL_TTL_SECONDS,
    };
  }

  /**
   * 客户端直传完成后确认：校验对象存在与大小，仅落 object key。
   * @rule B-06 只存对象 key，禁止二进制/ base64 入库
   */
  async attachEvidence(
    actor: Actor,
    id: string,
    input: {
      objectKey: string;
      fileName?: string;
      size?: number;
      sizeBytes?: number;
      contentType?: string;
      uploadType?: EvidenceUploadType;
      kind: string;
    },
  ): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    await this.assertCanUploadEvidence(actor, order);
    // 为什么再次校验：confirm 由客户端调用，不能信任其回传的 key 属于当前订单。
    assertEvidenceObjectKey(id, input.objectKey);
    if (input.contentType) {
      assertImageContentType(input.contentType);
    }
    const meta = await this.deps.oss.headObject(input.objectKey);
    if (!meta.exists) {
      // Rule B-20: 对象不存在拒绝写入证据（客户端可能伪造 confirm）
      throw badRequest('OBJECT_NOT_FOUND', '证据对象不存在，请先直传');
    }
    // 大小以 OSS HeadObject 为准，FORM 模式客户端未回传 size 时由服务端补齐。
    if (meta.size <= 0 || meta.size > EVIDENCE_MAX_BYTES) {
      throw badRequest('EVIDENCE_SIZE_INVALID', '证据对象大小非法（需 ≤10MB）');
    }
    const contentType = meta.contentType ?? input.contentType;
    if (!contentType) {
      throw badRequest('EVIDENCE_CONTENT_TYPE_INVALID', '无法确定证据类型，请回传 contentType');
    }
    assertImageContentType(contentType);
    await this.deps.ops.insertEvidence({
      orderId: id,
      kind: input.kind,
      objectKey: input.objectKey,
      sizeBytes: meta.size,
      contentType,
      uploadedBy: actor.userId,
    });
    return {
      orderId: id,
      objectKey: input.objectKey,
      sizeBytes: meta.size,
      contentType,
      kind: input.kind,
      uploadType: input.uploadType ?? null,
    };
  }

  /**
   * 获取订单语音签名 URL。
   * @rule G-18 子女未获授权 403
   * @rule G-19 服务方任何情况下禁止访问语音
   */
  async getAudioUrl(
    actor: Actor,
    id: string,
  ): Promise<{ url: string; expiresAt: number }> {
    const order = await this.orderOf(id);
    if (actor.role === 'PROVIDER') {
      // Rule G-19: 接单人端绝对禁止返回语音原声
      throw forbidden('AUDIO_FORBIDDEN', '服务人员不可访问语音');
    }
    if (actor.role === 'CHILD') {
      await this.requireChildBinding(actor, order.elderId);
      if (!order.elderAuthorizedVoice) {
        // Rule G-18: 老人未单独授权，子女端不得获取语音
        throw forbidden('VOICE_NOT_AUTHORIZED', '老人未授权查看语音');
      }
    } else if (actor.role === 'ELDER') {
      if (order.elderId !== actor.userId) {
        throw forbidden('AUDIO_FORBIDDEN', '无权访问该语音');
      }
    } else if (actor.role !== 'OPS') {
      throw forbidden('AUDIO_FORBIDDEN', '无权访问该语音');
    }
    if (!order.audioRef) {
      throw notFound('AUDIO_NOT_FOUND', '该订单没有语音');
    }
    const signed = await this.deps.oss.signedGetUrl(order.audioRef, AUDIO_URL_TTL_SECONDS);
    if (actor.role === 'OPS') {
      // Rule G-19: 运营为复核目的访问语音，必须逐次写审计日志
      await this.audit(actor, 'VIEW_AUDIO', id);
    }
    return { url: signed.url, expiresAt: signed.expiresAt };
  }

  /**
   * 上报位置：Redis GEO key 90s 过期，不留连续轨迹。
   * @rule B-12 geo:order:<id>，TTL 90s
   */
  async updateLocation(
    actor: Actor,
    id: string,
    input: { lat: number; lng: number },
  ): Promise<Record<string, unknown>> {
    const order = await this.orderOf(id);
    await this.assertProviderOwner(actor, order);
    const key = `geo:order:${id}`;
    await this.deps.geoStore.geoAdd(key, input.lng, input.lat, actor.userId);
    // Rule B-12: 90s 过期，服务端不保存历史轨迹
    await this.deps.geoStore.expire(key, 90);
    return { orderId: id, lat: input.lat, lng: input.lng, ttlSeconds: 90 };
  }

  /** 自动成单后立即分配并绑定虚拟号（复用接单时的同一实现）。 */
  async ensureVirtualNumber(orderId: string): Promise<void> {
    const order = await this.orderOf(orderId);
    await this.bindVirtualNumber(order);
  }

  private async bindVirtualNumber(order: OrderRecord): Promise<void> {
    try {
      const allocated = await this.deps.virtualNumbers.allocate(order.elderId);
      await this.deps.virtualNumbers.bind(order.id, allocated.virtualNo);
      await this.deps.payments.bindVirtualNumber(
        order.elderId,
        order.id,
        allocated.virtualNo,
        allocated.providerNo,
      );
    } catch (error) {
      this.deps.logger.warn('虚拟号绑定失败', {
        orderId: order.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 完成/取消/裁决后释放虚拟号，释放后解析失效（G-24）。 */
  private async releaseVirtualNumber(orderId: string): Promise<void> {
    try {
      await this.deps.virtualNumbers.release(orderId);
      await this.deps.payments.releaseVirtualNumber(orderId);
    } catch (error) {
      this.deps.logger.warn('虚拟号释放失败', {
        orderId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
