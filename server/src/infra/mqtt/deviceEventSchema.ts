import { z } from 'zod';
/**
 * 设备事件 v1 运行时校验（字段字典以 shared schema 为唯一真源）。
 * @rule B-04 严格校验 schemaVersion 与必填字段，拒绝未知字段
 * @rule C-06 必填字段与枚举不得偏离契约
 */
import {
  DEVICE_EVENT_SCHEMA_VERSION,
  EVENT_TYPE,
  NFC_STATE,
  type DeviceEventV1,
  type EventType,
  type NfcState,
} from '../../contracts';

const eventTypeSchema = z.enum(EVENT_TYPE as unknown as [EventType, ...EventType[]]);
const nfcStateSchema = z.enum(NFC_STATE as unknown as [NfcState, ...NfcState[]]);

/** 设备事件 v1 校验（唯一真源为 shared/contracts/schemas/device-event.schema.json）。 */
export const deviceEventSchema = z
  .object({
    schemaVersion: z.literal(DEVICE_EVENT_SCHEMA_VERSION),
    eventId: z.string().min(1).max(36),
    deviceId: z.string().min(1).max(32),
    firmwareVersion: z.string().min(1).max(16),
    timestampMs: z.number().int().nonnegative(),
    type: eventTypeSchema,
    audioRef: z.string().max(128).nullable(),
    audioManifest: z.string().max(256).nullable().optional(),
    nfc: z.object({ state: nfcStateSchema }).strict(),
    battery: z.object({ mv: z.number().int().min(0).max(5000) }).strict(),
    errorCode: z.number().int().min(0).max(99),
  })
  .strict();

export type ValidatedDeviceEvent = z.infer<typeof deviceEventSchema>;

export function parseDeviceEvent(raw: unknown): DeviceEventV1 {
  return deviceEventSchema.parse(raw) as DeviceEventV1;
}
