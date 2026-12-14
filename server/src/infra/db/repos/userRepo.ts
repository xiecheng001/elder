import type { Pool } from 'pg';
import type { UserRecord, UserStore, UserUpdate } from '../../../domain/ports';
import { isActorRole, type ActorRole } from '../../../domain/actor';

/**
 * users 表仓储（真实账号体系）。
 * @rule B-15 身份以数据库为准，JWT 仅承载 userId + role
 */

const SQL_FIND_BY_ID = `SELECT id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at
FROM users WHERE id = $1`;

const SQL_FIND_BY_PHONE = `SELECT id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at
FROM users WHERE phone = $1`;

const SQL_FIND_BY_UNIONID = `SELECT id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at
FROM users WHERE wx_unionid = $1`;

const SQL_FIND_BY_OPENID = `SELECT id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at
FROM users WHERE wx_openid = $1`;

const SQL_INSERT = `INSERT INTO users (id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at`;

function mapUser(row: Record<string, unknown>): UserRecord {
  const rawRole = row.role === null || row.role === undefined ? '' : String(row.role);
  return {
    id: String(row.id),
    phone: row.phone === null || row.phone === undefined ? null : String(row.phone),
    passwordHash:
      row.password_hash === null || row.password_hash === undefined
        ? null
        : String(row.password_hash),
    wxUnionid:
      row.wx_unionid === null || row.wx_unionid === undefined ? null : String(row.wx_unionid),
    wxOpenid: row.wx_openid === null || row.wx_openid === undefined ? null : String(row.wx_openid),
    // role 为空表示已注册未选身份，不能伪造默认角色
    role: isActorRole(rawRole) ? (rawRole as ActorRole) : null,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

const COLUMN_MAP: Record<keyof UserUpdate, string> = {
  phone: 'phone',
  passwordHash: 'password_hash',
  wxUnionid: 'wx_unionid',
  wxOpenid: 'wx_openid',
  role: 'role',
};

export class PgUserRepository implements UserStore {
  constructor(private readonly pool: Pool) {}

  private async findOne(sql: string, value: string): Promise<UserRecord | null> {
    const result = await this.pool.query(sql, [value]);
    const row = result.rows[0] as Record<string, unknown> | undefined;
    return row ? mapUser(row) : null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    return this.findOne(SQL_FIND_BY_ID, id);
  }

  async findByPhone(phone: string): Promise<UserRecord | null> {
    return this.findOne(SQL_FIND_BY_PHONE, phone);
  }

  async findByUnionid(unionid: string): Promise<UserRecord | null> {
    return this.findOne(SQL_FIND_BY_UNIONID, unionid);
  }

  async findByOpenid(openid: string): Promise<UserRecord | null> {
    return this.findOne(SQL_FIND_BY_OPENID, openid);
  }

  async insert(user: UserRecord): Promise<UserRecord> {
    const result = await this.pool.query(SQL_INSERT, [
      user.id,
      user.phone,
      user.passwordHash,
      user.wxUnionid,
      user.wxOpenid,
      user.role,
      user.createdAt,
      user.updatedAt,
    ]);
    return mapUser(result.rows[0] as Record<string, unknown>);
  }

  async update(id: string, patch: UserUpdate): Promise<UserRecord> {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    const assignments = entries.map(([key], index) => `${COLUMN_MAP[key as keyof UserUpdate]} = $${index + 2}`);
    const values = entries.map(([, value]) => value);
    const sql = `UPDATE users SET ${assignments.join(', ')}, updated_at = $${entries.length + 2}
WHERE id = $1
RETURNING id, phone, password_hash, wx_unionid, wx_openid, role, created_at, updated_at`;
    const result = await this.pool.query(sql, [id, ...values, Date.now()]);
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error(`user not found: ${id}`);
    }
    return mapUser(row);
  }
}
