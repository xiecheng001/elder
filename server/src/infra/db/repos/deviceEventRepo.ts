import type { Pool } from 'pg';
import type { DeviceEventV1 } from '../../../contracts';

/** 设备事件幂等落库（event_id 唯一索引 + ON CONFLICT 忽略）。 */
export class PgDeviceEventRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * @rule B-05 eventId 唯一索引，重复事件直接忽略且不报错
   */
  async insertIfAbsent(event: DeviceEventV1, receivedAt: number): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO device_event
        (event_id, device_id, firmware_version, timestamp_ms, type, audio_ref, audio_manifest,
         nfc_state, battery_mv, error_code, payload, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [
        event.eventId,
        event.deviceId,
        event.firmwareVersion,
        event.timestampMs,
        event.type,
        event.audioRef,
        event.audioManifest ?? null,
        event.nfc.state,
        event.battery.mv,
        event.errorCode,
        JSON.stringify(event),
        receivedAt,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async saveClassification(
    eventId: string,
    category: string,
    confidence: number,
    route: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE device_event
       SET payload = jsonb_set(payload, '{classification}', $2::jsonb, true)
       WHERE event_id = $1`,
      [eventId, JSON.stringify({ category, confidence, route, at: Date.now() })],
    );
  }
}
