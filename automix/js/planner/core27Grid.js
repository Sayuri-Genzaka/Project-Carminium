// Ported from AM-plus-plus automix (AGPL-3.0): planner/Core27Grid.kt

const { FlexMarker } = require('../model/models');

/** Complete the last bar without extrapolating beyond the asset, or promote its existing beat. */
function withImpliedDownbeat(info) {
  const events = info.flexEvents;
  let last = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].scale > 0) {
      last = i;
      break;
    }
  }
  if (last <= 0) return info;
  let previous = -1;
  for (let i = last - 1; i >= 0; i--) {
    if (events[i].scale > 0) {
      previous = i;
      break;
    }
  }
  const count = last - previous;
  const target = last + count;
  if (previous < 0 || count <= 1 || target > events.length) return info;
  const step = (events[last].time - events[previous].time) / count;
  if (!(step > 0)) return info;
  const existing = target >= 0 && target < events.length ? events[target] : null;
  const time = existing != null ? existing.time : events[events.length - 1].time + step;
  if (!(time <= info.planningDurationSeconds)) return info;
  const updated = events.slice();
  if (target === events.length) updated.push(new FlexMarker({ time: time, scale: 1 }));
  else updated[target] = updated[target].copy({ scale: 1 });
  return info.copy({
    flexEvents: updated,
    beatStabilityMap: info.beatStabilityMap.map((it) =>
      it.contains(events[last].time)
        ? it.copy({ endTime: Math.max(it.endTime, time) })
        : it
    ),
  });
}

module.exports = { withImpliedDownbeat };