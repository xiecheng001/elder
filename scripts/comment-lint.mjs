#!/usr/bin/env node
/**
 * 注释规范检查（注释即契约）。
 *
 * 检查项：
 * 1. 服务端业务源码必须至少有一条 `@rule` 或 `// Rule` 溯源注释；
 * 2. Mock 实现类必须带 `TODO` 标注真实接入点；
 * 3. 涉及语音/ASR/子女备注的服务端文件必须有隐私 Rule 注释（G-18/G-19/B-18/B-08）；
 * 4. 调用状态迁移的文件必须有 `Rule B-09` 注释；
 * 5. 使用分布式锁 / SETNX 的文件必须注明 TTL；
 * 6. 小程序接单人页面不得出现 audioRef/asrText/childNote。
 *
 * 目录不存在时跳过；违规退出码 1，全部通过退出码 0。
 * 用法：node scripts/comment-lint.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIRS = ['server/src/domain', 'server/src/infra', 'server/src/api', 'server/src/workers'];
const SCAN_DIRS = [...SERVER_DIRS, 'firmware/src', 'miniprogram/pages'];
const SOURCE_EXTS = new Set(['.ts', '.js', '.c', '.h']);

const violations = [];

function fail(file, message) {
  violations.push(`${path.relative(ROOT, file)}: ${message}`);
}

function walk(dir, out) {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (SOURCE_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

const sensitivePattern = /\b(audioRef|asrText|childNote)\b/;
const privacyRulePattern = /Rule\s+(G-18|G-19|B-18|B-08)/;

for (const relativeDir of SCAN_DIRS) {
  const absoluteDir = path.join(ROOT, relativeDir);
  if (!fs.existsSync(absoluteDir)) {
    continue;
  }
  for (const file of walk(absoluteDir, [])) {
    const source = fs.readFileSync(file, 'utf8');
    const isServer = SERVER_DIRS.some((dir) => path.resolve(file).startsWith(path.resolve(ROOT, dir)));

    if (isServer) {
      // 1. 规则溯源注释
      if (!/@rule/.test(source) && !/\/\/\s*Rule/.test(source)) {
        fail(file, '缺少 @rule 或 // Rule 溯源注释');
      }

      // 3. 隐私字段必须有行内 Rule 注释
      if (sensitivePattern.test(source) && !privacyRulePattern.test(source)) {
        if (/domain[\\/]services|api[\\/]routes|domain[\\/]privacy/.test(file)) {
          fail(file, '出现 audioRef/asrText/childNote 但缺少隐私 Rule 注释（G-18/G-19）');
        }
      }

      // 4. 状态迁移必须有 Rule B-09
      if (/assertTransition|\.transition\s*\(/.test(source) && !/Rule\s+B-09/.test(source)) {
        fail(file, '调用状态迁移但缺少 Rule B-09 注释');
      }

      // 5. 锁与 SETNX 必须注明 TTL
      if (/(\.acquire\s*\(|acquireLock\s*\(|nx:\s*true)/.test(source) && !/TTL/i.test(source)) {
        fail(file, '使用锁/SETNX 但未注明 TTL');
      }
    }

    // 2. Mock 实现类必须有 TODO
    if (/\bclass\s+Mock[A-Za-z0-9_]*/.test(source) && !/TODO/.test(source)) {
      fail(file, 'Mock 实现缺少 TODO 真实接入说明');
    }
  }
}

// 6. 小程序接单人页面隐私字段
for (const page of ['miniprogram/pages/provider-orders', 'miniprogram/pages/provider-order-detail']) {
  const dir = path.join(ROOT, page);
  if (!fs.existsSync(dir)) {
    continue;
  }
  for (const file of walk(dir, [])) {
    if (!/\.(js|wxml|json)$/.test(file)) {
      continue;
    }
    const source = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\/[^\n]*/g, '');
    if (sensitivePattern.test(source)) {
      fail(file, '接单人页面出现 audioRef/asrText/childNote');
    }
  }
}

if (violations.length > 0) {
  console.error(`注释规范检查失败：${violations.length} 项`);
  for (const item of violations) {
    console.error(`  - ${item}`);
  }
  process.exit(1);
}

console.log('注释规范检查通过');
