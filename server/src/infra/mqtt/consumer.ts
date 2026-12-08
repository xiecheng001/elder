import {
  DEVICE_EVENT_SCHEMA_VERSION,
  DeviceEventType,
  type DeviceEventV1,
} from '../../contracts';
import type { Logger } from '../logger';
import { AUDIO_URL_TTL_SECONDS, type OssAdapter } from '../oss';
import { parseDeviceEvent } from './deviceEventSchema';
import type { MqttTransport } from './transport';
import { MemoryMqttTransport } from './transport';

/**
 * 设备事件消费者。
 * @rule B-04 先按 schemaVersion 校验，不支持版本拒绝并告警
 * @rule B-05 eventId 幂等，重复事件忽略且返回成功
 * @rule B-06 audioRef 只生成短期签名 URL，不落库二进制
 */
export interface DeviceEventSink {
  insertIfAbsent(event: DeviceEventV1, receivedAt: number): Promise<boolean>;
}

export type DeviceEventHandleStatus =
  | 'ACCEPTED'
  | 'DUPLICATE'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_PAYLOAD'
  | 'DEVICE_MISMATCH'
  | 'IGNORED_TOPIC'
  | 'FAILED';

export interface DeviceEventHandleResult {
  status: DeviceEventHandleStatus;
  eventId?: string;
  signedAudioUrl?: string | null;
  /** CALL_TRIGGERED 后自动成单/分流结果（由 onAccepted 返回） */
  autoOrder?: unknown;
  error?: string;
}

export type AcceptedEventHandler = (
  event: DeviceEventV1,
  signedAudioUrl: string | null,
) => Promise<unknown> | unknown;

export interface DeviceEventConsumerDeps {
  transport: MqttTransport;
  sink: DeviceEventSink;
  oss: OssAdapter;
  logger: Logger;
  onAccepted?: AcceptedEventHandler;
}

const TOPIC_PATTERN = /^v1\/devices\/([^/]+)\/events$/;

export class DeviceEventConsumer {
  constructor(private readonly deps: DeviceEventConsumerDeps) {}

  /** 订阅 `v1/devices/+/events`，QoS1（B-04）。 */
  async start(): Promise<void> {
    await this.deps.transport.subscribe('v1/devices/+/events', 1, async (message) => {
      await this.handle(message.topic, message.payload);
    });
    this.deps.logger.info('设备事件消费者已订阅', { topic: 'v1/devices/+/events', qos: 1 });
  }

  async handle(topic: string, payload: string | Buffer): Promise<DeviceEventHandleResult> {
    try {
      const topicMatch = TOPIC_PATTERN.exec(topic);
      if (!topicMatch) {
        this.deps.logger.warn('忽略非设备事件主题', { topic });
        return { status: 'IGNORED_TOPIC' };
      }
      const topicDeviceId = topicMatch[1];

      let raw: unknown;
      try {
        raw = JSON.parse(Buffer.isBuffer(payload) ? payload.toString('utf8') : payload);
      } catch {
        this.deps.logger.warn('设备事件 JSON 解析失败', { topic });
        return { status: 'INVALID_PAYLOAD', error: 'INVALID_JSON' };
      }

      // Rule B-04: 先校验 schemaVersion，不支持版本直接拒绝并告警
      const rawVersion =
        typeof raw === 'object' && raw !== null
          ? (raw as { schemaVersion?: unknown }).schemaVersion
          : undefined;
      if (rawVersion !== DEVICE_EVENT_SCHEMA_VERSION) {
        this.deps.logger.warn('不支持的设备事件 schemaVersion', {
          topic,
          schemaVersion: rawVersion,
        });
        return { status: 'UNSUPPORTED_VERSION' };
      }

      const parsed = parseDeviceEvent(raw);
      if (parsed.deviceId !== topicDeviceId) {
        // 主题与事件内 deviceId 不一致，拒绝以防伪造
        this.deps.logger.warn('设备事件 deviceId 与主题不匹配', {
          topic,
          deviceId: parsed.deviceId,
        });
        return { status: 'DEVICE_MISMATCH', eventId: parsed.eventId };
      }

      const inserted = await this.deps.sink.insertIfAbsent(parsed, Date.now());
      if (!inserted) {
        // Rule B-05: 唯一索引冲突 -> 幂等忽略，返回成功
        this.deps.logger.info('设备事件重复，已忽略', { eventId: parsed.eventId });
        return { status: 'DUPLICATE', eventId: parsed.eventId };
      }

      let signedAudioUrl: string | null = null;
      if (parsed.audioRef) {
        // Rule B-06/G-08: 只生成短期签名 URL，日志不输出原声地址
        const signed = await this.deps.oss.signedGetUrl(parsed.audioRef, AUDIO_URL_TTL_SECONDS);
        signedAudioUrl = signed.url;
      }

      let autoOrder: unknown;
      if (
        parsed.type === DeviceEventType.CALL_TRIGGERED ||
        parsed.type === DeviceEventType.OFFLINE_BACKFILL
      ) {
        autoOrder = await this.deps.onAccepted?.(parsed, signedAudioUrl);
      }

      return { status: 'ACCEPTED', eventId: parsed.eventId, signedAudioUrl, autoOrder };
    } catch (error) {
      this.deps.logger.error('设备事件处理失败', {
        topic,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        status: 'FAILED',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

/** 本地联调辅助：直接把消息投递到内存传输。 */
export async function deliverForTest(
  transport: MqttTransport,
  topic: string,
  payload: unknown,
): Promise<void> {
  if (!(transport instanceof MemoryMqttTransport)) {
    throw new Error('deliverForTest 仅支持 MemoryMqttTransport');
  }
  await transport.deliver(topic, JSON.stringify(payload));
}
