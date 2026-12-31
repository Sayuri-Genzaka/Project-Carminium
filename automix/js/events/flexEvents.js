// Ported from AM-plus-plus automix (AGPL-3.0): events/FlexEvents.kt

const { Downbeat } = require('../model/models');
const {
  firstPhraseBar,
  snapSectionsToPhraseGrid,
} = require('../model/flexSectionSnapping');

/**
 * Target TahoeFlexEvent view of a TransitionInfo.
 */

class FlexEvent {
  constructor(opts) {
    opts = opts || {};
    this.time = opts.time !== undefined ? opts.time : 0.0;
    this.scale = opts.scale !== undefined ? opts.scale : 0;
    this.eventOrdinal = opts.eventOrdinal !== undefined ? opts.eventOrdinal : 0;
    this.nonShortOrdinal = opts.nonShortOrdinal !== undefined ? opts.nonShortOrdinal : 0;
  }

  copy(overrides) {
    return new FlexEvent(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.time === other.time &&
      this.scale === other.scale &&
      this.eventOrdinal === other.eventOrdinal &&
      this.nonShortOrdinal === other.nonShortOrdinal
    );
  }
}

/**
 * One non-short downbeat. `sectionBoundary` is the target phrase-grid snapped flag when the
 * sequence came from real flex markers; `FlexEvent.scale` still holds the raw marker scale.
 */
class FlexDownbeat {
  constructor(opts) {
    opts = opts || {};
    this.eventOrdinal = opts.eventOrdinal !== undefined ? opts.eventOrdinal : 0;
    this.nonShortOrdinal =
      opts.nonShortOrdinal !== undefined ? opts.nonShortOrdinal : 0;
    this.time = opts.time !== undefined ? opts.time : 0.0;
    this.barIndex = opts.barIndex !== undefined ? opts.barIndex : 0;
    this.sectionBoundary =
      opts.sectionBoundary !== undefined ? opts.sectionBoundary : false;
  }

  copy(overrides) {
    return new FlexDownbeat(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.eventOrdinal === other.eventOrdinal &&
      this.nonShortOrdinal === other.nonShortOrdinal &&
      this.time === other.time &&
      this.barIndex === other.barIndex &&
      this.sectionBoundary === other.sectionBoundary
    );
  }
}

class FlexBeatPoint {
  constructor(opts) {
    opts = opts || {};
    this.ordinal = opts.ordinal !== undefined ? opts.ordinal : 0;
    this.seconds = opts.seconds !== undefined ? opts.seconds : 0.0;
  }

  copy(overrides) {
    return new FlexBeatPoint(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.ordinal === other.ordinal &&
      this.seconds === other.seconds
    );
  }
}

class FlexStableRange {
  constructor(opts) {
    opts = opts || {};
    this.firstEventOrdinal =
      opts.firstEventOrdinal !== undefined ? opts.firstEventOrdinal : 0;
    this.firstNonShortOrdinal =
      opts.firstNonShortOrdinal !== undefined ? opts.firstNonShortOrdinal : 0;
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.lastNonShortOrdinal =
      opts.lastNonShortOrdinal !== undefined ? opts.lastNonShortOrdinal : 0;
  }

  copy(overrides) {
    return new FlexStableRange(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.firstEventOrdinal === other.firstEventOrdinal &&
      this.firstNonShortOrdinal === other.firstNonShortOrdinal &&
      this.start === other.start &&
      this.lastNonShortOrdinal === other.lastNonShortOrdinal
    );
  }
}

class FlexTempoSegment {
  constructor(opts) {
    opts = opts || {};
    this.firstBeat = opts.firstBeat !== undefined ? opts.firstBeat : 0;
    this.endBeatExclusive =
      opts.endBeatExclusive !== undefined ? opts.endBeatExclusive : 0;
    this.bpm = opts.bpm !== undefined ? opts.bpm : 0.0;
  }

  copy(overrides) {
    return new FlexTempoSegment(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.firstBeat === other.firstBeat &&
      this.endBeatExclusive === other.endBeatExclusive &&
      this.bpm === other.bpm
    );
  }
}

class FlexSequence {
  constructor(opts) {
    opts = opts || {};
    this.events = opts.events !== undefined ? opts.events : [];
    this.downbeats = opts.downbeats !== undefined ? opts.downbeats : [];
    this.beatPoints = opts.beatPoints !== undefined ? opts.beatPoints : [];
    this.stableRanges = opts.stableRanges !== undefined ? opts.stableRanges : [];
    this.tempoSegments = opts.tempoSegments !== undefined ? opts.tempoSegments : [];
    /** Target firstPhraseDownbeat.barIndex/nonShortOrdinal, or -1 when no phrase anchor exists. */
    this.firstPhraseDownbeatNonShort =
      opts.firstPhraseDownbeatNonShort !== undefined
        ? opts.firstPhraseDownbeatNonShort
        : -1;
    this.firstPhraseEventOrdinal =
      opts.firstPhraseEventOrdinal !== undefined ? opts.firstPhraseEventOrdinal : -1;
  }

  copy(overrides) {
    return new FlexSequence(Object.assign({}, this, overrides || {}));
  }
}

const EPS = 1e-9;

/**
 * Kotlin extension `TransitionInfo.toFlexSequence()`.
 */
function toFlexSequence(info) {
  const events = [];
  const rawDownbeats = [];
  const beatPoints = [];
  let nonShort = -1;
  if (info.flexEvents.length > 0) {
    // Real Apple flexml-analysis videoEvents: map every marker directly, preserving raw
    // scales (scale 0 beat; 1 bar; 2 segment; 3 raw section marker).
    const sorted = info.flexEvents.slice().sort(function (a, b) {
      return a.time - b.time;
    });
    for (let eventOrdinal = 0; eventOrdinal < sorted.length; eventOrdinal++) {
      const marker = sorted[eventOrdinal];
      const scale = Math.max(0, Math.min(3, marker.scale));
      if (scale !== 0) {
        nonShort++;
        events.push(
          new FlexEvent({
            time: marker.time,
            scale: scale,
            eventOrdinal: eventOrdinal,
            nonShortOrdinal: nonShort,
          })
        );
        rawDownbeats.push(
          new FlexDownbeat({
            eventOrdinal: eventOrdinal,
            nonShortOrdinal: nonShort,
            time: marker.time,
            barIndex: nonShort,
            sectionBoundary: scale === 3,
          })
        );
      } else {
        events.push(
          new FlexEvent({
            time: marker.time,
            scale: 0,
            eventOrdinal: eventOrdinal,
            nonShortOrdinal: -1,
          })
        );
      }
      beatPoints.push(new FlexBeatPoint({ ordinal: eventOrdinal, seconds: marker.time }));
    }
  } else {
    // Reconstruction for callers without the flexml payload: merge unique beat/bar times.
    const bars = info.downbeatList.slice().sort(function (a, b) {
      return a.time - b.time;
    });
    const barTimes = new Map();
    for (const bar of bars) {
      const key = Math.trunc(bar.time * 1000000.0);
      if (!barTimes.has(key)) barTimes.set(key, bar);
    }
    const timeSet = new Set();
    for (const bar of bars) timeSet.add(Math.trunc(bar.time * 1000000.0));
    for (const beat of info.beats) {
      const key = Math.trunc(beat.time * 1000000.0);
      if (!barTimes.has(key)) timeSet.add(key);
    }
    const times = Array.from(timeSet).sort(function (a, b) {
      return a - b;
    });
    for (let eventOrdinal = 0; eventOrdinal < times.length; eventOrdinal++) {
      const key = times[eventOrdinal];
      const time = key / 1000000.0;
      const bar = barTimes.has(key) ? barTimes.get(key) : null;
      if (bar != null) {
        nonShort++;
        const scale = bar.sectionBoundary ? 3 : 1;
        events.push(
          new FlexEvent({
            time: time,
            scale: scale,
            eventOrdinal: eventOrdinal,
            nonShortOrdinal: nonShort,
          })
        );
        rawDownbeats.push(
          new FlexDownbeat({
            eventOrdinal: eventOrdinal,
            nonShortOrdinal: nonShort,
            time: time,
            barIndex: nonShort,
            sectionBoundary: bar.sectionBoundary,
          })
        );
      } else {
        events.push(
          new FlexEvent({
            time: time,
            scale: 0,
            eventOrdinal: eventOrdinal,
            nonShortOrdinal: -1,
          })
        );
      }
      beatPoints.push(new FlexBeatPoint({ ordinal: eventOrdinal, seconds: time }));
    }
  }

  // Target TahoeFlexEvent.downbeats(events): with real flex markers the raw scale-3 section
  // candidates are snapped onto the four-bar phrase grid and only the snapped bars carry
  // sectionBoundary. Without real flex markers the bridge/downbeat grid is already the
  // exposed view, so keep it untouched.
  const downbeats =
    info.flexEvents.length > 0 ? snapFlexDownbeats(rawDownbeats) : rawDownbeats;
  // Target firstPhraseDownbeat runs over the snapped section-boundary downbeats.
  const firstPhrase = firstPhraseDownbeat(downbeats);
  const segments = info.tempoSegments.map(function (seg) {
    const firstOrdinal = eventOrdinalAtOrAfter(events, seg.startTime);
    const endOrdinal = eventOrdinalAtOrAfter(events, seg.endTime);
    return new FlexTempoSegment({
      firstBeat: firstOrdinal,
      endBeatExclusive: endOrdinal,
      bpm: seg.bpm,
    });
  });
  const stable = [];
  for (const seg of segments) {
    const first = seg.firstBeat;
    const end = seg.endBeatExclusive;
    if (first < 0 || end <= first || end >= events.length) continue;
    const firstNon = events[first].nonShortOrdinal;
    const endNon = events[end].nonShortOrdinal;
    if (firstNon < 0 || endNon < 0) continue;
    stable.push(
      new FlexStableRange({
        firstEventOrdinal: first,
        firstNonShortOrdinal: firstNon,
        start: events[first].time,
        lastNonShortOrdinal: endNon,
      })
    );
  }
  return new FlexSequence({
    events: events,
    downbeats: downbeats,
    beatPoints: beatPoints,
    stableRanges: stable,
    tempoSegments: segments,
    firstPhraseDownbeatNonShort: firstPhrase != null ? firstPhrase.nonShortOrdinal : -1,
    firstPhraseEventOrdinal: firstPhrase != null ? firstPhrase.eventOrdinal : -1,
  });
}

function eventOrdinalAtOrAfter(events, time) {
  for (let i = 0; i < events.length; i++) {
    if (events[i].time >= time - EPS) return i;
  }
  return events.length;
}

/**
 * Target TahoeFlexEvent.snapSectionsToPhraseGrid over real-flex downbeats. The snapping math is
 * shared with TransitionInfo.downbeatList (model.FlexSectionSnapping).
 */
function snapFlexDownbeats(downbeats) {
  if (downbeats.length === 0) return downbeats;
  const snapped = snapSectionsToPhraseGrid(
    downbeats.map(function (d) {
      return new Downbeat({
        time: d.time,
        barIndex: d.nonShortOrdinal,
        sectionBoundary: d.sectionBoundary,
      });
    })
  );
  return downbeats.map(function (bar, index) {
    return bar.copy({ sectionBoundary: snapped[index].sectionBoundary });
  });
}

/**
 * Target TahoeFlexEvent.firstPhraseDownbeat. For real flex markers callers pass the snapped
 * `FlexSequence.downbeats`; the shared bar helper implements the target scan over
 * `FlexDownbeat.nonShortOrdinal` (which equals `FlexDownbeat.barIndex`).
 */
function firstPhraseDownbeat(downbeats) {
  const bars = downbeats.map(function (d) {
    return new Downbeat({
      time: d.time,
      barIndex: d.nonShortOrdinal,
      sectionBoundary: d.sectionBoundary,
    });
  });
  const first = firstPhraseBar(bars);
  if (first == null) return null;
  const found = downbeats.find(function (d) {
    return d.nonShortOrdinal === first.barIndex;
  });
  return found !== undefined ? found : null;
}

module.exports = {
  FlexEvent,
  FlexDownbeat,
  FlexBeatPoint,
  FlexStableRange,
  FlexTempoSegment,
  FlexSequence,
  toFlexSequence,
  firstPhraseDownbeat,
};