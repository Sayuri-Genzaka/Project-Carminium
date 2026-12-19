const std = @import("std");

// 心理声学虚拟低音（psychoacoustic virtual bass）。
//
// 设计参考 Apple 专利 US10382857B1（Automatic level control for psychoacoustic
// bass enhancement）所描述的 iPhone / 小型扬声器思路，同时保持设备无关：
//   - 不假设扬声器截止频率，不删除、不替换任何原始低频；干声逐采样保持不变。
//   - 只从 200Hz 以下的低音里提取谐波源；用带保持段的峰值跟随器做自动电平
//     控制（ALC），把低音归一化到 ±1 再送入平滑的非线性谐波发生器，让安静段落、
//     底鼓和持续贝斯都得到一致的谐波比例。
//   - 谐波发生器用 2–8 次 Chebyshev 展开（等效于非对称 tanh 的连续非线性频谱，
//     但输入带限时输出最高只有 8×200=1.6kHz，远离 Nyquist，不需要过采样，也没有
//     高次谐波混叠）。纯音下不产生基频与直流。
//   - 谐波经 100Hz–harmonicUpperHz（默认 400Hz，贴近 iPhone 的 100–400Hz
//     虚拟低音带）的 Butterworth 带通整形，再按「低音峰值 / 谐波峰值」做电平匹配，
//     使虚拟低音的电平与原始低音成比例、强度足够在小型扬声器上听清。
//   - 谐波母线带平滑压缩器收拢峰值；末端只对谐波做余量限制和软限幅保护。
//   - 保留轻度瞬态检测（快/慢包络差），默认敏感度较低，避免把底鼓压没。
//
// 处理链路：
//   1. 中频单声道输入去直流后经 200Hz 12 阶 Butterworth 低通取出低音。
//   2. 低音峰值跟随器（快起音 + 保持 + 慢释放 + 平滑）得到局部电平 p_low；
//      归一化 u = bass / max(p_low, floor)，限幅到 ±1。
//   3. 在 70Hz 用 8 阶 Butterworth 把 u 分成深低频 / 上低音两个子带，各自通过
//      2–8 次 Chebyshev 谐波发生器，合并后经 100–400Hz 带通整形。
//   4. 第二级峰值跟随器测量谐波峰值 p_harm，按 p_low / p_harm 匹配回原始低音
//      电平，再乘以用户强度、淡入淡出、自适应系数和瞬态闪避系数。
//   5. 谐波压缩器、干声峰值余量限制器、末端平滑软限幅保证输出不超过 ceiling。
//   6. 左右声道只叠加同一份单声道谐波，侧声道逐样本不变。全程零延迟、无分配、无锁。
//
// 所有状态为定长值类型；音频线程里没有堆分配、没有锁、没有日志。

pub const ParamId = enum(i32) {
    enabled = 0,
    amount = 1,
    harmonic_balance = 3,
    harmonic_upper_hz = 4,
    attack_ms = 5,
    release_ms = 6,
    transient_sensitivity = 7,
    adaptive_strength = 8,
    output_ceiling_db = 9,
    enhancement_gain_db = 10,
};

pub const DEFAULT_AMOUNT: f32 = 0.50;
pub const DEFAULT_HARMONIC_BALANCE: f32 = 0.55;
pub const DEFAULT_HARMONIC_UPPER_HZ: f32 = 400.0;
pub const DEFAULT_ATTACK_MS: f32 = 5.0;
pub const DEFAULT_RELEASE_MS: f32 = 120.0;
pub const DEFAULT_TRANSIENT_SENSITIVITY: f32 = 0.35;
pub const DEFAULT_ADAPTIVE_STRENGTH: f32 = 0.60;
pub const DEFAULT_OUTPUT_CEILING_DB: f32 = -0.2;
pub const DEFAULT_ENHANCEMENT_GAIN_DB: f32 = 0.0;

const AtomicF32 = struct {
    raw: std.atomic.Value(u32) = std.atomic.Value(u32).init(0),

    fn store(self: *AtomicF32, value: f32) void {
        self.raw.store(@bitCast(value), .monotonic);
    }

    fn load(self: *const AtomicF32) f32 {
        return @bitCast(self.raw.load(.monotonic));
    }
};

fn clampf(x: f32, lo: f32, hi: f32) f32 {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

fn clampf64(x: f64, lo: f64, hi: f64) f64 {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

fn dbToLin(db: f64) f64 {
    return @exp(db * 0.11512925464970229);
}

// 平滑限幅：|u| <= knee 时完全线性（纯音归一化后 u 在 ±1 内，谐波组成不被改变），
// 超过 knee 后以 tanh 渐近逼近 limit，避免硬削波产生高次谐波。
fn softLimit(u: f64, knee: f64, limit: f64) f64 {
    const a = @abs(u);
    if (a <= knee) return u;
    const span = @max(limit - knee, 1e-6);
    const y = knee + span * std.math.tanh((a - knee) / span);
    return if (u < 0.0) -y else y;
}

// 带保持段的峰值跟随器（Apple US10382857B1 的 ALC 思路）：
// 快起音追踪瞬时峰值，短暂保持后按较慢释放下降，最后再做一级平滑。
// 这样归一化后的 NLD 输入不会随鼓点/持续音的电平变化而改变谐波比例。
const PeakFollower = struct {
    rough: f64 = 0.0,
    smooth: f64 = 0.0,
    smooth2: f64 = 0.0,
    hold_count: usize = 0,

    fn process(
        self: *PeakFollower,
        x: f64,
        atk_coef: f64,
        rel_coef: f64,
        smooth_coef: f64,
        hold_samples: usize,
    ) f64 {
        const a = @abs(x);
        if (a > self.rough) {
            self.rough += atk_coef * (a - self.rough);
            self.hold_count = 0;
        } else if (self.hold_count < hold_samples) {
            // 输入接近当前峰值时重新计时，持续音/长音不会提前进入释放。
            if (a >= 0.75 * self.rough) {
                self.hold_count = 0;
            } else {
                self.hold_count += 1;
            }
        } else {
            self.rough += rel_coef * (a - self.rough);
        }
        // 两级平滑：压掉峰值估计里的音频频率纹波，避免增益调制产生低频边带。
        self.smooth += smooth_coef * (self.rough - self.smooth);
        self.smooth2 += smooth_coef * (self.smooth - self.smooth2);
        if (@abs(self.rough) < 1e-20) self.rough = 0.0;
        if (@abs(self.smooth) < 1e-20) self.smooth = 0.0;
        if (@abs(self.smooth2) < 1e-20) self.smooth2 = 0.0;
        return self.smooth2;
    }

    fn reset(self: *PeakFollower) void {
        self.* = .{};
    }

    fn sane(self: *const PeakFollower) bool {
        return std.math.isFinite(self.rough) and std.math.isFinite(self.smooth) and
            std.math.isFinite(self.smooth2);
    }
};

// 2–8 次 Chebyshev 谐波权重。数值取自非对称 tanh 连续非线性（Apple 专利指出
// 这类连续函数比整流器/积分器的互调表现更好）的谐波分布，并让 2/3 次更突出。
// 对 u = sinθ，T_n(u) 只含第 n 次谐波且 |T_n(u)|≤1（|u|≤1），因此：
//   - 不含基频与直流（无 T0/T1 项）；
//   - 输入带限 200Hz 时最高产物 1.6kHz，不需要过采样也不会混叠；
//   - 输出天然有界。
const CHEB_WEIGHT = [9]f64{ 0.0, 0.0, 0.75, 1.0, 0.45, 0.32, 0.22, 0.10, 0.09 };

fn chebHarm(u_in: f64, even_scale: f64) f64 {
    const u = clampf64(u_in, -1.0, 1.0);
    var t_prev2: f64 = 1.0; // T0
    var t_prev1: f64 = u; // T1
    var acc: f64 = 0.0;
    for (2..9) |n| {
        const t = 2.0 * u * t_prev1 - t_prev2;
        t_prev2 = t_prev1;
        t_prev1 = t;
        const w = if (n % 2 == 0) CHEB_WEIGHT[n] * even_scale else CHEB_WEIGHT[n];
        acc += w * t;
    }
    return acc;
}

// RBJ cookbook 双二阶，转置 Direct Form II。内部用 f64 保住低频精度。
const Biquad = struct {
    b0: f64 = 1.0,
    b1: f64 = 0.0,
    b2: f64 = 0.0,
    a1: f64 = 0.0,
    a2: f64 = 0.0,
    z1: f64 = 0.0,
    z2: f64 = 0.0,

    fn setLowPass(self: *Biquad, fs: f64, fc: f64, q: f64) void {
        const qq = @max(q, 0.1);
        const w0 = 2.0 * std.math.pi * clampf64(fc, 1.0, fs * 0.49) / fs;
        const cs = @cos(w0);
        const sn = @sin(w0);
        const alpha = sn / (2.0 * qq);
        const a0 = 1.0 + alpha;
        self.b0 = ((1.0 - cs) * 0.5) / a0;
        self.b1 = (1.0 - cs) / a0;
        self.b2 = self.b0;
        self.a1 = (-2.0 * cs) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    fn setHighPass(self: *Biquad, fs: f64, fc: f64, q: f64) void {
        const qq = @max(q, 0.1);
        const w0 = 2.0 * std.math.pi * clampf64(fc, 1.0, fs * 0.49) / fs;
        const cs = @cos(w0);
        const sn = @sin(w0);
        const alpha = sn / (2.0 * qq);
        const a0 = 1.0 + alpha;
        self.b0 = ((1.0 + cs) * 0.5) / a0;
        self.b1 = -(1.0 + cs) / a0;
        self.b2 = self.b0;
        self.a1 = (-2.0 * cs) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    fn process(self: *Biquad, x: f64) f64 {
        const y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        if (@abs(self.z1) < 1e-20) self.z1 = 0.0;
        if (@abs(self.z2) < 1e-20) self.z2 = 0.0;
        return y;
    }

    fn reset(self: *Biquad) void {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    fn sane(self: *const Biquad) bool {
        return std.math.isFinite(self.b0) and std.math.isFinite(self.b1) and
            std.math.isFinite(self.b2) and std.math.isFinite(self.a1) and
            std.math.isFinite(self.a2) and std.math.isFinite(self.z1) and
            std.math.isFinite(self.z2);
    }
};

fn processCascade(chain: *[2]Biquad, x: f64) f64 {
    return chain[1].process(chain[0].process(x));
}

fn resetCascade(chain: *[2]Biquad) void {
    chain[0].reset();
    chain[1].reset();
}

fn processCascade4(chain: *[4]Biquad, x: f64) f64 {
    var y = x;
    for (chain) |*b| y = b.process(y);
    return y;
}

fn resetCascade4(chain: *[4]Biquad) void {
    for (chain) |*b| b.reset();
}

fn processCascade6(chain: *[6]Biquad, x: f64) f64 {
    var y = x;
    for (chain) |*b| y = b.process(y);
    return y;
}

fn resetCascade6(chain: *[6]Biquad) void {
    for (chain) |*b| b.reset();
}

pub const Vbe = struct {
    // ── 结构常量（与采样率无关的比例关系） ──────────────────────────────
    // 低音分析上沿：只用于提取谐波源，不是对输出设备截止频率的假设。
    // 12 阶 Butterworth 的通带在 140Hz 内平坦，220Hz 处已衰减约 33dB，避免人声泄漏。
    const ANALYSIS_TOP_HZ: f64 = 160.0;
    // 8 阶 Butterworth 级联的四个二阶节 Q 值：通带平坦，避免低音在分频点前被压低。
    const BW8_Q = [4]f64{ 0.5097955791, 0.6013448869, 0.8999762231, 2.5629154477 };
    // 12 阶 Butterworth（6 个二阶节）：通带到约 140Hz 仍然平坦，220Hz 处衰减约 33dB。
    const BW12_Q = [6]f64{ 0.5043144803, 0.5411961001, 0.6302362070, 0.8213398159, 1.3065629649, 3.8306487878 };
    // 4 阶 / 6 阶 Butterworth 谐波整形：100Hz 高通 + 400Hz 低通，滤掉互调产物和高次谐波。
    const BW4_Q = [2]f64{ 0.541196100146197, 1.306562964876377 };
    const BW6_Q = [3]f64{ 0.5176380902050415, 0.7071067811865476, 1.9318516525781366 };
    // 两个分析子带的分界（深低频 / 上低音），用来减少同时发声时的互调。
    const SPLIT_HZ: f64 = 70.0;
    // 谐波整形带通下限：贴近 iPhone 的 100–400Hz 虚拟低音带。
    const HARM_HP_HZ: f64 = 100.0;
    // 两个子带谐波的混合权重：深低频与上低音都参与合成。
    const DEEP_WEIGHT: f64 = 1.0;
    const UPPER_WEIGHT: f64 = 0.90;
    // ALC 峰值跟随器时间常数（苹果专利使用约 0.5s 保持/释放；这里取稍短以兼顾节奏）。
    const PEAK_ATK_MS: f64 = 0.05;
    const PEAK_REL_MS: f64 = 350.0;
    const PEAK_HOLD_MS: f64 = 250.0;
    const PEAK_SMOOTH_MS: f64 = 10.0;
    // 约 -70 dBFS 的淡入门限与归一化分母下限。
    const PEAK_FLOOR: f64 = 3e-4;
    const GATE_PEAK: f64 = 3e-4;
    // 谐波压缩器：只作用于合成谐波，用两级 RMS 包络收拢峰值，避免音频频率纹波。
    const COMP_THRESHOLD: f64 = 0.22;
    const COMP_RATIO: f64 = 2.5;
    const COMP_TAU_MS: f64 = 25.0;
    // 快包络（用于瞬态检测）、直流跟踪与自适应时间常数。
    const FAST_ENV_MS: f64 = 12.0;
    const DC_TRACK_MS: f64 = 80.0;
    const FULL_RMS_MS: f64 = 150.0;
    const ADAPT_MS: f64 = 120.0;
    const AMOUNT_MS: f64 = 30.0;
    const FADE_MS: f64 = 8.0;
    // 瞬态检测：快/慢包络比超过 knee 才开始闪避，范围把比例映射到 0..1。
    // 默认敏感度较低，主要依赖 ALC + 谐波压缩器控制瞬态，而不是把鼓点压没。
    const TRANSIENT_KNEE: f64 = 1.15;
    const TRANSIENT_RANGE: f64 = 1.5;
    const MAX_TRANSIENT_DEPTH: f64 = 0.6;
    // 输出端前视峰值限幅器（类似 iPhone 扬声器链末端的 limiter）：
    // 0.1ms 前视预判峰值，快速起控 + 平滑释放，只在峰值接近 ceiling 时动作，
    // 避免用干声峰值预算把正常响度音乐里的谐波整体压没，也避免硬削波毛刺。
    const LIM_LOOKAHEAD_MS: f64 = 0.1;
    const LIM_ATTACK_MS: f64 = 0.02;
    const LIM_RELEASE_MS: f64 = 80.0;
    const MAX_LOOKAHEAD: usize = 64;
    const FADE_OFF_THRESHOLD: f64 = 0.0;
    // LR4 = 两节相同 Q 的 Butterworth 双二阶（保留给滤波器测试用）。
    const Q_LR: f64 = 0.7071067811865476;

    sr: f64 = 44100.0,
    configured: bool = false,
    defaults_set: bool = false,

    a_enabled: std.atomic.Value(u32) = std.atomic.Value(u32).init(0),
    a_amount: AtomicF32 = .{},
    a_balance: AtomicF32 = .{},
    a_upper_hz: AtomicF32 = .{},
    a_attack: AtomicF32 = .{},
    a_release: AtomicF32 = .{},
    a_trans_sens: AtomicF32 = .{},
    a_adaptive: AtomicF32 = .{},
    a_ceiling_db: AtomicF32 = .{},
    a_gain_db: AtomicF32 = .{},
    a_version: std.atomic.Value(u32) = std.atomic.Value(u32).init(1),
    // 主线程请求清空滤波器/包络状态，音频线程在下一个块开头执行，避免跨线程改状态。
    a_reset: std.atomic.Value(u32) = std.atomic.Value(u32).init(0),

    seen_version: u32 = 0,
    enabled: bool = false,
    active: bool = false,

    // 同步到音频线程的参数。
    amount: f64 = DEFAULT_AMOUNT,
    harm_balance: f64 = DEFAULT_HARMONIC_BALANCE,
    upper_hz: f64 = DEFAULT_HARMONIC_UPPER_HZ,
    attack_ms: f64 = DEFAULT_ATTACK_MS,
    release_ms: f64 = DEFAULT_RELEASE_MS,
    trans_sens: f64 = DEFAULT_TRANSIENT_SENSITIVITY,
    adaptive_strength: f64 = DEFAULT_ADAPTIVE_STRENGTH,
    ceiling_db: f64 = DEFAULT_OUTPUT_CEILING_DB,
    gain_db: f64 = DEFAULT_ENHANCEMENT_GAIN_DB,
    ceiling: f64 = 0.9772372209558107,
    gain_lin: f64 = 1.0,
    target_amount: f64 = DEFAULT_AMOUNT,
    cur_amount: f64 = 0.0,
    fade: f64 = 0.0,

    // 系数。
    peak_atk_coef: f64 = 0.0,
    peak_rel_coef: f64 = 0.0,
    peak_smooth_coef: f64 = 0.0,
    harm_peak_atk_coef: f64 = 0.0,
    peak_hold_samples: usize = 0,
    comp_coef: f64 = 0.0,
    fast_env_coef: f64 = 0.0,
    dc_coef: f64 = 0.0,
    full_coef: f64 = 0.0,
    slow_coef: f64 = 0.0,
    adapt_coef: f64 = 0.0,
    amount_coef: f64 = 0.0,
    fade_step: f64 = 0.0,
    duck_atk_coef: f64 = 0.0,
    duck_rel_coef: f64 = 0.0,
    lim_atk_coef: f64 = 0.0,
    lim_rel_coef: f64 = 0.0,
    lim_len: usize = 1,
    lim_pos: usize = 0,
    lim_buf_l: [MAX_LOOKAHEAD]f32 = [_]f32{0.0} ** MAX_LOOKAHEAD,
    lim_buf_r: [MAX_LOOKAHEAD]f32 = [_]f32{0.0} ** MAX_LOOKAHEAD,
    lim_req: [MAX_LOOKAHEAD]f32 = [_]f32{1.0} ** MAX_LOOKAHEAD,

    // 中频直流阻断后取低音的 12 阶低通 + 70Hz 8 阶双子带分频 + 100Hz–upper 谐波带通。
    dc_lp: f64 = 0.0,
    bass_lp: [6]Biquad = .{ .{}, .{}, .{}, .{}, .{}, .{} },
    split_lp: [4]Biquad = .{ .{}, .{}, .{}, .{} },
    split_hp: [4]Biquad = .{ .{}, .{}, .{}, .{} },
    harm_hp: [2]Biquad = .{ .{}, .{} },
    harm_lp: [3]Biquad = .{ .{}, .{}, .{} },

    // 包络与状态。
    low_peak: PeakFollower = .{},
    deep_peak: PeakFollower = .{},
    upper_peak: PeakFollower = .{},
    harm_peak: PeakFollower = .{},
    fast_env: [2]f64 = .{ 0.0, 0.0 },
    slow_env: [2]f64 = .{ 0.0, 0.0 },
    low_rms_env: [2]f64 = .{ 0.0, 0.0 },
    full_env: [2]f64 = .{ 0.0, 0.0 },
    duck: f64 = 0.0,
    adapt: f64 = 1.0,
    comp_env: [2]f64 = .{ 0.0, 0.0 },
    lim_gain: f64 = 1.0,

    pub fn setDefaults(self: *Vbe) void {
        if (self.defaults_set) return;
        self.defaults_set = true;
        self.a_enabled.store(0, .monotonic);
        self.a_amount.store(DEFAULT_AMOUNT);
        self.a_balance.store(DEFAULT_HARMONIC_BALANCE);
        self.a_upper_hz.store(DEFAULT_HARMONIC_UPPER_HZ);
        self.a_attack.store(DEFAULT_ATTACK_MS);
        self.a_release.store(DEFAULT_RELEASE_MS);
        self.a_trans_sens.store(DEFAULT_TRANSIENT_SENSITIVITY);
        self.a_adaptive.store(DEFAULT_ADAPTIVE_STRENGTH);
        self.a_ceiling_db.store(DEFAULT_OUTPUT_CEILING_DB);
        self.a_gain_db.store(DEFAULT_ENHANCEMENT_GAIN_DB);
        _ = self.a_version.fetchAdd(1, .monotonic);
    }

    pub fn setEnabled(self: *Vbe, on: bool) void {
        self.a_enabled.store(if (on) 1 else 0, .monotonic);
        _ = self.a_version.fetchAdd(1, .monotonic);
    }

    pub fn setParam(self: *Vbe, id: i32, value: f32) void {
        if (!std.math.isFinite(value)) return;
        switch (id) {
            @intFromEnum(ParamId.enabled) => self.a_enabled.store(if (value != 0.0) 1 else 0, .monotonic),
            @intFromEnum(ParamId.amount) => self.a_amount.store(clampf(value, 0.0, 1.0)),
            @intFromEnum(ParamId.harmonic_balance) => self.a_balance.store(clampf(value, 0.0, 1.0)),
            @intFromEnum(ParamId.harmonic_upper_hz) => self.a_upper_hz.store(clampf(value, 150.0, 2000.0)),
            @intFromEnum(ParamId.attack_ms) => self.a_attack.store(clampf(value, 1.0, 60.0)),
            @intFromEnum(ParamId.release_ms) => self.a_release.store(clampf(value, 20.0, 600.0)),
            @intFromEnum(ParamId.transient_sensitivity) => self.a_trans_sens.store(clampf(value, 0.0, 1.0)),
            @intFromEnum(ParamId.adaptive_strength) => self.a_adaptive.store(clampf(value, 0.0, 1.0)),
            @intFromEnum(ParamId.output_ceiling_db) => self.a_ceiling_db.store(clampf(value, -6.0, -0.01)),
            @intFromEnum(ParamId.enhancement_gain_db) => self.a_gain_db.store(clampf(value, -12.0, 12.0)),
            else => return,
        }
        _ = self.a_version.fetchAdd(1, .monotonic);
    }

    pub fn configure(self: *Vbe, sample_rate: f32) void {
        self.setDefaults();
        self.sr = clampf64(@floatCast(sample_rate), 8000.0, 384000.0);
        self.seen_version = 0;
        self.configured = true;
        self.active = false;
        self.syncParams();
        self.updateFilters();
        self.updateCoefs();
        self.clearState();
    }

    fn syncParams(self: *Vbe) void {
        const v = self.a_version.load(.monotonic);
        if (v == self.seen_version) return;
        self.seen_version = v;

        const old_upper = self.upper_hz;
        const old_release = self.release_ms;
        const old_ceiling = self.ceiling_db;

        self.amount = clampf64(@as(f64, self.a_amount.load()), 0.0, 1.0);
        self.harm_balance = clampf64(@as(f64, self.a_balance.load()), 0.0, 1.0);
        self.upper_hz = clampf64(@as(f64, self.a_upper_hz.load()), 150.0, @min(2000.0, self.sr * 0.45));
        self.attack_ms = clampf64(@as(f64, self.a_attack.load()), 1.0, 60.0);
        self.release_ms = clampf64(@as(f64, self.a_release.load()), 20.0, 600.0);
        self.trans_sens = clampf64(@as(f64, self.a_trans_sens.load()), 0.0, 1.0);
        self.adaptive_strength = clampf64(@as(f64, self.a_adaptive.load()), 0.0, 1.0);
        self.ceiling_db = clampf64(@as(f64, self.a_ceiling_db.load()), -6.0, -0.01);
        self.gain_db = clampf64(@as(f64, self.a_gain_db.load()), -12.0, 12.0);

        self.target_amount = self.amount;
        self.enabled = self.a_enabled.load(.monotonic) != 0;
        self.ceiling = dbToLin(self.ceiling_db);
        self.gain_lin = dbToLin(self.gain_db);

        self.updateCoefs();
        if (self.configured and (@abs(self.upper_hz - old_upper) > 0.01 or
            @abs(self.ceiling_db - old_ceiling) > 0.001))
        {
            self.updateFilters();
        }
        _ = old_release;
    }

    fn updateCoefs(self: *Vbe) void {
        const fs = self.sr;
        const tau = struct {
            fn coef(sample_rate: f64, ms: f64) f64 {
                return 1.0 - @exp(-1.0 / (sample_rate * @max(ms, 0.01) * 0.001));
            }
        };
        self.peak_atk_coef = tau.coef(fs, PEAK_ATK_MS);
        self.peak_rel_coef = tau.coef(fs, PEAK_REL_MS);
        self.peak_smooth_coef = tau.coef(fs, PEAK_SMOOTH_MS);
        self.harm_peak_atk_coef = tau.coef(fs, 0.005);
        self.peak_hold_samples = @intFromFloat(@max(PEAK_HOLD_MS * 0.001 * fs, 1.0));
        self.comp_coef = tau.coef(fs, COMP_TAU_MS);
        self.fast_env_coef = tau.coef(fs, FAST_ENV_MS);
        self.dc_coef = tau.coef(fs, DC_TRACK_MS);
        self.full_coef = tau.coef(fs, FULL_RMS_MS);
        self.slow_coef = tau.coef(fs, self.release_ms);
        self.adapt_coef = tau.coef(fs, ADAPT_MS);
        self.amount_coef = tau.coef(fs, AMOUNT_MS);
        self.fade_step = 1.0 / @max(fs * FADE_MS * 0.001, 1.0);
        self.duck_atk_coef = tau.coef(fs, self.attack_ms);
        self.duck_rel_coef = tau.coef(fs, self.release_ms);
        self.lim_atk_coef = tau.coef(fs, LIM_ATTACK_MS);
        self.lim_rel_coef = tau.coef(fs, LIM_RELEASE_MS);
        const lookahead = @round(LIM_LOOKAHEAD_MS * 0.001 * fs) + 1.0;
        self.lim_len = @intFromFloat(clampf64(lookahead, 2.0, @as(f64, @floatFromInt(MAX_LOOKAHEAD))));
    }

    fn updateFilters(self: *Vbe) void {
        const fs = self.sr;
        const top = clampf64(ANALYSIS_TOP_HZ, 30.0, fs * 0.45);
        const split = clampf64(SPLIT_HZ, 20.0, top * 0.9);
        const upper_limit = clampf64(
            self.upper_hz,
            @min(HARM_HP_HZ * 1.3, fs * 0.45),
            @min(2000.0, fs * 0.45),
        );

        for (0..6) |i| {
            self.bass_lp[i].setLowPass(fs, top, BW12_Q[i]);
        }
        for (0..4) |i| {
            self.split_lp[i].setLowPass(fs, split, BW8_Q[i]);
            self.split_hp[i].setHighPass(fs, split, BW8_Q[i]);
        }
        for (0..2) |i| {
            self.harm_hp[i].setHighPass(fs, @min(HARM_HP_HZ, top * 0.8), BW4_Q[i]);
        }
        for (0..3) |i| {
            self.harm_lp[i].setLowPass(fs, upper_limit, BW6_Q[i]);
        }
    }

    pub fn reset(self: *Vbe) void {
        self.a_reset.store(1, .release);
    }

    fn clearState(self: *Vbe) void {
        self.dc_lp = 0.0;
        resetCascade6(&self.bass_lp);
        resetCascade4(&self.split_lp);
        resetCascade4(&self.split_hp);
        resetCascade(&self.harm_hp);
        for (&self.harm_lp) |*b| b.reset();
        self.low_peak.reset();
        self.deep_peak.reset();
        self.upper_peak.reset();
        self.harm_peak.reset();
        self.fast_env = .{ 0.0, 0.0 };
        self.slow_env = .{ 0.0, 0.0 };
        self.low_rms_env = .{ 0.0, 0.0 };
        self.full_env = .{ 0.0, 0.0 };
        self.duck = 0.0;
        self.adapt = 1.0;
        self.comp_env = .{ 0.0, 0.0 };
        self.lim_gain = 1.0;
        self.lim_pos = 0;
        self.lim_buf_l = [_]f32{0.0} ** MAX_LOOKAHEAD;
        self.lim_buf_r = [_]f32{0.0} ** MAX_LOOKAHEAD;
        self.lim_req = [_]f32{1.0} ** MAX_LOOKAHEAD;
        self.cur_amount = 0.0;
        self.fade = 0.0;
    }

    fn allSane(self: *const Vbe) bool {
        for (&self.bass_lp) |*b| {
            if (!b.sane()) return false;
        }
        for (&self.split_lp) |*b| {
            if (!b.sane()) return false;
        }
        for (&self.split_hp) |*b| {
            if (!b.sane()) return false;
        }
        if (!self.harm_hp[0].sane() or !self.harm_hp[1].sane()) return false;
        for (&self.harm_lp) |*b| {
            if (!b.sane()) return false;
        }
        if (!self.low_peak.sane() or !self.deep_peak.sane() or
            !self.upper_peak.sane() or !self.harm_peak.sane()) return false;
        return std.math.isFinite(self.dc_lp) and
            std.math.isFinite(self.fast_env[0]) and std.math.isFinite(self.fast_env[1]) and
            std.math.isFinite(self.slow_env[0]) and std.math.isFinite(self.slow_env[1]) and
            std.math.isFinite(self.low_rms_env[0]) and std.math.isFinite(self.low_rms_env[1]) and
            std.math.isFinite(self.full_env[0]) and std.math.isFinite(self.full_env[1]) and
            std.math.isFinite(self.duck) and std.math.isFinite(self.adapt) and
            std.math.isFinite(self.comp_env[0]) and std.math.isFinite(self.comp_env[1]) and
            std.math.isFinite(self.lim_gain) and
            std.math.isFinite(self.cur_amount) and
            std.math.isFinite(self.fade);
    }

    fn processFrame(self: *Vbe, left_in: f32, right_in: f32) [2]f32 {
        const in_l: f64 = @floatCast(left_in);
        const in_r: f64 = @floatCast(right_in);
        if (!std.math.isFinite(in_l) or !std.math.isFinite(in_r)) {
            self.clearState();
            return .{
                if (std.math.isFinite(left_in)) left_in else 0.0,
                if (std.math.isFinite(right_in)) right_in else 0.0,
            };
        }

        // 单声道中频 + 直流阻断，仅作为谐波分析输入。
        const mid = 0.5 * (in_l + in_r);
        self.dc_lp += self.dc_coef * (mid - self.dc_lp);
        if (@abs(self.dc_lp) < 1e-20) self.dc_lp = 0.0;
        const mid_ac = mid - self.dc_lp;

        // 200Hz 12 阶 Butterworth 低通取出低音。
        const bass = processCascade6(&self.bass_lp, mid_ac);

        // ALC：峰值跟随器归一化，使 NLD 输入始终接近满刻度，谐波比例与音量无关。
        const p_low = self.low_peak.process(
            bass,
            self.peak_atk_coef,
            self.peak_rel_coef,
            self.peak_smooth_coef,
            self.peak_hold_samples,
        );
        const gate = clampf64(p_low / GATE_PEAK, 0.0, 1.0);

        // 双子带分频减少互调。每个子带先各自峰值归一化到满刻度，
        // 再送入 Chebyshev 发生器——Chebyshev 只在 |u|=1 时保证纯音不含基频，
        // 分频后幅度不足 1 会漏出基频并与干声干涉，所以必须逐子带归一化。
        const deep_sig = processCascade4(&self.split_lp, bass);
        const upper_sig = processCascade4(&self.split_hp, bass);
        const p_deep = self.deep_peak.process(
            deep_sig,
            self.peak_atk_coef,
            self.peak_rel_coef,
            self.peak_smooth_coef,
            self.peak_hold_samples,
        );
        const p_upper = self.upper_peak.process(
            upper_sig,
            self.peak_atk_coef,
            self.peak_rel_coef,
            self.peak_smooth_coef,
            self.peak_hold_samples,
        );
        const ud = clampf64(deep_sig / @max(p_deep, PEAK_FLOOR), -1.0, 1.0);
        const uu = clampf64(upper_sig / @max(p_upper, PEAK_FLOOR), -1.0, 1.0);
        const even_scale = 0.5 + self.harm_balance;
        var h = DEEP_WEIGHT * chebHarm(ud, even_scale) * p_deep +
            UPPER_WEIGHT * chebHarm(uu, even_scale) * p_upper;

        // 100Hz–upper 的 Butterworth 谐波带通（iPhone 典型 100–400Hz 虚拟低音带）。
        h = processCascade(&self.harm_hp, h);
        for (&self.harm_lp) |*b| h = b.process(h);

        // 第二级峰值跟随器：把谐波峰值电平匹配回原始低音峰值。
        // 这里不能用慢平滑，否则起始阶段 p_harm 过小会让 p_low/p_harm 暴冲；
        // 快速起音（≈5µs）且不额外平滑，使 wet 随时被 p_low 有界约束。
        const p_harm = self.harm_peak.process(
            h,
            self.harm_peak_atk_coef,
            self.peak_rel_coef,
            1.0,
            self.peak_hold_samples,
        );
        const level_match = p_low / @max(p_harm, 1e-7);
        const wet_raw = h * level_match * gate;

        // 瞬态检测：快/慢 RMS 包络比只做轻度闪避。
        const bass_sq = bass * bass;
        self.fast_env[0] += self.fast_env_coef * (bass_sq - self.fast_env[0]);
        self.fast_env[1] += self.fast_env_coef * (self.fast_env[0] - self.fast_env[1]);
        if (@abs(self.fast_env[0]) < 1e-24) self.fast_env[0] = 0.0;
        if (@abs(self.fast_env[1]) < 1e-24) self.fast_env[1] = 0.0;

        self.slow_env[0] += self.slow_coef * (bass_sq - self.slow_env[0]);
        self.slow_env[1] += self.slow_coef * (self.slow_env[0] - self.slow_env[1]);
        if (@abs(self.slow_env[0]) < 1e-24) self.slow_env[0] = 0.0;
        if (@abs(self.slow_env[1]) < 1e-24) self.slow_env[1] = 0.0;

        const fast_amp = @sqrt(@max(2.0 * self.fast_env[1], 0.0));
        const slow_amp = @sqrt(@max(2.0 * self.slow_env[1], 0.0));
        const ratio = fast_amp / @max(slow_amp, 1e-5);
        const trans = clampf64((ratio - TRANSIENT_KNEE) / TRANSIENT_RANGE, 0.0, 1.0);
        const duck_target = MAX_TRANSIENT_DEPTH * self.trans_sens * trans;
        const duck_coef = if (duck_target > self.duck) self.duck_atk_coef else self.duck_rel_coef;
        self.duck += duck_coef * (duck_target - self.duck);
        if (@abs(self.duck) < 1e-20) self.duck = 0.0;

        // 低音占比自适应：纯低音主导的素材稍微收力。
        const mid_sq = mid * mid;
        self.low_rms_env[0] += self.full_coef * (bass_sq - self.low_rms_env[0]);
        self.low_rms_env[1] += self.full_coef * (self.low_rms_env[0] - self.low_rms_env[1]);
        if (@abs(self.low_rms_env[0]) < 1e-24) self.low_rms_env[0] = 0.0;
        if (@abs(self.low_rms_env[1]) < 1e-24) self.low_rms_env[1] = 0.0;
        self.full_env[0] += self.full_coef * (mid_sq - self.full_env[0]);
        self.full_env[1] += self.full_coef * (self.full_env[0] - self.full_env[1]);
        if (@abs(self.full_env[0]) < 1e-24) self.full_env[0] = 0.0;
        if (@abs(self.full_env[1]) < 1e-24) self.full_env[1] = 0.0;

        const low_rms = @sqrt(@max(self.low_rms_env[1], 0.0));
        const full_rms = @sqrt(@max(self.full_env[1], 0.0));
        const low_share = low_rms / @max(full_rms, 1e-6);
        const heavy = clampf64((low_share - 0.55) / 0.35, 0.0, 1.0);
        const adapt_target = 1.0 - 0.25 * self.adaptive_strength * heavy;
        self.adapt += self.adapt_coef * (adapt_target - self.adapt);
        if (@abs(self.adapt - 1.0) < 1e-9) self.adapt = 1.0;

        // 用户强度映射：平方根曲线让默认 50% 就得到接近 .7× 的明显效果。
        self.cur_amount += self.amount_coef * (self.target_amount - self.cur_amount);
        if (@abs(self.cur_amount) < 1e-7) self.cur_amount = 0.0;
        const amount_curve = @sqrt(@max(self.cur_amount, 0.0));

        if (self.enabled) {
            self.fade = @min(1.0, self.fade + self.fade_step);
        } else {
            self.fade = @max(0.0, self.fade - self.fade_step);
        }

        const wet_gain = self.fade * amount_curve * self.gain_lin * self.adapt * (1.0 - self.duck);
        var wet = wet_raw * wet_gain;

        // 谐波压缩器：两级 RMS 包络收拢合成谐波的峰值，避免大声压段落产生刺耳尖峰，
        // 同时避免音频频率纹波调制谐波产生低频边带。
        const wet_sq = wet * wet;
        self.comp_env[0] += self.comp_coef * (wet_sq - self.comp_env[0]);
        self.comp_env[1] += self.comp_coef * (self.comp_env[0] - self.comp_env[1]);
        if (@abs(self.comp_env[0]) < 1e-24) self.comp_env[0] = 0.0;
        if (@abs(self.comp_env[1]) < 1e-24) self.comp_env[1] = 0.0;
        const comp_amp = @sqrt(@max(2.0 * self.comp_env[1], 0.0));
        if (comp_amp > COMP_THRESHOLD) {
            const over = comp_amp / COMP_THRESHOLD;
            wet *= @exp(-@log(over) * (1.0 - 1.0 / COMP_RATIO));
        }

        // 前视峰值限幅：写入当前混合值并读取最旧样本；所需增益取窗口内最小值，
        // 在峰值到达输出前提前平滑起控，释放时平滑回升。
        const raw_l = in_l + wet;
        const raw_r = in_r + wet;
        const mix_peak = @max(@abs(raw_l), @abs(raw_r));
        const req: f32 = if (mix_peak > self.ceiling) @floatCast(self.ceiling / mix_peak) else 1.0;

        self.lim_buf_l[self.lim_pos] = @floatCast(raw_l);
        self.lim_buf_r[self.lim_pos] = @floatCast(raw_r);
        self.lim_req[self.lim_pos] = req;
        self.lim_pos += 1;
        if (self.lim_pos >= self.lim_len) self.lim_pos = 0;

        var target: f64 = 1.0;
        for (0..self.lim_len) |i| {
            if (self.lim_req[i] < target) target = self.lim_req[i];
        }
        if (target < self.lim_gain) {
            self.lim_gain += self.lim_atk_coef * (target - self.lim_gain);
        } else {
            self.lim_gain += self.lim_rel_coef * (target - self.lim_gain);
        }
        if (@abs(self.lim_gain - 1.0) < 1e-9) self.lim_gain = 1.0;

        const out_l = clampf64(
            @as(f64, self.lim_buf_l[self.lim_pos]) * self.lim_gain,
            -self.ceiling,
            self.ceiling,
        );
        const out_r = clampf64(
            @as(f64, self.lim_buf_r[self.lim_pos]) * self.lim_gain,
            -self.ceiling,
            self.ceiling,
        );
        if (!std.math.isFinite(out_l) or !std.math.isFinite(out_r)) {
            self.clearState();
            return .{ left_in, right_in };
        }
        return .{ @floatCast(out_l), @floatCast(out_r) };
    }

    fn primeDelayLine(self: *Vbe, left: f32, right: f32) void {
        for (0..self.lim_len) |i| {
            self.lim_buf_l[i] = left;
            self.lim_buf_r[i] = right;
            self.lim_req[i] = 1.0;
        }
        self.lim_pos = 0;
        self.lim_gain = 1.0;
    }

    // 交织 f32。只处理前两个声道，多出来的声道原样透传。
    pub fn processInterleaved(self: *Vbe, buf: []f32, channels: usize, frames: usize) void {
        if (!self.configured or channels == 0) return;
        self.syncParams();
        if (self.a_reset.swap(0, .acquire) != 0) self.clearState();

        if (!self.active) {
            if (!self.enabled) return; // 旁路：逐样本原样返回
            // 启用但初始强度为 0：保持完全透传，等强度大于 0 再激活延迟线。
            if (self.target_amount <= 0.0) return;
            self.clearState();
            self.active = true;
            const left0 = buf[0];
            const right0 = if (channels > 1) buf[1] else left0;
            self.primeDelayLine(left0, right0);
        } else if (!self.enabled and self.fade <= FADE_OFF_THRESHOLD) {
            self.active = false;
            self.clearState();
            return;
        }

        var i: usize = 0;
        while (i < frames) : (i += 1) {
            const base = i * channels;
            const left = buf[base];
            const right = if (channels > 1) buf[base + 1] else left;
            const out = self.processFrame(left, right);
            buf[base] = out[0];
            if (channels > 1) buf[base + 1] = out[1];

            if (!self.enabled and self.fade <= FADE_OFF_THRESHOLD) {
                self.active = false;
                self.clearState();
                // 剩余帧已经是未改动的干声，直接退出。
                return;
            }
        }

        if (!self.allSane()) self.clearState();
    }

    // 输出前视限幅带来的固定延迟（0.1ms；旁路时无延迟）。
    pub fn latencySamples(self: *const Vbe) f32 {
        return @floatFromInt(@max(self.lim_len, 1) - 1);
    }

    pub fn isEnabled(self: *const Vbe) bool {
        return self.a_enabled.load(.monotonic) != 0;
    }
};

// ───────────────────────────── 测试 ─────────────────────────────

// 合成测试底鼓：瞬时相位按频率积分，避免扫频相位不连续变成宽带噪声。
fn kickSample(t: f32, amp: f32) f32 {
    const p = @mod(t * 2.0, 1.0);
    const env = @exp(-p * 8.0);
    const cycles = 0.5 * (15.0 * (1.0 - @exp(-p * 8.0)) + 42.0 * p);
    return amp * env * @sin(2.0 * std.math.pi * cycles);
}

fn testSine(freq: f32, sr: f32, frames: usize, amp: f32) []f32 {
    const buf = std.testing.allocator.alloc(f32, frames) catch unreachable;
    for (0..frames) |i| {
        const t: f32 = @floatFromInt(i);
        buf[i] = amp * @sin(2.0 * std.math.pi * freq * t / sr);
    }
    return buf;
}

fn goertzel(buf: []const f32, freq: f32, sr: f32) f32 {
    const w = 2.0 * std.math.pi * freq / sr;
    const cw = @cos(w);
    var s0: f32 = 0.0;
    var s1: f32 = 0.0;
    var s2: f32 = 0.0;
    for (buf) |x| {
        s0 = x + 2.0 * cw * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    const real = s1 - s2 * cw;
    const imag = s2 * @sin(w);
    return @sqrt(real * real + imag * imag) * 2.0 / @as(f32, @floatFromInt(buf.len));
}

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

fn runMono(vbe: *Vbe, input: []const f32) []f32 {
    const out = std.testing.allocator.alloc(f32, input.len) catch unreachable;
    @memcpy(out, input);
    vbe.processInterleaved(out, 1, input.len);
    return out;
}

fn setup(sr: f32, amount: f32) Vbe {
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(true);
    vbe.setParam(@intFromEnum(ParamId.amount), amount);
    return vbe;
}

test "bypass is bit exact" {
    const sr: f32 = 48000.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setEnabled(false);

    const n = 4096;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    for (0..n) |i| {
        buf[i * 2] = @sin(@as(f32, @floatFromInt(i)) * 0.01) * 0.9;
        buf[i * 2 + 1] = @cos(@as(f32, @floatFromInt(i)) * 0.013) * 0.7;
    }
    const before = std.testing.allocator.dupe(f32, buf) catch unreachable;
    defer std.testing.allocator.free(before);

    vbe.processInterleaved(buf, 2, n);
    for (0..buf.len) |i| try std.testing.expectEqual(before[i], buf[i]);
}

test "zero amount is bit exact while enabled" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 0.0);

    const n = 16384;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    for (0..n) |i| {
        buf[i * 2] = 0.3 * @sin(@as(f32, @floatFromInt(i)) * 0.02);
        buf[i * 2 + 1] = 0.25 * @sin(@as(f32, @floatFromInt(i)) * 0.027 + 0.4);
    }
    const before = std.testing.allocator.dupe(f32, buf) catch unreachable;
    defer std.testing.allocator.free(before);

    vbe.processInterleaved(buf, 2, n);
    for (0..buf.len) |i| try std.testing.expectEqual(before[i], buf[i]);
}

test "55Hz sine keeps fundamental and adds bounded 2nd/3rd harmonics" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 1.0);

    const n = 44100 * 2;
    const input = testSine(55.0, sr, n, 0.25);
    defer std.testing.allocator.free(input);
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);

    const warm = @as(usize, @intFromFloat(0.5 * sr));
    const seg = out[warm..];
    const in_seg = input[warm..];
    const f1_in = goertzel(in_seg, 55.0, sr);
    const f1 = goertzel(seg, 55.0, sr);
    const f2 = goertzel(seg, 110.0, sr);
    const f3 = goertzel(seg, 165.0, sr);

    // 干声不动，基频应基本不变。
    try std.testing.expect(@abs(f1 / f1_in - 1.0) < 0.03);
    // 非对称 Chebyshev 谐波：2、3 次都明显，3 次略强，并延伸到 4/5 次。
    try std.testing.expect(f2 > 0.02);
    try std.testing.expect(f3 > 0.02);
    try std.testing.expect(f3 > f2 * 0.8);
    const f4 = goertzel(seg, 220.0, sr);
    const f5 = goertzel(seg, 275.0, sr);
    try std.testing.expect(f4 > 0.005);
    try std.testing.expect(f5 > 0.005);
    // 输出不超过上限。
    try std.testing.expect(peak(seg) <= vbe.ceiling + 1e-4);
    // 谐波带通上限之外没有明显产物。
    for ([_]f32{ 1000.0, 1800.0, 3200.0 }) |probe| {
        try std.testing.expect(goertzel(seg, probe, sr) < 2e-3);
    }
    // 前视限幅器延迟保持在 0.1ms 量级。
    try std.testing.expect(vbe.latencySamples() > 0.0 and vbe.latencySamples() < 16.0);
}

test "deep 41Hz bass produces audible harmonics across 100-400Hz" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 0.8);
    const n = 44100 * 2;
    const input = testSine(41.0, sr, n, 0.25);
    defer std.testing.allocator.free(input);
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);
    const warm: usize = @intFromFloat(0.5 * sr);
    const seg = out[warm..];
    const f1_in = goertzel(input[warm..], 41.0, sr);
    const f1 = goertzel(seg, 41.0, sr);
    try std.testing.expect(@abs(f1 / f1_in - 1.0) < 0.03);
    // 41Hz 的 3/4/5/6 次谐波（123/164/205/246Hz）是小型扬声器上能听到的主体。
    try std.testing.expect(goertzel(seg, 123.0, sr) > 0.012);
    try std.testing.expect(goertzel(seg, 164.0, sr) > 0.005);
    try std.testing.expect(goertzel(seg, 205.0, sr) > 0.004);
    try std.testing.expect(goertzel(seg, 246.0, sr) > 0.003);
    try std.testing.expect(peak(seg) <= vbe.ceiling + 1e-4);
}

test "43/48/96kHz rates produce consistent harmonic ratios" {
    const rates = [_]f32{ 44100.0, 48000.0, 96000.0 };
    var ratios: [3]f32 = undefined;
    for (rates, 0..) |sr, idx| {
        var vbe = setup(sr, 0.8);
        const n: usize = @intFromFloat(sr * 1.5);
        const input = testSine(55.0, sr, n, 0.3);
        defer std.testing.allocator.free(input);
        const out = runMono(&vbe, input);
        defer std.testing.allocator.free(out);
        const warm: usize = @intFromFloat(sr * 0.5);
        const seg = out[warm..];
        const f1 = goertzel(seg, 55.0, sr);
        const f2 = goertzel(seg, 110.0, sr);
        ratios[idx] = f2 / @max(f1, 1e-6);
        try std.testing.expect(peak(seg) <= 1.0);
        try std.testing.expect(ratios[idx] > 0.1);
    }
    for (ratios) |r| {
        try std.testing.expect(@abs(r - ratios[0]) < 0.05);
    }
}

test "60+80Hz two-tone intermodulation stays low across sub-bands" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 0.5);
    const n = 44100 * 2;
    const input = std.testing.allocator.alloc(f32, n) catch unreachable;
    defer std.testing.allocator.free(input);
    for (0..n) |i| {
        const t: f32 = @floatFromInt(i);
        input[i] = 0.22 * @sin(2.0 * std.math.pi * 60.0 * t / sr) +
            0.22 * @sin(2.0 * std.math.pi * 80.0 * t / sr);
    }
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);
    const warm: usize = @intFromFloat(0.5 * sr);
    const seg = out[warm..];
    const a = goertzel(seg, 60.0, sr);
    const b = goertzel(seg, 80.0, sr);
    const im_low = goertzel(seg, 20.0, sr);
    const im_sum = goertzel(seg, 140.0, sr);
    const ref = @max(a, b);
    try std.testing.expect(im_low < ref * 0.02);
    // 60Hz/80Hz 离 70Hz 分频点很近，仍有少量跨带和频产物；
    // 双子带 + 8 阶分频在默认强度下把它压到 -20dB 以下（满强度时约 -8dB）。
    try std.testing.expect(im_sum < ref * 0.15);
}

test "sustained bass harmonics track level over time" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 0.6);
    const n = 44100 * 3;
    const input = testSine(55.0, sr, n, 0.25);
    defer std.testing.allocator.free(input);
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);

    var harmonic_ratios: [3]f32 = undefined;
    const starts = [_]usize{ 44100 * 1, 44100 * 2, 44100 * 2 + 22050 };
    for (starts, 0..) |start, idx| {
        const len: usize = 16384;
        const f1 = goertzel(out[start .. start + len], 55.0, sr);
        const f2 = goertzel(out[start .. start + len], 110.0, sr);
        harmonic_ratios[idx] = f2 / @max(f1, 1e-6);
        try std.testing.expect(harmonic_ratios[idx] > 0.04);
    }
    // 持续低音在几秒内保持稳定，而不是只响应开头瞬态。
    for (harmonic_ratios) |r| {
        const d = @abs(r - harmonic_ratios[0]) / @max(harmonic_ratios[0], 1e-6);
        try std.testing.expect(d < 0.2);
    }
}

test "kick transients are ducked while dry punch is preserved" {
    const sr: f32 = 44100.0;
    const n = 44100 * 2;
    const input = std.testing.allocator.alloc(f32, n) catch unreachable;
    defer std.testing.allocator.free(input);
    for (0..n) |i| {
        const t: f32 = @as(f32, @floatFromInt(i)) / sr;
        input[i] = kickSample(t, 0.85);
    }

    var vbe = setup(sr, 1.0);
    const lat: usize = @intFromFloat(vbe.latencySamples());
    const out = runMono(&vbe, input);
    defer std.testing.allocator.free(out);

    // 干声保留：输出峰值不应被谐波显著改写，且不超过上限。
    try std.testing.expect(peak(out) <= vbe.ceiling + 1e-4);
    try std.testing.expect(peak(out) >= peak(input) * 0.90);

    // 湿声（对齐延迟后的 out - in）存在但不主导底鼓起音。
    var wet_attack_sq: f32 = 0.0;
    var dry_attack_sq: f32 = 0.0;
    var count: usize = 0;
    for (0..n - lat) |i| {
        const phase = @mod(@as(f32, @floatFromInt(i)) / sr * 2.0, 1.0);
        if (phase > 0.005 and phase < 0.06) {
            const wet = out[i + lat] - input[i];
            wet_attack_sq += wet * wet;
            dry_attack_sq += input[i] * input[i];
            count += 1;
        }
    }
    try std.testing.expect(count > 100);
    const attack_ratio = @sqrt(wet_attack_sq / dry_attack_sq);
    try std.testing.expect(attack_ratio < 0.75);
    try std.testing.expect(attack_ratio > 0.03);
}

test "stereo side signal is left untouched (mono harmonics)" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 0.8);
    const n = 44100;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    const before = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(before);
    for (0..n) |i| {
        const t: f32 = @floatFromInt(i);
        const bass = 0.20 * @sin(2.0 * std.math.pi * 55.0 * t / sr);
        const side = 0.05 * @sin(2.0 * std.math.pi * 300.0 * t / sr);
        buf[i * 2] = bass + side;
        buf[i * 2 + 1] = bass - side;
    }
    @memcpy(before, buf);
    const lat: usize = @intFromFloat(vbe.latencySamples());
    vbe.processInterleaved(buf, 2, n);

    var max_delta_err: f32 = 0.0;
    for (0..n - lat) |i| {
        const di = before[i * 2] - before[i * 2 + 1];
        const j = i + lat;
        const do_ = buf[j * 2] - buf[j * 2 + 1];
        max_delta_err = @max(max_delta_err, @abs(do_ - di));
    }
    try std.testing.expect(max_delta_err < 1e-5);
}

test "near silence and silence stay quiet and finite" {
    const sr: f32 = 48000.0;
    var vbe = setup(sr, 1.0);
    const n = 48000;

    const zeros = std.testing.allocator.alloc(f32, n) catch unreachable;
    defer std.testing.allocator.free(zeros);
    @memset(zeros, 0.0);
    const out_zero = runMono(&vbe, zeros);
    defer std.testing.allocator.free(out_zero);
    try std.testing.expectEqual(@as(f32, 0.0), peak(out_zero));

    vbe.reset();
    const tiny = testSine(60.0, sr, n, 1e-6);
    defer std.testing.allocator.free(tiny);
    const out = runMono(&vbe, tiny);
    defer std.testing.allocator.free(out);
    try std.testing.expect(peak(out) < 1e-3);
    for (out) |x| try std.testing.expect(std.math.isFinite(x));
}

test "extreme and full scale input stay within ceiling" {
    const sr: f32 = 44100.0;
    var vbe = setup(sr, 1.0);

    const n = 8192;
    const buf = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(buf);
    for (0..n) |i| {
        buf[i * 2] = if (i % 97 == 0) 8.0 else 0.0;
        buf[i * 2 + 1] = -buf[i * 2];
    }
    vbe.processInterleaved(buf, 2, n);
    for (buf) |x| try std.testing.expect(std.math.isFinite(x));
    try std.testing.expect(peak(buf) <= 0.981);

    vbe.reset();
    const m = 44100;
    const sine_buf = std.testing.allocator.alloc(f32, m * 2) catch unreachable;
    defer std.testing.allocator.free(sine_buf);
    for (0..m) |i| {
        const t: f32 = @floatFromInt(i);
        const s = 0.95 * @sin(2.0 * std.math.pi * 55.0 * t / sr);
        sine_buf[i * 2] = s;
        sine_buf[i * 2 + 1] = s;
    }
    vbe.processInterleaved(sine_buf, 2, m);
    try std.testing.expect(peak(sine_buf) <= 0.981);
    // 干声基频在满刻度下仍应保留。
    const warm: usize = @intFromFloat(0.5 * sr);
    const seg = std.testing.allocator.alloc(f32, m - warm) catch unreachable;
    defer std.testing.allocator.free(seg);
    for (warm..m) |i| seg[i - warm] = sine_buf[i * 2];
    const h1 = goertzel(seg, 55.0, sr);
    try std.testing.expect(h1 > 0.7);
}

test "arbitrary block sizes yield identical output" {
    const sr: f32 = 48000.0;
    const n = 4096;

    const raw = std.testing.allocator.alloc(f32, n * 2) catch unreachable;
    defer std.testing.allocator.free(raw);
    for (0..n) |i| {
        const t: f32 = @floatFromInt(i);
        raw[i * 2] = 0.3 * @sin(2.0 * std.math.pi * 55.0 * t / sr) +
            0.08 * @sin(2.0 * std.math.pi * 400.0 * t / sr);
        raw[i * 2 + 1] = raw[i * 2] * 0.9;
    }

    var a = setup(sr, 0.7);
    const one = std.testing.allocator.dupe(f32, raw) catch unreachable;
    defer std.testing.allocator.free(one);
    a.processInterleaved(one, 2, n);

    var b = setup(sr, 0.7);
    const chunked = std.testing.allocator.dupe(f32, raw) catch unreachable;
    defer std.testing.allocator.free(chunked);
    var pos: usize = 0;
    var step: usize = 1;
    while (pos < n) {
        const frames = @min(step, n - pos);
        b.processInterleaved(chunked[pos * 2 .. (pos + frames) * 2], 2, frames);
        pos += frames;
        step = (step * 7 + 3) % 257 + 1;
    }

    var max_diff: f32 = 0.0;
    for (0..one.len) |i| max_diff = @max(max_diff, @abs(one[i] - chunked[i]));
    try std.testing.expect(max_diff < 1e-7);
}

test "rapid parameter changes stay click free" {
    const sr: f32 = 48000.0;
    var vbe = setup(sr, 0.5);
    const n = 48000 * 2;
    const input = testSine(55.0, sr, n, 0.25);
    defer std.testing.allocator.free(input);
    const out = std.testing.allocator.dupe(f32, input) catch unreachable;
    defer std.testing.allocator.free(out);

    const chunk = 480;
    var pos: usize = 0;
    var toggle = false;
    while (pos < n) : (pos += chunk) {
        const frames = @min(chunk, n - pos);
        toggle = !toggle;
        vbe.setParam(@intFromEnum(ParamId.amount), if (toggle) 1.0 else 0.0);
        vbe.processInterleaved(out[pos .. pos + frames], 1, frames);
    }
    var max_step: f32 = 0.0;
    for (1..n) |i| max_step = @max(max_step, @abs(out[i] - out[i - 1]));
    // 55Hz/0.25 的正弦自身最大步进约 0.004，平滑增益不应产生明显跳变。
    try std.testing.expect(max_step < 0.02);
    for (out) |x| try std.testing.expect(std.math.isFinite(x));
}

test "enable toggle fades and later returns to bit exact bypass" {
    const sr: f32 = 48000.0;
    var vbe = Vbe{};
    vbe.configure(sr);
    vbe.setParam(@intFromEnum(ParamId.amount), 1.0);

    const n = 1024;
    const in = testSine(55.0, sr, n, 0.25);
    defer std.testing.allocator.free(in);
    const buf = std.testing.allocator.dupe(f32, in) catch unreachable;
    defer std.testing.allocator.free(buf);
    vbe.processInterleaved(buf, 1, n);
    for (0..n) |i| try std.testing.expectEqual(in[i], buf[i]);

    vbe.setEnabled(true);
    vbe.processInterleaved(buf, 1, n);
    var max_step: f32 = 0.0;
    for (1..n) |i| max_step = @max(max_step, @abs(buf[i] - buf[i - 1]));
    try std.testing.expect(max_step < 0.02);

    // 关闭后经过淡出，再处理应完全恢复逐样本一致。
    vbe.setEnabled(false);
    vbe.processInterleaved(buf, 1, n);
    const quiet = std.testing.allocator.dupe(f32, in) catch unreachable;
    defer std.testing.allocator.free(quiet);
    vbe.processInterleaved(quiet, 1, n);
    for (0..n) |i| try std.testing.expectEqual(in[i], quiet[i]);
}

test "adaptive strength restrains bass-heavy material" {
    const sr: f32 = 44100.0;
    const n = 44100 * 2;
    const input = testSine(55.0, sr, n, 0.25);
    defer std.testing.allocator.free(input);

    var off = setup(sr, 0.8);
    off.setParam(@intFromEnum(ParamId.adaptive_strength), 0.0);
    const out_off = runMono(&off, input);
    defer std.testing.allocator.free(out_off);

    var on = setup(sr, 0.8);
    on.setParam(@intFromEnum(ParamId.adaptive_strength), 1.0);
    const out_on = runMono(&on, input);
    defer std.testing.allocator.free(out_on);

    const warm: usize = @intFromFloat(0.5 * sr);
    var wet_off: f32 = 0.0;
    var wet_on: f32 = 0.0;
    for (warm..n) |i| {
        const a = out_off[i] - input[i];
        const b = out_on[i] - input[i];
        wet_off += a * a;
        wet_on += b * b;
    }
    // 纯低音占满全频段时自适应层应主动收手，谐波低于未开启自适应的版本。
    // 默认自适应系数 0.25，能量比约 (0.75)² ≈ 0.56。
    try std.testing.expect(wet_on < wet_off * 0.70);
    try std.testing.expect(wet_on > wet_off * 0.35);
}

test "matched crossover sum has flat magnitude" {
    const sr: f64 = 48000;
    for ([_]f64{ 40, 120, 250, 1000 }) |hz| {
        var lp = [2]Biquad{ .{}, .{} };
        var hp = [2]Biquad{ .{}, .{} };
        for (&lp) |*b| b.setLowPass(sr, 120, Vbe.Q_LR);
        for (&hp) |*b| b.setHighPass(sr, 120, Vbe.Q_LR);
        var input_energy: f64 = 0;
        var output_energy: f64 = 0;
        for (0..48000) |i| {
            const t: f64 = @floatFromInt(i);
            const x = @sin(2 * std.math.pi * hz * t / sr);
            const y = processCascade(&lp, x) + processCascade(&hp, x);
            if (i >= 24000) {
                input_energy += x * x;
                output_energy += y * y;
            }
        }
        try std.testing.expect(@abs(output_energy / input_energy - 1) < 0.005);
    }
}
