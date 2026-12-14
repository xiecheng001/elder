import type { DeviceEventV1 } from '../../contracts';
import type { Logger } from '../../infra/logger';
import { routeClassification } from '../classification';
import type { IntentClassifier } from '../../infra/classifier';
import type {
  BindingStore,
  DeviceBindingStore,
  NotificationPort,
  OpsStore,
  OrderStore,
} from '../ports';
import type { OrderCategory } from '../../contracts';
import type { OrderService } from './orderService';

/**
 * 设备事件自动成单。
 * @rule G-27 ≥0.75 自动下单；0.5~0.75 建单并推子女待确认；<0.5 仅人工复核
 * @rule B-17 分类结果与人工修正均落库
 * @rule B-05 同一 eventId 只允许一单（orders.device_event_id 唯一）
 * @rule G-31 有子女绑定 paidBy=CHILD；无绑定 paidBy=ELDER 并指定紧急联系人服务方
 */

export type AutoOrderRoute = 'AUTO_ORDER' | 'PENDING_CONFIRM' | 'MANUAL_REVIEW' | 'SKIPPED';

export interface AutoOrderOutcome {
  eventId: string;
  route: AutoOrderRoute;
  orderId?: string;
  category?: OrderCategory;
  confidence?: number;
  reason?: string;
}

export interface AutoOrderDeps {
  deviceBindings: DeviceBindingStore;
  orders: OrderStore;
  orderService: OrderService;
  bindings: BindingStore;
  ops: OpsStore;
  notifications: NotificationPort;
  logger: Logger;
  classifier: IntentClassifier;
  saveClassification?: (
    eventId: string,
    category: string,
    confidence: number,
    route: string,
  ) => Promise<void>;
  now?: () => number;
}

/** 设备事件未携带时长/距离，自动成单使用保守默认值（真实场景由配置中心下发）。 */
const DEFAULT_ESTIMATED_MINUTES = 30;
const DEFAULT_DIFFICULTY = 1;
const DEFAULT_DISTANCE_KM = 0;

export class AutoOrderService {
  private readonly now: () => number;

  constructor(private readonly deps: AutoOrderDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * 处理一条已入库的呼叫事件。
   * @rule B-05 幂等键 eventId：已有订单直接返回，不再建单
   */
  async handle(event: DeviceEventV1): Promise<AutoOrderOutcome> {
    if (event.type !== 'CALL_TRIGGERED' && event.type !== 'OFFLINE_BACKFILL') {
      return { eventId: event.eventId, route: 'SKIPPED', reason: 'NOT_CALL_EVENT' };
    }

    // Rule B-05/B-17: 先查 eventId 是否已生成订单，防重复成单
    const existing = await this.deps.orders.findByDeviceEventId(event.eventId);
    if (existing) {
      this.deps.logger.info('设备事件已成单，忽略重复事件', {
        eventId: event.eventId,
        orderId: existing.id,
      });
      return {
        eventId: event.eventId,
        route: 'SKIPPED',
        orderId: existing.id,
        reason: 'DUPLICATE_EVENT',
      };
    }

    const binding = await this.deps.deviceBindings.findByDevice(event.deviceId);
    if (!binding) {
      // 设备未绑定老人：不入订单，仅入人工复核并通知运营
      await this.deps.ops.insertReview({
        source: 'DEVICE_UNBOUND',
        refId: event.eventId,
        status: 'PENDING',
        payload: { deviceId: event.deviceId, type: event.type },
      });
      await this.deps.notifications.send(`device:${event.deviceId}`, 'DEVICE_UNBOUND', {
        deviceId: event.deviceId,
        eventId: event.eventId,
      });
      await this.deps.ops.insertAudit({
        actorId: 'SYSTEM',
        actorRole: 'SYSTEM',
        action: 'AUTO_ORDER_DEVICE_UNBOUND',
        targetType: 'DEVICE_EVENT',
        targetId: event.eventId,
        details: { deviceId: event.deviceId },
      });
      return { eventId: event.eventId, route: 'MANUAL_REVIEW', reason: 'DEVICE_UNBOUND' };
    }

    const classifier = this.deps.classifier;
    const guess = await classifier.classify({
      eventId: event.eventId,
      audioRef: event.audioRef,
    });
    const decision = routeClassification(guess.confidence);
    await this.deps.saveClassification?.(
      event.eventId,
      guess.category,
      guess.confidence,
      decision.route,
    );

    if (decision.route === 'MANUAL_REVIEW') {
      // Rule G-27: <0.5 不自动成单，仅写人工复核队列
      await this.deps.ops.insertReview({
        source: 'CLASSIFICATION',
        refId: event.eventId,
        category: guess.category,
        confidence: guess.confidence,
        status: 'PENDING',
        payload: {
          eventId: event.eventId,
          deviceId: event.deviceId,
          elderId: binding.elderId,
          text: guess.text,
        },
      });
      await this.deps.ops.insertAudit({
        actorId: 'SYSTEM',
        actorRole: 'SYSTEM',
        action: 'AUTO_ORDER_MANUAL_REVIEW',
        targetType: 'DEVICE_EVENT',
        targetId: event.eventId,
        details: { category: guess.category, confidence: guess.confidence },
      });
      await this.deps.notifications.send(`device:${event.deviceId}`, 'OPS_REVIEW', {
        eventId: event.eventId,
        category: guess.category,
        confidence: guess.confidence,
      });
      return {
        eventId: event.eventId,
        route: 'MANUAL_REVIEW',
        category: guess.category,
        confidence: guess.confidence,
      };
    }

    const hasBinding = await this.deps.bindings.elderHasAnyBinding(binding.elderId);
    const created = await this.deps.orderService.createOrder(
      { role: 'ELDER', userId: binding.elderId },
      {
        elderId: binding.elderId,
        category: guess.category,
        categoryConfidence: guess.confidence,
        estimatedMinutes: DEFAULT_ESTIMATED_MINUTES,
        difficulty: DEFAULT_DIFFICULTY,
        distanceKm: DEFAULT_DISTANCE_KM,
        // Rule G-31: 有子女绑定由子女支付，无绑定老人自付
        paidBy: hasBinding ? 'CHILD' : 'ELDER',
        notifiedElder: false,
        scheduleType: 'IMMEDIATE',
        appointmentFee: 0,
        // Rule G-18: 语音仅落对象 key，子女可见性由订单授权位与绑定关系决定
        audioRef: event.audioRef ?? undefined,
        deviceEventId: event.eventId,
        // 到达打卡需要按 deviceId 匹配手环广播
        elderDeviceId: event.deviceId,
        // 业务要求：老人求助语音默认上传并允许子女查看
        elderAuthorizedVoice: true,
      },
    );
    const orderId = String(created.id);
    await this.deps.orders.appendEvent(orderId, 'PENDING_PAY', 'SYSTEM:device', event.eventId);

    // 自动成单后串联：虚拟号、通知、审计
    await this.deps.orderService.ensureVirtualNumber(orderId);
    await this.deps.ops.insertAudit({
      actorId: 'SYSTEM',
      actorRole: 'SYSTEM',
      action: 'AUTO_ORDER_CREATED',
      targetType: 'ORDER',
      targetId: orderId,
      details: {
        eventId: event.eventId,
        deviceId: event.deviceId,
        category: guess.category,
        confidence: guess.confidence,
        paidBy: hasBinding ? 'CHILD' : 'ELDER',
      },
    });

    if (decision.route === 'CHILD_CONFIRM') {
      // Rule G-27: 0.5~0.75 建单但推子女待确认，不自造订单状态
      await this.deps.ops.insertReview({
        source: 'CLASSIFICATION_PENDING',
        refId: event.eventId,
        category: guess.category,
        confidence: guess.confidence,
        status: 'PENDING',
        payload: { orderId, route: 'PENDING_CONFIRM', eventId: event.eventId },
      });
      await this.deps.notifications.send(orderId, 'CLASSIFICATION_PENDING', {
        orderId,
        route: 'PENDING_CONFIRM',
        category: guess.category,
        confidence: guess.confidence,
      });
      return {
        eventId: event.eventId,
        route: 'PENDING_CONFIRM',
        orderId,
        category: guess.category,
        confidence: guess.confidence,
      };
    }

    await this.deps.notifications.send(orderId, 'AUTO_ORDER_CREATED', {
      orderId,
      category: guess.category,
      confidence: guess.confidence,
    });
    return {
      eventId: event.eventId,
      route: 'AUTO_ORDER',
      orderId,
      category: guess.category,
      confidence: guess.confidence,
    };
  }
}
