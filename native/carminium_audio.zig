
const std = @import("std");
const audio_probe = @import("audio_probe.zig");
const lyrics_parse = @import("lyrics_parse.zig");

const c = @cImport({
    @cDefine("MA_NO_ENCODING", "");
    @cDefine("MA_NO_GENERATION", "");
    @cDefine("MA_NO_DECODING", "");
    @cInclude("miniaudio.h");
});

/// 环形缓冲的允许范围。调用方按采样率/声道数算出 1 秒容量传进来，
/// 这里只做上下限兜底，避免任何路径再分配出 4MB 以上的固定缓冲。
const MIN_RING_BYTES: u64 = 256 * 1024;
const MAX_RING_BYTES: u64 = 2 * 1024 * 1024;
const DEFAULT_RING_BYTES: u64 = 1024 * 1024;

pub const SHARE_SHARED: i32 = 0;
pub const SHARE_EXCLUSIVE: i32 = 1;

var g_device: c.ma_device = undefined;
var g_context: c.ma_context = undefined;
var g_has_context: bool = false;
var g_initialized: bool = false;
var g_playing: bool = false;
var g_volume_bits: std.atomic.Value(u32) = std.atomic.Value(u32).init(@bitCast(@as(f32, 1.0)));
var g_share_mode: i32 = SHARE_EXCLUSIVE;

var g_sample_rate: u32 = 0;
var g_channels: u16 = 0;
var g_bytes_per_frame: u32 = 0;

var g_ring: ?[]u8 = null;
var g_ring_size: u64 = 0;
var g_ring_mask: u64 = 0;
/// 生产者（主进程 push）与消费者（音频回调）各自推进的单调字节位置。
/// 清空缓冲只把读指针 CAS 到写指针，不再把两个指针同时归零，
/// 因此不会出现“音频回调正在读时指针被清零”的竞态。
var g_ring_w: std.atomic.Value(u64) = std.atomic.Value(u64).init(0);
var g_ring_r: std.atomic.Value(u64) = std.atomic.Value(u64).init(0);

/// 自 ca_init 起累计消费的帧数，只增不减；清空缓冲不重置它，
/// 调用方用基线差值计算播放位置。
var g_frames_consumed: std.atomic.Value(u64) = std.atomic.Value(u64).init(0);

var g_linux_fallback_tried: bool = false;

fn initContext(context: *c.ma_context) c.ma_result {
    if (@import("builtin").os.tag == .linux) {
        const backends = [_]c.ma_backend{
            c.ma_backend_pulseaudio,
            c.ma_backend_alsa,
        };
        const result = c.ma_context_init(&backends, backends.len, null, context);
        if (result == c.MA_SUCCESS) return result;
        if (!g_linux_fallback_tried) {
            g_linux_fallback_tried = true;
            std.log.warn("Preferred audio backends failed, trying all available", .{});
            return c.ma_context_init(null, 0, null, context);
        }
        return result;
    }
    return c.ma_context_init(null, 0, null, context);
}

fn dataCallback(
    pDevice: ?*c.ma_device,
    pOutput: ?*anyopaque,
    pInput: ?*const anyopaque,
    frameCount: c.ma_uint32,
) callconv(.c) void {
    _ = pDevice;
    _ = pInput;

    if (pOutput == null) return;

    const out: [*]f32 = @ptrCast(@alignCast(pOutput.?));
    const frames_needed: u32 = frameCount;

    const frames_written = readRingToF32Direct(out, frames_needed);

    if (frames_written < frames_needed) {
        const start_sample = frames_written * g_channels;
        const end_sample = frames_needed * g_channels;
        var i: u32 = start_sample;
        while (i < end_sample) : (i += 1) {
            out[i] = 0.0;
        }
    }

    const vol: f32 = @bitCast(g_volume_bits.load(.monotonic));
    if (vol < 1.0) {
        applyVolume(out[0 .. @as(usize, frames_needed) * g_channels], vol);
    }
}

fn readRingToF32Direct(out: [*]f32, max_frames: u32) u32 {
    const ring = g_ring orelse return 0;
    const bytes_per_frame = g_bytes_per_frame;
    if (bytes_per_frame == 0) return 0;

    const want_bytes = @as(u64, max_frames) * bytes_per_frame;

    const rp = g_ring_r.load(.acquire);
    const wp = g_ring_w.load(.acquire);
    const available = wp -% rp;
    const to_read_bytes = @min(want_bytes, available);
    const to_read_frames: u32 = @intCast(to_read_bytes / bytes_per_frame);
    if (to_read_frames == 0) return 0;
    const read_bytes: u64 = @as(u64, to_read_frames) * bytes_per_frame;

    const dst: [*]u8 = @ptrCast(out);
    var read: u64 = 0;
    while (read < read_bytes) {
        const pos: usize = @intCast((rp + read) & g_ring_mask);
        const chunk: u64 = @min(read_bytes - read, g_ring_size - @as(u64, @intCast(pos)));
        const chunk_usize: usize = @intCast(chunk);
        const read_usize: usize = @intCast(read);
        @memcpy(
            dst[read_usize .. read_usize + chunk_usize],
            ring[pos .. pos + chunk_usize],
        );
        read += chunk;
    }

    // 发布读指针；若期间被 ca_clear_buffer 推进过，本次读到的数据属于旧时间轴，
    // 丢弃并返回 0（调用方会补静音），避免清空后立刻又播出一段旧音频。
    if (g_ring_r.cmpxchgStrong(rp, rp + read_bytes, .release, .acquire) != null) {
        return 0;
    }

    _ = g_frames_consumed.fetchAdd(to_read_frames, .monotonic);
    return to_read_frames;
}

fn applyVolume(buf: []f32, vol: f32) void {
    var i: usize = 0;
    while (i < buf.len) : (i += 1) {
        buf[i] *= vol;
    }
}

fn roundUpPowerOfTwo(v: u64) u64 {
    var n: u64 = MIN_RING_BYTES;
    while (n < v and n < MAX_RING_BYTES) : (n <<= 1) {}
    return @min(n, MAX_RING_BYTES);
}

export fn ca_init(
    share_mode: i32,
    device_index: i32,
    sample_rate: u32,
    channels: u16,
    ring_bytes: u32,
) i32 {
    if (g_initialized) return -1;

    const requested: u64 = if (ring_bytes == 0) DEFAULT_RING_BYTES else @as(u64, ring_bytes);
    const ring_size: u64 = roundUpPowerOfTwo(@max(MIN_RING_BYTES, @min(MAX_RING_BYTES, requested)));
    g_ring_size = ring_size;
    g_ring_mask = ring_size - 1;
    g_ring = std.heap.c_allocator.alloc(u8, @as(usize, @intCast(ring_size))) catch return -4;

    g_share_mode = if (share_mode == SHARE_EXCLUSIVE) SHARE_EXCLUSIVE else SHARE_SHARED;
    const ch: u32 = if (channels == 0) 2 else @as(u32, channels);

    const format = c.ma_format_f32;
    g_bytes_per_frame = ch * 4;

    if (initContext(&g_context) != c.MA_SUCCESS) {
        std.heap.c_allocator.free(g_ring.?);
        g_ring = null;
        return -3;
    }
    g_has_context = true;

    var device_id: c.ma_device_id = std.mem.zeroes(c.ma_device_id);
    var has_device_id: bool = false;

    if (device_index >= 0) {
        var playback_infos: [*c]c.ma_device_info = null;
        var playback_count: c.ma_uint32 = 0;
        if (c.ma_context_get_devices(&g_context, &playback_infos, &playback_count, null, null) == c.MA_SUCCESS) {
            const idx: u32 = @intCast(device_index);
            if (idx < playback_count) {
                device_id = playback_infos[idx].id;
                has_device_id = true;
            }
        }
    }

    var config = c.ma_device_config_init(c.ma_device_type_playback);
    config.playback.format = format;
    config.playback.channels = ch;
    config.sampleRate = sample_rate;
    config.dataCallback = dataCallback;
    config.pUserData = null;
    config.playback.shareMode = if (g_share_mode == SHARE_EXCLUSIVE)
        c.ma_share_mode_exclusive
    else
        c.ma_share_mode_shared;
    // 参考 SPlayer-Next 的线程优先级策略：WASAPI 共享/独占都尽量注册 MMCSS "Pro Audio"，
    // 让音频回调线程获得系统级实时优先级，减少掉音与爆音。
    if (@hasField(@TypeOf(config.wasapi), "usage")) {
        config.wasapi.usage = c.ma_wasapi_usage_pro_audio;
    }

    if (has_device_id) {
        config.playback.pDeviceID = &device_id;
    }

    const result = c.ma_device_init(&g_context, &config, &g_device);
    if (result != c.MA_SUCCESS) {
        _ = c.ma_context_uninit(&g_context);
        g_has_context = false;
        std.heap.c_allocator.free(g_ring.?);
        g_ring = null;
        return @intCast(result);
    }

    g_sample_rate = g_device.sampleRate;
    g_channels = @intCast(g_device.playback.channels);
    g_bytes_per_frame = @as(u32, g_channels) * 4;

    g_ring_w.store(0, .monotonic);
    g_ring_r.store(0, .monotonic);
    g_frames_consumed.store(0, .monotonic);

    g_initialized = true;
    return 0;
}

export fn ca_start() i32 {
    if (!g_initialized) return -1;
    const result = c.ma_device_start(&g_device);
    if (result == c.MA_SUCCESS) {
        g_playing = true;
        return 0;
    }
    return @intCast(result);
}

export fn ca_stop() i32 {
    if (!g_initialized) return -1;
    const result = c.ma_device_stop(&g_device);
    if (result == c.MA_SUCCESS) {
        g_playing = false;
        return 0;
    }
    return @intCast(result);
}

export fn ca_push_pcm(data: [*]const u8, len: u32) i32 {
    const ring = g_ring orelse return -1;
    if (!g_initialized) return -1;
    if (len == 0) return 0;

    const wp = g_ring_w.load(.acquire);
    const rp = g_ring_r.load(.acquire);
    const used = wp -% rp;
    const available = g_ring_size - used;

    if (@as(u64, len) > available) return -2;

    var written: u64 = 0;
    while (written < @as(u64, len)) {
        const pos: usize = @intCast((wp + written) & g_ring_mask);
        const chunk: u64 = @min(@as(u64, len) - written, g_ring_size - @as(u64, @intCast(pos)));
        const chunk_usize: usize = @intCast(chunk);
        const written_usize: usize = @intCast(written);
        @memcpy(
            ring[pos .. pos + chunk_usize],
            data[written_usize .. written_usize + chunk_usize],
        );
        written += chunk;
    }

    g_ring_w.store(wp + @as(u64, len), .release);
    return 0;
}

export fn ca_set_volume(vol: f32) void {
    const v = @max(0.0, @min(1.0, vol));
    g_volume_bits.store(@bitCast(v), .monotonic);
}

export fn ca_get_consumed_frames() u64 {
    return g_frames_consumed.load(.monotonic);
}

export fn ca_get_buffered_bytes() u32 {
    const wp = g_ring_w.load(.acquire);
    const rp = g_ring_r.load(.acquire);
    const used = wp -% rp;
    if (g_ring_size > 0 and used > g_ring_size) return @intCast(g_ring_size);
    return @intCast(used);
}

export fn ca_get_capacity_bytes() u32 {
    return @intCast(g_ring_size);
}

export fn ca_clear_buffer() void {
    // 只推进读指针到当前写指针（丢弃未读数据）。CAS 保证与音频回调的读指针
    // 推进不会互相覆盖；消费帧计数保持单调，由调用方维护基线。
    while (true) {
        const wp = g_ring_w.load(.acquire);
        const rp = g_ring_r.load(.acquire);
        if (rp == wp) break;
        if (g_ring_r.cmpxchgStrong(rp, wp, .acq_rel, .acquire) != null) continue;
        break;
    }
}

export fn ca_get_sample_rate() u32 {
    return g_sample_rate;
}

export fn ca_get_channels() u16 {
    return g_channels;
}

export fn ca_get_bits_per_sample() u16 {
    return 32;
}

export fn ca_get_share_mode() i32 {
    return g_share_mode;
}

export fn ca_is_playing() i32 {
    return if (g_playing) 1 else 0;
}

export fn ca_close() void {
    if (!g_initialized) return;
    _ = c.ma_device_stop(&g_device);
    c.ma_device_uninit(&g_device);
    if (g_has_context) {
        _ = c.ma_context_uninit(&g_context);
        g_has_context = false;
    }
    g_initialized = false;
    g_playing = false;
    if (g_ring) |ring| {
        std.heap.c_allocator.free(ring);
        g_ring = null;
    }
    g_ring_size = 0;
    g_ring_mask = 0;
    g_ring_w.store(0, .monotonic);
    g_ring_r.store(0, .monotonic);
    g_frames_consumed.store(0, .monotonic);
}

var g_devices_json: ?[*:0]u8 = null;

export fn ca_enumerate_devices() ?[*:0]const u8 {
    if (g_devices_json) |ptr| {
        std.heap.c_allocator.free(std.mem.span(ptr));
        g_devices_json = null;
    }

    var context: c.ma_context = undefined;
    if (initContext(&context) != c.MA_SUCCESS) {
        return null;
    }
    defer _ = c.ma_context_uninit(&context);

    var playback_infos: [*c]c.ma_device_info = null;
    var playback_count: c.ma_uint32 = 0;

    if (c.ma_context_get_devices(&context, &playback_infos, &playback_count, null, null) != c.MA_SUCCESS) {
        return null;
    }

    var stack_buf: [8192]u8 = undefined;
    var len: usize = 0;

    const appendStr = struct {
        fn s(b: *[8192]u8, l: *usize, str: []const u8) bool {
            if (l.* + str.len > b.len) return false;
            @memcpy(b[l.* .. l.* + str.len], str);
            l.* += str.len;
            return true;
        }
        fn c(b: *[8192]u8, l: *usize, ch: u8) bool {
            if (l.* >= b.len) return false;
            b[l.*] = ch;
            l.* += 1;
            return true;
        }
    };

    if (!appendStr.s(&stack_buf, &len, "{\"devices\":[")) return null;

    var i: u32 = 0;
    while (i < playback_count) : (i += 1) {
        if (i > 0) {
            if (!appendStr.c(&stack_buf, &len, ',')) return null;
        }
        if (!appendStr.s(&stack_buf, &len, "{\"name\":\"")) return null;
        const name_ptr: [*:0]const u8 = @ptrCast(&playback_infos[i].name);
        const name = std.mem.span(name_ptr);
        for (name) |ch| {
            const ok = switch (ch) {
                '"' => appendStr.s(&stack_buf, &len, "\\\""),
                '\\' => appendStr.s(&stack_buf, &len, "\\\\"),
                '\n' => appendStr.s(&stack_buf, &len, "\\n"),
                '\r' => appendStr.s(&stack_buf, &len, "\\r"),
                '\t' => appendStr.s(&stack_buf, &len, "\\t"),
                else => appendStr.c(&stack_buf, &len, ch),
            };
            if (!ok) return null;
        }
        var idx_buf: [16]u8 = undefined;
        const idx_str = std.fmt.bufPrint(&idx_buf, "\",\"index\":{d}}}", .{i}) catch return null;
        if (!appendStr.s(&stack_buf, &len, idx_str)) return null;
    }
    if (!appendStr.s(&stack_buf, &len, "],\"default_index\":0}")) return null;

    const total = len + 1;
    const result = std.heap.c_allocator.alloc(u8, total) catch return null;
    @memcpy(result[0..len], stack_buf[0..len]);
    result[len] = 0;
    g_devices_json = @ptrCast(result.ptr);
    return @ptrCast(result.ptr);
}

export fn ca_free_string(str: ?[*:0]u8) void {
    if (str) |s| {
        std.heap.c_allocator.free(std.mem.span(s));
    }
}

/// 轻量音频容器探测：直接读头部/尾部返回 JSON（不启动 ffprobe）。
export fn ca_probe_audio(path: [*:0]const u8, out: [*]u8, out_cap: u32) i32 {
    return audio_probe.probeAudio(path, out, out_cap);
}

// ── 歌词文档（原生层持有解析结果，JS 只拿窗口） ─────────────────────────

/// 解析 LRC 文本为原生持有的文档，返回句柄（0 = 失败）。
/// 原文与所有行/时间轴/译音都留在原生堆，JS 不持有解析数组。
export fn ca_lyrics_open(text: [*]const u8, len: u32) u64 {
    return lyrics_parse.open(text[0..len]);
}

export fn ca_lyrics_close(handle: u64) void {
    lyrics_parse.close(handle);
}

export fn ca_lyrics_count(handle: u64) u32 {
    return lyrics_parse.count(handle);
}

/// bit0 = 整首含假名（与主窗 .np-lyrics.jp 判定同源），bit1 = 存在逐字时间轴
export fn ca_lyrics_meta(handle: u64) i32 {
    return lyrics_parse.meta(handle);
}

/// 当前行下标（二分查找，-1 表示还没到第一句）
export fn ca_lyrics_index_at(handle: u64, position_ms: i64) i32 {
    return lyrics_parse.indexAt(handle, position_ms);
}

/// 只序列化 [start, start+count) 窗口内的行；返回字节数，缓冲区不足返回 -所需字节数，句柄无效返回 -1。
export fn ca_lyrics_window_json(handle: u64, start: i32, count: i32, out: [*]u8, cap: u32) i32 {
    return lyrics_parse.windowJson(handle, start, count, out[0..cap]);
}
