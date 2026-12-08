import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  ORDER_CATEGORY,
  type CompletionType,
  type OrderCategory,
  type OrderStatus,
} from '../../contracts';
import type { Actor, ActorRole } from '../../domain/actor';
import { badRequest } from '../../domain/errors';
import type { PaymentPlatform } from '../../domain/ports';
import type { CompleteOrderCommand, CreateOrderCommand, OrderService } from '../../domain/services/orderService';
import { asyncHandler, authRequired, getValidatedQuery, requireRole, validateBody, validateQuery } from '../middleware';
import {
  assignOrderSchema,
  cancelOrderSchema,
  completeOrderSchema,
  confirmEvidenceSchema,
  createOrderSchema,
  disputeSchema,
  listOrdersSchema,
  locationSchema,
  prepaySchema,
  presignEvidenceSchema,
  resolveDisputeSchema,
  updateCategorySchema,
} from '../schemas';

function actorOf(req: { user?: Actor }): Actor {
  if (!req.user) {
    throw new Error('缺少鉴权上下文');
  }
  return req.user;
}

/**
 * 解析 asrConfidence 过滤表达式（映射 orders.category_confidence）。
 * 支持 `<0.5`、`0.5`（默认严格小于）与 `lt:0.5` 三种写法。
 * @rule G-27 低置信度订单必须人工复核
 */
function parseAsrConfidence(raw: string): number {
  const normalized = raw.trim().toLowerCase().replace(/^lt:/, '').replace(/^</, '');
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw badRequest('ASR_CONFIDENCE_INVALID', 'asrConfidence 需为 0~1 的阈值，如 <0.5');
  }
  return value;
}

/**
 * GET /orders 同时承载普通列表与 OPS 专用筛选。
 * 只要出现 timeout/asrConfidence 就强制 OPS，避免低权限角色拉取高敏数据。
 */
function requireOpsForOpsQuery(req: Request, res: Response, next: NextFunction): void {
  if (req.query.timeout !== 'true' && typeof req.query.asrConfidence !== 'string') {
    next();
    return;
  }
  requireRole('OPS')(req, res, next);
}

function asCategory(value: string): OrderCategory {
  if (!(ORDER_CATEGORY as readonly string[]).includes(value)) {
    throw new Error(`非法服务类别: ${value}`);
  }
  return value as OrderCategory;
}

/**
 * 订单 API：创建/查询/履约/支付/证据/语音/位置。
 * @rule B-09 状态变更只经 OrderService 状态机，路由层不直接改状态
 * @rule G-18 语音可见性由绑定授权决定，响应字段统一经 privacy 过滤
 */
export function createOrdersRouter(orders: OrderService): Router {
  const router = Router();
  // 所有订单接口必须先通过 JWT 鉴权，禁止匿名或请求头自声明身份
  router.use(authRequired);

  router.post(
    '/',
    validateBody(createOrderSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const command: CreateOrderCommand = {
        elderId: String(body.elderId),
        category: asCategory(String(body.category)),
        categoryConfidence: Number(body.categoryConfidence ?? 1),
        estimatedMinutes: Number(body.estimatedMinutes),
        difficulty: Number(body.difficulty ?? 1),
        distanceKm: Number(body.distanceKm ?? 0),
        priceFinal: body.priceFinal === undefined ? undefined : Number(body.priceFinal),
        priceReason: body.priceReason === undefined ? undefined : String(body.priceReason),
        paidBy: body.paidBy as CreateOrderCommand['paidBy'],
        notifiedElder: body.notifiedElder === true,
        scheduleType: body.scheduleType === 'SCHEDULED' ? 'SCHEDULED' : 'IMMEDIATE',
        scheduledStartTime:
          body.scheduledStartTime === null || body.scheduledStartTime === undefined
            ? null
            : Number(body.scheduledStartTime),
        scheduledEndTime:
          body.scheduledEndTime === null || body.scheduledEndTime === undefined
            ? null
            : Number(body.scheduledEndTime),
        appointmentFee: Number(body.appointmentFee ?? 0),
        addressRegion: body.addressRegion === undefined ? undefined : String(body.addressRegion),
        addressFull: body.addressFull === undefined ? undefined : String(body.addressFull),
        childNote: body.childNote === undefined ? undefined : String(body.childNote),
        displayName: body.displayName === undefined ? undefined : String(body.displayName),
        // Rule G-18: 语音只接收对象 key，是否对子女可见由绑定授权位决定
        audioRef: body.audioRef === undefined ? undefined : String(body.audioRef),
        emergencyContact:
          body.emergencyContact === undefined ? undefined : String(body.emergencyContact),
      };
      const created = await orders.createOrder(actorOf(req), command);
      res.status(201).json(created);
    }),
  );

  router.get(
    '/',
    requireOpsForOpsQuery,
    validateQuery(listOrdersSchema),
    asyncHandler(async (req, res) => {
      const query = getValidatedQuery<{
        role?: ActorRole;
        status?: OrderStatus;
        timeout?: 'true' | 'false';
        asrConfidence?: string;
        page: number;
        pageSize: number;
      }>(req);
      if (query.timeout === 'true') {
        if (query.status !== undefined && query.status !== 'PENDING_ACCEPT') {
          throw badRequest('TIMEOUT_STATUS_INVALID', 'timeout=true 仅支持 status=PENDING_ACCEPT');
        }
        res.json(await orders.listTimeoutOrders(actorOf(req), query.page, query.pageSize));
        return;
      }
      if (query.asrConfidence !== undefined) {
        const threshold = parseAsrConfidence(query.asrConfidence);
        res.json(
          await orders.listLowConfidenceOrders(actorOf(req), threshold, query.page, query.pageSize),
        );
        return;
      }
      const items = await orders.listOrders(actorOf(req), query.role);
      res.json({ items });
    }),
  );

  /**
   * 人工派单：OPS 把待接单订单指派给在线接单人。
   * @rule B-22 人工派单仅运营可操作，审计在服务层写入
   */
  router.post(
    '/:id/assign',
    requireRole('OPS'),
    validateBody(assignOrderSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { providerId: string };
      res.json(await orders.assignOrder(actorOf(req), req.params.id, body.providerId));
    }),
  );

  /**
   * ASR 人工复核：修正类别并重新进入派单池。
   * @rule G-27 人工确认类别后 confidence 固定为 1
   */
  router.put(
    '/:id/category',
    requireRole('OPS'),
    validateBody(updateCategorySchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { category: OrderCategory; operatorId: string };
      res.json(await orders.updateCategory(actorOf(req), req.params.id, body));
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.json(await orders.getOrder(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/cancel',
    validateBody(cancelOrderSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { reason?: string };
      res.json(await orders.cancelOrder(actorOf(req), req.params.id, body.reason));
    }),
  );

  router.post(
    '/:id/pay/prepay',
    validateBody(prepaySchema),
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as { openid?: string; platform: PaymentPlatform };
      // platform 已由 zod 枚举校验并默认 MINIPROGRAM，这里透传给支付适配器
      res.json(await orders.payPrepay(actorOf(req), req.params.id, body.openid, body.platform));
    }),
  );

  router.post(
    '/:id/accept',
    asyncHandler(async (req, res) => {
      res.json(await orders.acceptOrder(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/depart',
    asyncHandler(async (req, res) => {
      res.json(await orders.departOrder(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/arrive',
    asyncHandler(async (req, res) => {
      res.json(await orders.arriveOrder(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/start',
    asyncHandler(async (req, res) => {
      res.json(await orders.startOrder(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/complete',
    validateBody(completeOrderSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const command: CompleteOrderCommand = {
        completionType: body.completionType as CompletionType,
        actualMinutes: body.actualMinutes === undefined ? undefined : Number(body.actualMinutes),
        medicalSummary: body.medicalSummary === undefined ? undefined : String(body.medicalSummary),
        reportPhotos: Array.isArray(body.reportPhotos)
          ? body.reportPhotos.map((item) => String(item))
          : undefined,
        conditionNote: body.conditionNote === undefined ? undefined : String(body.conditionNote),
        itemPhoto: body.itemPhoto === undefined ? undefined : String(body.itemPhoto),
        completionPhoto:
          body.completionPhoto === undefined ? undefined : String(body.completionPhoto),
      };
      res.json(await orders.completeOrder(actorOf(req), req.params.id, command));
    }),
  );

  router.post(
    '/:id/confirm',
    asyncHandler(async (req, res) => {
      res.json(await orders.confirmOrder(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/dispute',
    validateBody(disputeSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { reason: string };
      res.json(await orders.disputeOrder(actorOf(req), req.params.id, body.reason));
    }),
  );

  router.post(
    '/:id/resolve',
    // 争议裁决仅运营可操作，先做角色拦截再进入业务校验
    requireRole('OPS'),
    validateBody(resolveDisputeSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { decision: 'COMPLETE' | 'REFUND' | 'CANCEL'; note?: string };
      res.json(await orders.resolveDispute(actorOf(req), req.params.id, body));
    }),
  );

  router.post(
    '/:id/evidence/presign',
    // Rule B-20: 履约证据可由接单人、绑定子女（陪诊资料）或运营上传；其他人只读
    requireRole('CHILD', 'PROVIDER', 'OPS'),
    validateBody(presignEvidenceSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as {
        contentType: string;
        fileName?: string;
        uploadType: 'FORM' | 'PUT';
      };
      res.json(await orders.presignEvidence(actorOf(req), req.params.id, body));
    }),
  );

  router.post(
    '/:id/evidence',
    // Rule B-20: 确认证据同样限制写入角色，避免仅靠 objectKey 伪造
    requireRole('CHILD', 'PROVIDER', 'OPS'),
    validateBody(confirmEvidenceSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as {
        objectKey: string;
        fileName?: string;
        size?: number;
        sizeBytes?: number;
        contentType?: string;
        uploadType?: 'FORM' | 'PUT';
        kind: string;
      };
      res.status(201).json(await orders.attachEvidence(actorOf(req), req.params.id, body));
    }),
  );

  router.get(
    '/:id/audio',
    asyncHandler(async (req, res) => {
      res.json(await orders.getAudioUrl(actorOf(req), req.params.id));
    }),
  );

  router.post(
    '/:id/location',
    validateBody(locationSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { lat: number; lng: number };
      res.json(await orders.updateLocation(actorOf(req), req.params.id, body));
    }),
  );

  return router;
}
