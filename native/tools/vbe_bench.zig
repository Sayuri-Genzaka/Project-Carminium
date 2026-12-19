const std = @import("std");
const vbe = @import("vbe");

fn rms(buf: []const f32) f32 {
    var s: f32 = 0.0;
    for (buf) |x| s += x * x;
    return @sqrt(s / @as(f32, @floatFromInt(@max(buf.len, 1))));
}

fn peak(buf: []const f32) f32 {
    var p: f32 = 0.0;
    for (buf) |x| p = @max(p, @abs(x));
    return p;
}

fn db(x: f32) f32 {
    return 20.0 * @log10(@max(x, 1e-12));
}

// Hann 窗 Goertzel：用 f64 累加，避免高采样率下长片段 f32 递推误差。
fn toneMag(buf: []const f32, freq: f32, sr: f32) f32 {
    const n = buf.len;
    if (n == 0) return 0.0;
    const w = 2.0 * std.math.pi * @as(f64, freq) / @as(f64, sr);
    const cw = @cos(w);
    const sw = @sin(w);
    var s1: f64 = 0.0;
    var s2: f64 = 0.0;
    var sum_w: f64 = 0.0;
    const denom: f64 = @floatFromInt(@max(n - 1, 1));
    for (buf, 0..) |v, i| {
        const phase: f64 = @as(f64, @floatFromInt(i)) / denom;
        const win: f64 = 0.5 - 0.5 * @cos(2.0 * std.math.pi * phase);
        const x: f64 = @as(f64, v) * win;
        sum_w += win;
        const s0 = x + 2.0 * cw * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    const real = s1 - s2 * cw;
    const imag = s2 * sw;
    return @floatCast(@sqrt(real * real + imag * imag) * 2.0 / @max(sum_w, 1e-6));
}

fn sineAt(freq: f32, sr: f32, i: usize, amp: f32) f32 {
    const t: f32 = @floatFromInt(i);
    return amp * @sin(2.0 * std.math.pi * freq * t / sr);
}

// 瞬时相位按频率积分，扫频 162Hz → 42Hz 的 0.5s 底鼓。
fn kickSample(t: f32, amp: f32) f32 {
    const p = @mod(t * 2.0, 1.0);
    const env = @exp(-p * 8.0);
    const cycles = 0.5 * (15.0 * (1.0 - @exp(-p * 8.0)) + 42.0 * p);
    return amp * env * @sin(2.0 * std.math.pi * cycles);
}

// 支持合成的测试信号。所有素材都是确定性的，方便前后对比。
fn genSignal(kind: []const u8, sr: f32, n: usize, out_l: []f32, out_r: []f32) void {
    for (0..n) |i| {
        const t = @as(f32, @floatFromInt(i)) / sr;
        var l: f32 = 0.0;
        var r: f32 = 0.0;

        if (std.mem.eql(u8, kind, "sine55")) {
            l = sineAt(55.0, sr, i, 0.25);
            r = l;
        } else if (std.mem.eql(u8, kind, "sine40")) {
            l = sineAt(40.0, sr, i, 0.30);
            r = l;
        } else if (std.mem.eql(u8, kind, "sine80")) {
            l = sineAt(80.0, sr, i, 0.35);
            r = l;
        } else if (std.mem.eql(u8, kind, "twoTone")) {
            l = sineAt(60.0, sr, i, 0.22) + sineAt(80.0, sr, i, 0.22);
            r = l;
        } else if (std.mem.eql(u8, kind, "kick")) {
            l = kickSample(t, 0.85);
            r = l;
        } else if (std.mem.eql(u8, kind, "kickAndBass")) {
            // 持续的 55Hz 贝斯上叠底鼓：考察瞬态和持续低音能否共存。
            const bass = 0.16 * @sin(2.0 * std.math.pi * 55.0 * t);
            const kick = kickSample(t, 0.70);
            l = bass + kick;
            r = l;
        } else if (std.mem.eql(u8, kind, "bassGuitar")) {
            const phase = @mod(t * 1.0, 1.0);
            const env = @min(phase * 40.0, 1.0) * @exp(-phase * 2.2);
            var s: f32 = 0.0;
            var h: usize = 1;
            while (h <= 6) : (h += 1) {
                const hf: f32 = 55.0 * @as(f32, @floatFromInt(h));
                s += @sin(2.0 * std.math.pi * hf * t) * (1.0 / @as(f32, @floatFromInt(h)));
            }
            l = 0.32 * env * s;
            r = l;
        } else if (std.mem.eql(u8, kind, "bassLine")) {
            // 音符按 0.5s 走动：A1 - A1 - D2 - E2，每个音都有起音和延音。
            const notes = [_]f32{ 55.0, 55.0, 73.42, 82.41 };
            const step = @as(usize, @intFromFloat(@floor(t * 2.0))) % notes.len;
            const phase = @mod(t * 2.0, 1.0);
            const env = @min(phase * 30.0, 1.0) * (0.35 + 0.65 * @exp(-phase * 1.8));
            var s: f32 = 0.0;
            var h: usize = 1;
            while (h <= 4) : (h += 1) {
                const hf = notes[step] * @as(f32, @floatFromInt(h));
                s += @sin(2.0 * std.math.pi * hf * t) * (1.0 / @as(f32, @floatFromInt(h)));
            }
            l = 0.32 * env * s;
            r = l;
        } else if (std.mem.eql(u8, kind, "electronicBass")) {
            var s: f32 = 0.0;
            var h: usize = 1;
            while (h <= 12) : (h += 1) {
                const hf: f32 = 41.0 * @as(f32, @floatFromInt(h));
                s += sineAt(hf, sr, i, 1.0 / @as(f32, @floatFromInt(h)));
            }
            l = 0.22 * s;
            r = l;
        } else if (std.mem.eql(u8, kind, "music")) {
            const bass = 0.20 * @sin(2.0 * std.math.pi * 55.0 * t);
            const mid = 0.12 * @sin(2.0 * std.math.pi * 440.0 * t + 0.3);
            const high = 0.08 * @sin(2.0 * std.math.pi * 3200.0 * t + 1.1);
            const lfo = 0.75 + 0.25 * @sin(2.0 * std.math.pi * 0.5 * t);
            l = (bass + mid + high) * lfo;
            r = (bass * 0.9 + mid + high * 0.7) * lfo;
        } else if (std.mem.eql(u8, kind, "loudMusic")) {
            // 接近现代母带峰值的音乐：验证限幅器不会把谐波整体压没。
            const bass = 0.20 * @sin(2.0 * std.math.pi * 55.0 * t);
            const mid = 0.12 * @sin(2.0 * std.math.pi * 440.0 * t + 0.3);
            const high = 0.08 * @sin(2.0 * std.math.pi * 3200.0 * t + 1.1);
            const lfo = 0.75 + 0.25 * @sin(2.0 * std.math.pi * 0.5 * t);
            l = (bass + mid + high) * lfo * 2.1;
            r = (bass * 0.9 + mid + high * 0.7) * lfo * 2.1;
        } else if (std.mem.eql(u8, kind, "vocalLike")) {
            // 没有人声低音的素材：谐波路径应几乎无输出，透明旁路。
            const lfo = 0.7 + 0.3 * @sin(2.0 * std.math.pi * 1.3 * t);
            l = 0.12 * lfo * (@sin(2.0 * std.math.pi * 220.0 * t) +
                @sin(2.0 * std.math.pi * 660.0 * t + 0.5) +
                0.6 * @sin(2.0 * std.math.pi * 1760.0 * t + 1.0));
            r = 0.12 * lfo * (@sin(2.0 * std.math.pi * 220.0 * t + 0.2) +
                @sin(2.0 * std.math.pi * 660.0 * t + 0.9) +
                0.5 * @sin(2.0 * std.math.pi * 1760.0 * t + 1.4));
        } else if (std.mem.eql(u8, kind, "lowLevel")) {
            l = sineAt(55.0, sr, i, 1e-4);
            r = l;
        } else if (std.mem.eql(u8, kind, "nearSilence")) {
            const seed = @sin(@as(f32, @floatFromInt(i)) * 12.9898) * 43758.5453;
            l = (seed - @floor(seed) - 0.5) * 2e-7;
            r = l;
        } else if (std.mem.eql(u8, kind, "highCrest")) {
            const phase = @mod(t * 1.5, 1.0);
            const env = @exp(-phase * 40.0);
            l = 0.95 * env * @sin(2.0 * std.math.pi * 48.0 * t) + 0.02 * @sin(2.0 * std.math.pi * 700.0 * t);
            r = l;
        } else if (std.mem.eql(u8, kind, "fullScale")) {
            l = sineAt(55.0, sr, i, 0.95);
            r = l;
        } else {
            l = sineAt(55.0, sr, i, 0.25);
            r = l;
        }
        out_l[i] = l;
        out_r[i] = r;
    }
}

const Complex = struct { re: f32, im: f32 };

fn fftRadix2(buf: []Complex) void {
    const n = buf.len;
    var i: usize = 1;
    var j: usize = 0;
    while (i < n) : (i += 1) {
        var bit = n >> 1;
        while ((j & bit) != 0) : (bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            const t = buf[i];
            buf[i] = buf[j];
            buf[j] = t;
        }
    }
    var len: usize = 2;
    while (len <= n) : (len <<= 1) {
        // 旋转因子递推用 f64，避免 f32 递推在 4096 点 FFT 上累积出 -70dB 级噪声底。
        const ang = -2.0 * std.math.pi / @as(f64, @floatFromInt(len));
        const wr = @cos(ang);
        const wi = @sin(ang);
        var start: usize = 0;
        while (start < n) : (start += len) {
            var cur_r: f64 = 1.0;
            var cur_i: f64 = 0.0;
            var k: usize = 0;
            while (k < len / 2) : (k += 1) {
                const u = buf[start + k];
                const v = buf[start + k + len / 2];
                const tr: f32 = @floatCast(cur_r);
                const ti: f32 = @floatCast(cur_i);
                const vr = v.re * tr - v.im * ti;
                const vi = v.re * ti + v.im * tr;
                buf[start + k] = .{ .re = u.re + vr, .im = u.im + vi };
                buf[start + k + len / 2] = .{ .re = u.re - vr, .im = u.im - vi };
                const next_r = cur_r * wr - cur_i * wi;
                cur_i = cur_r * wi + cur_i * wr;
                cur_r = next_r;
            }
        }
    }
}

// Welch 平均功率谱，汇总成 32 个对数频带（25Hz–16kHz），用于报告里的前后频谱图。
const SPEC_BINS: usize = 30;
const SPEC_NFFT: usize = 4096;
const SPEC_F_MIN: f32 = 30.0;
const SPEC_F_MAX: f32 = 16000.0;

fn bandFreq(k: usize) f32 {
    const frac = @as(f32, @floatFromInt(k)) / @as(f32, @floatFromInt(SPEC_BINS - 1));
    return SPEC_F_MIN * std.math.pow(f32, SPEC_F_MAX / SPEC_F_MIN, frac);
}

fn computeSpectrum(alloc: std.mem.Allocator, signal: []const f32, sr: f32, warm: usize, out_db: *[SPEC_BINS]f32) !void {
    const n = std.math.floorPowerOfTwo(usize, SPEC_NFFT);
    const fft_buf = try alloc.alloc(Complex, n);
    defer alloc.free(fft_buf);
    const win = try alloc.alloc(f32, n);
    defer alloc.free(win);

    for (0..n) |i| {
        win[i] = 0.5 - 0.5 * @cos(2.0 * std.math.pi * @as(f32, @floatFromInt(i)) / @as(f32, @floatFromInt(n - 1)));
    }

    const power = try alloc.alloc(f32, SPEC_BINS);
    defer alloc.free(power);
    @memset(power, 0.0);

    var segments: usize = 0;
    var start = warm;
    const step = n / 2;
    while (start + n <= signal.len) : (start += step) {
        for (0..n) |i| fft_buf[i] = .{ .re = signal[start + i] * win[i], .im = 0.0 };
        fftRadix2(fft_buf);
        for (1..n / 2) |k| {
            const freq = @as(f32, @floatFromInt(k)) * sr / @as(f32, @floatFromInt(n));
            if (freq < 20.0 or freq > 18000.0) continue;
            const p = fft_buf[k].re * fft_buf[k].re + fft_buf[k].im * fft_buf[k].im;
            const frac = @log(freq / SPEC_F_MIN) / @log(SPEC_F_MAX / SPEC_F_MIN) * @as(f32, @floatFromInt(SPEC_BINS - 1));
            const idx = @min(SPEC_BINS - 1, @max(0, @as(usize, @intFromFloat(@round(frac)))));
            power[idx] += p;
        }
        segments += 1;
    }
    const scale = 4.0 / @as(f32, @floatFromInt(n));
    for (0..SPEC_BINS) |k| {
        const amp = if (segments > 0) @sqrt(power[k] / @as(f32, @floatFromInt(segments))) * scale else 0.0;
        out_db[k] = db(amp);
    }
}

const Metrics = struct {
    in_rms: f32,
    out_rms: f32,
    wet_db: f32,
    in_peak: f32,
    out_peak: f32,
    in_crest: f32,
    out_crest: f32,
    fund_gain_db: f32,
    h2_db: f32,
    h3_db: f32,
    thd: f32,
    alias_db: f32,
    imd_low_db: f32,
    imd_sum_db: f32,
    stereo_delta_err: f32,
};

fn analyse(kind: []const u8, sr: f32, n: usize, in_l: []const f32, in_r: []const f32, out_l: []const f32, out_r: []const f32, warm: usize) Metrics {
    const in_seg = in_l[warm..n];
    const out_seg = out_l[warm..n];

    var stereo_err: f32 = 0.0;
    var wet_sq: f32 = 0.0;
    var dry_sq: f32 = 0.0;
    for (warm..n) |i| {
        const di = in_l[i] - in_r[i];
        const do_ = out_l[i] - out_r[i];
        stereo_err = @max(stereo_err, @abs(do_ - di));
        const w = (out_l[i] - in_l[i]);
        wet_sq += w * w;
        dry_sq += in_l[i] * in_l[i];
    }
    const wet_db = 10.0 * @log10(@max(wet_sq, 1e-24) / @max(dry_sq, 1e-24));

    var fund_gain_db: f32 = -999.0;
    var h2_db: f32 = -999.0;
    var h3_db: f32 = -999.0;
    var thd: f32 = -1.0;
    var alias_db: f32 = -999.0;
    var imd_low_db: f32 = -999.0;
    var imd_sum_db: f32 = -999.0;

    var fund: f32 = 0.0;
    if (std.mem.eql(u8, kind, "sine55") or std.mem.eql(u8, kind, "fullScale")) fund = 55.0 else if (std.mem.eql(u8, kind, "sine40")) fund = 40.0 else if (std.mem.eql(u8, kind, "sine80")) fund = 80.0 else if (std.mem.eql(u8, kind, "lowLevel")) fund = 55.0;

    if (fund > 0.0) {
        const in_f = toneMag(in_seg, fund, sr);
        const out_f = toneMag(out_seg, fund, sr);
        const h2 = toneMag(out_seg, fund * 2.0, sr);
        const h3 = toneMag(out_seg, fund * 3.0, sr);
        var harm_sq: f32 = 0.0;
        var h: usize = 2;
        while (h <= 8) : (h += 1) {
            const hf = fund * @as(f32, @floatFromInt(h));
            if (hf >= sr * 0.45) break;
            const m = toneMag(out_seg, hf, sr);
            harm_sq += m * m;
        }
        thd = @sqrt(harm_sq) / @max(out_f, 1e-9);
        var alias: f32 = 0.0;
        const probes = [_]f32{ 1000.0, 1085.0, 1800.0, 2135.0, 3200.0, 4315.0 };
        for (probes) |p| {
            if (p >= fund * 1.1) alias = @max(alias, toneMag(out_seg, p, sr));
        }
        fund_gain_db = db(out_f) - db(in_f);
        h2_db = db(h2) - db(out_f);
        h3_db = db(h3) - db(out_f);
        alias_db = db(alias) - db(out_f);
    }

    if (std.mem.eql(u8, kind, "twoTone")) {
        const a = toneMag(out_seg, 60.0, sr);
        const b = toneMag(out_seg, 80.0, sr);
        const im_low = toneMag(out_seg, 20.0, sr);
        const im_sum = toneMag(out_seg, 140.0, sr);
        const ref = @max(@max(a, b), 1e-9);
        imd_low_db = db(im_low) - db(ref);
        imd_sum_db = db(im_sum) - db(ref);
    }

    return .{
        .in_rms = rms(in_seg),
        .out_rms = rms(out_seg),
        .wet_db = wet_db,
        .in_peak = peak(in_seg),
        .out_peak = peak(out_seg),
        .in_crest = peak(in_seg) / @max(rms(in_seg), 1e-12),
        .out_crest = peak(out_seg) / @max(rms(out_seg), 1e-12),
        .fund_gain_db = fund_gain_db,
        .h2_db = h2_db,
        .h3_db = h3_db,
        .thd = thd,
        .alias_db = alias_db,
        .imd_low_db = imd_low_db,
        .imd_sum_db = imd_sum_db,
        .stereo_delta_err = stereo_err,
    };
}

fn runCase(alloc: std.mem.Allocator, kind: []const u8, sr: f32, amount: f32, with_spectrum: bool) !void {
    const seconds: f32 = 4.0;
    const n: usize = @intFromFloat(seconds * sr);
    const warm: usize = @intFromFloat(0.75 * sr);

    const in_l = try alloc.alloc(f32, n);
    defer alloc.free(in_l);
    const in_r = try alloc.alloc(f32, n);
    defer alloc.free(in_r);
    genSignal(kind, sr, n, in_l, in_r);

    const buf = try alloc.alloc(f32, n * 2);
    defer alloc.free(buf);
    for (0..n) |i| {
        buf[i * 2] = in_l[i];
        buf[i * 2 + 1] = in_r[i];
    }

    var v = vbe.Vbe{};
    v.configure(sr);
    v.setEnabled(true);
    v.setParam(@intFromEnum(vbe.ParamId.amount), amount);
    const delay: usize = @intFromFloat(v.latencySamples());
    v.processInterleaved(buf, 2, n);
    const n_aligned = n - delay;

    const out_l = try alloc.alloc(f32, n_aligned);
    defer alloc.free(out_l);
    const out_r = try alloc.alloc(f32, n_aligned);
    defer alloc.free(out_r);
    for (0..n_aligned) |i| {
        out_l[i] = buf[(i + delay) * 2];
        out_r[i] = buf[(i + delay) * 2 + 1];
    }

    const m = analyse(kind, sr, n_aligned, in_l, in_r, out_l, out_r, warm);
    std.debug.print(
        "{{\"case\":\"{s}\",\"sr\":{d},\"amount\":{d:.2}," ++
            "\"inRms\":{d:.6},\"outRms\":{d:.6},\"wetDb\":{d:.2}," ++
            "\"inPeak\":{d:.5},\"outPeak\":{d:.5},\"inCrest\":{d:.2},\"outCrest\":{d:.2}," ++
            "\"fundGainDb\":{d:.2},\"h2Db\":{d:.2},\"h3Db\":{d:.2},\"thd\":{d:.4}," ++
            "\"aliasDb\":{d:.1},\"imdLowDb\":{d:.1},\"imdSumDb\":{d:.1}," ++
            "\"stereoDeltaErr\":{e:.3}",
        .{
            kind,                        sr,           amount,
            m.in_rms,                    m.out_rms,    m.wet_db,
            m.in_peak,                   m.out_peak,   m.in_crest,
            m.out_crest,                 m.fund_gain_db, m.h2_db,
            m.h3_db,                     m.thd,        m.alias_db,
            m.imd_low_db,                m.imd_sum_db, m.stereo_delta_err,
        },
    );

    if (with_spectrum) {
        var spec_in: [SPEC_BINS]f32 = undefined;
        var spec_out: [SPEC_BINS]f32 = undefined;
        try computeSpectrum(alloc, in_l, sr, warm, &spec_in);
        try computeSpectrum(alloc, out_l, sr, warm, &spec_out);
        std.debug.print(",\"spec\":[", .{});
        for (0..SPEC_BINS) |k| {
            if (k > 0) std.debug.print(",", .{});
            std.debug.print("[{d:.1},{d:.2},{d:.2}]", .{ bandFreq(k), spec_in[k], spec_out[k] });
        }
        std.debug.print("]", .{});
    }
    std.debug.print("}}\n", .{});
}

fn runBypass(alloc: std.mem.Allocator, sr: f32) !void {
    _ = alloc;
    const n: usize = @intFromFloat(sr);
    var a: [2048]f32 = undefined;
    var b: [2048]f32 = undefined;
    const frames = @min(n, 1024);
    for (0..frames) |i| {
        const s = 0.4 * @sin(@as(f32, @floatFromInt(i)) * 0.031);
        a[i * 2] = s;
        a[i * 2 + 1] = -s;
        b[i * 2] = s;
        b[i * 2 + 1] = -s;
    }

    var v = vbe.Vbe{};
    v.configure(sr);
    v.setEnabled(false);
    v.processInterleaved(b[0 .. frames * 2], 2, frames);

    var max_err: f32 = 0.0;
    for (0..frames * 2) |i| max_err = @max(max_err, @abs(a[i] - b[i]));
    std.debug.print("{{\"case\":\"bypass\",\"sr\":{d},\"maxErr\":{e:.3},\"bitExact\":{}}}\n", .{ sr, max_err, max_err == 0.0 });
}

const ALL_CASES = [_][]const u8{
    "sine40",
    "sine55",
    "sine80",
    "twoTone",
    "kick",
    "kickAndBass",
    "bassGuitar",
    "bassLine",
    "electronicBass",
    "music",
    "loudMusic",
    "vocalLike",
    "lowLevel",
    "nearSilence",
    "highCrest",
    "fullScale",
};

fn writeStereoWave(io: std.Io, name: []const u8, interleaved: []const f32, gain: f32, sr: u32) !void {
    const file = try std.Io.Dir.cwd().createFile(io, name, .{ .exclusive = true });
    defer file.close(io);
    const frames = interleaved.len / 2;
    var header: [44]u8 = undefined;
    @memcpy(header[0..4], "RIFF");
    std.mem.writeInt(u32, header[4..8], @intCast(36 + frames * 4), .little);
    @memcpy(header[8..16], "WAVEfmt ");
    std.mem.writeInt(u32, header[16..20], 16, .little);
    std.mem.writeInt(u16, header[20..22], 1, .little);
    std.mem.writeInt(u16, header[22..24], 2, .little);
    std.mem.writeInt(u32, header[24..28], sr, .little);
    std.mem.writeInt(u32, header[28..32], sr * 4, .little);
    std.mem.writeInt(u16, header[32..34], 4, .little);
    std.mem.writeInt(u16, header[34..36], 16, .little);
    @memcpy(header[36..40], "data");
    std.mem.writeInt(u32, header[40..44], @intCast(frames * 4), .little);
    try file.writePositionalAll(io, &header, 0);
    var block: [4096]u8 = undefined;
    var pos: usize = 0;
    while (pos < frames) {
        const count = @min(block.len / 4, frames - pos);
        for (0..count) |i| {
            const l: i16 = @intFromFloat(@round(@max(-1.0, @min(1.0, interleaved[(pos + i) * 2] * gain)) * 32767));
            const r: i16 = @intFromFloat(@round(@max(-1.0, @min(1.0, interleaved[(pos + i) * 2 + 1] * gain)) * 32767));
            std.mem.writeInt(i16, block[i * 4 ..][0..2], l, .little);
            std.mem.writeInt(i16, block[i * 4 + 2 ..][0..2], r, .little);
        }
        try file.writePositionalAll(io, block[0 .. count * 4], 44 + pos * 4);
        pos += count;
    }
}

// 响度匹配的干/湿 WAV 对，用于实际试听 A/B。
fn renderListeningPairs(io: std.Io, alloc: std.mem.Allocator) !void {
    const sr: f32 = 48000;
    const n: usize = 48000 * 4;
    const l = try alloc.alloc(f32, n);
    const r = try alloc.alloc(f32, n);
    const dry = try alloc.alloc(f32, n * 2);
    const wet = try alloc.alloc(f32, n * 2);
    const aligned = try alloc.alloc(f32, n * 2);
    for ([_][]const u8{ "bassGuitar", "bassLine", "kick", "kickAndBass", "electronicBass", "music" }) |kind| {
        genSignal(kind, sr, n, l, r);
        for (0..n) |i| {
            dry[2 * i] = l[i];
            dry[2 * i + 1] = r[i];
        }
        @memcpy(wet, dry);
        var dsp = vbe.Vbe{};
        dsp.configure(sr);
        dsp.setEnabled(true);
        dsp.setParam(@intFromEnum(vbe.ParamId.amount), vbe.DEFAULT_AMOUNT);
        const delay: usize = @intFromFloat(dsp.latencySamples());
        dsp.processInterleaved(wet, 2, n);
        for (0..n - delay) |i| {
            aligned[2 * i] = wet[(i + delay) * 2];
            aligned[2 * i + 1] = wet[(i + delay) * 2 + 1];
        }
        @memset(aligned[(n - delay) * 2 ..], 0.0);

        const target = @min(rms(dry), rms(aligned));
        var gd = target / @max(rms(dry), 1e-9);
        var gw = target / @max(rms(aligned), 1e-9);
        const headroom = @min(1.0, 0.9 / @max(@max(peak(dry) * gd, peak(aligned) * gw), 1e-9));
        gd *= headroom;
        gw *= headroom;
        const a = try std.fmt.allocPrint(alloc, "vbe-{s}-dry.wav", .{kind});
        const b = try std.fmt.allocPrint(alloc, "vbe-{s}-wet.wav", .{kind});
        try writeStereoWave(io, a, dry, gd, 48000);
        try writeStereoWave(io, b, aligned, gw, 48000);
        std.debug.print("Wrote {s} and {s}\n", .{ a, b });
    }
}

// 只跑处理、不做测量，给外部计时用。
fn runBench(alloc: std.mem.Allocator) !void {
    const sr: f32 = 44100.0;
    const n: usize = 44100 * 4;
    const buf = try alloc.alloc(f32, n * 2);
    defer alloc.free(buf);
    const in_l = try alloc.alloc(f32, n);
    defer alloc.free(in_l);
    const in_r = try alloc.alloc(f32, n);
    defer alloc.free(in_r);

    var v = vbe.Vbe{};
    v.configure(sr);
    v.setEnabled(true);
    v.setParam(@intFromEnum(vbe.ParamId.amount), vbe.DEFAULT_AMOUNT);

    // 5 轮 × 16 个素材 × 4 秒 = 320 秒立体声音频，减少进程启动开销对计时的影响。
    for (0..5) |_| {
        for (ALL_CASES) |kind| {
            genSignal(kind, sr, n, in_l, in_r);
            var i: usize = 0;
            while (i < n) : (i += 1) {
                buf[i * 2] = in_l[i];
                buf[i * 2 + 1] = in_r[i];
            }
            v.processInterleaved(buf, 2, n);
            v.reset();
        }
    }
    std.debug.print("bench_done\n", .{});
}

pub fn main(init: std.process.Init) !void {
    var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena.deinit();
    const alloc = arena.allocator();

    var args = try std.process.Args.Iterator.initAllocator(init.minimal.args, alloc);
    defer args.deinit();
    _ = args.next();

    var sr: f32 = 44100.0;
    var amount: f32 = vbe.DEFAULT_AMOUNT;

    if (args.next()) |s| {
        if (std.mem.eql(u8, s, "listen")) {
            try renderListeningPairs(init.io, alloc);
            return;
        }
        if (std.mem.eql(u8, s, "bench")) {
            try runBench(alloc);
            return;
        }
        if (std.mem.eql(u8, s, "rates")) {
            for ([_]f32{ 44100.0, 48000.0, 96000.0 }) |rate| {
                var probe = vbe.Vbe{};
                probe.configure(rate);
                std.debug.print("{{\"header\":true,\"sr\":{d},\"amount\":{d:.2},\"latencySamples\":{d:.1},\"realtime\":true}}\n", .{ rate, amount, probe.latencySamples() });
                try runBypass(alloc, rate);
                for ([_][]const u8{ "sine40", "sine55", "sine80", "kick", "bassLine" }) |kind| {
                    try runCase(alloc, kind, rate, amount, false);
                }
            }
            return;
        }
        sr = try std.fmt.parseFloat(f32, s);
    }
    if (args.next()) |s| {
        amount = try std.fmt.parseFloat(f32, s);
    }

    var probe = vbe.Vbe{};
    probe.configure(sr);
    std.debug.print("{{\"header\":true,\"sr\":{d},\"amount\":{d:.2},\"latencySamples\":{d:.1},\"realtime\":true}}\n", .{ sr, amount, probe.latencySamples() });
    try runBypass(alloc, sr);
    for (ALL_CASES) |kind| {
        try runCase(alloc, kind, sr, amount, true);
    }
}
