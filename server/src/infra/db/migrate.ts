import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

/**
 * 可回滚迁移执行器（schema_migrations 记录版本）。
 * @rule G-09 所有时间列使用 BIGINT UTC 毫秒
 */

const MIGRATIONS_DIR = join(__dirname, 'migrations');

interface Migration {
  version: string;
  up: string;
  down: string;
}

function splitMigration(sql: string): { up: string; down: string } {
  const marker = '-- +migrate Down';
  const index = sql.indexOf(marker);
  if (index === -1) {
    throw new Error('迁移文件缺少 -- +migrate Down 段');
  }
  return {
    up: sql.slice(0, index).replace('-- +migrate Up', ''),
    down: sql.slice(index + marker.length),
  };
}

function loadMigrations(): Migration[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => {
      const sql = readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
      const { up, down } = splitMigration(sql);
      return { version: name.replace(/\.sql$/, ''), up, down };
    });
}

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  await pool.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)',
  );
}

async function appliedVersions(pool: Pool): Promise<Set<string>> {
  const result = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  return new Set(result.rows.map((row) => row.version));
}

/** 正向迁移：按版本号升序执行未应用文件。 */
export async function migrateUp(pool: Pool): Promise<string[]> {
  await ensureMigrationsTable(pool);
  const applied = await appliedVersions(pool);
  const executed: string[] = [];
  for (const migration of loadMigrations()) {
    if (applied.has(migration.version)) {
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.up);
      await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [
        migration.version,
        Date.now(),
      ]);
      await client.query('COMMIT');
      executed.push(migration.version);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return executed;
}

/** 回滚：按版本号降序执行已应用文件的 Down 段。 */
export async function migrateDown(pool: Pool): Promise<string[]> {
  await ensureMigrationsTable(pool);
  const applied = await appliedVersions(pool);
  const executed: string[] = [];
  const migrations = loadMigrations().sort((a, b) => b.version.localeCompare(a.version));
  for (const migration of migrations) {
    if (!applied.has(migration.version)) {
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.down);
      await client.query('DELETE FROM schema_migrations WHERE version = $1', [migration.version]);
      await client.query('COMMIT');
      executed.push(migration.version);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return executed;
}

/** 读取迁移所需的数据库连接串；缺失时给出明确错误，便于定位 .env 加载问题。 */
export function requireDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL 未配置');
  }
  return databaseUrl;
}

async function main(): Promise<void> {
  const direction = process.argv[2] ?? 'up';
  const databaseUrl = requireDatabaseUrl();
  if (direction !== 'up' && direction !== 'down') {
    throw new Error(`未知迁移方向: ${direction}（仅支持 up/down）`);
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const executed = direction === 'up' ? await migrateUp(pool) : await migrateDown(pool);
    console.log(`[migrate ${direction}] 执行: ${executed.length ? executed.join(', ') : '无待执行迁移'}`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[migrate] 失败:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
