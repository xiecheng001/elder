import { Router } from 'express';
import type { PaymentAdapter } from '../../infra/payment';
import { asyncHandler, validateBody } from '../middleware';
import { mockPayCallbackSchema } from '../schemas';

/**
 * Mock 支付回调（仅非生产挂载）。
 * @rule M-06 与真实回调走同一 handleCallback 链路，按 outTradeNo 幂等
 */
export function createMockPayRouter(payment: PaymentAdapter): Router {
  const router = Router();
  router.post(
    '/mock/pay-callback',
    validateBody(mockPayCallbackSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { outTradeNo: string; result: 'SUCCESS' | 'FAIL' };
      const result = await payment.handleCallback(body);
      res.json(result);
    }),
  );
  return router;
}
