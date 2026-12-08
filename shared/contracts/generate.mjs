#!/usr/bin/env node
/**
 * @rule C-01 契约唯一真源：schemas / enums.json 是唯一来源，generated 只能由本脚本产出
 * @rule C-02 每个 schema 必须含 schemaVersion/title/type/required/additionalProperties=false
 * @rule C-05 修改 schema 后必须重新生成 device_event.h 与 device_event.ts
 * @rule G-06 生成文件禁止手改
 * @rule G-17 枚举集中定义于 enums.json
 *
 * 用法：node generate.mjs
 * 说明：仅使用 Node 内置模块，Node 18+；输出稳定字段顺序、LF 换行、末尾换行。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));
const SCHEMAS_DIR = join(ROOT_DIR, 'schemas');
const GENERATED_DIR = join(ROOT_DIR, 'generated');

const AUTO_GENERATED_BANNER = '// AUTO-GENERATED FILE. DO NOT EDIT. Source: shared/contracts/schemas/*';

/** 生成物清单：相对 generated/ 的文件名 -> 渲染函数 */
const OUTPUT_FILES = ['device_event.h', 'device_event.ts', 'order.ts', 'enums.ts'];

/** 设备事件 schema 必填字段顺序（C-06/G-07） */
const DEVICE_EVENT_REQUIRED = [
  'schemaVersion',
  'eventId',
  'deviceId',
  'firmwareVersion',
  'timestampMs',
  'type',
  'audioRef',
  'nfc',
  'battery',
  'errorCode',
];

/** device-config 契约仅保留，不参与生成（C-08/E-23） */
const SCHEMA_FILE_NAMES = {
  deviceEvent: 'device-event.schema.json',
  order: 'order.schema.json',
  deviceConfig: 'device-config.schema.json',
};

/**
 * 读取并解析全部契约源文件。
 * @returns {{ deviceEvent: object, order: object, deviceConfig: object, enums: object }}
 */
export function loadContracts() {
  const readJson = (dir, name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  return {
    deviceEvent: readJson(SCHEMAS_DIR, SCHEMA_FILE_NAMES.deviceEvent),
    order: readJson(SCHEMAS_DIR, SCHEMA_FILE_NAMES.order),
    deviceConfig: readJson(SCHEMAS_DIR, SCHEMA_FILE_NAMES.deviceConfig),
    enums: readJson(ROOT_DIR, 'enums.json'),
  };
}

/** 读取 schema 中某个枚举的取值列表（缺失即抛错，避免静默生成空枚举） */
function readEnum(schema, pathSegments) {
  let node = schema;
  for (const seg of pathSegments) {
    node = node && node[seg];
  }
  if (!node || !Array.isArray(node.enum)) {
    throw new Error(`schema 缺少枚举定义：${pathSegments.join('.')}`);
  }
  return node.enum;
}

/** 校验两个枚举完全一致（顺序与取值均相同），保证 schema 与 enums.json 不漂移 */
function assertSameEnum(label, actual, expected) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`${label} 枚举不一致：schema=${a} enums.json=${b}`);
  }
}

/** 渲染 C 枚举成员名，例如 CALL_TRIGGERED -> DEVICE_EVENT_TYPE_CALL_TRIGGERED */
function toCEnumMember(prefix, value) {
  return `${prefix}_${value}`;
}

/**
 * 生成 device_event.h（E-03/E-04/E-18/E-19/E-20/E-21）。
 * @param {object} deviceEvent device-event schema
 * @param {object} enums 集中枚举
 * @returns {string}
 */
function renderDeviceEventHeader(deviceEvent, enums) {
  const eventTypes = readEnum(deviceEvent, ['properties', 'type']);
  const nfcStates = readEnum(deviceEvent, ['properties', 'nfc', 'properties', 'state']);
  assertSameEnum('eventType', eventTypes, enums.eventType);
  assertSameEnum('nfcState', nfcStates, enums.nfcState);

  const eventIdMax = deviceEvent.properties.eventId.maxLength;
  const deviceIdMax = deviceEvent.properties.deviceId.maxLength;
  const firmwareVersionMax = deviceEvent.properties.firmwareVersion.maxLength;
  const audioRefMax = deviceEvent.properties.audioRef.maxLength;
  const audioManifestMax = deviceEvent.properties.audioManifest.maxLength;

  // C 结构体字段顺序固定（E-18）：与 device_event_v1_t 契约一一对应
  const fields = [
    ['uint8_t', 'schema_version', '', '事件契约版本，固定 1'],
    ['char', 'event_id', `[${eventIdMax + 1}]`, `事件唯一标识，最长 ${eventIdMax} 字符`],
    ['char', 'device_id', `[${deviceIdMax + 1}]`, `设备标识，最长 ${deviceIdMax} 字符`],
    ['char', 'firmware_version', `[${firmwareVersionMax}]`, `固件版本，最长 ${firmwareVersionMax} 字符`],
    ['int64_t', 'timestamp_ms', '', '事件时间，UTC epoch 毫秒'],
    ['device_event_type_t', 'type', '', '事件类型'],
    ['char', 'audio_ref', `[${audioRefMax}]`, '音频对象 key，空串表示 null；禁止 base64'],
    ['char', 'audio_manifest', `[${audioManifestMax}]`, '分片清单 key，空串表示 null'],
    ['device_nfc_state_t', 'nfc_state', '', 'NFC 校验状态'],
    ['uint16_t', 'battery_mv', '', '电池电压（mV），0-5000'],
    ['uint16_t', 'error_code', '', '统一错误码，0-99'],
  ].map(([type, name, suffix, comment]) => ({ decl: `${type} ${name}${suffix};`, comment }));

  const declWidth = Math.max(...fields.map((f) => f.decl.length));

  const lines = [
    AUTO_GENERATED_BANNER,
    '/**',
    ' * @file device_event.h',
    ' * @brief 设备事件契约 v1（由 shared/contracts/generate.mjs 生成）。',
    ' * @rule C-01 契约唯一真源',
    ' * @rule C-05 修改 schema 后必须重新生成，禁止手改',
    ' * @rule E-03/E-04 固件仅通过本头文件使用事件结构，禁止解析 TS/JSON',
    ' * @rule E-21 序列化使用固定 512 字节缓冲，超长拒绝发送',
    ' */',
    '#pragma once',
    '',
    '#include <stdint.h>',
    '',
    '#define DEVICE_EVENT_SCHEMA_VERSION 1',
    '#define DEVICE_EVENT_JSON_MAX_BYTES 512',
    '',
    '/** 事件类型（E-19） */',
    'typedef enum {',
  ];

  eventTypes.forEach((value, index) => {
    lines.push(`    ${toCEnumMember('DEVICE_EVENT_TYPE', value)} = ${index},`);
  });
  lines.push('} device_event_type_t;', '');

  lines.push('/** NFC 校验状态（E-20） */');
  lines.push('typedef enum {');
  nfcStates.forEach((value, index) => {
    lines.push(`    ${toCEnumMember('DEVICE_NFC_STATE', value)} = ${index},`);
  });
  lines.push('} device_nfc_state_t;', '');

  lines.push('/** 设备事件 v1（C-06/G-07），字段顺序固定（E-18） */');
  lines.push('typedef struct {');
  for (const field of fields) {
    lines.push(`    ${field.decl.padEnd(declWidth)} /**< ${field.comment} */`);
  }
  lines.push('} device_event_v1_t;', '');

  return lines.join('\n');
}

/** 渲染 TS 字符串数组（每项独占一行，引号统一单引号） */
function renderTsStringArray(values) {
  const lines = ['['];
  for (const value of values) {
    lines.push(`  '${value}',`);
  }
  lines.push(']');
  return lines.join('\n');
}

/**
 * 生成 device_event.ts（C-05/E-19/E-20）。
 * @param {object} deviceEvent device-event schema
 * @param {object} enums 集中枚举
 * @returns {string}
 */
function renderDeviceEventTs(deviceEvent, enums) {
  const eventTypes = readEnum(deviceEvent, ['properties', 'type']);
  const nfcStates = readEnum(deviceEvent, ['properties', 'nfc', 'properties', 'state']);
  assertSameEnum('eventType', eventTypes, enums.eventType);
  assertSameEnum('nfcState', nfcStates, enums.nfcState);

  const lines = [
    AUTO_GENERATED_BANNER,
    '/**',
    ' * 设备事件契约 v1（由 shared/contracts/generate.mjs 生成）。',
    ' * @rule C-01 契约唯一真源',
    ' * @rule C-05 修改 schema 后必须重新生成，禁止手改',
    ' * @rule E-19 事件类型枚举',
    ' * @rule E-20 NFC 状态枚举',
    ' */',
    '',
    'export const DEVICE_EVENT_SCHEMA_VERSION = 1 as const;',
    '',
    '/** 事件类型（E-19） */',
    'export enum DeviceEventType {',
  ];
  for (const value of eventTypes) {
    lines.push(`  ${value} = '${value}',`);
  }
  lines.push('}', '');

  lines.push('/** NFC 校验状态（E-20） */');
  lines.push('export enum DeviceNfcState {');
  for (const value of nfcStates) {
    lines.push(`  ${value} = '${value}',`);
  }
  lines.push('}', '');

  lines.push('/** 设备事件 v1（C-06/G-07），字段与 generated/device_event.h 保持一致 */');
  lines.push('export interface DeviceEventV1 {');
  lines.push('  /** 事件契约版本，固定 1 */');
  lines.push('  schemaVersion: 1;');
  lines.push('  /** 事件唯一标识，最长 36 字符，后端据此幂等去重（B-05） */');
  lines.push('  eventId: string;');
  lines.push('  /** 设备唯一标识，最长 32 字符（E-25） */');
  lines.push('  deviceId: string;');
  lines.push('  /** 固件版本，最长 16 字符（E-25） */');
  lines.push('  firmwareVersion: string;');
  lines.push('  /** 事件时间，UTC epoch 毫秒（G-09） */');
  lines.push('  timestampMs: number;');
  lines.push('  /** 事件类型 */');
  lines.push('  type: DeviceEventType;');
  lines.push('  /** 音频对象 key 或 null；禁止 base64、禁止二进制入库（B-06/G-08） */');
  lines.push('  audioRef: string | null;');
  lines.push('  /** 分片清单 key 或 null（可选字段） */');
  lines.push('  audioManifest?: string | null;');
  lines.push('  /** NFC 校验结果 */');
  lines.push('  nfc: {');
  lines.push('    state: DeviceNfcState;');
  lines.push('  };');
  lines.push('  /** 电池电压（mV），0-5000 */');
  lines.push('  battery: {');
  lines.push('    mv: number;');
  lines.push('  };');
  lines.push('  /** 统一错误码，0-99（E-09） */');
  lines.push('  errorCode: number;');
  lines.push('}', '');

  return lines.join('\n');
}

/**
 * 生成 enums.ts（G-17）：全部枚举集中导出 as const 常量数组与类型。
 * @param {object} enums 集中枚举
 * @returns {string}
 */
function renderEnumsTs(enums) {
  const defs = [
    ['ORDER_STATUS', 'orderStatus', '订单状态（G-20/C-11）'],
    ['EVENT_TYPE', 'eventType', '设备事件类型（E-19）'],
    ['NFC_STATE', 'nfcState', 'NFC 校验状态（E-20）'],
    ['SCHEDULE_STATUS', 'scheduleStatus', '预约状态（C-12）'],
    ['COMPLETION_TYPE', 'completionType', '完成类型（G-28）'],
    ['PAID_BY', 'paidBy', '支付方（G-31）'],
    ['ORDER_CATEGORY', 'orderCategory', '服务类别（C-10）'],
    ['LOG_LEVEL', 'logLevel', '日志级别（E-24）'],
  ];

  const lines = [
    AUTO_GENERATED_BANNER,
    '/**',
    ' * 集中枚举定义（由 shared/contracts/enums.json 生成）。',
    ' * @rule C-01 契约唯一真源',
    ' * @rule G-17 枚举集中定义，禁止各端重复硬编码',
    ' * @rule G-06 生成文件禁止手改',
    ' */',
    '',
  ];

  for (const [constName, key, comment] of defs) {
    const values = enums[key];
    const typeName = constName
      .toLowerCase()
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('');
    lines.push(`/** ${comment} */`);
    lines.push(`export const ${constName} = ${renderTsStringArray(values)} as const;`);
    lines.push(`export type ${typeName} = (typeof ${constName})[number];`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * 生成 order.ts（C-10/C-11/C-12）：复用 enums.ts 的常量，保证跨端枚举单一来源。
 * @param {object} order order schema
 * @param {object} enums 集中枚举
 * @returns {string}
 */
function renderOrderTs(order, enums) {
  assertSameEnum('orderStatus', readEnum(order, ['properties', 'status']), enums.orderStatus);
  assertSameEnum('orderCategory', readEnum(order, ['properties', 'category']), enums.orderCategory);
  assertSameEnum('paidBy', readEnum(order, ['properties', 'paidBy']), enums.paidBy);
  assertSameEnum('completionType', readEnum(order, ['properties', 'completionType']), enums.completionType);
  assertSameEnum('scheduleType', readEnum(order, ['properties', 'scheduleType']), ['IMMEDIATE', 'SCHEDULED']);
  assertSameEnum('scheduleStatus', readEnum(order, ['properties', 'scheduleStatus']), enums.scheduleStatus);

  const lines = [
    AUTO_GENERATED_BANNER,
    '/**',
    ' * 订单 API 契约（由 shared/contracts/generate.mjs 生成）。',
    ' * 时间字段统一为 UTC epoch 毫秒（G-09）。',
    ' * @rule C-01 契约唯一真源',
    ' * @rule C-05 修改 schema 后必须重新生成，禁止手改',
    ' * @rule C-11 订单状态枚举',
    ' * @rule C-12 预约字段',
    ' */',
    '',
    "import {",
    '  COMPLETION_TYPE,',
    '  ORDER_CATEGORY,',
    '  ORDER_STATUS,',
    '  PAID_BY,',
    '  SCHEDULE_STATUS,',
    "} from './enums';",
    '',
    'export {',
    '  COMPLETION_TYPE,',
    '  ORDER_CATEGORY,',
    '  ORDER_STATUS,',
    '  PAID_BY,',
    '  SCHEDULE_STATUS,',
    '};',
    '',
    '/** 执行方式：立即单 / 预约单（C-12） */',
    "export const SCHEDULE_TYPE = ['IMMEDIATE', 'SCHEDULED'] as const;",
    'export type ScheduleType = (typeof SCHEDULE_TYPE)[number];',
    '',
    '/** 订单状态（G-20/C-11） */',
    'export type OrderStatus = (typeof ORDER_STATUS)[number];',
    '/** 服务类别（C-10） */',
    'export type OrderCategory = (typeof ORDER_CATEGORY)[number];',
    '/** 支付方（G-31） */',
    'export type PaidBy = (typeof PAID_BY)[number];',
    '/** 完成类型（G-28） */',
    'export type CompletionType = (typeof COMPLETION_TYPE)[number];',
    '/** 预约状态（C-12） */',
    'export type ScheduleStatus = (typeof SCHEDULE_STATUS)[number];',
    '',
    '/** 订单（C-10/C-11/C-12） */',
    'export interface Order {',
    '  /** 订单唯一标识 */',
    '  id: string;',
    '  /** 订单状态，合法迁移由 domain 状态机集中约束（B-09/G-20） */',
    '  status: OrderStatus;',
    '  /** 服务类别 */',
    '  category: OrderCategory;',
    '  /** 意图分类置信度 0-1，按 0.75/0.5 阈值分流（G-27） */',
    '  categoryConfidence: number;',
    '  /** 参考价，>= 0（B-19） */',
    '  priceRef: number;',
    '  /** 最终价，>= 0；超出参考价 ±5% 需理由并进审核（G-21） */',
    '  priceFinal: number;',
    '  /** 支付方（G-31） */',
    '  paidBy: PaidBy;',
    '  /** 老人是否单独授权子女查看语音；未授权时过滤 audioRef/ASR（G-18） */',
    '  elderAuthorizedVoice: boolean;',
    '  /** 代下单是否已告知老人，必须为 true 才能提交（G-22） */',
    '  notifiedElder: boolean;',
    '  /** 完成类型，未完成时缺省（G-28） */',
    '  completionType?: CompletionType;',
    '  /** 履约证据对象 key 列表，仅存 key 不存二进制（B-20/G-28） */',
    '  completionEvidence?: string[] | null;',
    '  /** 执行方式（C-12） */',
    '  scheduleType: ScheduleType;',
    '  /** 预约开始时间，UTC epoch 毫秒；立即单为 null（G-09/C-12） */',
    '  scheduledStartTime?: number | null;',
    '  /** 预约结束时间，UTC epoch 毫秒；立即单为 null（G-09/C-12） */',
    '  scheduledEndTime?: number | null;',
    '  /** 预约状态（C-12） */',
    '  scheduleStatus: ScheduleStatus;',
    '  /** 执行前 24h/2h 提醒是否已发送（G-34） */',
    '  reminderSent: boolean;',
    '  /** 预约服务费，默认 0、上限 20（G-36） */',
    '  appointmentFee: number;',
    '}', '',
  ];

  return lines.join('\n');
}

/**
 * 构建全部生成物内容（不落盘），供 generate 与 lint 一致性校验共用。
 * @returns {Map<string, string>} 文件名 -> 文件内容
 */
export function buildOutputs() {
  const { deviceEvent, order, enums } = loadContracts();

  return new Map([
    ['device_event.h', renderDeviceEventHeader(deviceEvent, enums)],
    ['device_event.ts', renderDeviceEventTs(deviceEvent, enums)],
    ['order.ts', renderOrderTs(order, enums)],
    ['enums.ts', renderEnumsTs(enums)],
  ]);
}

/** 将生成物写入 generated/（覆盖写，禁止手改，G-06） */
export function writeOutputs() {
  const outputs = buildOutputs();
  mkdirSync(GENERATED_DIR, { recursive: true });
  for (const fileName of OUTPUT_FILES) {
    const content = outputs.get(fileName);
    if (typeof content !== 'string') {
      throw new Error(`未渲染生成物：${fileName}`);
    }
    writeFileSync(join(GENERATED_DIR, fileName), content, 'utf8');
    console.log(`generated/${fileName} (${content.length} chars)`);
  }
  return outputs;
}

// 直接执行时生成文件；被 lint 导入时不执行
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  writeOutputs();
}
