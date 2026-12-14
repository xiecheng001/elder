import { z } from 'zod';

/**
 * 环境变量配置分区。
 * @rule G-12 密钥与连接串只能来自环境变量，禁止硬编码
 * @rule B-16 支付/ASR/MQTT 凭据读取失败必须启动失败
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL 必填'),
  REDIS_URL: z.string().min(1, 'REDIS_URL 必填'),
  JWT_SECRET: z.string().min(8, 'JWT_SECRET 至少 8 位'),
  JWT_EXPIRES_IN: z.string().min(1).default('7d'),
  MQTT_URL: z.string().min(1, 'MQTT_URL 必填'),
  MQTT_USERNAME: z.string().min(1, 'MQTT_USERNAME 必填'),
  MQTT_PASSWORD: z.string().min(1, 'MQTT_PASSWORD 必填'),
  OSS_ENDPOINT: z.string().optional(),
  OSS_BUCKET: z.string().optional(),
  OSS_ACCESS_KEY_ID: z.string().optional(),
  OSS_ACCESS_KEY_SECRET: z.string().optional(),
  /** 对外可访问的服务地址（Mock OSS 用它拼绝对图片 URL，小程序/真机需要局域网 IP） */
  API_PUBLIC_BASE_URL: z.string().optional(),
  ASR_ENDPOINT: z.string().min(1, 'ASR_ENDPOINT 必填'),
  ASR_API_KEY: z.string().min(1, 'ASR_API_KEY 必填'),
  WXPAY_APP_ID: z.string().min(1, 'WXPAY_APP_ID 必填'),
  WXPAY_MCH_ID: z.string().min(1, 'WXPAY_MCH_ID 必填'),
  WXPAY_API_V3_KEY: z.string().min(1, 'WXPAY_API_V3_KEY 必填'),
  WXPAY_SERIAL_NO: z.string().optional(),
  WXPAY_PRIVATE_KEY: z.string().optional(),
  // 微信登录（code2Session / 手机号解密）；未配置时非生产环境走 Mock 派生身份
  WX_APPID: z.string().optional(),
  WX_SECRET: z.string().optional(),
  SCHEDULE_LEAD_HOURS: z.coerce.number().int().positive().default(24),
  DISPATCH_MANUAL_MINUTES: z.coerce.number().int().positive().default(3),
  DISPATCH_CHILD_NOTIFY_MINUTES: z.coerce.number().int().positive().default(30),
  ORDER_RETENTION_DAYS: z.coerce.number().int().positive().default(730),
  VOICE_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  AUDIT_RETENTION_DAYS: z.coerce.number().int().positive().default(730),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  mqttUrl: string;
  mqttUsername: string;
  mqttPassword: string;
  ossEndpoint?: string;
  ossBucket?: string;
  ossAccessKeyId?: string;
  ossAccessKeySecret?: string;
  apiPublicBaseUrl?: string;
  asrEndpoint?: string;
  asrApiKey?: string;
  wxpayAppId?: string;
  wxpayMchId?: string;
  wxpayApiV3Key?: string;
  wxpaySerialNo?: string;
  wxpayPrivateKey?: string;
  wechatAppId?: string;
  wechatSecret?: string;
  scheduleLeadHours: number;
  dispatchManualMinutes: number;
  dispatchChildNotifyMinutes: number;
  orderRetentionDays: number;
  voiceRetentionDays: number;
  auditRetentionDays: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** 从环境变量装载配置；缺失必需项直接抛错，阻止服务带病启动。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<env>'}: ${issue.message}`)
      .join('; ');
    throw new ConfigError(`配置校验失败: ${detail}`);
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    jwtSecret: e.JWT_SECRET,
    jwtExpiresIn: e.JWT_EXPIRES_IN,
    mqttUrl: e.MQTT_URL,
    mqttUsername: e.MQTT_USERNAME,
    mqttPassword: e.MQTT_PASSWORD,
    ossEndpoint: e.OSS_ENDPOINT,
    ossBucket: e.OSS_BUCKET,
    ossAccessKeyId: e.OSS_ACCESS_KEY_ID,
    ossAccessKeySecret: e.OSS_ACCESS_KEY_SECRET,
    apiPublicBaseUrl: e.API_PUBLIC_BASE_URL,
    asrEndpoint: e.ASR_ENDPOINT,
    asrApiKey: e.ASR_API_KEY,
    wxpayAppId: e.WXPAY_APP_ID,
    wxpayMchId: e.WXPAY_MCH_ID,
    wxpayApiV3Key: e.WXPAY_API_V3_KEY,
    wxpaySerialNo: e.WXPAY_SERIAL_NO,
    wxpayPrivateKey: e.WXPAY_PRIVATE_KEY,
    wechatAppId: e.WX_APPID,
    wechatSecret: e.WX_SECRET,
    scheduleLeadHours: e.SCHEDULE_LEAD_HOURS,
    dispatchManualMinutes: e.DISPATCH_MANUAL_MINUTES,
    dispatchChildNotifyMinutes: e.DISPATCH_CHILD_NOTIFY_MINUTES,
    orderRetentionDays: e.ORDER_RETENTION_DAYS,
    voiceRetentionDays: e.VOICE_RETENTION_DAYS,
    auditRetentionDays: e.AUDIT_RETENTION_DAYS,
  };
}

let cached: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!cached) {
    cached = loadConfig();
  }
  return cached;
}

export function resetConfigCache(): void {
  cached = null;
}
