import { Pool } from 'pg';

/** 集成测试专用连接；无 DATABASE_URL 时相关测试应 describe.skip。 */
export const hasDatabase = Boolean(process.env.DATABASE_URL);

export function createTestPool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL 未配置，无法运行集成测试');
  }
  return new Pool({ connectionString: url, max: 2 });
}
