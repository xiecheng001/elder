import { createHash } from 'node:crypto';
import { createApp, type AppDependencies } from '../../src/api/app';
import type {
  OrderMutation,
  OrderRecord,
  OrderStore,
  PendingAcceptOrder,
} from '../../src/domain/order';
import { assertTransition } from '../../src/domain/stateMachine';
import type {
  BindingRecord,
  BindingStore,
  DeviceBindingRecord,
  DeviceBindingStore,
  KvPort,
  OpsStore,
  PaymentStore,
  ProviderDirectory,
  ProviderSummary,
  ReviewRecord,
  ReviewStore,
  UserRecord,
  UserStore,
  UserUpdate,
  VirtualNumberSummary,
  WechatAuthPort,
  WechatPlatform,
  WechatSession,
} from '../../src/domain/ports';
import { AuthService } from '../../src/domain/services/authService';
import { AutoOrderService } from '../../src/domain/services/autoOrderService';
import { BindingService } from '../../src/domain/services/bindingService';
import { NotificationService } from '../../src/domain/services/notificationService';
import { OrderService } from '../../src/domain/services/orderService';
import { FixedIntentClassifier, MockIntentClassifier } from '../../src/infra/classifier';
import type { DeviceEventV1 } from '../../src/contracts';
import { createLogger } from '../../src/infra/logger';
import { DeviceEventConsumer } from '../../src/infra/mqtt/consumer';
import { MemoryMqttTransport } from '../../src/infra/mqtt/transport';
import { MockOssAdapter } from '../../src/infra/oss';
import { MockPaymentAdapter } from '../../src/infra/payment';
import { MemoryKvStore } from '../../src/infra/redis';
import { acquireLock } from '../../src/infra/redis/lock';
import { MockVirtualNumberAdapter } from '../../src/infra/virtual-number';
import { TEST_JWT_EXPIRES_IN, TEST_JWT_SECRET } from './auth';

function cloneOrder(order: OrderRecord): OrderRecord {
  return {
    ...order,
    completionEvidence: order.completionEvidence ? [...order.completionEvidence] : null,
    completionNote: order.completionNote ?? null,
  };
}

export class InMemoryOrderStore implements OrderStore {
  private readonly data = new Map<string, OrderRecord>();
  readonly events: Array<{
    orderId: string;
    status: string;
    actor: string;
    reason?: string;
    createdAt: number;
  }> = [];

  async insert(order: OrderRecord): Promise<OrderRecord> {
    if (order.deviceEventId) {
      for (const existing of this.data.values()) {
        // 模拟 orders.device_event_id 唯一索引（B-05/B-17）
        if (existing.deviceEventId === order.deviceEventId) {
          throw new Error('duplicate device_event_id');
        }
      }
    }
    this.data.set(order.id, cloneOrder(order));
    return cloneOrder(order);
  }

  async findById(id: string): Promise<OrderRecord | null> {
    const order = this.data.get(id);
    return order ? cloneOrder(order) : null;
  }

  async findByDeviceEventId(deviceEventId: string): Promise<OrderRecord | null> {
    for (const order of this.data.values()) {
      if (order.deviceEventId === deviceEventId) {
        return cloneOrder(order);
      }
    }
    return null;
  }

  async listByElderIds(elderIds: string[]): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter((order) => elderIds.includes(order.elderId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(cloneOrder);
  }

  async listByElder(elderId: string): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter((order) => order.elderId === elderId)
      .map(cloneOrder);
  }

  async listByProvider(providerId: string): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter((order) => order.providerId === providerId)
      .map(cloneOrder);
  }

  async listAll(limit = 200): Promise<OrderRecord[]> {
    return [...this.data.values()].slice(0, limit).map(cloneOrder);
  }

  async update(id: string, mutation: OrderMutation): Promise<OrderRecord> {
    const current = this.data.get(id);
    if (!current) {
      throw new Error('order not found');
    }
    const next: OrderRecord = {
      ...current,
      ...(mutation as Partial<OrderRecord>),
      version: current.version + 1,
      updatedAt: Date.now(),
    };
    this.data.set(id, cloneOrder(next));
    return cloneOrder(next);
  }

  async transition(
    id: string,
    to: OrderRecord['status'],
    mutation: OrderMutation,
    actor: { role: string; userId: string },
    reason?: string,
  ): Promise<OrderRecord> {
    const current = this.data.get(id);
    if (!current) {
      throw new Error('order not found');
    }
    // 与 PgOrderRepository 一致：非法迁移抛 StateTransitionError
    assertTransition(current.status, to);
    const next: OrderRecord = {
      ...current,
      ...(mutation as Partial<OrderRecord>),
      status: to,
      version: current.version + 1,
      updatedAt: Date.now(),
    };
    this.data.set(id, cloneOrder(next));
    this.events.push({
      orderId: id,
      status: to,
      actor: `${actor.role}:${actor.userId}`,
      reason,
      createdAt: Date.now(),
    });
    return cloneOrder(next);
  }

  async appendEvent(orderId: string, status: OrderRecord['status'], actor: string, reason?: string): Promise<void> {
    this.events.push({ orderId, status, actor, reason, createdAt: Date.now() });
  }

  async setElderVoiceAuthorization(elderId: string, authorized: boolean): Promise<number> {
    let count = 0;
    for (const [id, order] of this.data) {
      if (order.elderId === elderId) {
        this.data.set(id, { ...order, elderAuthorizedVoice: authorized });
        count += 1;
      }
    }
    return count;
  }

  async listDueScheduled(now: number, leadMs: number): Promise<OrderRecord[]> {
    return [...this.data.values()].filter(
      (order) =>
        order.scheduleType === 'SCHEDULED' &&
        order.scheduleStatus === 'SCHEDULED' &&
        order.isPaid &&
        order.scheduledStartTime !== null &&
        order.scheduledStartTime - leadMs <= now,
    );
  }

  async listPendingAccept(limit = 200): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter((order) => order.status === 'PENDING_ACCEPT')
      .slice(0, limit)
      .map(cloneOrder);
  }

  async listPendingConfirmErrand(limit = 200): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter((order) => order.status === 'PENDING_CONFIRM' && order.completionType === 'ERRAND')
      .slice(0, limit)
      .map(cloneOrder);
  }

  /** 进入待接单时间：最近一次 PENDING_ACCEPT 事件，缺失回退 updated_at（B-11）。 */
  private enteredPendingAcceptAt(orderId: string): number {
    const times = this.events
      .filter((event) => event.orderId === orderId && event.status === 'PENDING_ACCEPT')
      .map((event) => event.createdAt);
    if (times.length > 0) {
      return Math.max(...times);
    }
    return this.data.get(orderId)?.updatedAt ?? 0;
  }

  async listPendingAcceptBefore(
    cutoff: number,
    limit: number,
    offset: number,
  ): Promise<PendingAcceptOrder[]> {
    return [...this.data.values()]
      .filter((order) => order.status === 'PENDING_ACCEPT')
      .map((order) => ({ order, enteredAt: this.enteredPendingAcceptAt(order.id) }))
      .filter((row) => row.enteredAt <= cutoff)
      .sort((a, b) => a.enteredAt - b.enteredAt)
      .slice(offset, offset + limit)
      .map((row) => ({ order: cloneOrder(row.order), enteredAt: row.enteredAt }));
  }

  async countPendingAcceptBefore(cutoff: number): Promise<number> {
    return [...this.data.values()].filter(
      (order) =>
        order.status === 'PENDING_ACCEPT' && this.enteredPendingAcceptAt(order.id) <= cutoff,
    ).length;
  }

  async listAbnormalAcceptedBefore(cutoff: number, limit: number): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter(
        (order) =>
          order.status === 'ACCEPTED' &&
          order.acceptedAt !== null &&
          order.acceptedAt <= cutoff,
      )
      .sort((a, b) => (a.acceptedAt ?? 0) - (b.acceptedAt ?? 0))
      .slice(0, limit)
      .map(cloneOrder);
  }

  async listByCategoryConfidenceBelow(
    threshold: number,
    limit: number,
    offset: number,
  ): Promise<OrderRecord[]> {
    return [...this.data.values()]
      .filter((order) => order.categoryConfidence < threshold)
      .sort((a, b) => a.categoryConfidence - b.categoryConfidence)
      .slice(offset, offset + limit)
      .map(cloneOrder);
  }

  async countByCategoryConfidenceBelow(threshold: number): Promise<number> {
    return [...this.data.values()].filter((order) => order.categoryConfidence < threshold).length;
  }

  all(): OrderRecord[] {
    return [...this.data.values()].map(cloneOrder);
  }
}

export class InMemoryBindingStore implements BindingStore {
  private readonly data = new Map<string, BindingRecord>();

  private key(elderId: string, childId: string): string {
    return `${elderId}:${childId}`;
  }

  async find(elderId: string, childId: string): Promise<BindingRecord | null> {
    return this.data.get(this.key(elderId, childId)) ?? null;
  }

  async listByChild(childId: string): Promise<BindingRecord[]> {
    return [...this.data.values()].filter((binding) => binding.childId === childId);
  }

  async listByElder(elderId: string): Promise<BindingRecord[]> {
    return [...this.data.values()].filter((binding) => binding.elderId === elderId);
  }

  async upsert(
    elderId: string,
    childId: string,
    voiceAuthorized: boolean,
    elderName: string | null = null,
  ): Promise<BindingRecord> {
    const now = Date.now();
    const existing = this.data.get(this.key(elderId, childId));
    const record: BindingRecord = {
      elderId,
      childId,
      voiceAuthorized,
      // 与 SQL 的 COALESCE 一致：未传姓名时保留原值
      elderName: elderName ?? existing?.elderName ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.data.set(this.key(elderId, childId), record);
    return record;
  }

  async remove(elderId: string, childId: string): Promise<boolean> {
    return this.data.delete(this.key(elderId, childId));
  }

  async elderHasAnyBinding(elderId: string): Promise<boolean> {
    return [...this.data.values()].some((binding) => binding.elderId === elderId);
  }

  async setVoiceAuthorization(
    elderId: string,
    childId: string,
    authorized: boolean,
  ): Promise<BindingRecord | null> {
    const existing = this.data.get(this.key(elderId, childId));
    if (!existing) {
      return null;
    }
    const next = { ...existing, voiceAuthorized: authorized, updatedAt: Date.now() };
    this.data.set(this.key(elderId, childId), next);
    return next;
  }
}

export class InMemoryDeviceBindingStore implements DeviceBindingStore {
  private readonly data = new Map<string, DeviceBindingRecord>();

  async upsert(deviceId: string, elderId: string): Promise<DeviceBindingRecord> {
    const now = Date.now();
    const record: DeviceBindingRecord = { deviceId, elderId, createdAt: now, updatedAt: now };
    this.data.set(deviceId, record);
    return record;
  }

  async findByDevice(deviceId: string): Promise<DeviceBindingRecord | null> {
    return this.data.get(deviceId) ?? null;
  }
}

export class InMemoryOpsStore implements OpsStore {
  readonly audits: Array<{ action: string; targetId?: string | null; details?: unknown }> = [];
  readonly notifications: Array<{ orderId: string; status: string; dedupeKey: string; payload?: unknown }> = [];
  readonly reviews: Array<{ source: string; refId: string; category?: string | null; confidence?: number | null; status?: string; payload?: unknown }> = [];
  readonly evidence: Array<{ orderId: string; objectKey: string; kind: string; sizeBytes: number }> = [];
  readonly dispatch: Array<{ orderId: string; reason: string }> = [];

  async insertAudit(input: {
    actorId: string;
    actorRole: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    details?: unknown;
  }): Promise<void> {
    this.audits.push({ action: input.action, targetId: input.targetId, details: input.details });
  }

  async insertNotification(input: {
    orderId: string;
    status: string;
    channel: string;
    dedupeKey: string;
    payload?: unknown;
  }): Promise<boolean> {
    if (this.notifications.some((item) => item.dedupeKey === input.dedupeKey)) {
      return false;
    }
    this.notifications.push(input);
    return true;
  }

  async insertReview(input: {
    source: string;
    refId: string;
    category?: string | null;
    confidence?: number | null;
    status?: string;
    payload?: unknown;
  }): Promise<boolean> {
    if (this.reviews.some((item) => item.source === input.source && item.refId === input.refId)) {
      return false;
    }
    this.reviews.push(input);
    return true;
  }

  async insertEvidence(input: {
    orderId: string;
    kind: string;
    objectKey: string;
    sizeBytes: number;
    contentType: string | null;
    uploadedBy: string;
  }): Promise<boolean> {
    this.evidence.push({
      orderId: input.orderId,
      objectKey: input.objectKey,
      kind: input.kind,
      sizeBytes: input.sizeBytes,
    });
    return true;
  }

  async listEvidence(orderId: string): Promise<Record<string, unknown>[]> {
    return this.evidence.filter((item) => item.orderId === orderId) as unknown as Record<string, unknown>[];
  }

  async insertDispatchPool(orderId: string, reason: string): Promise<boolean> {
    if (this.dispatch.some((item) => item.orderId === orderId)) {
      return false;
    }
    this.dispatch.push({ orderId, reason });
    return true;
  }

  async findDispatchPool(orderId: string): Promise<{ orderId: string; createdAt: number } | null> {
    return this.dispatch.some((item) => item.orderId === orderId)
      ? { orderId, createdAt: Date.now() }
      : null;
  }
}

interface MemoryPayment {
  outTradeNo: string;
  orderId: string;
  amount: number;
  status: string;
}

export class InMemoryPaymentStore implements PaymentStore {
  private readonly payments = new Map<string, MemoryPayment>();
  private readonly virtualNumbers = new Map<string, VirtualNumberSummary>();

  async insertPayment(input: {
    outTradeNo: string;
    orderId: string;
    amount: number;
    status: string;
  }): Promise<void> {
    this.payments.set(input.outTradeNo, input);
  }

  async findPayment(outTradeNo: string): Promise<MemoryPayment | null> {
    return this.payments.get(outTradeNo) ?? null;
  }

  async findLatestPaymentByOrder(orderId: string): Promise<MemoryPayment | null> {
    return [...this.payments.values()].find((payment) => payment.orderId === orderId) ?? null;
  }

  async updatePaymentStatus(outTradeNo: string, status: string): Promise<void> {
    const existing = this.payments.get(outTradeNo);
    if (existing) {
      existing.status = status;
    }
  }

  async bindVirtualNumber(
    _elderId: string,
    orderId: string,
    virtualNo: string,
    _providerNo: string | null,
  ): Promise<unknown> {
    this.virtualNumbers.set(orderId, { virtualNo, status: 'BOUND' });
    return { orderId, virtualNo };
  }

  async findVirtualNumber(orderId: string): Promise<VirtualNumberSummary | null> {
    return this.virtualNumbers.get(orderId) ?? null;
  }

  async releaseVirtualNumber(orderId: string): Promise<boolean> {
    const existing = this.virtualNumbers.get(orderId);
    if (!existing || existing.status === 'RELEASED') {
      return false;
    }
    this.virtualNumbers.set(orderId, { ...existing, status: 'RELEASED' });
    return true;
  }
}

/**
 * 内存接单人目录：测试可注册接单人，默认在线。
 * @rule G-27 未注册的接单人返回 null，不伪造
 */
export class InMemoryProviderDirectory implements ProviderDirectory {
  private readonly data = new Map<string, ProviderSummary>();

  register(provider: {
    id: string;
    displayName?: string | null;
    online?: boolean | null;
    rating?: number | null;
    serviceAreas?: string[] | null;
  }): ProviderSummary {
    const record: ProviderSummary = {
      id: provider.id,
      displayName: provider.displayName ?? provider.id,
      online: provider.online === undefined ? true : provider.online,
      rating: provider.rating ?? null,
      serviceAreas: provider.serviceAreas ?? null,
    };
    this.data.set(record.id, record);
    return record;
  }

  /** 模拟无子女绑定时可用的紧急服务方（G-31）。 */
  async findEmergencyProvider(): Promise<{ id: string; name: string } | null> {
    return { id: 'provider_emergency', name: '紧急服务方' };
  }

  async findById(providerId: string): Promise<ProviderSummary | null> {
    return this.data.get(providerId) ?? null;
  }

  async listOnline(): Promise<ProviderSummary[]> {
    return [...this.data.values()].filter((provider) => provider.online === true);
  }
}

/** 内存评价仓储：一单一评，供接口测试使用。 */
export class InMemoryReviewStore implements ReviewStore {
  private readonly data = new Map<string, ReviewRecord>();

  async findByOrderId(orderId: string): Promise<ReviewRecord | null> {
    return this.data.get(orderId) ?? null;
  }

  async insert(review: ReviewRecord): Promise<ReviewRecord> {
    this.data.set(review.orderId, { ...review, tags: [...review.tags] });
    return { ...review, tags: [...review.tags] };
  }
}

/**
 * 测试用微信适配器：code 派生稳定 openid/unionid；
 * phoneCode 形如 `phone:13800000000` 时直接返回该手机号，便于覆盖一键授权登录。
 */
export class StubWechatAuth implements WechatAuthPort {
  async code2Session(code: string, _platform: WechatPlatform): Promise<WechatSession> {
    const hash = createHash('sha1').update(code).digest('hex').slice(0, 24);
    return { openid: `stubopenid_${hash}`, unionid: `stubunionid_${hash}` };
  }

  async getPhoneNumber(code: string): Promise<string | null> {
    return code.startsWith('phone:') ? code.slice('phone:'.length) : null;
  }
}

/** 内存用户仓储：模拟 users 表唯一约束（手机号 / unionid）。 */
export class InMemoryUserStore implements UserStore {
  private readonly data = new Map<string, UserRecord>();

  async findById(id: string): Promise<UserRecord | null> {
    return this.data.get(id) ?? null;
  }

  async findByPhone(phone: string): Promise<UserRecord | null> {
    return [...this.data.values()].find((user) => user.phone === phone) ?? null;
  }

  async findByUnionid(unionid: string): Promise<UserRecord | null> {
    return [...this.data.values()].find((user) => user.wxUnionid === unionid) ?? null;
  }

  async findByOpenid(openid: string): Promise<UserRecord | null> {
    return [...this.data.values()].find((user) => user.wxOpenid === openid) ?? null;
  }

  async insert(user: UserRecord): Promise<UserRecord> {
    if (user.phone && (await this.findByPhone(user.phone))) {
      throw new Error('duplicate phone');
    }
    if (user.wxUnionid && (await this.findByUnionid(user.wxUnionid))) {
      throw new Error('duplicate wx_unionid');
    }
    this.data.set(user.id, { ...user });
    return { ...user };
  }

  async update(id: string, patch: UserUpdate): Promise<UserRecord> {
    const current = this.data.get(id);
    if (!current) {
      throw new Error(`user not found: ${id}`);
    }
    const next: UserRecord = { ...current, ...patch, updatedAt: Date.now() };
    this.data.set(id, next);
    return { ...next };
  }

  all(): UserRecord[] {
    return [...this.data.values()].map((user) => ({ ...user }));
  }
}

export interface InMemoryPlatform {
  appDeps: AppDependencies;
  orderService: OrderService;
  autoOrderService: AutoOrderService;
  orderStore: InMemoryOrderStore;
  ops: InMemoryOpsStore;
  bindings: InMemoryBindingStore;
  deviceBindings: InMemoryDeviceBindingStore;
  payments: InMemoryPaymentStore;
  providers: InMemoryProviderDirectory;
  oss: MockOssAdapter;
  consumer: DeviceEventConsumer;
  users: InMemoryUserStore;
  auth: AuthService;
  kv: MemoryKvStore;
}

/** 组装完全基于内存的 App 依赖，供 e2e 与 autoOrder 单测复用（不依赖 Docker）。 */
export function createInMemoryPlatform(
  classifier = new MockIntentClassifier(),
): InMemoryPlatform {
  const logger = createLogger('ERROR', () => undefined);
  const kv = new MemoryKvStore();
  const orderStore = new InMemoryOrderStore();
  const bindings = new InMemoryBindingStore();
  const deviceBindings = new InMemoryDeviceBindingStore();
  const ops = new InMemoryOpsStore();
  const payments = new InMemoryPaymentStore();
  const reviews = new InMemoryReviewStore();
  const providers = new InMemoryProviderDirectory();
  const oss = new MockOssAdapter();
  const virtualNumbers = new MockVirtualNumberAdapter();
  const payment = new MockPaymentAdapter();
  const users = new InMemoryUserStore();
  const wechat = new StubWechatAuth();
  const auth = new AuthService({
    users,
    cache: kv,
    wechat,
    logger,
    jwtSecret: TEST_JWT_SECRET,
    jwtExpiresIn: TEST_JWT_EXPIRES_IN,
    logSmsCode: true,
    // 测试固定验证码，避免依赖日志捞取
    codeGenerator: () => '123456',
  });

  const notifications = new NotificationService({ store: kv, ops, logger });
  const orderService = new OrderService({
    orders: orderStore,
    bindings,
    providers,
    ops,
    payments,
    reviews,
    oss,
    payment,
    virtualNumbers,
    locks: { acquire: (key, ttlSeconds) => acquireLock(kv, key, ttlSeconds) },
    notifications,
    geoStore: kv as KvPort,
    logger,
  });
  payment.setOnPaid((orderId) => orderService.onPaymentSuccess(orderId));
  payment.setResolver(async (outTradeNo) => (await payments.findPayment(outTradeNo))?.orderId ?? null);

  const bindingService = new BindingService({ bindings, orders: orderStore, ops, logger });
  const autoOrderService = new AutoOrderService({
    deviceBindings,
    orders: orderStore,
    orderService,
    bindings,
    ops,
    notifications,
    logger,
    classifier,
    saveClassification: async () => undefined,
  });

  const seen = new Set<string>();
  const consumer = new DeviceEventConsumer({
    transport: new MemoryMqttTransport(),
    sink: {
      insertIfAbsent: async (event: DeviceEventV1) => {
        if (seen.has(event.eventId)) {
          return false;
        }
        seen.add(event.eventId);
        return true;
      },
    },
    oss,
    logger,
    onAccepted: async (event) => autoOrderService.handle(event),
  });

  const appDeps: AppDependencies = {
    orders: orderService,
    bindings: bindingService,
    auth,
    jwtSecret: TEST_JWT_SECRET,
    payment,
    deviceConsumer: consumer,
    deviceBindings,
    mockPayEnabled: true,
    mockDeviceEnabled: true,
    nodeEnv: 'test',
    logger,
  };

  return {
    appDeps,
    orderService,
    autoOrderService,
    orderStore,
    ops,
    bindings,
    deviceBindings,
    payments,
    providers,
    oss,
    consumer,
    users,
    auth,
    kv,
  };
}

export { createApp };
export { FixedIntentClassifier };
