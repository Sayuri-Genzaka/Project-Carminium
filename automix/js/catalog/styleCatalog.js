// Ported from AM-plus-plus automix (AGPL-3.0): catalog/StyleCatalog.kt + catalog/Dto.kt

const { Curve } = require('./curve');
const {
  RelativeTime,
  Placement,
  ScalarSpec,
  Automation,
  Instruction,
  StyleDef,
} = require('./styleModel');

// ---------------------------------------------------------------------------
// Wire DTOs for the shipped TransitionStyles.json / transition_styles_27.json
// (audited shape documented in Dto.kt). kotlinx.serialization ignores unknown
// keys, so fromJson() only picks the known fields.
// ---------------------------------------------------------------------------

function isPresent(v) {
  return v !== undefined && v !== null;
}

class RelativeTimeDto {
  constructor(opts) {
    opts = opts || {};
    this.relative = opts.relative !== undefined ? opts.relative : 0.0;
    this.offsetInSeconds =
      opts.offsetInSeconds !== undefined ? opts.offsetInSeconds : 0.0;
  }

  toDomain() {
    return new RelativeTime({
      relative: this.relative,
      offsetSeconds: this.offsetInSeconds,
    });
  }

  static fromJson(raw) {
    raw = raw || {};
    return new RelativeTimeDto({
      relative: isPresent(raw.relative) ? raw.relative : 0.0,
      offsetInSeconds: isPresent(raw.offsetInSeconds) ? raw.offsetInSeconds : 0.0,
    });
  }
}

class TimeBoxDto {
  constructor(opts) {
    opts = opts || {};
    this.default = opts.default !== undefined ? opts.default : null;
  }

  toDomain(fallbackRelative) {
    const dto =
      this.default != null
        ? this.default
        : new RelativeTimeDto({ relative: fallbackRelative, offsetInSeconds: 0.0 });
    return dto.toDomain();
  }

  static fromJson(raw) {
    raw = raw || {};
    return new TimeBoxDto({
      default: isPresent(raw.default) ? RelativeTimeDto.fromJson(raw.default) : null,
    });
  }
}

class ScalarBoxDto {
  constructor(opts) {
    opts = opts || {};
    this.default = opts.default !== undefined ? opts.default : null;
    this.parameterName = opts.parameterName !== undefined ? opts.parameterName : null;
  }

  toDomain() {
    if (this.parameterName != null && this.parameterName !== '') {
      return new ScalarSpec({ defaultValue: 0.0, parameterName: this.parameterName });
    } else {
      return new ScalarSpec({
        defaultValue: this.default != null ? this.default : 0.0,
        parameterName: null,
      });
    }
  }

  static fromJson(raw) {
    raw = raw || {};
    return new ScalarBoxDto({
      default: isPresent(raw.default) ? raw.default : null,
      parameterName: isPresent(raw.parameterName) ? raw.parameterName : null,
    });
  }
}

class PlacementDto {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : null;
    this.end = opts.end !== undefined ? opts.end : null;
  }

  static fromJson(raw) {
    raw = raw || {};
    return new PlacementDto({
      start: isPresent(raw.start) ? RelativeTimeDto.fromJson(raw.start) : null,
      end: isPresent(raw.end) ? RelativeTimeDto.fromJson(raw.end) : null,
    });
  }
}

class AutomationDto {
  constructor(opts) {
    opts = opts || {};
    this.parameterId = opts.parameterId !== undefined ? opts.parameterId : '';
    this.startTime = opts.startTime !== undefined ? opts.startTime : new TimeBoxDto();
    this.endTime = opts.endTime !== undefined ? opts.endTime : new TimeBoxDto();
    this.startValue = opts.startValue !== undefined ? opts.startValue : new ScalarBoxDto();
    this.endValue = opts.endValue !== undefined ? opts.endValue : new ScalarBoxDto();
    this.interpolation = opts.interpolation !== undefined ? opts.interpolation : null;
  }

  toDomain() {
    return new Automation({
      parameterId: this.parameterId,
      startTime: this.startTime.toDomain(0.0),
      endTime: this.endTime.toDomain(1.0),
      startValue: this.startValue.toDomain(),
      endValue: this.endValue.toDomain(),
      curve: Curve.parse(this.interpolation),
    });
  }

  static fromJson(raw) {
    raw = raw || {};
    return new AutomationDto({
      parameterId: isPresent(raw.parameterId) ? raw.parameterId : '',
      startTime: isPresent(raw.startTime) ? TimeBoxDto.fromJson(raw.startTime) : new TimeBoxDto(),
      endTime: isPresent(raw.endTime) ? TimeBoxDto.fromJson(raw.endTime) : new TimeBoxDto(),
      startValue: isPresent(raw.startValue)
        ? ScalarBoxDto.fromJson(raw.startValue)
        : new ScalarBoxDto(),
      endValue: isPresent(raw.endValue)
        ? ScalarBoxDto.fromJson(raw.endValue)
        : new ScalarBoxDto(),
      interpolation: isPresent(raw.interpolation) ? raw.interpolation : null,
    });
  }
}

class InstructionDto {
  constructor(opts) {
    opts = opts || {};
    this.name = opts.name !== undefined ? opts.name : '';
    this.placement = opts.placement !== undefined ? opts.placement : new PlacementDto();
    this.automations = opts.automations !== undefined ? opts.automations : [];
  }

  toDomain() {
    const start = (this.placement.start != null ? this.placement.start : new RelativeTimeDto()).toDomain();
    const end = (
      this.placement.end != null
        ? this.placement.end
        : new RelativeTimeDto({ relative: 1.0 })
    ).toDomain();
    return new Instruction({
      name: this.name,
      placement: new Placement({ start: start, end: end }),
      automations: this.automations.map(function (a) {
        return a.toDomain();
      }),
    });
  }

  static fromJson(raw) {
    raw = raw || {};
    return new InstructionDto({
      name: isPresent(raw.name) ? raw.name : '',
      placement: isPresent(raw.placement) ? PlacementDto.fromJson(raw.placement) : new PlacementDto(),
      automations: isPresent(raw.automations) && Array.isArray(raw.automations)
        ? raw.automations.map(function (a) {
            return AutomationDto.fromJson(a);
          })
        : [],
    });
  }
}

class InstructionsDto {
  constructor(opts) {
    opts = opts || {};
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : [];
    this.incoming = opts.incoming !== undefined ? opts.incoming : [];
  }

  static fromJson(raw) {
    raw = raw || {};
    return new InstructionsDto({
      outgoing: isPresent(raw.outgoing) && Array.isArray(raw.outgoing)
        ? raw.outgoing.map(function (i) {
            return InstructionDto.fromJson(i);
          })
        : [],
      incoming: isPresent(raw.incoming) && Array.isArray(raw.incoming)
        ? raw.incoming.map(function (i) {
            return InstructionDto.fromJson(i);
          })
        : [],
    });
  }
}

class StyleDto {
  constructor(opts) {
    opts = opts || {};
    this.id = opts.id !== undefined ? opts.id : 0;
    this.name = opts.name !== undefined ? opts.name : '';
    this.offset = opts.offset !== undefined ? opts.offset : null;
    this.duration = opts.duration !== undefined ? opts.duration : null;
    this.instructions = opts.instructions !== undefined ? opts.instructions : new InstructionsDto();
  }

  toDomain() {
    return new StyleDef({
      id: this.id,
      name: this.name,
      durationBars: this.duration,
      offset: this.offset != null ? this.offset.toDomain() : null,
      outgoing: this.instructions.outgoing.map(function (i) {
        return i.toDomain();
      }),
      incoming: this.instructions.incoming.map(function (i) {
        return i.toDomain();
      }),
    });
  }

  static fromJson(raw) {
    raw = raw || {};
    return new StyleDto({
      id: isPresent(raw.id) ? raw.id : 0,
      name: isPresent(raw.name) ? raw.name : '',
      offset: isPresent(raw.offset) ? RelativeTimeDto.fromJson(raw.offset) : null,
      duration: isPresent(raw.duration) ? raw.duration : null,
      instructions: isPresent(raw.instructions)
        ? InstructionsDto.fromJson(raw.instructions)
        : new InstructionsDto(),
    });
  }
}

// ---------------------------------------------------------------------------
// StyleCatalog
// ---------------------------------------------------------------------------

/**
 * In-memory catalog of transition styles, loaded from the unmodified 27.2.1
 * TransitionStyles.json.
 */
class StyleCatalog {
  constructor(opts) {
    opts = opts || {};
    let styles = opts.styles;
    if (styles instanceof Map) {
      this._styles = new Map(styles);
    } else if (styles != null) {
      this._styles = new Map(styles);
    } else {
      this._styles = new Map();
    }
  }

  byId(styleId) {
    const found = this._styles.get(styleId);
    return found !== undefined ? found : null;
  }

  all() {
    return this._styles;
  }

  styleIds() {
    return new Set(this._styles.keys());
  }

  get size() {
    return this._styles.size;
  }
}

StyleCatalog.DEFAULT_RESOURCE_PATH = 'automix/TransitionStyles.json';

/** Parses the top-level JSON array into a catalog. */
StyleCatalog.parse = function (text) {
  const raw = JSON.parse(text);
  const dtos = raw.map(function (r) {
    return StyleDto.fromJson(r);
  });
  return StyleCatalog.fromDtos(dtos);
};

/** Loads the bundled TransitionStyles.json shipped with the repo. */
StyleCatalog.loadDefault = function () {
  const raw = require('../../resources/TransitionStyles.json');
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.default) ? raw.default : [];
  const dtos = list.map(function (r) {
    return StyleDto.fromJson(r);
  });
  return StyleCatalog.fromDtos(dtos);
};

StyleCatalog.fromDtos = function (dtos) {
  const mapped = new Map();
  for (const dto of dtos) {
    const def = dto.toDomain();
    mapped.set(def.id, def);
  }
  return new StyleCatalog({ styles: mapped });
};

/** Builds a catalog from already parsed domain definitions. */
StyleCatalog.of = function (styles) {
  const mapped = new Map();
  for (const style of styles) {
    mapped.set(style.id, style);
  }
  return new StyleCatalog({ styles: mapped });
};

StyleCatalog.EMPTY = StyleCatalog.of([]);

module.exports = {
  StyleCatalog,
  StyleDto,
  InstructionsDto,
  InstructionDto,
  PlacementDto,
  RelativeTimeDto,
  TimeBoxDto,
  ScalarBoxDto,
  AutomationDto,
};