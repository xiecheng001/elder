import Redis from 'ioredis';

/**
 * KV / GEO 抽象，便于单测使用内存实现。
 * @rule B-10 抢单锁依赖 Redis SETNX
 * @rule B-12 位置写 Redis GEO 且 90s 过期，不留连续轨迹
 */
export interface KvSetOptions {
  nx?: boolean;
  ttlSeconds?: number;
}

export interface GeoPosition {
  lng: number;
  lat: number;
}

export interface KvStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: KvSetOptions): Promise<boolean>;
  del(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<boolean>;
  /** 原子自增；键首次创建时写入 TTL（验证码频率限制依赖该原子性）。 */
  incr(key: string, ttlSeconds?: number): Promise<number>;
  keys(pattern: string): Promise<string[]>;
  geoAdd(key: string, lng: number, lat: number, member: string): Promise<number>;
  geoPos(key: string, member: string): Promise<GeoPosition | null>;
}

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

export class MemoryKvStore implements KvStore {
  private readonly data = new Map<string, MemoryEntry>();
  private readonly geo = new Map<string, Map<string, GeoPosition>>();

  async get(key: string): Promise<string | null> {
    const entry = this.data.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.data.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, options: KvSetOptions = {}): Promise<boolean> {
    const existing = await this.get(key);
    if (options.nx && existing !== null) {
      return false;
    }
    this.data.set(key, {
      value,
      expiresAt: options.ttlSeconds ? Date.now() + options.ttlSeconds * 1000 : null,
    });
    return true;
  }

  async del(key: string): Promise<number> {
    const existed = this.data.delete(key);
    const geoExisted = this.geo.delete(key);
    return existed || geoExisted ? 1 : 0;
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    const entry = this.data.get(key);
    if (!entry) {
      return false;
    }
    entry.expiresAt = Date.now() + seconds * 1000;
    return true;
  }

  async incr(key: string, ttlSeconds?: number): Promise<number> {
    const current = await this.get(key);
    const next = Number(current ?? '0') + 1;
    const entry = this.data.get(key);
    this.data.set(key, {
      value: String(next),
      expiresAt: entry?.expiresAt ?? (ttlSeconds ? Date.now() + ttlSeconds * 1000 : null),
    });
    return next;
  }

  async keys(pattern: string): Promise<string[]> {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const regex = new RegExp(`^${escaped}$`);
    const now = Date.now();
    const result: string[] = [];
    for (const [key, entry] of this.data) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) {
        this.data.delete(key);
        continue;
      }
      if (regex.test(key)) {
        result.push(key);
      }
    }
    return result;
  }

  async geoAdd(key: string, lng: number, lat: number, member: string): Promise<number> {
    const bucket = this.geo.get(key) ?? new Map<string, GeoPosition>();
    bucket.set(member, { lng, lat });
    this.geo.set(key, bucket);
    return 1;
  }

  async geoPos(key: string, member: string): Promise<GeoPosition | null> {
    return this.geo.get(key)?.get(member) ?? null;
  }
}

export class RedisKvStore implements KvStore {
  constructor(private readonly client: Redis) {}

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, options: KvSetOptions = {}): Promise<boolean> {
    let result: string | null;
    if (options.ttlSeconds && options.nx) {
      result = await this.client.set(key, value, 'EX', options.ttlSeconds, 'NX');
    } else if (options.ttlSeconds) {
      result = await this.client.set(key, value, 'EX', options.ttlSeconds);
    } else if (options.nx) {
      result = await this.client.set(key, value, 'NX');
    } else {
      result = await this.client.set(key, value);
    }
    return result === 'OK';
  }

  async del(key: string): Promise<number> {
    return this.client.del(key);
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    return (await this.client.expire(key, seconds)) === 1;
  }

  async incr(key: string, ttlSeconds?: number): Promise<number> {
    const value = await this.client.incr(key);
    if (value === 1 && ttlSeconds) {
      await this.client.expire(key, ttlSeconds);
    }
    return value;
  }

  async keys(pattern: string): Promise<string[]> {
    return this.client.keys(pattern);
  }

  async geoAdd(key: string, lng: number, lat: number, member: string): Promise<number> {
    return this.client.geoadd(key, lng, lat, member);
  }

  async geoPos(key: string, member: string): Promise<GeoPosition | null> {
    const result = await this.client.geopos(key, member);
    const first = result?.[0];
    if (!first) {
      return null;
    }
    return { lng: Number(first[0]), lat: Number(first[1]) };
  }
}

export interface RedisHandle {
  store: KvStore;
  close: () => Promise<void>;
}

export function createRedisKv(redisUrl: string): RedisHandle {
  const client = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  return {
    store: new RedisKvStore(client),
    close: async () => {
      await client.quit();
    },
  };
}
