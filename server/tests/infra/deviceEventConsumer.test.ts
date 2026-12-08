import { describe, expect, it } from 'vitest';
import { DeviceEventType, DeviceNfcState, type DeviceEventV1 } from '../../src/contracts';
import { createLogger } from '../../src/infra/logger';
import { DeviceEventConsumer } from '../../src/infra/mqtt/consumer';
import { MemoryMqttTransport } from '../../src/infra/mqtt/transport';
import { MockOssAdapter } from '../../src/infra/oss';

class MemorySink {
  private readonly seen = new Set<string>();

  async insertIfAbsent(event: DeviceEventV1): Promise<boolean> {
    if (this.seen.has(event.eventId)) {
      return false;
    }
    this.seen.add(event.eventId);
    return true;
  }
}

function buildEvent(overrides: Partial<DeviceEventV1> = {}): DeviceEventV1 {
  return {
    schemaVersion: 1,
    eventId: 'evt_1',
    deviceId: 'dev_1',
    firmwareVersion: '1.0.0',
    timestampMs: 1_700_000_000_000,
    type: DeviceEventType.CALL_TRIGGERED,
    audioRef: 'audio/dev_1/evt_1.opus',
    nfc: { state: DeviceNfcState.NONE },
    battery: { mv: 3800 },
    errorCode: 0,
    ...overrides,
  };
}

describe('设备事件链路（B-04/B-05）', () => {
  function createConsumer(): { consumer: DeviceEventConsumer; transport: MemoryMqttTransport } {
    const transport = new MemoryMqttTransport();
    const consumer = new DeviceEventConsumer({
      transport,
      sink: new MemorySink(),
      oss: new MockOssAdapter(),
      logger: createLogger('ERROR', () => undefined),
    });
    return { consumer, transport };
  }

  it('合法事件入库并生成签名音频 URL', async () => {
    const { consumer } = createConsumer();
    const result = await consumer.handle('v1/devices/dev_1/events', JSON.stringify(buildEvent()));
    expect(result.status).toBe('ACCEPTED');
    expect(result.signedAudioUrl).toBeTruthy();
    expect(result.signedAudioUrl).not.toContain('base64');
  });

  it('重复 eventId 幂等忽略', async () => {
    const { consumer } = createConsumer();
    const payload = JSON.stringify(buildEvent());
    await consumer.handle('v1/devices/dev_1/events', payload);
    const second = await consumer.handle('v1/devices/dev_1/events', payload);
    expect(second.status).toBe('DUPLICATE');
  });

  it('不支持的 schemaVersion 拒绝', async () => {
    const { consumer } = createConsumer();
    const result = await consumer.handle(
      'v1/devices/dev_1/events',
      JSON.stringify({ ...buildEvent(), schemaVersion: 2 }),
    );
    expect(result.status).toBe('UNSUPPORTED_VERSION');
  });

  it('deviceId 与主题不一致拒绝', async () => {
    const { consumer } = createConsumer();
    const result = await consumer.handle(
      'v1/devices/dev_1/events',
      JSON.stringify(buildEvent({ deviceId: 'dev_2' })),
    );
    expect(result.status).toBe('DEVICE_MISMATCH');
  });

  it('非法 JSON 返回 INVALID_PAYLOAD', async () => {
    const { consumer } = createConsumer();
    const result = await consumer.handle('v1/devices/dev_1/events', '{not-json');
    expect(result.status).toBe('INVALID_PAYLOAD');
  });
});
