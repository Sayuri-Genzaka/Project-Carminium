'use strict';
/*
 * 独立变速（tempo）与变调（pitch）DSP。
 *
 * 链路：输入 → 变调重采样（步进 = pitch）→ WSOLA 时间伸缩（伸缩比 = tempo / pitch）。
 * 重采样按 pitch 改变音高并同步改变时长；WSOLA 再把时长拉回 tempo 对应的比例，
 * 因此输出速度只由 tempo 决定，音高只由 pitch 决定。
 *
 * 纯算术，缓冲区在构造时一次分配，实时路径不分配内存；可在 AudioWorklet 与 Node 中共用。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.TempoPitchDSP = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const WINDOW = 2048;
  const HOP = WINDOW >> 1;
  const SEARCH = 256;
  const CORR_LEN = 256;
  const CORR_STRIDE = 4;
  const IN_CAP = 32768;
  const IN_MASK = IN_CAP - 1;
  const Z_CAP = 16384;
  const Z_MASK = Z_CAP - 1;
  const OUT_CAP = 16384;
  const OUT_MASK = OUT_CAP - 1;
  const BLOCK_RING = 64;
  const BLOCK_MASK = BLOCK_RING - 1;
  const PULL_CHUNK = 128;
  const ALIGN_RING = 64;
  const ALIGN_MASK = ALIGN_RING - 1;

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // 人声分离时主路（伴奏）和人声各跑一个 worklet；两路必须选同一个对齐偏移，
  // 否则每个粒度两路会错开最多 ±SEARCH 个采样，听起来像人声在抖/合唱。
  // 同一 AudioContext 的 worklet 共享全局作用域，用 (syncKey, 粒度序号) 交换偏移。
  function sharedAlignTable() {
    const g = typeof globalThis !== 'undefined' ? globalThis : null;
    if (!g) return null;
    let t = g.__tpAlignShared;
    if (!t) {
      t = {
        keys: new Int32Array(ALIGN_RING),
        seqs: new Int32Array(ALIGN_RING),
        offs: new Int32Array(ALIGN_RING),
      };
      t.keys.fill(-1);
      t.seqs.fill(-1);
      g.__tpAlignShared = t;
    }
    return t;
  }

  class TempoPitchDSP {
    constructor(sampleRate) {
      this.sr = sampleRate || 44100;
      this.tempo = 1;
      this.pitch = 1;

      this._inL = new Float32Array(IN_CAP);
      this._inR = new Float32Array(IN_CAP);
      this._inWrite = 0;
      this._inRead = 0;

      this._zL = new Float32Array(Z_CAP);
      this._zR = new Float32Array(Z_CAP);
      this._zSrc = new Float64Array(Z_CAP);
      this._zWrite = 0;
      this._zRead = 0;

      this._outL = new Float32Array(OUT_CAP);
      this._outR = new Float32Array(OUT_CAP);
      this._outWrite = 0;
      this._outRead = 0;

      this._scratchL = new Float32Array(PULL_CHUNK);
      this._scratchR = new Float32Array(PULL_CHUNK);
      this._grainL = new Float32Array(WINDOW);
      this._grainR = new Float32Array(WINDOW);
      this._candScores = new Float32Array(SEARCH * 2 + 8);
      this._tailL = new Float32Array(HOP);
      this._tailR = new Float32Array(HOP);
      this._win = new Float32Array(WINDOW);
      for (let i = 0; i < WINDOW; i++) {
        this._win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / WINDOW);
      }

      this._blockSrc = new Float64Array(BLOCK_RING);
      this._blockSlope = new Float32Array(BLOCK_RING);
      this._blockCount = 0;

      this._srcPos = 0;
      this._prevPos = -1;
      this._nominalZ = 0;
      this._havePrev = false;
      this._tailNonZero = false;
      this._flushed = false;
      this._syncKey = 0;

      this._filterOn = false;
      this._b0 = 1; this._b1 = 0; this._b2 = 0; this._a1 = 0; this._a2 = 0;
      this._fx1L = 0; this._fx2L = 0; this._fx1R = 0; this._fx2R = 0;

      this._updateFilter();
    }

    setTempo(tempo) {
      const v = parseFloat(tempo);
      this.tempo = clamp(isFinite(v) ? v : 1, 0.5, 2.0);
    }

    setPitch(pitch) {
      const v = parseFloat(pitch);
      this.pitch = clamp(isFinite(v) ? v : 1, 0.5, 2.0);
      this._updateFilter();
    }

    setParams(tempo, pitch) {
      this.setTempo(tempo);
      this.setPitch(pitch);
    }

    setSyncKey(key) {
      this._syncKey = (key | 0) || 0;
    }

    _updateFilter() {
      const want = this.pitch > 1.02;
      if (!want) {
        this._filterOn = false;
        this._fx1L = this._fx2L = this._fx1R = this._fx2R = 0;
        return;
      }
      if (!this._filterOn) {
        this._filterOn = true;
        this._fx1L = this._fx2L = this._fx1R = this._fx2R = 0;
      }
      const fc = Math.min(this.sr * 0.45, this.sr * 0.45 / this.pitch);
      const w0 = 2 * Math.PI * fc / this.sr;
      const cosw = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * 0.70710678);
      const a0 = 1 + alpha;
      this._b0 = (1 - cosw) / 2 / a0;
      this._b1 = (1 - cosw) / a0;
      this._b2 = this._b0;
      this._a1 = (-2 * cosw) / a0;
      this._a2 = (1 - alpha) / a0;
    }

    reset() {
      this._inWrite = this._inRead = 0;
      this._zWrite = this._zRead = 0;
      this._outWrite = this._outRead = 0;
      this._blockCount = 0;
      this._srcPos = 0;
      this._prevPos = -1;
      this._nominalZ = 0;
      this._havePrev = false;
      this._tailNonZero = false;
      this._flushed = false;
      this._tailL.fill(0);
      this._tailR.fill(0);
      this._fx1L = this._fx2L = this._fx1R = this._fx2R = 0;
      if (this._syncKey > 0) {
        const shared = sharedAlignTable();
        if (shared) {
          for (let i = 0; i < ALIGN_RING; i++) {
            if (shared.keys[i] === this._syncKey) shared.keys[i] = -1;
          }
        }
      }
    }

    playedSourceFrames() {
      if (this._blockCount === 0) return 0;
      let bi = Math.floor(this._outRead / HOP);
      if (bi >= this._blockCount) bi = this._blockCount - 1;
      let n = this._outRead - bi * HOP;
      if (n >= HOP) n = HOP - 1;
      const idx = bi & BLOCK_MASK;
      return this._blockSrc[idx] + n * this._blockSlope[idx];
    }

    isDrained() {
      return this._flushed && (this._outWrite - this._outRead) === 0;
    }

    _pullInput(pullFn, minAbs) {
      while (this._inWrite <= minAbs) {
        if (this._inWrite - this._inRead >= IN_CAP) break;
        const n = pullFn(this._scratchL, this._scratchR, PULL_CHUNK);
        if (!(n > 0)) break;
        const w = this._inWrite;
        if (this._filterOn) {
          const b0 = this._b0, b1 = this._b1, b2 = this._b2, a1 = this._a1, a2 = this._a2;
          for (let i = 0; i < n; i++) {
            const xL = this._scratchL[i];
            const yL = b0 * xL + this._fx1L;
            this._fx1L = b1 * xL - a1 * yL + this._fx2L;
            this._fx2L = b2 * xL - a2 * yL;
            this._inL[(w + i) & IN_MASK] = yL;
            const xR = this._scratchR[i];
            const yR = b0 * xR + this._fx1R;
            this._fx1R = b1 * xR - a1 * yR + this._fx2R;
            this._fx2R = b2 * xR - a2 * yR;
            this._inR[(w + i) & IN_MASK] = yR;
          }
        } else {
          for (let i = 0; i < n; i++) {
            this._inL[(w + i) & IN_MASK] = this._scratchL[i];
            this._inR[(w + i) & IN_MASK] = this._scratchR[i];
          }
        }
        this._inWrite = w + n;
        if (n < PULL_CHUNK) break;
      }
    }

    _generateZ(pullFn, minZAbs) {
      while (this._zWrite <= minZAbs) {
        if (this._zWrite - this._zRead >= Z_CAP) break;
        const pos = this._srcPos;
        const i0 = Math.floor(pos);
        if (this._inWrite <= i0 + 2) {
          this._pullInput(pullFn, i0 + 2);
          if (this._inWrite <= i0 + 2) break;
        }
        const keepFrom = i0 - 1;
        if (keepFrom > this._inRead) this._inRead = keepFrom;
        let iA = i0 - 1; if (iA < 0) iA = 0;
        let iB = i0; if (iB < 0) iB = 0;
        let iC = i0 + 1; if (iC < 0) iC = 0;
        let iD = i0 + 2; if (iD < 0) iD = 0;
        if (iA >= this._inWrite) iA = this._inWrite - 1;
        if (iB >= this._inWrite) iB = this._inWrite - 1;
        if (iC >= this._inWrite) iC = this._inWrite - 1;
        if (iD >= this._inWrite) iD = this._inWrite - 1;
        const t = pos - i0;
        const t2 = t * t, t3 = t2 * t;
        const c0 = -0.5 * t3 + t2 - 0.5 * t;
        const c1 = 1.5 * t3 - 2.5 * t2 + 1;
        const c2 = -1.5 * t3 + 2 * t2 + 0.5 * t;
        const c3 = 0.5 * t3 - 0.5 * t2;
        const aL = this._inL, aR = this._inR;
        const kA = iA & IN_MASK, kB = iB & IN_MASK, kC = iC & IN_MASK, kD = iD & IN_MASK;
        const yL = aL[kA] * c0 + aL[kB] * c1 + aL[kC] * c2 + aL[kD] * c3;
        const yR = aR[kA] * c0 + aR[kB] * c1 + aR[kC] * c2 + aR[kD] * c3;
        const z = this._zWrite;
        const zi = z & Z_MASK;
        this._zL[zi] = yL;
        this._zR[zi] = yR;
        this._zSrc[zi] = pos;
        this._zWrite = z + 1;
        this._srcPos = pos + this.pitch;
      }
    }

    _energy(start) {
      const zL = this._zL, zR = this._zR;
      let e = 0;
      for (let j = 0; j < CORR_LEN; j += CORR_STRIDE) {
        const idx = (start + j) & Z_MASK;
        const v = zL[idx] + zR[idx];
        e += v * v;
      }
      return e;
    }

    _correlate(templateStart, candStart, templateEnergy) {
      const zL = this._zL, zR = this._zR;
      let dot = 0, ce = 0;
      for (let j = 0; j < CORR_LEN; j += CORR_STRIDE) {
        const ia = (templateStart + j) & Z_MASK;
        const ib = (candStart + j) & Z_MASK;
        const a = zL[ia] + zR[ia];
        const b = zL[ib] + zR[ib];
        dot += a * b;
        ce += b * b;
      }
      const denom = Math.sqrt(templateEnergy * ce);
      return denom > 1e-12 ? dot / denom : 0;
    }

    _choosePos(expectedInt, maxPos, grainIndex) {
      const lo = Math.max(this._zRead, expectedInt - SEARCH, 0);
      const hi = Math.min(expectedInt + SEARCH, maxPos);
      if (hi <= lo) return clamp(expectedInt, lo, Math.max(lo, maxPos));
      const shared = this._syncKey > 0 ? sharedAlignTable() : null;
      const slot = grainIndex & ALIGN_MASK;
      if (shared && shared.keys[slot] === this._syncKey && shared.seqs[slot] === grainIndex) {
        return clamp(expectedInt + shared.offs[slot], lo, hi);
      }
      const expected = clamp(expectedInt, lo, hi);
      const templateStart = this._prevPos + HOP;
      const tE = this._energy(templateStart);
      const scores = this._candScores;

      // 逐点打分（±SEARCH 最多 513 个候选），再在容差内挑离期望位置最近的。
      // 周期信号上多个错位点得分几乎一样，不这样挑的话每帧都会往同一个方向漂，
      // 实际速度会被拉偏（0.5× 变 0.6× 就是这么来的）。
      const count = hi - lo + 1;
      let bestScore = -Infinity;
      for (let i = 0; i < count; i++) {
        const sc = this._correlate(templateStart, lo + i, tE);
        scores[i] = sc;
        if (sc > bestScore) bestScore = sc;
      }
      let best = expected;
      let bestDist = Infinity;
      for (let i = 0; i < count; i++) {
        if (scores[i] < bestScore - 0.04) continue;
        const c = lo + i;
        const d = Math.abs(c - expected);
        if (d < bestDist) { bestDist = d; best = c; }
      }
      if (shared) {
        shared.keys[slot] = this._syncKey;
        shared.seqs[slot] = grainIndex;
        shared.offs[slot] = best - expectedInt;
      }
      return best;
    }

    _emitGrain(pos) {
      const gL = this._grainL, gR = this._grainR, win = this._win;
      const zL = this._zL, zR = this._zR;
      for (let n = 0; n < WINDOW; n++) {
        const zi = pos + n;
        let l = 0, r = 0;
        if (zi < this._zWrite) {
          const idx = zi & Z_MASK;
          l = zL[idx];
          r = zR[idx];
        }
        const w = win[n];
        gL[n] = l * w;
        gR[n] = r * w;
      }
      const ow = this._outWrite;
      const oL = this._outL, oR = this._outR;
      const tL = this._tailL, tR = this._tailR;
      for (let n = 0; n < HOP; n++) {
        const idx = (ow + n) & OUT_MASK;
        oL[idx] = tL[n] + gL[n];
        oR[idx] = tR[n] + gR[n];
      }
      this._outWrite = ow + HOP;

      // 进度映射按块起点 + 实际播放速度推进：块内是两帧交叠的混合，
      // 不能用重采样斜率（pitch）去推，否则慢速时进度会跑得比实际快。
      const srcStart = this._zSrc[pos & Z_MASK];
      const bi = this._blockCount & BLOCK_MASK;
      this._blockSrc[bi] = srcStart;
      this._blockSlope[bi] = this.tempo;
      this._blockCount++;

      let nz = false;
      for (let n = 0; n < HOP; n++) {
        const l = gL[HOP + n], r = gR[HOP + n];
        tL[n] = l;
        tR[n] = r;
        if (!nz && (l > 1e-6 || l < -1e-6 || r > 1e-6 || r < -1e-6)) nz = true;
      }
      this._tailNonZero = nz;
      this._prevPos = pos;
      this._havePrev = true;
      // 保留 2*SEARCH 的回看余量：下一帧搜索窗口允许落在本帧起点之前。
      const keepFrom = pos - 2 * SEARCH;
      this._zRead = keepFrom > 0 ? keepFrom : 0;
    }

    _emitFinalTail() {
      if (this._flushed) return;
      if (this._tailNonZero) {
        const ow = this._outWrite;
        const oL = this._outL, oR = this._outR;
        const tL = this._tailL, tR = this._tailR;
        for (let n = 0; n < HOP; n++) {
          const idx = (ow + n) & OUT_MASK;
          oL[idx] = tL[n];
          oR[idx] = tR[n];
          tL[n] = 0;
          tR[n] = 0;
        }
        this._outWrite = ow + HOP;
        const bi = this._blockCount & BLOCK_MASK;
        if (this._blockCount > 0) {
          const prev = (this._blockCount - 1) & BLOCK_MASK;
          this._blockSrc[bi] = this._blockSrc[prev] + HOP * this._blockSlope[prev];
          this._blockSlope[bi] = this._blockSlope[prev];
        } else {
          this._blockSrc[bi] = this._srcPos;
          this._blockSlope[bi] = this.tempo;
        }
        this._blockCount++;
      }
      this._flushed = true;
    }

    _generateGrain(pullFn, ended) {
      if (this._flushed) return false;
      const s = clamp(this.tempo / this.pitch, 0.25, 4.0);
      const Ha = HOP * s;
      if (!this._havePrev) {
        this._generateZ(pullFn, WINDOW - 1);
        if (this._zWrite === 0) {
          if (ended) { this._emitFinalTail(); return false; }
          return false;
        }
        if (!ended && this._zWrite < WINDOW) return false;
        this._emitGrain(0);
        this._nominalZ = Ha;
        return true;
      }
      // 名义位置固定按 Ha 推进，选中的对齐偏移不累加进下一帧（和 SoundTouch 的
      // skipFract 一样只让偏移在缓冲窗口内摆动），否则周期信号会把实际速度拉偏。
      const expectedInt = Math.round(this._nominalZ);
      // 先尽量把输入拉进 z 缓冲：结束消息到达时输入环形缓冲里往往还有数据，
      // 不先拉完就按 zWrite 判断结束会把曲尾整段截掉。
      this._generateZ(pullFn, expectedInt + SEARCH + WINDOW - 1);
      if (ended && expectedInt >= this._zWrite) {
        this._emitFinalTail();
        return false;
      }
      let pos;
      if (!ended) {
        if (this._zWrite < expectedInt + WINDOW) return false;
        pos = this._choosePos(expectedInt, this._zWrite - WINDOW, this._blockCount);
      } else if (this._zWrite >= expectedInt + WINDOW) {
        pos = this._choosePos(expectedInt, this._zWrite - WINDOW, this._blockCount);
      } else {
        pos = Math.max(0, Math.min(expectedInt, this._zWrite - 1));
      }
      if (pos < 0) pos = 0;
      this._emitGrain(pos);
      this._nominalZ += Ha;
      return true;
    }

    render(outL, outR, frames, pullFn, ended) {
      let guard = 0;
      while (!this._flushed && (this._outWrite - this._outRead) < frames && guard++ < 16) {
        const ok = this._generateGrain(pullFn, !!ended);
        if (!ok) break;
      }
      const avail = this._outWrite - this._outRead;
      const n = Math.min(avail, frames);
      const oL = this._outL, oR = this._outR;
      const r = this._outRead;
      for (let i = 0; i < n; i++) {
        const idx = (r + i) & OUT_MASK;
        outL[i] = oL[idx];
        outR[i] = oR[idx];
      }
      for (let i = n; i < frames; i++) {
        outL[i] = 0;
        outR[i] = 0;
      }
      this._outRead = r + n;
      return n;
    }
  }

  return TempoPitchDSP;
});
