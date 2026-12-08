import { Router } from 'express';
import type { MockWxLoginAdapter } from '../../infra/wx-login';
import type { ActorRole } from '../../domain/actor';
import { asyncHandler, validateBody } from '../middleware';
import { wxLoginSchema } from '../schemas';

/**
 * 微信登录（Mock）。
 * @rule M-04 登录由服务端换取身份并用 JWT 签名下发，客户端不可自声明
 */
export function createAuthRouter(wxLogin: MockWxLoginAdapter): Router {
  const router = Router();
  router.post(
    '/wx-login',
    validateBody(wxLoginSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { code: string; role?: ActorRole; userId?: string };
      // 角色白名单由 wxLoginSchema 的 zod 枚举保证：CHILD|ELDER|PROVIDER|OPS
      const result = await wxLogin.login(body.code, body.role ?? 'CHILD', body.userId);
      // 仅返回对外契约字段，expiresAt 等内部信息不下发
      res.json({ token: result.token, userId: result.userId, role: result.role });
    }),
  );
  return router;
}
