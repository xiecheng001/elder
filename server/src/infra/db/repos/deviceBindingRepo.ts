import type { Pool } from 'pg';
import {
  SQL_FIND_DEVICE_BINDING,
  SQL_UPSERT_DEVICE_BINDING,
} from '../sql/ops';

export interface DeviceBindingRecord {
  deviceId: string;
  elderId: string;
  createdAt: number;
  updatedAt: number;
}

function mapBinding(row: Record<string, unknown>): DeviceBindingRecord {
  return {
    deviceId: String(row.deviceId),
    elderId: String(row.elderId),
    createdAt: Number(row.createdAt ?? 0),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

/**
 * 设备-老人映射仓储。
 * @rule B-17 设备触发事件必须能定位到唯一老人
 */
export class PgDeviceBindingRepository {
  constructor(private readonly pool: Pool) {}

  async upsert(deviceId: string, elderId: string): Promise<DeviceBindingRecord> {
    const now = Date.now();
    const result = await this.pool.query(SQL_UPSERT_DEVICE_BINDING, [deviceId, elderId, now]);
    return mapBinding(result.rows[0] as Record<string, unknown>);
  }

  async findByDevice(deviceId: string): Promise<DeviceBindingRecord | null> {
    const result = await this.pool.query(SQL_FIND_DEVICE_BINDING, [deviceId]);
    const row = result.rows[0];
    return row ? mapBinding(row) : null;
  }
}
