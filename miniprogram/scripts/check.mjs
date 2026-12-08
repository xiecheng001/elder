/**
 * 小程序静态检查（无需微信开发者工具）。
 *
 * 校验项：
 * 1. app.json 声明的页面 js/json/wxml/wxss 全部存在；
 * 2. 除 utils/request.js 外，任何文件不得直接调用 wx.request；
 * 3. utils/contracts 镜像与 shared/contracts/generated 源文件内容一致（由同一转换函数生成）；
 * 4. 接单人页面不渲染语音原声 / ASR 字段（白名单约束）；
 * 5. app.json 已声明 requiredPrivateInfos 与位置用途说明。
 *
 * 用法：node miniprogram/scripts/check.mjs
 * 退出码：0 通过，1 失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIRROR_FILES, buildMirror } from './sync-contracts.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MINIPROGRAM_ROOT = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(MINIPROGRAM_ROOT, '..');
const SOURCE_DIR = path.join(REPO_ROOT, 'shared', 'contracts', 'generated');
const MIRROR_DIR = path.join(MINIPROGRAM_ROOT, 'utils', 'contracts');

const errors = [];
const passes = [];

function fail(message) {
  errors.push(message);
}

function pass(message) {
  passes.push(message);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'scripts' || entry.name === 'node_modules') continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\/[^\n]*/g, '');
}

// ---------------------------------------------------------------------------
// 1. app.json 页面完整性
// ---------------------------------------------------------------------------
let appJson = null;
const appJsonPath = path.join(MINIPROGRAM_ROOT, 'app.json');
try {
  appJson = readJson(appJsonPath);
} catch (err) {
  fail('无法解析 app.json: ' + err.message);
}

if (appJson) {
  const pages = Array.isArray(appJson.pages) ? appJson.pages : [];
  if (!pages.length) fail('app.json 未声明任何页面');
  const requiredSuffixes = ['.js', '.json', '.wxml', '.wxss'];
  for (const page of pages) {
    for (const suffix of requiredSuffixes) {
      const file = path.join(MINIPROGRAM_ROOT, page + suffix);
      if (!fs.existsSync(file)) {
        fail('app.json 页面文件缺失: ' + path.relative(MINIPROGRAM_ROOT, file));
      }
    }
  }
  if (pages.length) pass('app.json 页面文件齐全（' + pages.length + ' 个页面）');

  const requiredPrivate = appJson.requiredPrivateInfos || [];
  if (requiredPrivate.indexOf('getLocation') === -1) {
    fail('app.json 未声明 requiredPrivateInfos: getLocation');
  } else {
    pass('app.json 已声明 requiredPrivateInfos: getLocation');
  }

  const permission = appJson.permission || {};
  const locationDesc = permission['scope.userLocation'];
  if (!locationDesc || !locationDesc.desc) {
    fail('app.json 缺少 scope.userLocation 用途说明');
  } else {
    pass('app.json 已声明位置权限用途说明');
  }
}

// ---------------------------------------------------------------------------
// 2. wx.request 只能出现在 utils/request.js
// ---------------------------------------------------------------------------
const files = walk(MINIPROGRAM_ROOT, []);
const requestWrapperPath = path.join(MINIPROGRAM_ROOT, 'utils', 'request.js');
const requestCallPattern = /wx\.request\s*\(/;
let requestViolations = 0;

for (const file of files) {
  if (!/\.(js|wxml)$/.test(file)) continue;
  if (path.resolve(file) === path.resolve(requestWrapperPath)) continue;
  const source = fs.readFileSync(file, 'utf8');
  if (requestCallPattern.test(stripComments(source))) {
    requestViolations += 1;
    fail('页面/业务代码直接调用 wx.request: ' + path.relative(MINIPROGRAM_ROOT, file));
  }
}
if (requestViolations === 0) pass('所有 wx.request 均集中在 utils/request.js');

// ---------------------------------------------------------------------------
// 3. 契约镜像一致性
// ---------------------------------------------------------------------------
for (const item of MIRROR_FILES) {
  const sourcePath = path.join(SOURCE_DIR, item.source);
  const mirrorPath = path.join(MIRROR_DIR, item.target);
  try {
    const expected = buildMirror(item.source, fs.readFileSync(sourcePath, 'utf8'));
    if (!fs.existsSync(mirrorPath)) {
      fail('契约镜像缺失: ' + path.relative(MINIPROGRAM_ROOT, mirrorPath));
      continue;
    }
    const actual = fs.readFileSync(mirrorPath, 'utf8');
    if (actual !== expected) {
      fail(
        '契约镜像与 shared/contracts/generated 不一致: ' + path.relative(MINIPROGRAM_ROOT, mirrorPath) +
          '（请运行 node miniprogram/scripts/sync-contracts.mjs）'
      );
      continue;
    }
    if (actual.indexOf('镜像自 shared/contracts/generated') === -1) {
      fail('契约镜像缺少来源标注: ' + path.relative(MINIPROGRAM_ROOT, mirrorPath));
      continue;
    }
    pass('契约镜像一致: ' + item.source + ' → ' + item.target);
  } catch (err) {
    fail('契约镜像校验异常 ' + item.source + ': ' + err.message);
  }
}

// ---------------------------------------------------------------------------
// 4. 接单人页面不得渲染语音/ASR 字段
// ---------------------------------------------------------------------------
const providerPageDirs = [
  path.join(MINIPROGRAM_ROOT, 'pages', 'provider-orders'),
  path.join(MINIPROGRAM_ROOT, 'pages', 'provider-order-detail'),
];
const forbiddenPattern = /\b(audioRef|asrText|childNote)\b/;
let providerViolations = 0;

for (const dir of providerPageDirs) {
  if (!fs.existsSync(dir)) {
    fail('接单人页面目录缺失: ' + path.relative(MINIPROGRAM_ROOT, dir));
    continue;
  }
  for (const file of walk(dir, [])) {
    if (!/\.(js|wxml|json)$/.test(file)) continue;
    const source = stripComments(fs.readFileSync(file, 'utf8'));
    if (forbiddenPattern.test(source)) {
      providerViolations += 1;
      fail('接单人页面出现敏感字段渲染: ' + path.relative(MINIPROGRAM_ROOT, file));
    }
  }
}
if (providerViolations === 0) pass('接单人页面仅使用白名单字段，无语音/ASR/子女备注字段');

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
console.log('miniprogram 静态检查');
console.log('---------------------');
passes.forEach((item) => console.log('PASS  ' + item));
if (errors.length) {
  console.log('');
  errors.forEach((item) => console.log('FAIL  ' + item));
  console.log('');
  console.log('检查失败：' + errors.length + ' 项');
  process.exit(1);
}

console.log('');
console.log('全部检查通过');
process.exit(0);
