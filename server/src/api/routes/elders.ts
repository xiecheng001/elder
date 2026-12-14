import { Router } from 'express';
import type { BindingService } from '../../domain/services/bindingService';
import { asyncHandler, authRequired, validateBody } from '../middleware';
import { bindElderSchema, voiceAuthorizationSchema } from '../schemas';

/**
 * 子女绑定老人 + 老人语音授权。
 * @rule B-15 绑定关系是子女访问老人资源的前提
 * @rule G-18 语音授权必须由老人本人或运营操作
 */
export function createEldersRouter(bindings: BindingService): Router {
  const router = Router();
  // 绑定/授权属于业务接口，必须携带有效 JWT
  router.use(authRequired);

  // 当前账号的绑定关系（子女查已绑定老人；老人查绑定自己的子女）
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json({ items: await bindings.listBindings(req.user!) });
    }),
  );

  router.post(
    '/:elderId/bind',
    validateBody(bindElderSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { voiceAuthorized: boolean; childId?: string; elderName?: string };
      const binding = await bindings.bind(
        req.user!,
        req.params.elderId,
        body.voiceAuthorized,
        body.childId,
        body.elderName,
      );
      res.status(201).json(binding);
    }),
  );

  // 解绑：子女解除自己与长辈的绑定关系
  router.delete(
    '/:elderId/unbind',
    asyncHandler(async (req, res) => {
      res.json(await bindings.unbind(req.user!, req.params.elderId));
    }),
  );

  router.post(
    '/:elderId/voice-authorization',
    validateBody(voiceAuthorizationSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { authorized: boolean; childId?: string };
      const result = await bindings.authorizeVoice(
        req.user!,
        req.params.elderId,
        body.authorized,
        body.childId,
      );
      res.json(result);
    }),
  );

  return router;
}
