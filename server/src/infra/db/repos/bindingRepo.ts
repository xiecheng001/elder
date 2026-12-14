import type { Pool } from 'pg';
import type { ProviderSummary } from '../../../domain/ports';
import {
  SQL_DELETE_BINDING,
  SQL_FIND_BINDING,
  SQL_HAS_BINDING,
  SQL_INSERT_BINDING,
  SQL_LIST_BINDINGS_BY_CHILD,
  SQL_LIST_BINDINGS_BY_ELDER,
  SQL_UPDATE_BINDING_VOICE,
  SQL_EMERGENCY_PROVIDER,
  SQL_ONLINE_PROVIDERS,
  SQL_PROVIDER_BY_ID,
} from '../sql/ops';

/**
 * 绑定关系与服务方仓储。
 * @rule B-15 绑定关系是子女查询/代下单的唯一授权依据
 * @rule G-31 无绑定时提供紧急服务方兜底
 */

export interface BindingRecord {
  elderId: string;
  childId: string;
  voiceAuthorized: boolean;
  elderName: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderRecord {
  id: string;
  name: string;
  phone: string | null;
  region: string;
  skills: unknown;
  status: string;
  isEmergency: boolean;
  createdAt: number;
}

function mapBinding(row: Record<string, unknown>): BindingRecord {
  return {
    elderId: String(row.elderId),
    childId: String(row.childId),
    voiceAuthorized: row.voiceAuthorized === true,
    elderName:
      row.elderName === null || row.elderName === undefined ? null : String(row.elderName),
    createdAt: Number(row.createdAt ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

function mapProvider(row: Record<string, unknown>): ProviderRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    phone: row.phone === null || row.phone === undefined ? null : String(row.phone),
    region: String(row.region),
    skills: row.skills,
    status: String(row.status),
    isEmergency: row.isEmergency === true,
    createdAt: Number(row.createdAt ?? 0),
  };
}

/**
 * 接单人目录视图映射。
 * @rule G-27 表中缺失的评分返回 null；服务区域由 region 单值映射为数组
 */
function mapProviderSummary(row: Record<string, unknown>): ProviderSummary {
  const region = row.region === null || row.region === undefined ? null : String(row.region);
  return {
    id: String(row.id),
    displayName: row.name === null || row.name === undefined ? null : String(row.name),
    online:
      row.online === null || row.online === undefined
        ? null
        : row.online === true || row.online === 't' || row.online === 'true',
    // providers 表暂无 rating 列，明确返回 null 而不是伪造
    rating:
      row.rating === null || row.rating === undefined || row.rating === ''
        ? null
        : Number(row.rating),
    serviceAreas: region ? [region] : null,
  };
}

export class PgBindingRepository {
  constructor(private readonly pool: Pool) {}

  async upsert(
    elderId: string,
    childId: string,
    voiceAuthorized: boolean,
    elderName: string | null = null,
  ): Promise<BindingRecord> {
    const now = Date.now();
    const result = await this.pool.query(SQL_INSERT_BINDING, [
      `bind_${elderId}_${childId}`,
      elderId,
      childId,
      voiceAuthorized,
      elderName,
      now,
    ]);
    return mapBinding(result.rows[0] as Record<string, unknown>);
  }

  async remove(elderId: string, childId: string): Promise<boolean> {
    const result = await this.pool.query(SQL_DELETE_BINDING, [elderId, childId]);
    return result.rowCount !== null && result.rowCount > 0;
  }

  async find(elderId: string, childId: string): Promise<BindingRecord | null> {
    const result = await this.pool.query(SQL_FIND_BINDING, [elderId, childId]);
    const row = result.rows[0];
    return row ? mapBinding(row) : null;
  }

  async listByChild(childId: string): Promise<BindingRecord[]> {
    const result = await this.pool.query(SQL_LIST_BINDINGS_BY_CHILD, [childId]);
    return result.rows.map(mapBinding);
  }

  async listByElder(elderId: string): Promise<BindingRecord[]> {
    const result = await this.pool.query(SQL_LIST_BINDINGS_BY_ELDER, [elderId]);
    return result.rows.map(mapBinding);
  }

  async elderHasAnyBinding(elderId: string): Promise<boolean> {
    const result = await this.pool.query(SQL_HAS_BINDING, [elderId]);
    return result.rowCount !== null && result.rowCount > 0;
  }

  async setVoiceAuthorization(
    elderId: string,
    childId: string,
    authorized: boolean,
  ): Promise<BindingRecord | null> {
    const result = await this.pool.query(SQL_UPDATE_BINDING_VOICE, [
      elderId,
      childId,
      authorized,
      Date.now(),
    ]);
    const row = result.rows[0];
    return row ? mapBinding(row) : null;
  }

  async findProvider(providerId: string): Promise<ProviderRecord | null> {
    const result = await this.pool.query(SQL_PROVIDER_BY_ID, [providerId]);
    const row = result.rows[0];
    return row ? mapProvider(row) : null;
  }

  async findEmergencyProvider(region: string | null): Promise<ProviderRecord | null> {
    const result = await this.pool.query(SQL_EMERGENCY_PROVIDER, [region]);
    const row = result.rows[0];
    return row ? mapProvider(row) : null;
  }

  /** 人工派单校验：按 ID 查找接单人。 */
  async findById(providerId: string): Promise<ProviderSummary | null> {
    const result = await this.pool.query(SQL_PROVIDER_BY_ID, [providerId]);
    const row = result.rows[0] as Record<string, unknown> | undefined;
    return row ? mapProviderSummary(row) : null;
  }

  /** 在线接单人列表（人工派单弹窗）。 */
  async listOnline(): Promise<ProviderSummary[]> {
    const result = await this.pool.query(SQL_ONLINE_PROVIDERS);
    return (result.rows as Record<string, unknown>[]).map(mapProviderSummary);
  }
}

/** 服务方展示名：数据库无记录时回退到 ID，避免响应为空。 */
export function providerDisplayName(provider: ProviderRecord | null, fallbackId: string): string {
  return provider?.name ?? fallbackId;
}
