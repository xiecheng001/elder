import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { ZodError, type ZodTypeAny } from 'zod';
import { isActorRole, type Actor } from '../../domain/actor';
import { AppError } from '../../domain/errors';

/** 包装 async 路由，异常统一交给 errorHandler。 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

/**
 * 注入 JWT 校验密钥（来自 config.jwtSecret）。
 * @rule B-16 密钥仅来自环境变量，缺失或过短时拒绝启动/装配，禁止硬编码兜底
 */
export function configureAuthSecret(secret: string): void {
  if (!secret || secret.length < 8) {
    throw new Error('JWT_SECRET 未配置或长度不足 8 位');
  }
  authSecret = secret;
}

let authSecret: string | null = null;

/**
 * 真实 JWT 鉴权：只信任 Authorization: Bearer <token>。
 * 旧版 x-role / x-user-id 请求头已彻底废弃，避免客户端自声明身份越权。
 * @rule B-15 身份只解析，资源归属仍在服务层按 actor 校验
 * @rule B-16 验签密钥只来自环境变量
 */
export function authRequired(req: Request, _res: Response, next: NextFunction): void {
  if (!authSecret) {
    // 未装配密钥说明启动配置缺失，直接拒绝而不是放行
    next(new AppError(401, 'UNAUTHORIZED', '服务鉴权未配置，拒绝访问'));
    return;
  }
  const header = req.header('authorization');
  if (!header) {
    // 没有 token 一律拒绝；即便伪造 x-role/x-user-id 也不再生效
    next(new AppError(401, 'UNAUTHORIZED', '缺少 Authorization: Bearer token'));
    return;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    next(new AppError(401, 'TOKEN_INVALID', 'Authorization 头格式非法'));
    return;
  }
  try {
    const decoded = jwt.verify(match[1], authSecret, { algorithms: ['HS256'] });
    const payload = typeof decoded === 'object' && decoded !== null ? (decoded as jwt.JwtPayload) : null;
    const userId = payload?.userId;
    const role = payload?.role;
    if (typeof userId !== 'string' || !userId || typeof role !== 'string' || !isActorRole(role)) {
      next(new AppError(401, 'TOKEN_INVALID', 'token 载荷缺少合法的 userId/role'));
      return;
    }
    req.user = { userId, role };
    next();
  } catch {
    // 验签失败、被篡改或已过期统一按无效 token 处理
    next(new AppError(401, 'TOKEN_INVALID', 'token 无效或已过期'));
  }
}

/**
 * 只校验 token 真实性（允许尚未选择身份的 token）。
 * 仅供 /auth/set-role 使用：该阶段 userId 可信，但角色尚未产生。
 * @rule B-15 身份只能来自签名 token
 */
export function authTokenOnly(req: Request, _res: Response, next: NextFunction): void {
  if (!authSecret) {
    next(new AppError(401, 'UNAUTHORIZED', '服务鉴权未配置，拒绝访问'));
    return;
  }
  const header = req.header('authorization');
  const match = header ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
  if (!match) {
    next(new AppError(401, 'UNAUTHORIZED', '缺少 Authorization: Bearer token'));
    return;
  }
  try {
    const decoded = jwt.verify(match[1], authSecret, { algorithms: ['HS256'] });
    const payload =
      typeof decoded === 'object' && decoded !== null ? (decoded as jwt.JwtPayload) : null;
    if (typeof payload?.userId !== 'string' || !payload.userId) {
      next(new AppError(401, 'TOKEN_INVALID', 'token 载荷缺少合法 userId'));
      return;
    }
    req.authUserId = payload.userId;
    if (typeof payload.role === 'string' && isActorRole(payload.role)) {
      req.user = { userId: payload.userId, role: payload.role };
    }
    next();
  } catch {
    next(new AppError(401, 'TOKEN_INVALID', 'token 无效或已过期'));
  }
}

export function requireRole(...roles: Actor['role'][]): RequestHandler {  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      next(new AppError(403, 'ROLE_FORBIDDEN', '当前角色无权执行该操作'));
      return;
    }
    next();
  };
}

/** 统一 zod 校验中间件；失败输出 400 + 字段明细（B-02）。 */
export function validateBody(schema: ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    try {
      req.body = schema.parse(req.body ?? {});
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function validateQuery(schema: ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    try {
      // req.query 在 Express 5 是只读 getter，这里复制到可写字段
      (req as unknown as { validatedQuery: unknown }).validatedQuery = schema.parse(req.query ?? {});
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function getValidatedQuery<T>(req: Request): T {
  return (req as unknown as { validatedQuery: T }).validatedQuery;
}

/** 统一错误体 {code,message,details?}。 */
export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof ZodError) {
    res.status(400).json({
      code: 'VALIDATION_ERROR',
      message: '请求参数校验失败',
      details: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }
  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    });
    return;
  }
  res.status(500).json({ code: 'INTERNAL_ERROR', message: '服务内部错误' });
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ code: 'NOT_FOUND', message: '接口不存在' });
}
