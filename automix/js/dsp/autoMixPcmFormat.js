// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixPcmFormat.kt

/**
 * Pure-JVM PCM encoding constants matching Android AudioFormat / ExoPlayer values.
 *
 * JS adaptation notes:
 *  - `TIME_UNSET` is Kotlin Long.MIN_VALUE carried as a JS number (sentinel only, compared by ===).
 *  - `EMPTY_BUFFER` is an empty Node Buffer (replacement for a zero-capacity direct ByteBuffer).
 */
const AutoMixPcmEncoding = {
  INVALID: 0,
  PCM_16BIT: 2,
  PCM_FLOAT: 4,

  /** Sentinel for an unknown or unset stream content timestamp (microseconds). */
  TIME_UNSET: -9223372036854775808,

  /** Shared empty direct buffer returned by engines when no output is available. */
  EMPTY_BUFFER: Buffer.alloc(0),

  sampleBytes(encoding) {
    if (encoding === 2) return 2;
    if (encoding === 4) return 4;
    return 0;
  },
};

/** Pure-JVM PCM audio stream format descriptor shared across AutoMix DSP engines. */
class AutoMixPcmFormat {
  constructor(opts) {
    opts = opts || {};
    this.sampleRate = opts.sampleRate !== undefined ? opts.sampleRate : 0;
    this.channelCount = opts.channelCount !== undefined ? opts.channelCount : 0;
    this.encoding = opts.encoding !== undefined ? opts.encoding : 0;
  }

  get sampleBytes() {
    return AutoMixPcmEncoding.sampleBytes(this.encoding);
  }

  get bytesPerFrame() {
    const sampleBytes = this.sampleBytes;
    return sampleBytes > 0 && this.channelCount > 0 ? this.channelCount * sampleBytes : 0;
  }

  copy(overrides) {
    return new AutoMixPcmFormat(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.sampleRate === other.sampleRate &&
      this.channelCount === other.channelCount &&
      this.encoding === other.encoding
    );
  }
}

module.exports = {
  AutoMixPcmEncoding,
  AutoMixPcmFormat,
};