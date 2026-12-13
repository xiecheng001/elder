import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/infra/config';
import { requireDatabaseUrl } from '../../src/infra/db/migrate';

/** 一份完整的最小环境变量，避免测试依赖本机 .env。 */
const baseEnv: Record<string, string> = {
  DATABASE_URL: 'postgres://elder:secret@127.0.0.1:5432/elder_call',
  REDIS_URL: 'redis://127.0.0.1:6379',
  JWT_SECRET: 'test-secret-123',
  MQTT_URL: 'mqtt://127.0.0.1:1883',
  MQTT_USERNAME: 'dev',
  MQTT_PASSWORD: 'dev',
  ASR_ENDPOINT: 'http://127.0.0.1:9/asr',
  ASR_API_KEY: 'dev',
  WXPAY_APP_ID: 'wx-dev',
  WXPAY_MCH_ID: 'mch-dev',
  WXPAY_API_V3_KEY: '0123456789abcdef0123456789abcdef',
};

describe('loadConfig 配置加载', () => {
  it('完整环境变量可以加载，并应用默认端口与运行环境', () => {
    const config = loadConfig({ ...baseEnv } as NodeJS.ProcessEnv);

    expect(config.port).toBe(3000);
    expect(config.nodeEnv).toBe('development');
    expect(config.databaseUrl).toBe(baseEnv.DATABASE_URL);
    expect(config.jwtExpiresIn).toBe('7d');
  });

  it('缺少 DATABASE_URL 时抛出 ConfigError 并指明字段', () => {
    const env: Record<string, string> = { ...baseEnv };
    delete env.DATABASE_URL;

    expect(() => loadConfig(env as NodeJS.ProcessEnv)).toThrowError(ConfigError);
    expect(() => loadConfig(env as NodeJS.ProcessEnv)).toThrowError(/DATABASE_URL/);
  });

  it('缺少 MQTT_URL 时启动失败', () => {
    const env: Record<string, string> = { ...baseEnv };
    delete env.MQTT_URL;

    expect(() => loadConfig(env as NodeJS.ProcessEnv)).toThrowError(/MQTT_URL/);
  });

  it('PORT 非法时启动失败', () => {
    expect(() => loadConfig({ ...baseEnv, PORT: 'abc' } as NodeJS.ProcessEnv)).toThrowError(
      /PORT/,
    );
  });
});

describe('requireDatabaseUrl 迁移配置解析', () => {
  it('存在 DATABASE_URL 时原样返回', () => {
    expect(requireDatabaseUrl({ DATABASE_URL: baseEnv.DATABASE_URL } as NodeJS.ProcessEnv)).toBe(
      baseEnv.DATABASE_URL,
    );
  });

  it('缺失 DATABASE_URL 时抛出明确错误', () => {
    expect(() => requireDatabaseUrl({} as NodeJS.ProcessEnv)).toThrowError('DATABASE_URL 未配置');
  });
});
