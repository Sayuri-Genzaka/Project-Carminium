//! 轻量音频容器探测（FLAC / WAV / MP3 / OGG Vorbis / Opus / MP4-M4A）。
//!
//! 思路参考 SPlayer-Next 把格式探测/元数据读取下沉到原生层的做法：
//! 在 Zig DLL 内直接读容器头部/尾部，不启动 ffprobe 子进程，不解析整首歌。
//! 返回 JSON 交给 JS 侧归类音质、读取时长/声道/布局；未覆盖的格式返回错误，
//! 由调用方回退到 ffprobe，保证兼容性。
//!
//! 只做只读探测，内存占用固定（≤ 数百 KB，MP4 moov 上限 8MB）。

const std = @import("std");
const builtin = @import("builtin");

const c = @cImport({
    @cDefine("_CRT_SECURE_NO_WARNINGS", "1");
    @cInclude("stdio.h");
});

const Probe = struct {
    codec: []const u8 = "",
    profile: []const u8 = "",
    format_name: []const u8 = "",
    sample_rate: u32 = 0,
    channels: u16 = 0,
    bits: u16 = 0,
    bitrate: u64 = 0,
    duration_ms: u64 = 0,
};

fn openFile(path: [:0]const u8) ?*c.FILE {
    if (builtin.os.tag == .windows) {
        if (@hasDecl(c, "_wfopen")) {
            const wide = std.unicode.utf8ToUtf16LeAllocZ(std.heap.c_allocator, path) catch return null;
            defer std.heap.c_allocator.free(wide);
            const mode = std.unicode.utf8ToUtf16LeStringLiteral("rb");
            return c._wfopen(wide.ptr, mode.ptr);
        }
    }
    return c.fopen(path.ptr, "rb");
}

fn closeFile(f: *c.FILE) void {
    _ = c.fclose(f);
}

fn fileSize(f: *c.FILE) u64 {
    if (c.fseek(f, 0, c.SEEK_END) != 0) return 0;
    const n = c.ftell(f);
    if (n < 0) return 0;
    if (c.fseek(f, 0, c.SEEK_SET) != 0) return 0;
    return @intCast(n);
}

fn readAt(f: *c.FILE, off: u64, buf: []u8) bool {
    if (off > 0x7fffffff or buf.len == 0) return false;
    if (c.fseek(f, @intCast(off), c.SEEK_SET) != 0) return false;
    const n = c.fread(buf.ptr, 1, buf.len, f);
    return n == buf.len;
}

fn u16le(b: []const u8, o: usize) u16 {
    return @as(u16, b[o]) | (@as(u16, b[o + 1]) << 8);
}
fn u16be(b: []const u8, o: usize) u16 {
    return (@as(u16, b[o]) << 8) | @as(u16, b[o + 1]);
}
fn u24le(b: []const u8, o: usize) u32 {
    return @as(u32, b[o]) | (@as(u32, b[o + 1]) << 8) | (@as(u32, b[o + 2]) << 16);
}
fn u24be(b: []const u8, o: usize) u32 {
    return (@as(u32, b[o]) << 16) | (@as(u32, b[o + 1]) << 8) | @as(u32, b[o + 2]);
}
fn u32le(b: []const u8, o: usize) u32 {
    return @as(u32, b[o]) | (@as(u32, b[o + 1]) << 8) | (@as(u32, b[o + 2]) << 16) | (@as(u32, b[o + 3]) << 24);
}
fn u32be(b: []const u8, o: usize) u32 {
    return (@as(u32, b[o]) << 24) | (@as(u32, b[o + 1]) << 16) | (@as(u32, b[o + 2]) << 8) | @as(u32, b[o + 3]);
}
fn u64be(b: []const u8, o: usize) u64 {
    var v: u64 = 0;
    var i: usize = 0;
    while (i < 8) : (i += 1) v = (v << 8) | @as(u64, b[o + i]);
    return v;
}
fn isTag(b: []const u8, o: usize, tag: *const [4]u8) bool {
    if (o + 4 > b.len) return false;
    return std.mem.eql(u8, b[o .. o + 4], tag);
}

fn bitrateFromDuration(file_size: u64, duration_ms: u64) u64 {
    if (duration_ms == 0) return 0;
    return file_size * 8 * 1000 / duration_ms;
}

fn probeFlac(f: *c.FILE, file_size: u64, buf: []u8) ?Probe {
    if (buf.len < 42) return null;
    if (!readAt(f, 0, buf[0..42])) return null;
    if (!std.mem.eql(u8, buf[0..4], "fLaC")) return null;
    const block_type = buf[4] & 0x7f;
    const block_len = u24be(buf, 5);
    if (block_type != 0 or block_len < 34) return null;
    if (buf.len < 8 + 34) return null;
    // STREAMINFO 从偏移 8 开始；采样率/声道/位深/总采样数打包在 bytes 18..26
    const v = u64be(buf, 18);
    const sr: u32 = @intCast((v >> 44) & 0xfffff);
    const ch: u16 = @intCast(((v >> 41) & 7) + 1);
    const bps: u16 = @intCast(((v >> 36) & 31) + 1);
    const total_samples = v & 0xfffffffff;
    if (sr == 0) return null;
    const dur_ms: u64 = if (total_samples > 0)
        total_samples * 1000 / sr
    else
        0;
    return Probe{
        .codec = "flac",
        .format_name = "flac",
        .sample_rate = sr,
        .channels = ch,
        .bits = bps,
        .duration_ms = dur_ms,
        .bitrate = if (dur_ms > 0) bitrateFromDuration(file_size, dur_ms) else file_size * 8 / 1000,
    };
}

fn probeWav(f: *c.FILE, file_size: u64, buf: []u8) ?Probe {
    if (buf.len < 64) return null;
    if (!readAt(f, 0, buf[0..64])) return null;
    if (!std.mem.eql(u8, buf[0..4], "RIFF") or !std.mem.eql(u8, buf[8..12], "WAVE")) return null;

    var off: u64 = 12;
    var fmt_tag: u16 = 0;
    var channels: u16 = 0;
    var sr: u32 = 0;
    var byte_rate: u32 = 0;
    var block_align: u16 = 0;
    var bits: u16 = 0;
    var data_size: u64 = 0;
    var found_fmt = false;

    var iter: u32 = 0;
    while (iter < 64) : (iter += 1) {
        if (!readAt(f, off, buf[0..8])) break;
        const id = buf[0..4].*;
        const csize: u64 = u32le(buf, 4);
        var hdr: u64 = 8;
        if (std.mem.eql(u8, &id, "RF64") or std.mem.eql(u8, &id, "ds64")) {
            // 简化：跳过 ds64 数据块；RF64 的 data 尺寸 0xFFFFFFFF 时无法精确算时长
        }
        if (std.mem.eql(u8, &id, "fmt ")) {
            if (csize > 512 or csize < 16) break;
            if (!readAt(f, off + 8, buf[0..@as(usize, @intCast(csize))])) break;
            const fb = buf[0..@as(usize, @intCast(csize))];
            fmt_tag = u16le(fb, 0);
            channels = u16le(fb, 2);
            sr = u32le(fb, 4);
            byte_rate = u32le(fb, 8);
            block_align = u16le(fb, 12);
            bits = u16le(fb, 14);
            if (fmt_tag == 0xFFFE and fb.len >= 40) {
                // WAVEFORMATEXTENSIBLE：子格式 GUID 前两字节即实际 format tag
                fmt_tag = u16le(fb, 24);
                const valid_bits = u16le(fb, 18);
                if (valid_bits > 0 and valid_bits <= bits) bits = valid_bits;
            }
            found_fmt = true;
            if (data_size > 0) break;
        } else if (std.mem.eql(u8, &id, "data")) {
            data_size = csize;
            if (found_fmt and data_size != 0xffffffff) break;
            if (found_fmt) return null; // 尺寸未知，交给 ffprobe
        }
        if (csize == 0xffffffff) return null;
        hdr += csize;
        if (hdr & 1 == 1) hdr += 1;
        if (off > file_size or off + hdr <= off) return null;
        off += hdr;
        if (off >= file_size) break;
    }
    if (!found_fmt or channels == 0 or sr == 0 or bits == 0) return null;

    const codec: []const u8 = switch (fmt_tag) {
        1 => switch (bits) {
            8 => "pcm_u8",
            16 => "pcm_s16le",
            24 => "pcm_s24le",
            32 => "pcm_s32le",
            else => return null,
        },
        3 => if (bits == 32) "pcm_f32le" else if (bits == 64) "pcm_f64le" else return null,
        6 => "pcm_alaw",
        7 => "pcm_mulaw",
        else => return null,
    };

    if (byte_rate == 0) byte_rate = sr * channels * (bits / 8);
    if (byte_rate == 0) return null;
    const dur_ms: u64 = if (data_size > 0)
        (data_size * 1000) / byte_rate
    else
        0;
    return Probe{
        .codec = codec,
        .format_name = "wav",
        .sample_rate = sr,
        .channels = channels,
        .bits = bits,
        .duration_ms = dur_ms,
        .bitrate = @as(u64, byte_rate) * 8,
    };
}

fn mp3Bitrate(version: u2, layer: u2, idx: u8) u32 {
    // version: 3=MPEG1, 2=MPEG2, 0=MPEG2.5 ; layer: 3=I, 2=II, 1=III
    if (idx == 0 or idx == 15) return 0;
    if (layer == 1) { // Layer III
        const v1 = [_]u32{ 0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0 };
        const v2 = [_]u32{ 0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0 };
        return if (version == 3) v1[idx] else v2[idx];
    } else if (layer == 2) { // Layer II
        const v1 = [_]u32{ 0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0 };
        const v2 = [_]u32{ 0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0 };
        return if (version == 3) v1[idx] else v2[idx];
    } else { // Layer I
        const v1 = [_]u32{ 0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0 };
        return if (version == 3) v1[idx] else 0;
    }
}

fn probeMp3(f: *c.FILE, file_size: u64, buf: []u8) ?Probe {
    if (buf.len < 4096) return null;
    if (!readAt(f, 0, buf[0..1024])) return null;
    var audio_start: u64 = 0;
    if (buf[0] == 'I' and buf[1] == 'D' and buf[2] == '3') {
        const sz = (@as(u32, buf[6] & 0x7f) << 21) | (@as(u32, buf[7] & 0x7f) << 14) |
            (@as(u32, buf[8] & 0x7f) << 7) | @as(u32, buf[9] & 0x7f);
        audio_start = 10 + @as(u64, sz) + (if (buf[5] & 0x10 != 0) @as(u64, 10) else 0);
    }
    if (audio_start + 4096 >= file_size) return null;
    // 读 32KB 找第一个有效帧头
    const span: usize = 32768;
    const to_read: usize = @intCast(@min(@as(u64, span), file_size - audio_start));
    if (to_read < 16) return null;
    if (!readAt(f, audio_start, buf[0..to_read])) return null;
    const b = buf[0..to_read];

    var pos: usize = 0;
    var found: ?usize = null;
    while (pos + 4 < b.len) : (pos += 1) {
        if (b[pos] != 0xff or (b[pos + 1] & 0xe0) != 0xe0) continue;
        const ver: u2 = @intCast((b[pos + 1] >> 3) & 3);
        if (ver == 1) continue; // reserved
        const layer_bits: u2 = @intCast((b[pos + 1] >> 1) & 3);
        if (layer_bits == 0) continue;
        const br_idx: u8 = (b[pos + 2] >> 4) & 0x0f;
        const sr_idx: u8 = (b[pos + 2] >> 2) & 3;
        if (br_idx == 0 or br_idx == 15 or sr_idx == 3) continue;
        if (mp3Bitrate(ver, layer_bits, br_idx) == 0) continue;
        // 一些 .aac(ADTS) 也会命中前 12 位，但 layer==1..3 的 MP3 才继续
        found = pos;
        break;
    }
    const p = found orelse return null;
    const ver: u2 = @intCast((b[p + 1] >> 3) & 3);
    const layer_bits: u2 = @intCast((b[p + 1] >> 1) & 3);
    const br_idx: u8 = (b[p + 2] >> 4) & 0x0f;
    const sr_idx: u8 = (b[p + 2] >> 2) & 3;
    const ch_mode: u8 = (b[p + 3] >> 6) & 3;
    const channels: u16 = if (ch_mode == 3) 1 else 2;
    const sr_base = [_]u32{ 44100, 48000, 32000 };
    var sr: u32 = sr_base[sr_idx];
    if (ver == 2) sr /= 2;
    if (ver == 0) sr /= 4;
    const layer: u8 = switch (layer_bits) {
        1 => 3,
        2 => 2,
        3 => 1,
        else => return null,
    };
    const bitrate: u32 = mp3Bitrate(ver, layer_bits, br_idx);
    const samples_per_frame: u32 = if (layer == 3 and ver != 3) 576 else 1152;
    const pad: u32 = (b[p + 2] >> 1) & 1;
    const frame_len: usize = if (layer == 1)
        ((12 * bitrate * 1000 / sr) + pad) * 4
    else if (layer == 3 and ver != 3)
        (72 * bitrate * 1000 / sr) + pad
    else
        (144 * bitrate * 1000 / sr) + pad;

    var frames: u64 = 0;
    // Xing / Info 头（VBR 的第一帧）
    if (layer == 3 and p + frame_len <= b.len) {
        const side: usize = if (ver == 3)
            (if (channels == 1) 17 else 32)
        else
            (if (channels == 1) 9 else 17);
        const x = p + 4 + side;
        if (x + 8 <= b.len and (std.mem.eql(u8, b[x .. x + 4], "Xing") or std.mem.eql(u8, b[x .. x + 4], "Info"))) {
            const flags = u32be(b, x + 4);
            if (flags & 1 != 0 and x + 12 <= b.len) {
                frames = u32be(b, x + 8);
            }
        } else if (p + 4 + 32 + 14 <= b.len and std.mem.eql(u8, b[p + 4 + 32 .. p + 4 + 36], "VBRI")) {
            frames = u32be(b, p + 4 + 32 + 14);
        }
    }
    const dur_ms: u64 = if (frames > 0)
        frames * samples_per_frame * 1000 / sr
    else blk: {
        const audio_bytes = file_size - audio_start;
        if (bitrate == 0) break :blk 0;
        const est_frames = audio_bytes * 8 / (bitrate * 1000);
        break :blk est_frames * samples_per_frame * 1000 / sr;
    };
    return Probe{
        .codec = "mp3",
        .format_name = "mp3",
        .sample_rate = sr,
        .channels = channels,
        .bits = 0,
        .duration_ms = dur_ms,
        .bitrate = @as(u64, bitrate) * 1000,
    };
}

fn lastOggGranule(f: *c.FILE, file_size: u64, buf: []u8) ?u64 {
    if (file_size < 27) return null;
    var tail_len: u64 = @min(file_size, 131072);
    if (tail_len > buf.len) tail_len = buf.len;
    if (tail_len < 27) return null;
    const start = file_size - tail_len;
    if (!readAt(f, start, buf[0..@as(usize, @intCast(tail_len))])) return null;
    const b = buf[0..@as(usize, @intCast(tail_len))];
    var i: usize = b.len - 27;
    while (true) {
        if (std.mem.eql(u8, b[i .. i + 4], "OggS")) {
            // 简单校验 version==0，并跳过 0xFFFFFFFFFFFFFFFF（无 granule 的页）
            var gran: u64 = 0;
            var k: usize = 0;
            while (k < 8) : (k += 1) gran |= @as(u64, b[i + 6 + k]) << @intCast(8 * k);
            if (gran != 0xffffffffffffffff and b[i + 4] == 0) return gran;
        }
        if (i == 0) break;
        i -= 1;
    }
    return null;
}

fn probeOgg(f: *c.FILE, file_size: u64, buf: []u8) ?Probe {
    if (buf.len < 4096) return null;
    const span: usize = 65536;
    const to_read: usize = @intCast(@min(@as(u64, span), file_size));
    if (to_read < 64) return null;
    if (!readAt(f, 0, buf[0..to_read])) return null;
    const b = buf[0..to_read];
    if (!std.mem.startsWith(u8, b, "OggS")) return null;

    const vorbis_sig = "\x01vorbis";
    if (std.mem.indexOf(u8, b, vorbis_sig)) |sig| {
        if (sig + 28 > b.len) return null;
        const sr = u32le(b, sig + 12);
        const ch = b[sig + 11];
        var nominal: i64 = @intCast(u32le(b, sig + 20));
        if (nominal < 0 or nominal > 2000000) nominal = 0;
        const total_samples = lastOggGranule(f, file_size, buf) orelse 0;
        const dur_ms: u64 = if (sr > 0) total_samples * 1000 / sr else 0;
        if (sr == 0 or ch == 0 or dur_ms == 0) return null;
        return Probe{
            .codec = "vorbis",
            .format_name = "ogg",
            .sample_rate = sr,
            .channels = ch,
            .bits = 0,
            .duration_ms = dur_ms,
            .bitrate = if (nominal > 0) @intCast(nominal) else bitrateFromDuration(file_size, dur_ms),
        };
    }
    if (std.mem.indexOf(u8, b, "OpusHead")) |sig| {
        if (sig + 19 > b.len) return null;
        const ch = b[sig + 9];
        const preskip = u16le(b, sig + 10);
        const gran = lastOggGranule(f, file_size, buf) orelse return null;
        const total: i64 = @as(i64, @intCast(gran)) - @as(i64, preskip);
        if (total <= 0 or ch == 0) return null;
        const dur_ms: u64 = @intCast(@divTrunc(total * 1000, 48000));
        return Probe{
            .codec = "opus",
            .format_name = "ogg",
            .sample_rate = 48000,
            .channels = ch,
            .bits = 0,
            .duration_ms = dur_ms,
            .bitrate = bitrateFromDuration(file_size, dur_ms),
        };
    }
    return null;
}

const AtomRange = struct { off: usize, len: usize };

const Mp4Sample = struct {
    codec: []const u8,
    channels: u16,
    bits: u16,
    sr: u32,
};

fn findAtom(b: []const u8, start: usize, end: usize, fourcc: *const [4]u8) ?AtomRange {
    var o: usize = start;
    while (o + 8 <= end) {
        const size = u32be(b, o);
        if (size < 8) return null;
        const total: usize = @intCast(size);
        if (o + total > end) {
            if (size == 0) {
                // 到容器末尾
                if (isTag(b, o + 4, fourcc)) return .{ .off = o + 8, .len = end - o - 8 };
                return null;
            }
            return null;
        }
        if (isTag(b, o + 4, fourcc)) return .{ .off = o + 8, .len = total - 8 };
        o += total;
    }
    return null;
}

fn findAtomAny(b: []const u8, start: usize, end: usize, fourcc: *const [4]u8) ?AtomRange {
    var o: usize = start;
    while (o + 8 <= end) {
        const size32 = u32be(b, o);
        var header: usize = 8;
        var total: usize = @intCast(size32);
        if (size32 == 1) {
            if (o + 16 > end) return null;
            const big = u64be(b, o + 8);
            if (big > 0xffffffff) return null;
            total = @intCast(big);
            header = 16;
        } else if (size32 == 0) {
            total = end - o;
        }
        if (total < header or o + total > end) return null;
        if (isTag(b, o + 4, fourcc)) return .{ .off = o + header, .len = total - header };
        o += total;
    }
    return null;
}

fn parseMp4Track(b: []const u8, trak: AtomRange) ?struct { sample: Mp4Sample, duration_ms: u64 } {
    const trak_end = trak.off + trak.len;
    const mdia = findAtom(b, trak.off, trak_end, "mdia") orelse return null;
    const mdia_end = mdia.off + mdia.len;
    const mdhd = findAtom(b, mdia.off, mdia_end, "mdhd") orelse return null;
    if (mdhd.len < 20) return null;
    const ver = b[mdhd.off];
    var timescale: u32 = 0;
    var duration: u64 = 0;
    if (ver == 1) {
        if (mdhd.len < 32) return null;
        timescale = u32be(b, mdhd.off + 20);
        duration = u64be(b, mdhd.off + 24);
    } else {
        timescale = u32be(b, mdhd.off + 12);
        duration = u32be(b, mdhd.off + 16);
    }
    const hdlr = findAtom(b, mdia.off, mdia_end, "hdlr") orelse return null;
    if (hdlr.len < 12) return null;
    if (!std.mem.eql(u8, b[hdlr.off + 8 .. hdlr.off + 12], "soun")) return null;
    const minf = findAtom(b, mdia.off, mdia_end, "minf") orelse return null;
    const stbl = findAtom(b, minf.off, minf.off + minf.len, "stbl") orelse return null;
    const stsd = findAtom(b, stbl.off, stbl.off + stbl.len, "stsd") orelse return null;
    if (stsd.len < 16) return null;
    // stsd: version/flags(4) + entry_count(4) + sample entry(box header 8 + payload)
    const ent = stsd.off + 8;
    if (ent + 8 > stsd.off + stsd.len) return null;
    const ent_size = u32be(b, ent);
    if (ent_size < 28) return null;
    if (!isTag(b, ent + 4, "mp4a") and !isTag(b, ent + 4, "alac") and !isTag(b, ent + 4, "Opus") and !isTag(b, ent + 4, "fLaC")) return null;
    const payload = ent + 8;
    if (payload + 28 > b.len) return null;
    const channels = u16be(b, payload + 16);
    const sample_size = u16be(b, payload + 18);
    const sr_fixed = u32be(b, payload + 24);
    var sr: u32 = sr_fixed >> 16;
    if (sr == 0) return null;
    var codec: []const u8 = "aac";
    var bits: u16 = 0;
    if (isTag(b, ent + 4, "alac")) {
        codec = "alac";
        bits = if (sample_size > 0) sample_size else 16;
    } else if (isTag(b, ent + 4, "Opus")) {
        codec = "opus";
        sr = 48000;
    } else if (isTag(b, ent + 4, "fLaC")) {
        codec = "flac";
        bits = sample_size;
    } else {
        // mp4a: 看 esds 的 objectTypeIndication 区分 AAC / MP3
        const esds = findAtom(b, payload + 28, payload + ent_size - 8, "esds");
        if (esds) |e| {
            // esds fullbox 4; 描述符标签 0x03 ... 0x04 len objectTypeIndication
            var k: usize = e.off + 4;
            const end = e.off + e.len;
            while (k + 2 < end) {
                const tag = b[k];
                k += 1;
                var dlen: usize = 0;
                var n: usize = 0;
                while (k < end and n < 4) : (n += 1) {
                    const x = b[k];
                    k += 1;
                    dlen = (dlen << 7) | (x & 0x7f);
                    if (x & 0x80 == 0) break;
                }
                if (tag == 0x04 and k + 2 < end) {
                    const oti = b[k + 1];
                    if (oti == 0x69 or oti == 0x6b) codec = "mp3";
                    k += dlen;
                } else {
                    k += dlen;
                }
                if (codec.len > 0) break;
            }
        }
        if (codec.len > 0) {}
    }
    var dur_ms: u64 = 0;
    if (timescale > 0 and duration > 0 and duration != 0xffffffff) {
        dur_ms = duration * 1000 / timescale;
    }
    return .{
        .sample = .{ .codec = codec, .channels = channels, .bits = bits, .sr = sr },
        .duration_ms = dur_ms,
    };
}

fn probeMp4(f: *c.FILE, file_size: u64, buf: []u8) ?Probe {
    _ = buf;
    if (file_size < 32) return null;
    var hdr: [16]u8 = undefined;
    var off: u64 = 0;
    var moov_off: u64 = 0;
    var moov_len: u64 = 0;
    var iter: u32 = 0;
    while (iter < 64 and off + 8 <= file_size) : (iter += 1) {
        if (!readAt(f, off, hdr[0..8])) return null;
        const sz32 = u32be(&hdr, 0);
        var hsize: u64 = 8;
        var atom_len: u64 = sz32;
        if (sz32 == 1) {
            if (!readAt(f, off + 8, hdr[8..16])) return null;
            atom_len = u64be(&hdr, 8);
            hsize = 16;
        } else if (sz32 == 0) {
            atom_len = file_size - off;
        }
        if (atom_len < hsize or off + atom_len > file_size) return null;
        const typ = hdr[4..8];
        if (std.mem.eql(u8, typ, "moov")) {
            moov_off = off + hsize;
            moov_len = atom_len - hsize;
            break;
        }
        off += atom_len;
    }
    if (moov_off == 0 or moov_len < 8) return null;
    if (moov_len > 8 * 1024 * 1024) return null;
    const moov = std.heap.c_allocator.alloc(u8, @intCast(moov_len)) catch return null;
    defer std.heap.c_allocator.free(moov);
    if (!readAt(f, moov_off, moov)) return null;

    var o: usize = 0;
    while (o + 8 <= moov.len) {
        const sz32 = u32be(moov, o);
        var hsize: usize = 8;
        var total: usize = @intCast(sz32);
        if (sz32 == 1) {
            if (o + 16 > moov.len) break;
            const big = u64be(moov, o + 8);
            if (big > moov.len) break;
            total = @intCast(big);
            hsize = 16;
        } else if (sz32 == 0) {
            total = moov.len - o;
        }
        if (total < hsize or o + total > moov.len) break;
        if (isTag(moov, o + 4, "trak")) {
            const body = AtomRange{ .off = o + hsize, .len = total - hsize };
            if (parseMp4Track(moov, body)) |tr| {
                if (tr.duration_ms == 0 or tr.sample.sr == 0 or tr.sample.channels == 0) return null;
                return Probe{
                    .codec = tr.sample.codec,
                    .format_name = "m4a",
                    .sample_rate = tr.sample.sr,
                    .channels = tr.sample.channels,
                    .bits = tr.sample.bits,
                    .duration_ms = tr.duration_ms,
                    .bitrate = bitrateFromDuration(file_size, tr.duration_ms),
                };
            }
        }
        o += total;
    }
    return null;
}

fn probeFile(path: [:0]const u8) ?Probe {
    const f = openFile(path) orelse return null;
    defer closeFile(f);
    const fs_size = fileSize(f);
    if (fs_size < 16) return null;
    const buf = std.heap.c_allocator.alloc(u8, 131072) catch return null;
    defer std.heap.c_allocator.free(buf);
    if (!readAt(f, 0, buf[0..16])) return null;

    if (std.mem.eql(u8, buf[0..4], "fLaC")) return probeFlac(f, fs_size, buf);
    if (std.mem.eql(u8, buf[0..4], "RIFF")) return probeWav(f, fs_size, buf);
    if (buf[0] == 'O' and buf[1] == 'g' and buf[2] == 'g' and buf[3] == 'S') return probeOgg(f, fs_size, buf);
    // MP4/M4A：首 atom 通常是 ftyp 或 moov
    if ((buf[4] == 'f' and buf[5] == 't' and buf[6] == 'y' and buf[7] == 'p') or
        (buf[4] == 'm' and buf[5] == 'o' and buf[6] == 'o' and buf[7] == 'v') or
        (buf[4] == 's' and buf[5] == 't' and buf[6] == 'y' and buf[7] == 'p'))
    {
        if (probeMp4(f, fs_size, buf)) |p| return p;
    }
    if (std.mem.eql(u8, buf[0..4], "FORM")) {
        // AIFF/AIFC 暂不在此处理（交给 ffprobe）
        return null;
    }
    // MP3 / ID3
    if ((buf[0] == 'I' and buf[1] == 'D' and buf[2] == '3') or
        (buf[0] == 0xff and (buf[1] & 0xe0) == 0xe0))
    {
        return probeMp3(f, fs_size, buf);
    }
    return null;
}

pub fn probeAudio(path: [*:0]const u8, out: [*]u8, out_cap: u32) i32 {
    if (out_cap < 64) return -1;
    const p = std.mem.span(path);
    const probe = probeFile(p) orelse return -2;
    const dst = out[0..out_cap];
    const json = std.fmt.bufPrint(dst,
        "{{\"codec\":\"{s}\",\"profile\":\"{s}\",\"formatName\":\"{s}\",\"sampleRate\":{d},\"channels\":{d},\"bits\":{d},\"bitrate\":{d},\"durationMs\":{d}}}",
        .{ probe.codec, probe.profile, probe.format_name, probe.sample_rate, probe.channels, probe.bits, probe.bitrate, probe.duration_ms },
    ) catch return -3;
    return @intCast(json.len);
}