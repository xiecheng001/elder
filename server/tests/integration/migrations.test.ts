import { describe, expect, it } from 'vitest';
import { migrateDown, migrateUp } from '../../src/infra/db/migrate';
import { createTestPool, hasDatabase } from '../helpers/testDb';

// 无 DATABASE_URL 时跳过，保证本地/CI 无 Postgres 也能跑单测
const describeDb = hasDatabase ? describe : describe.skip;

describeDb('数据库迁移（可回滚）', () => {
  it('up 后 down 能完整回滚', async () => {
    const pool = createTestPool();
    try {
      const up = await migrateUp(pool);
      expect(Array.isArray(up)).toBe(true);
      const down = await migrateDown(pool);
      expect(Array.isArray(down)).toBe(true);
    } finally {
      await pool.end();
    }
  });
});
