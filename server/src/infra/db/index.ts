import { Pool, type PoolClient } from 'pg';

/**
 * PostgreSQL 连接池（pg，无 ORM）。
 * @rule B-01 后端严格分层：infra 只提供连接/事务等基础设施能力
 */
let pool: Pool | null = null;

export function createPool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
}

export function setPool(next: Pool): void {
  pool = next;
}

export function getPool(): Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error('DATABASE_URL 未配置，无法连接数据库');
    }
    pool = createPool(url);
  }
  return pool;
}

/** 事务封装：回调抛错自动回滚。 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
