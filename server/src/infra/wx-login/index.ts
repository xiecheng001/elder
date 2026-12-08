import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { ActorRole } from '../../domain/actor';

/**
 * 微信登录适配器 + Mock 实现。
 * 小程序侧只拿 code 登录，服务端换取 openid；本地 Mock 用 code 派生稳定 userId。
 * @rule M-04 登录身份由服务端换取并签名，客户端不可自声明
 * @rule B-16 签名密钥只来自环境变量 JWT_SECRET，禁止硬编码兜底
 * TODO: 接入真实微信 code2Session（appid/secret 从环境变量读取）。
 */

export interface LoginResult {
  token: string;
  userId: string;
  role: ActorRole;
  expiresAt: number;
}

/** JWT 载荷：至少包含 userId 与 role，其余 exp/iat 由 jsonwebtoken 生成。 */
export interface AuthTokenPayload {
  userId: string;
  role: ActorRole;
  iat?: number;
  exp?: number;
}

/** 默认过期时间；真实值来自环境变量 JWT_EXPIRES_IN。 */
const DEFAULT_EXPIRES_IN = '7d';

export class MockWxLoginAdapter {
  constructor(
    private readonly secret: string,
    private readonly expiresIn: string = DEFAULT_EXPIRES_IN,
    private readonly now: () => number = Date.now,
  ) {
    // @rule B-16 密钥缺失或过短直接失败，避免用弱密钥签发 token
    if (!secret || secret.length < 8) {
      throw new Error('JWT_SECRET 未配置或长度不足 8 位');
    }
  }

  async login(code: string, role: ActorRole = 'CHILD', userId?: string): Promise<LoginResult> {
    if (!code) {
      throw new Error('微信登录 code 不能为空');
    }
    // Mock: 用 code 哈希派生稳定 userId，等价于真实环境的 openid
    const derived = `wx_${createHash('sha1').update(code).digest('hex').slice(0, 12)}`;
    const sub = userId ?? derived;
    const token = jwt.sign({ userId: sub, role } satisfies AuthTokenPayload, this.secret, {
      algorithm: 'HS256',
      // JWT_EXPIRES_IN 为 ms 风格字符串（默认 7d），由 @types/jsonwebtoken 收窄类型
      expiresIn: this.expiresIn as jwt.SignOptions['expiresIn'],
    });
    const decoded = jwt.decode(token) as { exp?: number } | null;
    const expSeconds = decoded?.exp ?? Math.floor(this.now() / 1000);
    return {
      token,
      userId: sub,
      role,
      expiresAt: expSeconds * 1000,
    };
  }
}
