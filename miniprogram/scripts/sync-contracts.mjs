/**
 * 契约镜像生成脚本。
 * 小程序端不能直接 import npm 包，这里把 shared/contracts/generated 下的 TS
 * 生成物去掉纯类型语法后镜像到 miniprogram/utils/contracts/*.js。
 * 生成物头部带「镜像自 shared/contracts/generated，禁止手改」标记。
 *
 * @rule C-01 契约唯一真源
 * @rule C-05 修改 schema 后必须重新生成，禁止手改
 * @rule G-06 生成文件禁止手改
 *
 * 用法：node miniprogram/scripts/sync-contracts.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MINIPROGRAM_ROOT = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(MINIPROGRAM_ROOT, '..');
const SOURCE_DIR = path.join(REPO_ROOT, 'shared', 'contracts', 'generated');
const DEST_DIR = path.join(MINIPROGRAM_ROOT, 'utils', 'contracts');

export const MIRROR_FILES = [
  { source: 'enums.ts', target: 'enums.js' },
  { source: 'order.ts', target: 'order.js' },
];

export function mirrorBanner(sourceName) {
  return [
    `// 镜像自 shared/contracts/generated/${sourceName}，禁止手改。`,
    '// 由 miniprogram/scripts/sync-contracts.mjs 自动生成；源 schema 变更后请重新运行该脚本。',
    '',
  ].join('\n');
}

/**
 * 去掉 TS 专属语法（export type / export interface / as const），保留运行时常量与枚举。
 * 小程序运行时不支持 TS，镜像必须是合法 ES Module JS。
 */
export function toRuntimeJs(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let pending = [];
  let inInterface = false;

  for (const line of lines) {
    if (inInterface) {
      if (/^\}\s*;?\s*$/.test(line)) {
        inInterface = false;
        pending = [];
      }
      continue;
    }
    if (/^export interface\s+\w+\s*\{/.test(line)) {
      inInterface = true;
      pending = [];
      continue;
    }
    if (/^export type\s/.test(line)) {
      pending = [];
      continue;
    }
    if (/^\s*\/?\*/.test(line)) {
      pending.push(line);
      continue;
    }
    out.push(...pending);
    pending = [];
    out.push(line.replace(/\s+as const/g, ''));
  }
  out.push(...pending);

  return out.join('\n').replace(/from '\.\/enums'/g, "from './enums.js'");
}

export function buildMirror(sourceName, source) {
  return mirrorBanner(sourceName) + toRuntimeJs(source);
}

export function syncContracts() {
  fs.mkdirSync(DEST_DIR, { recursive: true });
  const written = [];
  for (const item of MIRROR_FILES) {
    const sourcePath = path.join(SOURCE_DIR, item.source);
    const targetPath = path.join(DEST_DIR, item.target);
    const source = fs.readFileSync(sourcePath, 'utf8');
    fs.writeFileSync(targetPath, buildMirror(item.source, source), 'utf8');
    written.push(targetPath);
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = syncContracts();
  console.log('[sync-contracts] 已生成契约镜像:');
  files.forEach((file) => console.log('  - ' + file));
}
