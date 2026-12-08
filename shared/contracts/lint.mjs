#!/usr/bin/env node
/**
 * @rule C-01 契约唯一真源校验
 * @rule C-02 每个 schema 必须含 schemaVersion/title/type/required/additionalProperties=false
 * @rule C-05 修改 schema 后必须重新生成，禁止手改生成物
 * @rule C-06 设备事件必填字段与枚举不得偏离字段字典
 * @rule G-06 生成文件禁止手改
 * @rule G-17 枚举集中定义于 enums.json
 *
 * 用法：
 *   node lint.mjs                # schema 校验 + 生成一致性校验（CI 使用）
 *   node lint.mjs --schemas-only # 只做 schema 静态校验，不比对生成物
 *
 * 校验失败退出码 1；全部通过退出码 0。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOutputs } from './generate.mjs';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));
const SCHEMAS_DIR = join(ROOT_DIR, 'schemas');
const GENERATED_DIR = join(ROOT_DIR, 'generated');

const AUTO_GENERATED_BANNER = '// AUTO-GENERATED FILE. DO NOT EDIT. Source: shared/contracts/schemas/*';
const SCHEMA_FILES = ['device-event.schema.json', 'order.schema.json', 'device-config.schema.json'];
const GENERATED_FILES = ['device_event.h', 'device_event.ts', 'order.ts', 'enums.ts'];

/** device-event 必填字段（严格一致，C-06/G-07） */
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

/** order 契约必须包含的字段（C-10/C-11/C-12） */
const ORDER_FIELDS = [
  'id',
  'status',
  'category',
  'categoryConfidence',
  'priceRef',
  'priceFinal',
  'paidBy',
  'elderAuthorizedVoice',
  'notifiedElder',
  'completionType',
  'completionEvidence',
  'scheduleType',
  'scheduledStartTime',
  'scheduledEndTime',
  'scheduleStatus',
  'reminderSent',
  'appointmentFee',
];

/** device-config 契约字段（C-08/E-23） */
const DEVICE_CONFIG_FIELDS = [
  'configVersion',
  'heartbeatIntervalSec',
  'uploadRetryLimit',
  'nfcEnabled',
  'logLevel',
  'maxRecordSeconds',
  'silenceStopSeconds',
  'maxTotalRecordSeconds',
  'cancelWindowSeconds',
  'nfcFallbackEnabled',
  'scheduleLeadHours',
  'scheduleReminderHoursBefore',
  'scheduleCancelCutoffHours',
  'maxScheduleDays',
  'appointmentFeeMax',
];

const failures = [];
let passCount = 0;

/** 记录一条通过项 */
function pass(message) {
  passCount += 1;
  console.log(`  [PASS] ${message}`);
}

/** 记录一条失败项 */
function fail(message) {
  failures.push(message);
  console.log(`  [FAIL] ${message}`);
}

/** 分组执行校验，单项异常不中断后续校验 */
function check(label, fn) {
  console.log(`\n${label}`);
  try {
    fn();
  } catch (error) {
    fail(`${label} 执行异常：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 断言辅助：条件不成立即记录失败 */
function expect(condition, message) {
  if (condition) {
    pass(message);
  } else {
    fail(message);
  }
}

/** 读取并解析 JSON，失败直接抛错 */
function readJson(dir, name) {
  return JSON.parse(readFileSync(join(dir, name), 'utf8'));
}

/** 比较两个字符串数组是否完全一致（含顺序） */
function sameArray(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 读取枚举定义（缺失时返回 null） */
function readEnum(schema, pathSegments) {
  let node = schema;
  for (const seg of pathSegments) {
    node = node && node[seg];
  }
  return node && Array.isArray(node.enum) ? node.enum : null;
}

/** 校验 schema 公共约束（C-02） */
function checkSchemaCommon(name, schema) {
  expect(typeof schema.schemaVersion === 'number', `${name}: 顶层含数字 schemaVersion`);
  expect(typeof schema.title === 'string' && schema.title.length > 0, `${name}: 含非空 title`);
  expect(schema.type === 'object', `${name}: type === "object"`);
  expect(Array.isArray(schema.required) && schema.required.length > 0, `${name}: 含 required 数组`);
  expect(schema.additionalProperties === false, `${name}: additionalProperties === false`);
}

/** 校验生成物与重新生成结果逐字节一致（C-05/CI-02） */
function checkGeneratedConsistency(outputs) {
  for (const fileName of GENERATED_FILES) {
    const expected = outputs.get(fileName);
    const filePath = join(GENERATED_DIR, fileName);
    let actual;
    try {
      actual = readFileSync(filePath, 'utf8');
    } catch {
      fail(`generated/${fileName}: 文件缺失，请运行 node generate.mjs`);
      continue;
    }

    if (actual === expected) {
      pass(`generated/${fileName}: 与重新生成结果一致`);
    } else {
      const expectedBuf = Buffer.from(expected, 'utf8');
      const actualBuf = Buffer.from(actual, 'utf8');
      let line = 1;
      const max = Math.min(actualBuf.length, expectedBuf.length);
      for (let i = 0; i < max; i += 1) {
        if (actualBuf[i] === 0x0a) line += 1;
        if (actualBuf[i] !== expectedBuf[i]) break;
      }
      fail(
        `generated/${fileName}: 与重新生成结果不一致（首个差异约在第 ${line} 行，实际 ${actualBuf.length} 字节 / 期望 ${expectedBuf.length} 字节），` +
          '请运行 node generate.mjs 后提交，禁止手改生成物',
      );
    }

    expect(actual.startsWith(AUTO_GENERATED_BANNER), `generated/${fileName}: 含禁止手改文件头`);
    expect(!actual.includes('\r\n'), `generated/${fileName}: 使用 LF 换行`);
    expect(actual.endsWith('\n'), `generated/${fileName}: 以换行结尾`);
  }
}

// ---------------------------------------------------------------------------
// 1. schema 公共约束
// ---------------------------------------------------------------------------
const schemas = {};
check('schema 公共约束（C-02）', () => {
  for (const fileName of SCHEMA_FILES) {
    const schema = readJson(SCHEMAS_DIR, fileName);
    schemas[fileName] = schema;
    checkSchemaCommon(fileName, schema);
  }
});

const enums = readJson(ROOT_DIR, 'enums.json');

// ---------------------------------------------------------------------------
// 2. device-event schema
// ---------------------------------------------------------------------------
check('device-event schema（C-06/G-07/E-19/E-20）', () => {
  const schema = schemas['device-event.schema.json'];
  if (!schema) {
    fail('device-event.schema.json 未加载');
    return;
  }
  const required = schema.required || [];
  expect(required.length === DEVICE_EVENT_REQUIRED.length, '必填字段数量为 10');
  expect(
    sameArray([...required].sort(), [...DEVICE_EVENT_REQUIRED].sort()),
    `必填字段集合严格为 ${DEVICE_EVENT_REQUIRED.join(',')}`,
  );
  for (const field of DEVICE_EVENT_REQUIRED) {
    expect(Boolean(schema.properties && schema.properties[field]), `properties 中存在必填字段 ${field}`);
  }
  expect(Boolean(schema.properties.audioManifest), 'properties 中存在可选字段 audioManifest');
  expect(
    schema.properties.schemaVersion.type === 'integer' && schema.properties.schemaVersion.const === 1,
    'properties.schemaVersion 为固定 1 的 integer',
  );

  expect(sameArray(readEnum(schema, ['properties', 'type']) || [], enums.eventType), 'type 枚举与 enums.json eventType 完全一致');
  expect(
    sameArray(readEnum(schema, ['properties', 'nfc', 'properties', 'state']) || [], enums.nfcState),
    'nfc.state 枚举与 enums.json nfcState 完全一致',
  );

  const p = schema.properties;
  expect(p.eventId.maxLength === 36, 'eventId maxLength === 36');
  expect(p.deviceId.maxLength === 32, 'deviceId maxLength === 32');
  expect(p.firmwareVersion.maxLength === 16, 'firmwareVersion maxLength === 16');
  expect(p.audioRef.maxLength === 128, 'audioRef maxLength === 128');
  expect(Array.isArray(p.audioRef.type) && p.audioRef.type.includes('null'), 'audioRef 允许 null');
  expect(String(p.audioRef.description || '').toLowerCase().includes('base64'), 'audioRef 描述注明禁止 base64（G-08）');
  expect(
    Array.isArray(p.audioManifest.type) && p.audioManifest.type.includes('null') && p.audioManifest.maxLength === 256,
    'audioManifest 为 string|null 且 maxLength === 256',
  );
  expect(p.timestampMs.type === 'integer' && String(p.timestampMs.description || '').includes('UTC'), 'timestampMs 为 UTC epoch 毫秒整数');
  expect(
    p.battery.properties.mv.type === 'integer' && p.battery.properties.mv.minimum === 0 && p.battery.properties.mv.maximum === 5000,
    'battery.mv 为 0-5000 整数',
  );
  expect(p.errorCode.type === 'integer' && p.errorCode.minimum === 0 && p.errorCode.maximum === 99, 'errorCode 为 0-99 整数');
});

// ---------------------------------------------------------------------------
// 3. order schema
// ---------------------------------------------------------------------------
check('order schema（C-10/C-11/C-12）', () => {
  const schema = schemas['order.schema.json'];
  if (!schema) {
    fail('order.schema.json 未加载');
    return;
  }
  const properties = schema.properties || {};
  for (const field of ORDER_FIELDS) {
    expect(Boolean(properties[field]), `properties 中存在字段 ${field}`);
  }
  expect(sameArray(readEnum(schema, ['properties', 'status']) || [], enums.orderStatus), 'status 枚举与 enums.json orderStatus 完全一致');
  expect(sameArray(readEnum(schema, ['properties', 'category']) || [], enums.orderCategory), 'category 枚举与 enums.json orderCategory 完全一致');
  expect(sameArray(readEnum(schema, ['properties', 'paidBy']) || [], enums.paidBy), 'paidBy 枚举与 enums.json paidBy 完全一致');
  expect(
    sameArray(readEnum(schema, ['properties', 'completionType']) || [], enums.completionType),
    'completionType 枚举与 enums.json completionType 完全一致',
  );
  expect(
    sameArray(readEnum(schema, ['properties', 'scheduleStatus']) || [], enums.scheduleStatus),
    'scheduleStatus 枚举与 enums.json scheduleStatus 完全一致',
  );
  expect(sameArray(readEnum(schema, ['properties', 'scheduleType']) || [], ['IMMEDIATE', 'SCHEDULED']), 'scheduleType 枚举为 IMMEDIATE/SCHEDULED');
  expect(
    properties.categoryConfidence.minimum === 0 && properties.categoryConfidence.maximum === 1,
    'categoryConfidence 范围 0-1',
  );
  expect(properties.priceRef.minimum === 0 && properties.priceFinal.minimum === 0, 'priceRef/priceFinal >= 0');
  expect(
    properties.appointmentFee.minimum === 0 && properties.appointmentFee.maximum === 20 && properties.appointmentFee.default === 0,
    'appointmentFee 默认 0、上限 20',
  );
});

// ---------------------------------------------------------------------------
// 4. device-config schema
// ---------------------------------------------------------------------------
check('device-config schema（C-08/E-23）', () => {
  const schema = schemas['device-config.schema.json'];
  if (!schema) {
    fail('device-config.schema.json 未加载');
    return;
  }
  const properties = schema.properties || {};
  for (const field of DEVICE_CONFIG_FIELDS) {
    expect(Boolean(properties[field]), `properties 中存在字段 ${field}`);
  }
  expect(properties.configVersion.minimum === 1, 'configVersion >= 1');
  expect(properties.heartbeatIntervalSec.minimum === 60 && properties.heartbeatIntervalSec.maximum === 86400, 'heartbeatIntervalSec 范围 60-86400');
  expect(properties.uploadRetryLimit.minimum === 0 && properties.uploadRetryLimit.maximum === 10, 'uploadRetryLimit 范围 0-10');
  expect(properties.maxRecordSeconds.minimum === 60 && properties.maxRecordSeconds.maximum === 600, 'maxRecordSeconds 范围 60-600');
  expect(properties.silenceStopSeconds.minimum === 3 && properties.silenceStopSeconds.maximum === 15, 'silenceStopSeconds 范围 3-15');
  expect(
    properties.maxTotalRecordSeconds.minimum === 300 && properties.maxTotalRecordSeconds.maximum === 1800,
    'maxTotalRecordSeconds 范围 300-1800',
  );
  expect(properties.cancelWindowSeconds.minimum === 3 && properties.cancelWindowSeconds.maximum === 10, 'cancelWindowSeconds 范围 3-10');
  expect(properties.scheduleLeadHours.minimum === 1 && properties.scheduleLeadHours.maximum === 72, 'scheduleLeadHours 范围 1-72');
  expect(
    properties.scheduleCancelCutoffHours.minimum === 0 && properties.scheduleCancelCutoffHours.maximum === 24,
    'scheduleCancelCutoffHours 范围 0-24',
  );
  expect(properties.maxScheduleDays.minimum === 1 && properties.maxScheduleDays.maximum === 30, 'maxScheduleDays 范围 1-30');
  expect(properties.appointmentFeeMax.minimum === 0, 'appointmentFeeMax >= 0');
  expect(sameArray(readEnum(schema, ['properties', 'logLevel']) || [], enums.logLevel), 'logLevel 枚举与 enums.json logLevel 完全一致');
});

// ---------------------------------------------------------------------------
// 5. enums.json
// ---------------------------------------------------------------------------
check('enums.json 集中枚举（G-17）', () => {
  const keys = [
    'orderStatus',
    'eventType',
    'nfcState',
    'scheduleStatus',
    'completionType',
    'paidBy',
    'orderCategory',
    'logLevel',
  ];
  for (const key of keys) {
    const values = enums[key];
    const ok = Array.isArray(values) && values.length > 0 && values.every((v) => typeof v === 'string') && new Set(values).size === values.length;
    expect(ok, `enums.json.${key} 为非空、无重复的字符串数组`);
  }
});

// ---------------------------------------------------------------------------
// 6. 生成物一致性
// ---------------------------------------------------------------------------
if (process.argv.includes('--schemas-only')) {
  console.log('\ngenerated 一致性校验已跳过（--schemas-only）');
} else {
  check('generated 一致性（C-05/G-06/CI-02）', () => {
    checkGeneratedConsistency(buildOutputs());
  });
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
console.log(`\n通过 ${passCount} 项，失败 ${failures.length} 项`);
if (failures.length > 0) {
  console.error('\n契约校验失败：');
  for (const message of failures) {
    console.error(`  - ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log('契约校验通过（schema 合规 + 生成物一致）');
}
