// Ported from AM-plus-plus automix (AGPL-3.0): model/FlexSectionSnapping.kt

const { Downbeat, Section } = require('./models');

/**
 * Target TahoeFlexEvent phrase-grid section snapping over TransitionInfo's flex views.
 *
 * `Downbeat.barIndex` is the target `nonShortOrdinal`: the index among non-short flex events.
 */

/** Target TahoeFlexEvent.SNAP_TIE_EPSILON (26B131 0x2b5f304d0 = -1e-9). */
const SNAP_TIE_EPSILON = 1e-9;

function coerceScale(scale) {
  return Math.max(0, Math.min(3, scale));
}

/**
 * Target TahoeFlexEvent.snapSectionsToPhraseGrid.
 *
 * Returns copies whose `Downbeat.sectionBoundary` is true only on the snapped,
 * strictly increasing phrase-grid bars. With no raw section boundary, no phrase anchor,
 * or an empty phrase grid the input is returned unchanged, exactly like the target.
 */
function snapSectionsToPhraseGrid(downbeats) {
  if (downbeats.length === 0) return downbeats;
  const anchor = firstPhraseBar(downbeats);
  if (anchor == null) return downbeats;
  const anchorBar = anchor.barIndex;
  const phraseGrid = downbeats.filter(function (bar) {
    const offset = bar.barIndex - anchorBar;
    return offset >= 0 && (offset & 3) === 0;
  });
  if (phraseGrid.length === 0) return downbeats;
  const snappedBars = new Set();
  let lastSnappedBar = -2147483648; // Int.MIN_VALUE
  for (const bar of downbeats) {
    if (!bar.sectionBoundary) continue;
    const time = bar.time;
    let previous = null;
    let next = null;
    for (const gridBar of phraseGrid) {
      if (gridBar.time <= time) previous = gridBar;
      if (next == null && gridBar.time >= time) next = gridBar;
    }
    // Target tie rule: the earlier grid bar wins only when it is strictly closer by more
    // than 1e-9 s; an exact or within-epsilon midpoint goes to the later grid bar.
    let chosen;
    if (previous != null && next != null) {
      chosen = time - previous.time < next.time - time - SNAP_TIE_EPSILON ? previous : next;
    } else if (previous != null) {
      chosen = previous;
    } else {
      chosen = next;
    }
    // Strictly increasing dedupe: duplicates and backward snaps are dropped.
    if (chosen != null && chosen.barIndex > lastSnappedBar) {
      lastSnappedBar = chosen.barIndex;
      snappedBars.add(lastSnappedBar);
    }
  }
  return downbeats.map(function (bar) {
    return bar.copy({ sectionBoundary: snappedBars.has(bar.barIndex) });
  });
}

/**
 * Target TahoeFlexEvent.firstPhraseDownbeat over bar markers.
 *
 * Scans section-boundary bars in order. The first boundary is the initial candidate; when two
 * consecutive boundaries differ by a multiple of four bars the earlier one wins and the scan
 * stops. The result is the first downbeat whose `Downbeat.barIndex` has the same remainder
 * modulo four as that boundary's (or null when there is no section boundary).
 */
function firstPhraseBar(downbeats) {
  let firstBoundary = null;
  let previousBoundary = null;
  for (const bar of downbeats) {
    if (!bar.sectionBoundary) continue;
    if (firstBoundary == null) firstBoundary = bar;
    if (previousBoundary != null && (bar.barIndex - previousBoundary.barIndex) % 4 === 0) {
      firstBoundary = previousBoundary;
      break;
    }
    previousBoundary = bar;
  }
  const first = firstBoundary;
  if (first == null) return null;
  const target = first.barIndex % 4;
  return downbeats.find(function (it) {
    return it.barIndex === target;
  }) || null;
}

/**
 * Target TahoeFlexEvent.downbeats over raw flexml markers: every non-short marker in time order
 * (scale 1 bar, scale 2 segment, scale 3 section), with raw scale-3 section flags, snapped to the
 * phrase grid by [snapSectionsToPhraseGrid]. `Downbeat.barIndex` is the nonShortOrdinal.
 */
function snappedFlexDownbeats(flexEvents) {
  const raw = flexEvents
    .filter(function (m) {
      return coerceScale(m.scale) >= 1;
    })
    .slice()
    .sort(function (a, b) {
      return a.time - b.time;
    })
    .map(function (marker, index) {
      return new Downbeat({
        time: marker.time,
        barIndex: index,
        sectionBoundary: coerceScale(marker.scale) === 3,
      });
    });
  return snapSectionsToPhraseGrid(raw);
}

/**
 * Target TahoeFlexEvent.songStructure sections: intervals between consecutive raw scale-3
 * markers in stream order. The final section has no tail (it ends at the final marker), and
 * scale 0/1/2 events are skipped. Fewer than two raw section markers yield an empty list.
 */
function flexSectionIntervals(flexEvents) {
  const sections = [];
  let previous = null;
  for (const marker of flexEvents) {
    if (coerceScale(marker.scale) < 3) continue;
    if (previous != null) {
      sections.push(new Section({ startTime: previous.time, endTime: marker.time, index: sections.length }));
    }
    previous = marker;
  }
  return sections;
}

module.exports = {
  snapSectionsToPhraseGrid,
  firstPhraseBar,
  snappedFlexDownbeats,
  flexSectionIntervals,
};