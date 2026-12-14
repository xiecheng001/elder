import { Router } from 'express';
import type { ActorRole } from '../../domain/actor';
import { AppError } from '../../domain/errors';
import type { AuthService } from '../../domain/services/authService';
import type { WechatPlatform } from '../../domain/ports';
import { asyncHandler, authTokenOnly, validateBody } from '../middleware';
import {
  bindPhoneSchema,
  passwordLoginSchema,
  phoneOtpLoginSchema,
  setRoleSchema,
  smsSendSchema,
  wechatLoginSchema,
} from '../schemas';

/**
 * 生产级多端鉴权：短信验证码 / 密码 / 微信登录 + 微信绑定手机号。
 *
 * @rule M-04 登录由服务端校验身份并签发 JWT，客户端不可自声明
 * @rule B-16 签名密钥只来自环境变量
 */
export function createAuthRouter(auth: AuthService): Router {
  const router = Router();

  // 发送短信验证码（Redis 存 5 分钟，手机号 + IP 双重限流）
  router.post(
    '/sms/send',
    validateBody(smsSendSchema),
    asyncHandler(async (req, res) => {
      const { phone } = req.body as { phone: string };
      res.json(await auth.sendSmsCode(phone, req.ip ?? null));
    }),
  );

  // 验证码登录 / 自动注册（注册页可同时写入密码）
  router.post(
    '/login/phone-otp',
    validateBody(phoneOtpLoginSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { phone: string; otp: string; role: ActorRole; password?: string };
      res.json(
        await auth.loginWithPhoneOtp(body.phone, body.otp, body.role, body.password),
      );
    }),
  );

  // 密码登录
  router.post(
    '/login/password',
    validateBody(passwordLoginSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as { phone: string; password: string };
      res.json(await auth.loginWithPassword(body.phone, body.password));
    }),
  );

  // 微信一键登录：手机号授权 code 或「手机号 + 验证码」降级，服务端按库内数据智能分流
  router.post(
    '/login/wechat',
    validateBody(wechatLoginSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as {
        code: string;
        role?: ActorRole;
        platform: WechatPlatform;
        phoneCode?: string;
        phone?: string;
        otp?: string;
      };
      res.json(
        await auth.loginWithWechat({
          code: body.code,
          role: body.role,
          platform: body.platform,
          phoneCode: body.phoneCode,
          phone: body.phone,
          otp: body.otp,
        }),
      );
    }),
  );

  // 微信绑定手机号（手机号 + 验证码，或小程序手机号授权 code）
  router.post(
    '/bind-phone',
    validateBody(bindPhoneSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as {
        bindingToken: string;
        phone?: string;
        otp?: string;
        code?: string;
      };
      res.json(await auth.bindPhone(body));
    }),
  );

  // 选择 / 更新身份：未选身份的 token 也允许访问，仅校验 token 真实性
  router.post(
    '/set-role',
    authTokenOnly,
    validateBody(setRoleSchema),
    asyncHandler(async (req, res) => {
      const { role } = req.body as { role: ActorRole };
      const userId = req.authUserId;
      if (!userId) {
        throw new AppError(401, 'UNAUTHORIZED', '缺少 Authorization: Bearer token');
      }
      res.json(await auth.setRole(userId, role));
    }),
  );

  return router;
}
