import { Router } from 'express';
import type { OrderService } from '../../domain/services/orderService';
import { asyncHandler, authRequired, requireRole } from '../middleware';

/**
 * 接单人目录 API（OPS 人工派单）。
 * @rule B-22 人工派单只允许运营查询在线接单人
 * @rule G-27 缺失字段由服务层返回 null，接口不伪造
 */
export function createProvidersRouter(orders: OrderService): Router {
  const router = Router();
  // 接单人列表仅运营可见，先鉴权再校验角色
  router.use(authRequired);
  router.use(requireRole('OPS'));

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      if (!req.user) {
        throw new Error('缺少鉴权上下文');
      }
      res.json({ items: await orders.listProviders(req.user) });
    }),
  );

  return router;
}
