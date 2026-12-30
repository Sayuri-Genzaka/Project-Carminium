// Ported from AM-plus-plus automix (AGPL-3.0): catalog/StyleModel.kt (+ catalog/Dto.kt parsing lives in styleCatalog.js)

const { Curve } = require('./curve');

function sameArray(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x && typeof x.equals === 'function') {
      if (!x.equals(y)) return false;
    } else if (x !== y) {
      return false;
    }
  }
  return true;
}

/**
 * Placement time: either an absolute endpoint (relative == 1) or a fraction of
 * a region, plus a seconds offset.
 *
 * Native formula (And-Mix TahoeStyleCatalog27.RelativeTime):
 *   relative == 1 -> end + offsetSeconds
 *   otherwise     -> start + (end - start) * relative + offsetSeconds
 */
class RelativeTime {
  constructor(opts) {
    opts = opts || {};
    this.relative = opts.relative !== undefined ? opts.relative : 0.0;
    this.offsetSeconds = opts.offsetSeconds !== undefined ? opts.offsetSeconds : 0.0;
  }

  resolve(start, end) {
    if (this.relative === 1.0) {
      return end + this.offsetSeconds;
    } else {
      return start + (end - start) * this.relative + this.offsetSeconds;
    }
  }

  copy(overrides) {
    return new RelativeTime(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.relative === other.relative &&
      this.offsetSeconds === other.offsetSeconds
    );
  }
}

/** Instruction placement, resolved against one lane's candidate region. */
class Placement {
  constructor(opts) {
    opts = opts || {};
    this.start =
      opts.start !== undefined
        ? opts.start
        : new RelativeTime({ relative: 0.0, offsetSeconds: 0.0 });
    this.end =
      opts.end !== undefined
        ? opts.end
        : new RelativeTime({ relative: 1.0, offsetSeconds: 0.0 });
  }

  resolveStart(regionStartSec, regionEndSec) {
    return this.start.resolve(regionStartSec, regionEndSec);
  }

  resolveEnd(regionStartSec, regionEndSec) {
    return this.end.resolve(regionStartSec, regionEndSec);
  }

  copy(overrides) {
    return new Placement(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.start != null &&
      this.end != null &&
      this.start.equals(other.start) &&
      this.end.equals(other.end)
    );
  }
}

/**
 * Scalar automation value. Either a literal default or a tempo-derived
 * parameter (bpm / beat_length / dynamic_beat_length).
 *
 * BPM validity window is 20..300 (exclusive), otherwise 120, matching
 * TahoeStyleCatalog27.ScalarSpec.resolve.
 */
class ScalarSpec {
  constructor(opts) {
    opts = opts || {};
    this.defaultValue = opts.defaultValue !== undefined ? opts.defaultValue : 0.0;
    this.parameterName = opts.parameterName !== undefined ? opts.parameterName : null;
  }

  resolve(bpm, dynamicBeatLengthSec) {
    if (this.parameterName == null || this.parameterName === '') return this.defaultValue;
    const safeBpm = Number.isFinite(bpm) && bpm > 20.0 && bpm < 300.0 ? bpm : 120.0;
    switch (this.parameterName) {
      case 'bpm':
        return safeBpm;
      case 'beat_length':
        return 60.0 / safeBpm;
      case 'dynamic_beat_length':
        if (Number.isFinite(dynamicBeatLengthSec) && dynamicBeatLengthSec > 0.05) {
          return dynamicBeatLengthSec;
        } else {
          return 60.0 / safeBpm;
        }
      default:
        return this.defaultValue;
    }
  }

  copy(overrides) {
    return new ScalarSpec(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.defaultValue === other.defaultValue &&
      this.parameterName === other.parameterName
    );
  }
}

/** One parameter ramp inside an instruction. */
class Automation {
  constructor(opts) {
    opts = opts || {};
    this.parameterId = opts.parameterId !== undefined ? opts.parameterId : '';
    this.startTime =
      opts.startTime !== undefined
        ? opts.startTime
        : new RelativeTime({ relative: 0.0, offsetSeconds: 0.0 });
    this.endTime =
      opts.endTime !== undefined
        ? opts.endTime
        : new RelativeTime({ relative: 1.0, offsetSeconds: 0.0 });
    this.startValue =
      opts.startValue !== undefined
        ? opts.startValue
        : new ScalarSpec({ defaultValue: 0.0, parameterName: null });
    this.endValue =
      opts.endValue !== undefined
        ? opts.endValue
        : new ScalarSpec({ defaultValue: 0.0, parameterName: null });
    this.curve = opts.curve !== undefined ? opts.curve : Curve.LINEAR;
  }

  copy(overrides) {
    return new Automation(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.parameterId === other.parameterId &&
      this.startTime != null &&
      this.startTime.equals(other.startTime) &&
      this.endTime != null &&
      this.endTime.equals(other.endTime) &&
      this.startValue != null &&
      this.startValue.equals(other.startValue) &&
      this.endValue != null &&
      this.endValue.equals(other.endValue) &&
      this.curve === other.curve
    );
  }
}

/** One named DSP instruction (RECEIVE_MIXER, TIME_STRETCHING, AUX_REVERB...). */
class Instruction {
  constructor(opts) {
    opts = opts || {};
    this.name = opts.name !== undefined ? opts.name : '';
    this.placement = opts.placement !== undefined ? opts.placement : new Placement();
    this.automations = opts.automations !== undefined ? opts.automations : [];
  }

  copy(overrides) {
    return new Instruction(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.name === other.name &&
      this.placement != null &&
      this.placement.equals(other.placement) &&
      sameArray(this.automations, other.automations)
    );
  }
}

/**
 * One of the 24 transition styles. [durationBars] is the JSON duration field
 * (null for non beat-matched styles); the planner falls back to RecipeBars when
 * it is missing.
 */
class StyleDef {
  constructor(opts) {
    opts = opts || {};
    this.id = opts.id !== undefined ? opts.id : 0;
    this.name = opts.name !== undefined ? opts.name : '';
    this.durationBars = opts.durationBars !== undefined ? opts.durationBars : null;
    this.offset = opts.offset !== undefined ? opts.offset : null;
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : [];
    this.incoming = opts.incoming !== undefined ? opts.incoming : [];
  }

  lane(outgoingLane) {
    return outgoingLane ? this.outgoing : this.incoming;
  }

  usesInstruction(outgoingLane, instructionName) {
    return this.lane(outgoingLane).some(function (it) {
      return it.name === instructionName;
    });
  }

  usesAnyDspEffect() {
    return (
      this.outgoing.some(function (it) {
        return it.name === 'AUX_DELAY' || it.name === 'REMIX_FX';
      }) ||
      this.incoming.some(function (it) {
        return it.name === 'AUX_DELAY' || it.name === 'REMIX_FX';
      })
    );
  }

  copy(overrides) {
    return new StyleDef(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.id === other.id &&
      this.name === other.name &&
      this.durationBars === other.durationBars &&
      ((this.offset == null && other.offset == null) ||
        (this.offset != null && other.offset != null && this.offset.equals(other.offset))) &&
      sameArray(this.outgoing, other.outgoing) &&
      sameArray(this.incoming, other.incoming)
    );
  }
}

module.exports = {
  RelativeTime,
  Placement,
  ScalarSpec,
  Automation,
  Instruction,
  StyleDef,
};