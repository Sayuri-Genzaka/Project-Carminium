// Ported from AM-plus-plus automix (AGPL-3.0): planner/PlannerConfig.kt

/**
 * Planner knobs. Defaults follow automix-impl.md / TahoePlanner27.
 *
 * maximumCandidateBars = 16 is the observed catalog maximum
 * (styles 12 and 17 have duration 16).
 */
class PlannerConfig {
  constructor(opts) {
    opts = opts || {};
    this.maximumCandidateBars =
      opts.maximumCandidateBars !== undefined ? opts.maximumCandidateBars : 16;
    this.minimumOutgoingStart =
      opts.minimumOutgoingStart !== undefined ? opts.minimumOutgoingStart : 0.0;
    this.maximumIncomingEnd =
      opts.maximumIncomingEnd !== undefined ? opts.maximumIncomingEnd : Number.MAX_VALUE;
    this.rateMultipliers =
      opts.rateMultipliers !== undefined ? opts.rateMultipliers : [0.5, 1.0, 2.0];
    this.minimumMatchedBarRatio =
      opts.minimumMatchedBarRatio !== undefined ? opts.minimumMatchedBarRatio : 0.75;
    this.minimumMatchedBars =
      opts.minimumMatchedBars !== undefined ? opts.minimumMatchedBars : 8;
  }

  copy(overrides) {
    return new PlannerConfig(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.maximumCandidateBars === other.maximumCandidateBars &&
      this.minimumOutgoingStart === other.minimumOutgoingStart &&
      this.maximumIncomingEnd === other.maximumIncomingEnd &&
      ((this.rateMultipliers == null && other.rateMultipliers == null) ||
        (this.rateMultipliers != null &&
          other.rateMultipliers != null &&
          this.rateMultipliers.length === other.rateMultipliers.length &&
          this.rateMultipliers.every((v, i) => v === other.rateMultipliers[i]))) &&
      this.minimumMatchedBarRatio === other.minimumMatchedBarRatio &&
      this.minimumMatchedBars === other.minimumMatchedBars
    );
  }
}

/**
 * Song-time validity bounds derived from the planned duration.
 *
 * Exact port of And-Mix TahoeSongTimingBounds.fromPlanningDuration:
 *   preferred = D < 60 ? min(D, 2.0) : max(D - 30.0, 0.0) * 0.5
 *   minimumOutgoingStart = D - preferred
 *   minimumOutgoingEnd   = D - min(D, 60.0)
 *   maximumIncomingEnd   = min(preferred, 60.0)
 */
class SongTimingBounds {
  constructor(opts) {
    opts = opts || {};
    this.minimumOutgoingStart =
      opts.minimumOutgoingStart !== undefined ? opts.minimumOutgoingStart : 0.0;
    this.minimumOutgoingEnd =
      opts.minimumOutgoingEnd !== undefined ? opts.minimumOutgoingEnd : 0.0;
    this.maximumIncomingEnd =
      opts.maximumIncomingEnd !== undefined ? opts.maximumIncomingEnd : 0.0;
  }

  copy(overrides) {
    return new SongTimingBounds(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.minimumOutgoingStart === other.minimumOutgoingStart &&
      this.minimumOutgoingEnd === other.minimumOutgoingEnd &&
      this.maximumIncomingEnd === other.maximumIncomingEnd
    );
  }
}

SongTimingBounds.fromPlanningDuration = function (durationSeconds, incomingCap = 60.0) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0.0) {
    return new SongTimingBounds({
      minimumOutgoingStart: 0.0,
      minimumOutgoingEnd: 0.0,
      maximumIncomingEnd: Number.MAX_VALUE,
    });
  }
  const preferred =
    durationSeconds < 60.0
      ? Math.min(durationSeconds, 2.0)
      : Math.max(durationSeconds - 30.0, 0.0) * 0.5;
  return new SongTimingBounds({
    minimumOutgoingStart: durationSeconds - preferred,
    minimumOutgoingEnd: durationSeconds - Math.min(durationSeconds, 60.0),
    maximumIncomingEnd: Math.min(preferred, incomingCap),
  });
};

module.exports = {
  PlannerConfig,
  SongTimingBounds,
};