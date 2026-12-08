import { Router } from 'express';

/**
 * 健康检查。
 * @rule G-12 只返回运行状态，不暴露配置、连接串或密钥
 */
export function createHealthRouter(): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', now: Date.now() });
  });
  return router;
}
