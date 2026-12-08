/**
 * MQTT 传输抽象。
 * @rule B-04 订阅 v1/devices/+/events，QoS1
 * 真实 mqtt.js 连接放在适配器实现中；本地/单测使用 MemoryMqttTransport。
 */

export type MqttQos = 0 | 1 | 2;

export interface MqttIncomingMessage {
  topic: string;
  payload: Buffer;
  qos: MqttQos;
}

export type MqttMessageHandler = (message: MqttIncomingMessage) => void | Promise<void>;

export interface MqttTransport {
  subscribe(topicFilter: string, qos: MqttQos, handler: MqttMessageHandler): Promise<void>;
  publish(topic: string, payload: string | Buffer): Promise<void>;
  close(): Promise<void>;
}

function topicMatches(filter: string, topic: string): boolean {
  const filterParts = filter.split('/');
  const topicParts = topic.split('/');
  for (let index = 0; index < filterParts.length; index += 1) {
    const part = filterParts[index];
    if (part === '#') {
      return true;
    }
    if (part === '+') {
      if (topicParts[index] === undefined) {
        return false;
      }
      continue;
    }
    if (part !== topicParts[index]) {
      return false;
    }
  }
  return filterParts.length === topicParts.length;
}

interface Subscription {
  filter: string;
  qos: MqttQos;
  handler: MqttMessageHandler;
}

/** 内存 MQTT：用于单测与本地联调。 */
export class MemoryMqttTransport implements MqttTransport {
  private readonly subscriptions: Subscription[] = [];

  async subscribe(topicFilter: string, qos: MqttQos, handler: MqttMessageHandler): Promise<void> {
    this.subscriptions.push({ filter: topicFilter, qos, handler });
  }

  async publish(topic: string, payload: string | Buffer): Promise<void> {
    await this.deliver(topic, payload);
  }

  async deliver(topic: string, payload: string | Buffer, qos: MqttQos = 1): Promise<void> {
    const buffer = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    for (const subscription of this.subscriptions) {
      if (topicMatches(subscription.filter, topic)) {
        await subscription.handler({ topic, payload: buffer, qos });
      }
    }
  }

  async close(): Promise<void> {
    this.subscriptions.length = 0;
  }
}

export interface MqttConnectionConfig {
  url: string;
  username: string;
  password: string;
}

/**
 * 创建 MQTT 传输。
 * TODO: 接入真实 MQTT（mqtt.js client.connect + QoS1 + 断线重连 + 遗嘱消息）；
 * 当前默认返回内存实现，便于无外网环境跑通端到端。
 */
export function createMqttTransport(_config: MqttConnectionConfig): MqttTransport {
  return new MemoryMqttTransport();
}
