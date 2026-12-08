import type { LogLevel } from '../../contracts';

/**
 * 集中日志脱敏模块。
 * @rule G-11 日志禁止输出完整手机号/地址/密钥/签名参数
 */

const SENSITIVE_KEY_PATTERN =
  /^(password|passwd|pwd|secret|token|authorization|sign|paysign|signature|privatekey|apikey|accesskey|accesskeysecret|mchkey|sessionkey|session_key|jsapi_ticket)$/i;

/** 手机号仅保留前 3 位与后 4 位。 */
export function maskPhone(value: string): string {
  return value.replace(/(\d{3})\d{4}(\d{4})/g, '$1****$2');
}

/** 地址仅保留前 6 个字符，避免暴露门牌号。 */
export function maskAddress(value: string): string {
  if (value.length <= 6) {
    return `${value.slice(0, 2)}***`;
  }
  return `${value.slice(0, 6)}***`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 递归脱敏：敏感键整体替换、phone/address 按键名做掩码。 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[depth-limit]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = item === undefined || item === null ? item : '***';
      continue;
    }
    if (/phone|mobile|tel$/i.test(key) && typeof item === 'string') {
      out[key] = maskPhone(item);
      continue;
    }
    if (/address/i.test(key) && typeof item === 'string') {
      out[key] = maskAddress(item);
      continue;
    }
    out[key] = redact(item, depth + 1);
  }
  return out;
}

export interface Logger {
  error(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  debug(message: string, meta?: unknown): void;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  ERROR: 0,
  WARN: 1,
  INFO: 2,
  DEBUG: 3,
};

export function createLogger(
  level: LogLevel = 'INFO',
  sink: (line: string) => void = (line) => console.log(line),
): Logger {
  const threshold = LEVEL_WEIGHT[level] ?? LEVEL_WEIGHT.INFO;
  const write = (logLevel: LogLevel, message: string, meta?: unknown): void => {
    if (LEVEL_WEIGHT[logLevel] > threshold) {
      return;
    }
    const record: Record<string, unknown> = {
      ts: Date.now(),
      level: logLevel,
      message,
    };
    if (meta !== undefined) {
      record.meta = redact(meta);
    }
    sink(JSON.stringify(record));
  };
  return {
    error: (message, meta) => write('ERROR', message, meta),
    warn: (message, meta) => write('WARN', message, meta),
    info: (message, meta) => write('INFO', message, meta),
    debug: (message, meta) => write('DEBUG', message, meta),
  };
}

const rawLevel = (process.env.LOG_LEVEL ?? 'INFO').toUpperCase();
const initialLevel: LogLevel =
  rawLevel === 'ERROR' || rawLevel === 'WARN' || rawLevel === 'DEBUG' ? rawLevel : 'INFO';

export const logger: Logger = createLogger(initialLevel);
