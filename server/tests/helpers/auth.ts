import jwt from 'jsonwebtoken';
import type { ActorRole } from '../../src/domain/actor';

/**
 * 测试用 JWT 工具。
 * @rule B-16 测试密钥仅存在于测试代码，与生产环境变量完全隔离
 */

/** 与 inMemoryPlatform 装配的验签密钥保持一致。 */
export const TEST_JWT_SECRET = 'test-secret-value';
export const TEST_JWT_EXPIRES_IN = '7d';

/** 生成指定角色/用户的合法 token（默认 1 小时有效）。 */
export function loginAs(role: ActorRole, userId = `test_${role.toLowerCase()}`): string {
  return jwt.sign({ userId, role }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h' as jwt.SignOptions['expiresIn'],
  });
}

/** 生成 Authorization 请求头。 */
export function authHeader(role: ActorRole, userId?: string): Record<string, string> {
  return { Authorization: `Bearer ${loginAs(role, userId)}` };
}

/** 生成已过期 token，用于验证 401 TOKEN_INVALID。 */
export function expiredToken(role: ActorRole, userId = `test_${role.toLowerCase()}`): string {
  return jwt.sign({ userId, role }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: -1,
  });
}
