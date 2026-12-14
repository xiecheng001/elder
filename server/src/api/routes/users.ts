import { Router } from 'express';
import { AppError } from '../../domain/errors';
import type { AuthService } from '../../domain/services/authService';
import { asyncHandler, authTokenOnly } from '../middleware';

/**
 * 用户资料接口。
 * @rule B-15 身份只从 Bearer token 解析，不接受客户端自声明
 */
export function createUsersRouter(auth: AuthService): Router {
  const router = Router();

  // 当前登录用户：未选身份的 token 也可访问（role 为 null）
  router.get(
    '/me',
    authTokenOnly,
    asyncHandler(async (req, res) => {
      const userId = req.authUserId;
      if (!userId) {
        throw new AppError(401, 'UNAUTHORIZED', '缺少 Authorization: Bearer token');
      }
      res.json(await auth.getProfile(userId));
    }),
  );

  return router;
}
