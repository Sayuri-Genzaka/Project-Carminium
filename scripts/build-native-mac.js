#!/usr/bin/env node
'use strict';

// macOS 原生音频库构建。
// 目标架构固定为当前 Node/Electron 的架构（Apple Silicon 上即 arm64）：如果本机的
// zig 是 Rosetta（x86_64）版本或在交叉编译，原生 `zig build` 可能产出另一架构的
// dylib，Electron 里 koffi.load/dlopen 会加载失败。这里先按默认方式构建并核对产物
// 架构，发现不匹配时改用显式 -Dtarget 重新构建，仍不匹配则直接失败并说明原因。

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const { detectBinaryArchs } = require('../electron/native_arch');

if (process.platform !== 'darwin') {
  console.error('[build-native-mac] 该脚本只能在 macOS 上运行');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const NATIVE_DIR = path.join(ROOT, 'native');
const OUT_FILE = path.join(ROOT, 'electron', 'bin', 'darwin', 'carminium_audio.dylib');

const ZIG_ARCH_BY_NODE_ARCH = { arm64: 'aarch64', x64: 'x86_64' };
const nodeArch = process.arch === 'ia32' ? 'x86' : process.arch;
const zigArch = ZIG_ARCH_BY_NODE_ARCH[process.arch];
if (!zigArch) {
  console.error('[build-native-mac] 不支持的 Node 架构: ' + process.arch);
  process.exit(1);
}

const sdkRes = spawnSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' });
const sdkPath = (sdkRes.stdout || '').trim();
if (sdkRes.status !== 0 || !sdkPath) {
  console.error('[build-native-mac] 无法获取 macOS SDK 路径: ' + ((sdkRes.stderr || '').trim() || 'xcrun 失败'));
  process.exit(1);
}

function build(extraArgs) {
  const args = [
    'build', 'copy', 'copy-legacy',
    '-Doptimize=ReleaseFast',
    '-Dcpu=baseline',
    '-Dmacos-sdk=' + sdkPath,
    ...extraArgs,
  ];
  console.log('[build-native-mac] zig ' + args.join(' '));
  const res = spawnSync('zig', args, { cwd: NATIVE_DIR, stdio: 'inherit' });
  return res.status === 0;
}

function builtArchs() {
  if (!fs.existsSync(OUT_FILE)) return [];
  return detectBinaryArchs(OUT_FILE);
}

let ok = build([]);
let archs = builtArchs();
if (ok && archs.length && !archs.includes(nodeArch)) {
  console.warn('[build-native-mac] 默认构建产出 [' + archs.join(',') +
    ']，与当前 Electron 架构 ' + nodeArch + ' 不一致，改用显式 target 重新构建');
  ok = build(['-Dtarget=' + zigArch + '-macos']);
  archs = builtArchs();
}
if (!ok) {
  console.error('[build-native-mac] zig build 失败');
  process.exit(1);
}
if (!archs.length) {
  console.error('[build-native-mac] 无法识别产物架构: ' + OUT_FILE);
  process.exit(1);
}
if (!archs.includes(nodeArch)) {
  console.error('[build-native-mac] 产物架构 [' + archs.join(',') + '] 与期望 ' + nodeArch +
    ' 不一致（zig 可能不是原生架构的版本，请安装对应架构的 Zig 后重试）');
  process.exit(1);
}
console.log('[build-native-mac] OK: ' + OUT_FILE + ' [' + archs.join(',') + ']');