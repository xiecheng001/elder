import type { Actor } from '../domain/actor';

/**
 * Express 请求上下文扩展：JWT 校验通过后挂载可信身份。
 * @rule B-15 请求身份只能由 authRequired 写入，业务层不得自行改写
 */
declare global {
  namespace Express {
    interface Request {
      user?: Actor;
      /** 未选身份的 JWT 校验通过后只写入 userId，供 /auth/set-role 使用 */
      authUserId?: string;
    }
  }
}

export {};
