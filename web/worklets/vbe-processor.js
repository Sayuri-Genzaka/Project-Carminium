/**
 * VirtualBassEnhancer — iPhone-style Bass & Loudness DSP (AudioWorklet)
 *
 * 根据用户提供的原曲与 iPhone 外放带后处理录音，在多段落、多鼓点起音时间窗目标上
 * 联合拟合调参：
 *   - 12 段拟合 EQ（鼓身 100–200Hz 能量、中频收束、5–8kHz 清脆高频包络）；
 *   - 低失真虚拟低音谐波：80Hz 以下提取低音后经平滑非对称 tanh 非线性 + 90–320Hz
 *     带通，谐波随低音电平自然增减（起音明显、衰减跟随鼓包络），不用 ALC 把谐波
 *     强行拉到接近基频幅度而产生破音；
 *   - 段落响度自适应的低中频鼓身补偿（145Hz）与低频补偿（68Hz）：安静/衰减段更饱满；
 *   - 瞬态起音增强（>1.8kHz 快/慢包络比），提升底鼓敲击清晰度；
 *   - 温和 RMS 压缩 + 软限保护，保持原曲响度与波峰因数，避免硬限幅削顶。
 *
 * Registers as: 'vbe-processor'
 */
(function () {
  'use strict';

  var EQ_SPEC = [
    ['lowshelf', 55, 0.707, -4.1190],
    ['peaking', 68, 1.2, -2.5376],
    ['peaking', 100, 1.0, 6.4975],
    ['peaking', 135, 1.1, 8.1505],
    ['peaking', 175, 1.1, 6.4849],
    ['peaking', 250, 1.1, 2.4323],
    ['peaking', 380, 1.2, -2.6379],
    ['peaking', 1200, 1.0, 0.0971],
    ['peaking', 2800, 1.1, -0.7208],
    ['highshelf', 5000, 0.707, 5.1539],
    ['peaking', 6800, 1.2, 2.5428],
    ['peaking', 13000, 1.2, -1.0363]
  ];
  var N_EQ = EQ_SPEC.length;

  var DRIVE_REF = 0.1331574;
  var HARM_GAIN_FULL = 0.1162927;

  var DYN_BODY_FREQ = 145.0, DYN_BODY_Q = 0.9;
  var BODY_SLOPE = 0.3876214, BODY_PIVOT = -17.4384329, BODY_MAX = 7.8467709;
  var DYN_SUB_HZ = 68.0, DYN_SUB_Q = 0.707;
  var SUB_SLOPE = 0.2797716, SUB_PIVOT = -13.3281965, SUB_MAX = 3.7653900;

  var TRANS_DB_FULL = 3.256970;
  var IN_DB_FULL = -4.101810;
  var THR_DB = -5.408398, COMP_RATIO_FULL = 1.757913;
  var COMP_ATK_MS = 9.209285, COMP_REL_MS = 124.64936;

  var LIM_CEIL = 0.95, LIM_KNEE = LIM_CEIL * 0.92;
  var AMOUNT_TAU_S = 0.04;

  function biquadCoeffs(type, f, Q, gainDb, fs, out, off) {
    var w0 = 2.0 * Math.PI * f / fs;
    var cs = Math.cos(w0), sn = Math.sin(w0);
    var alpha = sn / (2.0 * Q);
    var a0;
    if (type === 'peaking') {
      var A = Math.pow(10.0, gainDb / 40.0);
      a0 = 1.0 + alpha / A;
      out[off] = (1.0 + alpha * A) / a0;
      out[off + 1] = (-2.0 * cs) / a0;
      out[off + 2] = (1.0 - alpha * A) / a0;
      out[off + 3] = (-2.0 * cs) / a0;
      out[off + 4] = (1.0 - alpha / A) / a0;
      return;
    }
    if (type === 'lowshelf' || type === 'highshelf') {
      var As = Math.pow(10.0, gainDb / 40.0);
      var sqA = Math.sqrt(As);
      var twoSqAlpha = 2.0 * sqA * alpha;
      if (type === 'lowshelf') {
        a0 = (As + 1.0) + (As - 1.0) * cs + twoSqAlpha;
        out[off] = (As * ((As + 1.0) - (As - 1.0) * cs + twoSqAlpha)) / a0;
        out[off + 1] = (2.0 * As * ((As - 1.0) - (As + 1.0) * cs)) / a0;
        out[off + 2] = (As * ((As + 1.0) - (As - 1.0) * cs - twoSqAlpha)) / a0;
        out[off + 3] = (-2.0 * ((As - 1.0) + (As + 1.0) * cs)) / a0;
        out[off + 4] = ((As + 1.0) + (As - 1.0) * cs - twoSqAlpha) / a0;
      } else {
        a0 = (As + 1.0) - (As - 1.0) * cs + twoSqAlpha;
        out[off] = (As * ((As + 1.0) + (As - 1.0) * cs + twoSqAlpha)) / a0;
        out[off + 1] = (-2.0 * As * ((As - 1.0) + (As + 1.0) * cs)) / a0;
        out[off + 2] = (As * ((As + 1.0) + (As - 1.0) * cs - twoSqAlpha)) / a0;
        out[off + 3] = (2.0 * ((As - 1.0) - (As + 1.0) * cs)) / a0;
        out[off + 4] = ((As + 1.0) - (As - 1.0) * cs - twoSqAlpha) / a0;
      }
      return;
    }
    a0 = 1.0 + alpha;
    if (type === 'lowpass') {
      out[off] = ((1.0 - cs) * 0.5) / a0;
      out[off + 1] = (1.0 - cs) / a0;
      out[off + 2] = out[off];
    } else {
      out[off] = ((1.0 + cs) * 0.5) / a0;
      out[off + 1] = -(1.0 + cs) / a0;
      out[off + 2] = out[off];
    }
    out[off + 3] = (-2.0 * cs) / a0;
    out[off + 4] = (1.0 - alpha) / a0;
  }

  function Biquad(type, f, Q, fs, gainDb) {
    this._type = type; this._f = f; this._q = Q; this._fs = fs;
    this.c = new Float64Array(5);
    this.z1 = 0.0; this.z2 = 0.0;
    biquadCoeffs(type, f, Q, gainDb || 0.0, fs, this.c, 0);
  }
  Biquad.prototype.setGain = function (g) {
    biquadCoeffs(this._type, this._f, this._q, g, this._fs, this.c, 0);
  };
  Biquad.prototype.run = function (x) {
    var c = this.c;
    var y = c[0] * x + this.z1;
    this.z1 = c[1] * x - c[3] * y + this.z2;
    this.z2 = c[2] * x - c[4] * y;
    return y;
  };
  Biquad.prototype.reset = function () { this.z1 = 0.0; this.z2 = 0.0; };

  function pow10Lin(dB) {
    return Math.exp(dB * 0.11512925464970229);
  }

  class VbeProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      var opt = (options && options.processorOptions) || {};
      this._fs = (opt.sampleRate > 0) ? opt.sampleRate : (typeof sampleRate === 'number' ? sampleRate : 44100);
      var fs = this._fs;

      this._enabled = !!opt.enabled;
      this._amount = opt.amount === undefined ? 1.0 : this._clamp01(opt.amount);
      this._curAmount = 0.0;
      this._bypassed = true;

      // NLD 支路固定滤波器
      this._sub1 = new Biquad('lowpass', 80, 0.5412, fs, 0);
      this._sub2 = new Biquad('lowpass', 80, 1.3066, fs, 0);
      this._hh1 = new Biquad('highpass', 90, 0.5412, fs, 0);
      this._hh2 = new Biquad('highpass', 90, 1.3066, fs, 0);
      this._hp1 = new Biquad('lowpass', 320, 0.5412, fs, 0);
      this._hp2 = new Biquad('lowpass', 320, 1.3066, fs, 0);
      this._atkHP = new Biquad('highpass', 1800, 0.707, fs, 0);

      // 动态 EQ
      this._dynBodyL = new Biquad('peaking', DYN_BODY_FREQ, DYN_BODY_Q, fs, 0);
      this._dynBodyR = new Biquad('peaking', DYN_BODY_FREQ, DYN_BODY_Q, fs, 0);
      this._dynSubL = new Biquad('lowshelf', DYN_SUB_HZ, DYN_SUB_Q, fs, 0);
      this._dynSubR = new Biquad('lowshelf', DYN_SUB_HZ, DYN_SUB_Q, fs, 0);

      // 静态 EQ：L/R 共享同一个系数数组引用，更新一次左右同时生效
      this._eqL = [];
      this._eqR = [];
      for (var i = 0; i < N_EQ; i++) {
        var l = new Biquad(EQ_SPEC[i][0], EQ_SPEC[i][1], EQ_SPEC[i][2], fs, 0);
        var r = new Biquad(EQ_SPEC[i][0], EQ_SPEC[i][1], EQ_SPEC[i][2], fs, 0);
        r.c = l.c;
        this._eqL.push(l);
        this._eqR.push(r);
      }
      this._cCur = new Float64Array(N_EQ * 5);
      this._cNext = new Float64Array(N_EQ * 5);
      this._cDiff = new Float64Array(N_EQ * 5);
      this._tmpC = new Float64Array(5);
      this._writeStaticCoeffs(0.0, this._cCur);
      this._cNext.set(this._cCur);
      this._applySharedCoeffs();

      this._tb = Math.tanh(0.5);

      this._lvlCoef = 1.0 - Math.exp(-1.0 / (fs * 0.08));
      this._compCoef = 1.0 - Math.exp(-1.0 / (fs * 0.12));
      this._bodyCoef = 1.0 - Math.exp(-1.0 / (fs * 0.03));
      this._subCoef = 1.0 - Math.exp(-1.0 / (fs * 0.04));
      this._fastCoef = 1.0 - Math.exp(-1.0 / (fs * 0.0015));
      this._slowCoef = 1.0 - Math.exp(-1.0 / (fs * 0.05));
      this._compAtk = 1.0 - Math.exp(-1.0 / (fs * COMP_ATK_MS * 0.001));
      this._compRel = 1.0 - Math.exp(-1.0 / (fs * COMP_REL_MS * 0.001));
      this._limAtk = 1.0 - Math.exp(-1.0 / (fs * 0.004));
      this._limRel = 1.0 - Math.exp(-1.0 / (fs * 0.08));

      this._preCur = 1.0;
      this._resetStates();

      this.port.onmessage = (e) => this._onMessage(e.data);
    }

    _clamp01(v) {
      var n = Number(v);
      if (!isFinite(n)) return 0;
      return n < 0 ? 0 : (n > 1 ? 1 : n);
    }

    _onMessage(data) {
      if (!data) return;
      if (data.type === 'reset' || data.type === 'reset_vbe') {
        this._resetStates();
        return;
      }
      if (data.type === 'enabled' || data.type === 'set_vbe_enabled') {
        this._enabled = !!data.value;
        return;
      }
      if (data.type === 'params' || data.type === 'set_vbe_params') {
        var p = data.params || data;
        if (p.enabled !== undefined) this._enabled = !!p.enabled;
        if (p.amount !== undefined) this._amount = this._clamp01(p.amount);
        return;
      }
    }

    _resetStates() {
      this._sub1.reset(); this._sub2.reset();
      this._hh1.reset(); this._hh2.reset();
      this._hp1.reset(); this._hp2.reset();
      this._atkHP.reset();
      this._dynBodyL.reset(); this._dynBodyR.reset();
      this._dynSubL.reset(); this._dynSubR.reset();
      for (var i = 0; i < N_EQ; i++) { this._eqL[i].reset(); this._eqR[i].reset(); }
      this._lvlSq = 0.0; this._compSq = 0.0;
      this._eFast = 0.0; this._eSlow = 0.0;
      this._bodySm = 0.0; this._subSm = 0.0;
      this._compGain = 1.0; this._limGain = 1.0;
    }

    _writeStaticCoeffs(amt, out) {
      var fs = this._fs;
      for (var i = 0; i < N_EQ; i++) {
        var s = EQ_SPEC[i];
        biquadCoeffs(s[0], s[1], s[2], s[3] * amt, fs, out, i * 5);
      }
    }

    _applySharedCoeffs() {
      for (var i = 0; i < N_EQ; i++) {
        var c = this._eqL[i].c, o = i * 5, cur = this._cCur;
        for (var j = 0; j < 5; j++) c[j] = cur[o + j];
      }
    }

    process(inputs, outputs) {
      var input = inputs[0];
      var output = outputs[0];
      if (!output || output.length === 0) return true;
      var outL = output[0];
      var outR = output.length > 1 ? output[1] : output[0];
      var frames = outL.length;

      if (!input || input.length === 0 || !input[0]) {
        outL.fill(0);
        if (outR !== outL) outR.fill(0);
        return true;
      }
      var inL = input[0];
      var inR = input.length > 1 ? input[1] : input[0];

      var targetAmt = (this._enabled && this._amount > 0.0) ? this._amount : 0.0;
      var blockAlpha = 1.0 - Math.exp(-frames / (this._fs * AMOUNT_TAU_S));
      var nextAmt = this._curAmount + blockAlpha * (targetAmt - this._curAmount);
      if (Math.abs(targetAmt - nextAmt) < 1e-6) nextAmt = targetAmt;

      if (targetAmt === 0.0 && nextAmt < 1e-4) {
        if (!this._bypassed) {
          this._resetStates();
          this._writeStaticCoeffs(0.0, this._cCur);
          this._cNext.set(this._cCur);
          this._applySharedCoeffs();
          this._preCur = 1.0;
          this._curAmount = 0.0;
          this._bypassed = true;
        }
        for (var b = 0; b < frames; b++) { outL[b] = inL[b]; outR[b] = inR[b]; }
        return true;
      }
      this._bypassed = false;
      this._curAmount = nextAmt;

      // 系数块间平滑插值
      this._writeStaticCoeffs(nextAmt, this._cNext);
      var cDiff = this._cDiff;
      for (var k = 0; k < this._cCur.length; k++) cDiff[k] = (this._cNext[k] - this._cCur[k]) / frames;

      var preCur = this._preCur;
      var preTarget = pow10Lin(IN_DB_FULL * nextAmt);
      var preStep = (preTarget - preCur) / frames;
      this._preCur = preTarget;

      var cLvl = this._lvlCoef, cComp = this._compCoef;
      var cBody = this._bodyCoef, cSub = this._subCoef;
      var cFast = this._fastCoef, cSlow = this._slowCoef;
      var cCompA = this._compAtk, cCompR = this._compRel;
      var cLimA = this._limAtk, cLimR = this._limRel;

      var lvlSq = this._lvlSq, compSq = this._compSq;
      var eFast = this._eFast, eSlow = this._eSlow;
      var bodySm = this._bodySm, subSm = this._subSm;
      var compGain = this._compGain, limGain = this._limGain;
      var tb = this._tb;

      var limKnee = LIM_KNEE, limSpan = LIM_CEIL - LIM_KNEE, limCeil = LIM_CEIL;
      var softBlend = nextAmt * 5.0; if (softBlend > 1.0) softBlend = 1.0;
      var harmGain = HARM_GAIN_FULL * nextAmt;
      var ratio = 1.0 + (COMP_RATIO_FULL - 1.0) * nextAmt;
      var ratioFac = ratio > 1.001 ? (1.0 - 1.0 / ratio) : 0.0;
      var thr = pow10Lin(THR_DB);
      var invThr = 1.0 / thr;

      var eqL = this._eqL, eqR = this._eqR;

      for (var i = 0; i < frames; i++) {
        var pre = preCur;
        preCur += preStep;

        var inLg = inL[i] * pre, inRg = inR[i] * pre;
        var mid = 0.5 * (inLg + inRg);

        // NLD 谐波支路
        var sub = this._sub2.run(this._sub1.run(mid));
        var y = Math.tanh(sub / DRIVE_REF + 0.5) - tb;
        var wet = this._hp2.run(this._hp1.run(this._hh2.run(this._hh1.run(y)))) * harmGain;

        // 静态 EQ 链（同时插值共享系数）
        var l = inLg, r = inRg;
        for (var f = 0; f < N_EQ; f++) {
          var c = eqL[f].c, o = f * 5;
          c[0] += cDiff[o]; c[1] += cDiff[o + 1]; c[2] += cDiff[o + 2]; c[3] += cDiff[o + 3]; c[4] += cDiff[o + 4];
          l = eqL[f].run(l);
          r = eqR[f].run(r);
        }
        l += wet; r += wet;

        // 响度自适应补偿（145Hz 鼓身 + 68Hz 低架）
        var pwr = 0.5 * (l * l + r * r);
        lvlSq += cLvl * (pwr - lvlSq);
        var lvlDb = 10.0 * Math.log10(lvlSq + 1e-12);
        var bodyT = (BODY_PIVOT - lvlDb) * BODY_SLOPE;
        if (bodyT > BODY_MAX) bodyT = BODY_MAX; else if (bodyT < -BODY_MAX) bodyT = -BODY_MAX;
        var subT = (SUB_PIVOT - lvlDb) * SUB_SLOPE;
        if (subT > SUB_MAX) subT = SUB_MAX; else if (subT < -SUB_MAX) subT = -SUB_MAX;
        bodySm += cBody * (bodyT - bodySm);
        subSm += cSub * (subT - subSm);
        if ((i & 31) === 0) {
          this._dynBodyL.setGain(bodySm * nextAmt);
          this._dynBodyR.setGain(bodySm * nextAmt);
          this._dynSubL.setGain(subSm * nextAmt);
          this._dynSubR.setGain(subSm * nextAmt);
        }
        l = this._dynBodyL.run(l); r = this._dynBodyR.run(r);
        l = this._dynSubL.run(l); r = this._dynSubR.run(r);

        // 瞬态起音增强
        var ah = Math.abs(this._atkHP.run(mid));
        eFast += (ah - eFast) * cFast;
        eSlow += (ah - eSlow) * cSlow;
        var tRatio = (eFast / (eSlow + 1e-5) - 1.15) / 2.5;
        if (tRatio < 0) tRatio = 0; else if (tRatio > 1) tRatio = 1;
        var tLin = pow10Lin(TRANS_DB_FULL * nextAmt * tRatio);
        l *= tLin; r *= tLin;

        // 温和 RMS 压缩
        compSq += cComp * (0.5 * (l * l + r * r) - compSq);
        var rms = Math.sqrt(compSq);
        var tG = 1.0;
        if (rms > thr && ratioFac > 0) {
          var overDb = 20.0 * Math.log10(rms * invThr);
          tG = pow10Lin(-overDb * ratioFac);
        }
        compGain += (tG < compGain ? cCompA : cCompR) * (tG - compGain);
        l *= compGain; r *= compGain;

        // 软限保护
        var mpk = Math.abs(l) > Math.abs(r) ? Math.abs(l) : Math.abs(r);
        var req = mpk > limCeil ? limCeil / mpk : 1.0;
        limGain += (req < limGain ? cLimA : cLimR) * (req - limGain);
        l *= limGain; r *= limGain;

        var soL = l, soR = r;
        var absL = Math.abs(l);
        if (absL > limKnee) {
          var vL = limKnee + limSpan * Math.tanh((absL - limKnee) / limSpan);
          soL = l < 0 ? -vL : vL;
        }
        var absR = Math.abs(r);
        if (absR > limKnee) {
          var vR = limKnee + limSpan * Math.tanh((absR - limKnee) / limSpan);
          soR = r < 0 ? -vR : vR;
        }

        outL[i] = l + (soL - l) * softBlend;
        outR[i] = r + (soR - r) * softBlend;
      }

      // 消除系数插值累积误差
      this._cCur.set(this._cNext);
      this._applySharedCoeffs();

      this._lvlSq = lvlSq; this._compSq = compSq;
      this._eFast = eFast; this._eSlow = eSlow;
      this._bodySm = bodySm; this._subSm = subSm;
      this._compGain = compGain; this._limGain = limGain;
      return true;
    }
  }

  if (typeof registerProcessor === 'function') registerProcessor('vbe-processor', VbeProcessor);
  if (typeof module !== 'undefined' && module.exports) module.exports = { VbeProcessor: VbeProcessor };
})();
