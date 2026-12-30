'use strict';

// 原生库（carminium_audio）的 CPU 架构识别工具。
// 用途：macOS 上仓库/开发目录里可能残留另一架构的旧 dylib（例如 Apple Silicon 下
// 误用 Rosetta x86_64 的 zig 编出来的产物），直接交给 dlopen/koffi.load 只会得到
// 一句含糊的加载失败。加载前先读出可执行文件的架构，只选与当前进程一致的候选，
// 并把不匹配的文件名与架构明确打出来，避免"原生播放没声音、退出时再抛 JS 异常"。

const fs = require('fs');

const CPU_TYPE_X86 = 0x00000007;
const CPU_TYPE_ARM = 0x0000000c;
const CPU_TYPE_X86_64 = 0x01000007;
const CPU_TYPE_ARM64 = 0x0100000c;
const CPU_TYPE_ARM64_32 = 0x0200000c;

const MACHO_CPU_ARCH = {
  [CPU_TYPE_X86]: 'x86',
  [CPU_TYPE_ARM]: 'arm',
  [CPU_TYPE_X86_64]: 'x64',
  [CPU_TYPE_ARM64]: 'arm64',
  [CPU_TYPE_ARM64_32]: 'arm64',
};

const PE_MACHINE_ARCH = {
  0x014c: 'x86',
  0x01c0: 'arm',
  0x01c2: 'arm',
  0x01c4: 'arm',
  0x8664: 'x64',
  0xaa64: 'arm64',
};

const ELF_MACHINE_ARCH = {
  3: 'x86',
  40: 'arm',
  62: 'x64',
  183: 'arm64',
};

// Node 的 process.arch 与库文件里读出来的架构名对齐
function processArch() {
  const a = process.arch;
  if (a === 'x64' || a === 'arm64') return a;
  if (a === 'ia32') return 'x86';
  if (a === 'arm') return 'arm';
  return null;
}

// 读取文件头部的 4KB（Mach-O / PE / ELF 的架构信息都在最前面），返回识别到的架构
// 名称数组：普通可执行文件只有 1 个元素，macOS 的 fat/universal 二进制则有多个；
// 无法识别（或读取失败）时返回空数组。
function _archsFromHeader(buf) {
  const archs = [];
  const push = (a) => { if (a && !archs.includes(a)) archs.push(a); };
  if (!buf || buf.length < 4) return archs;

  const magicBE = buf.readUInt32BE(0);

  // ── Mach-O（macOS） ──────────────────────────────────────────────────
  // fat 二进制（FAT_MAGIC / FAT_MAGIC_64，字段大端；CIGAM 为小端）
  const isFatBE = magicBE === 0xcafebabe || magicBE === 0xcafebabf;
  const isFatLE = magicBE === 0xbebafeca || magicBE === 0xbfbafeca;
  if (isFatBE || isFatLE) {
    const readU32 = isFatBE ? (o) => buf.readUInt32BE(o) : (o) => buf.readUInt32LE(o);
    const entrySize = (isFatBE ? magicBE : buf.readUInt32LE(0)) === 0xcafebabf ? 32 : 20;
    const count = readU32(4);
    for (let i = 0, off = 8; i < count && off + 4 <= buf.length; i++, off += entrySize) {
      push(MACHO_CPU_ARCH[readU32(off)]);
    }
    return archs;
  }
  // 瘦（thin）Mach-O：64 位 LE 的魔数按小端读是 0xfeedfacf
  const magicLE = buf.length >= 8 ? buf.readUInt32LE(0) : 0;
  const thinLE = magicLE === 0xfeedfacf || magicLE === 0xfeedface;
  const thinBE = magicBE === 0xfeedfacf || magicBE === 0xfeedface;
  if ((thinLE || thinBE) && buf.length >= 8) {
    push(MACHO_CPU_ARCH[thinLE ? buf.readUInt32LE(4) : buf.readUInt32BE(4)]);
    return archs;
  }

  // ── PE（Windows DLL/EXE） ────────────────────────────────────────────
  if (buf[0] === 0x4d && buf[1] === 0x5a && buf.length >= 0x40) {
    const peOff = buf.readUInt32LE(0x3c);
    if (peOff + 6 <= buf.length &&
        buf[peOff] === 0x50 && buf[peOff + 1] === 0x45 &&
        buf[peOff + 2] === 0x00 && buf[peOff + 3] === 0x00) {
      push(PE_MACHINE_ARCH[buf.readUInt16LE(peOff + 4)]);
      return archs;
    }
    return archs;
  }

  // ── ELF（Linux .so） ────────────────────────────────────────────────
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46 && buf.length >= 20) {
    const le = buf[5] !== 2; // EI_DATA: 1 = little endian, 2 = big endian
    push(ELF_MACHINE_ARCH[le ? buf.readUInt16LE(18) : buf.readUInt16BE(18)]);
    return archs;
  }

  return archs;
}

function detectBinaryArchs(filePath) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return _archsFromHeader(buf.subarray(0, n));
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* 忽略 */ }
    }
  }
}

module.exports = {
  detectBinaryArchs,
  processArch,
  _archsFromHeader,
};