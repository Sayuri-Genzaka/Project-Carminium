// Ported from AM-plus-plus automix (AGPL-3.0): render/PureDataRenderer.kt

const {
  Lane,
  LaneProgram,
  DualLaneMixPoint,
  RenderProgram,
} = require('./renderer');
const { LaneExpander, AutomationPoint } = require('../scheduler/laneExpander');

/**
 * Pure-data renderer: resolves the selected style's instructions for both
 * lanes and emits transition-relative parameter automation, including the
 * dual-lane mix envelope.
 *
 * Simplifications (see README):
 *  - song-local automation times are mapped to transition seconds by normalized
 *    region progress, not by the native downbeat time map;
 *  - default outgoing gain is 1.0 and default incoming gain is 0.0 when a style has
 *    no explicit out_gain ramp.
 */
class PureDataRenderer {
  render(request) {
    const duration = sanitizeTransitionSeconds(request);
    const outgoingBpm = sanitizeBpm(request.outgoingBpm);
    const incomingBpm = sanitizeBpm(request.incomingBpm);
    const outgoingDynamic = sanitizeDynamicBeatLength(
      request.outgoingDynamicBeatLengthSec,
      outgoingBpm
    );
    const incomingDynamic = sanitizeDynamicBeatLength(
      request.incomingDynamicBeatLengthSec,
      incomingBpm
    );
    const outgoingClock = new LaneClock({
      songStartSec: request.outgoingRegion.startSec,
      songEndSec: request.outgoingRegion.endSec,
      transitionSeconds: duration,
    });
    const incomingClock = new LaneClock({
      songStartSec: request.incomingRegion.startSec,
      songEndSec: request.incomingRegion.endSec,
      transitionSeconds: duration,
    });

    const outgoingRamps = LaneExpander.resolveRamps(
      request.style,
      true,
      request.outgoingRegion.startSec,
      request.outgoingRegion.endSec,
      outgoingBpm,
      outgoingDynamic
    );
    const incomingRamps = LaneExpander.resolveRamps(
      request.style,
      false,
      request.incomingRegion.startSec,
      request.incomingRegion.endSec,
      incomingBpm,
      incomingDynamic
    );

    const outgoingTracks = LaneExpander
      .tracks(outgoingRamps, request.samplePeriodSeconds)
      .map(function (track) {
        return shiftTrack(track, outgoingClock);
      });
    const incomingTracks = LaneExpander
      .tracks(incomingRamps, request.samplePeriodSeconds)
      .map(function (track) {
        return shiftTrack(track, incomingClock);
      });

    const outgoing = new LaneProgram({ lane: Lane.OUTGOING, tracks: outgoingTracks });
    const incoming = new LaneProgram({ lane: Lane.INCOMING, tracks: incomingTracks });
    const mix = dualLaneMix(outgoing, incoming, duration, request.samplePeriodSeconds);
    return new RenderProgram({
      styleId: request.style.id,
      durationSeconds: duration,
      outgoing: outgoing,
      incoming: incoming,
      dualLaneMix: mix,
    });
  }
}

function dualLaneMix(outgoing, incoming, durationSeconds, periodSeconds) {
  const outgoingGain = outgoing.gainTrack();
  const incomingGain = incoming.gainTrack();
  const step =
    Number.isFinite(periodSeconds) && periodSeconds > 0.0
      ? periodSeconds
      : LaneExpander.DEFAULT_SAMPLE_PERIOD_SECONDS;
  const result = [];
  let time = 0.0;
  while (time < durationSeconds - 1e-12) {
    result.push(
      new DualLaneMixPoint({
        timeSec: time,
        outgoingGain: outgoingGain != null ? outgoingGain.valueAt(time) : 1.0,
        incomingGain: incomingGain != null ? incomingGain.valueAt(time) : 0.0,
      })
    );
    time += step;
  }
  result.push(
    new DualLaneMixPoint({
      timeSec: durationSeconds,
      outgoingGain: outgoingGain != null ? outgoingGain.valueAt(durationSeconds) : 1.0,
      incomingGain: incomingGain != null ? incomingGain.valueAt(durationSeconds) : 0.0,
    })
  );
  return result;
}

function shiftTrack(track, clock) {
  return track.copy({
    points: track.points
      .map(function (point) {
        return new AutomationPoint({
          timeSec: clock.toTransitionSeconds(point.timeSec),
          value: point.value,
        });
      })
      .sort(function (a, b) {
        return a.timeSec - b.timeSec;
      }),
  });
}

function sanitizeTransitionSeconds(request) {
  if (Number.isFinite(request.transitionSeconds) && request.transitionSeconds > 0.0) {
    return request.transitionSeconds;
  }
  const outgoingLength = request.outgoingRegion.durationSeconds;
  const incomingLength = request.incomingRegion.durationSeconds;
  return Math.max(0.0, Math.max(outgoingLength, incomingLength));
}

function sanitizeBpm(rawBpm) {
  return Number.isFinite(rawBpm) && rawBpm > 20.0 && rawBpm < 300.0 ? rawBpm : 120.0;
}

function sanitizeDynamicBeatLength(raw, bpm) {
  return Number.isFinite(raw) && raw > 0.05 ? raw : 60.0 / bpm;
}

/**
 * Maps song-local seconds to the shared transition clock by normalized region
 * progress. A separate outgoing/incoming clock is used per lane, so regions of
 * different length both span the transition duration.
 */
class LaneClock {
  constructor(opts) {
    opts = opts || {};
    this.songStartSec = opts.songStartSec !== undefined ? opts.songStartSec : 0.0;
    this.songEndSec = opts.songEndSec !== undefined ? opts.songEndSec : 0.0;
    this.transitionSeconds =
      opts.transitionSeconds !== undefined ? opts.transitionSeconds : 0.0;
  }

  toTransitionSeconds(songSec) {
    const span = this.songEndSec - this.songStartSec;
    if (span > 0.0 && Number.isFinite(this.transitionSeconds)) {
      return ((songSec - this.songStartSec) / span) * this.transitionSeconds;
    } else {
      return songSec - this.songStartSec;
    }
  }

  toSongSeconds(transitionSec) {
    const span = this.songEndSec - this.songStartSec;
    if (
      span > 0.0 &&
      Number.isFinite(this.transitionSeconds) &&
      this.transitionSeconds !== 0.0
    ) {
      return this.songStartSec + (transitionSec / this.transitionSeconds) * span;
    } else {
      return this.songStartSec + transitionSec;
    }
  }

  copy(overrides) {
    return new LaneClock(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.songStartSec === other.songStartSec &&
      this.songEndSec === other.songEndSec &&
      this.transitionSeconds === other.transitionSeconds
    );
  }
}

module.exports = {
  PureDataRenderer,
  LaneClock,
};
