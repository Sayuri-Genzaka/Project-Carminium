// Ported from AM-plus-plus automix (AGPL-3.0): planner/StrategyFamily.kt

/**
 * The four beat-matched strategy families exposed by the macOS 26B131 / iOS
 * 27.2.1 planner (And-Mix TahoePlanner27.StrategyFamily).
 *
 * Genre and style sets are copied verbatim from TahoePlanner27.java.
 */
const StrategyFamily = {
  BEAT_MATCHED_DANCE: Object.freeze({
    key: 'beatMatchedDance',
    styleIds: Object.freeze([17, 19]),
    usesLastSection: false,
  }),
  BEAT_MATCHED_FILTERED_CROSSFADE: Object.freeze({
    key: 'beatMatchedFilteredCrossFade',
    styleIds: Object.freeze([8, 9, 12]),
    usesLastSection: false,
  }),
  BEAT_MATCHED_HIPHOP: Object.freeze({
    key: 'beatMatchedHipHop',
    styleIds: Object.freeze([15, 18]),
    usesLastSection: true,
  }),
  BEAT_MATCHED_POP: Object.freeze({
    key: 'beatMatchedPop',
    styleIds: Object.freeze([16, 20]),
    usesLastSection: true,
  }),

  values() {
    return [
      StrategyFamily.BEAT_MATCHED_DANCE,
      StrategyFamily.BEAT_MATCHED_FILTERED_CROSSFADE,
      StrategyFamily.BEAT_MATCHED_HIPHOP,
      StrategyFamily.BEAT_MATCHED_POP,
    ];
  },
};

StrategyFamily.DANCE_ALLOWED = new Set([17]);
StrategyFamily.HIPHOP_ALLOWED = new Set([15, 18]);
StrategyFamily.POP_ALLOWED = new Set([14]);

/** 52 genres accepted by BeatMatchedFilteredCrossFade. */
StrategyFamily.FILTERED_ALLOWED = new Set([
  4, 6, 7, 100007, 8, 14, 15, 17, 18, 19, 24, 27, 29, 41, 42, 44, 45, 50, 52, 53,
  1032, 1054, 1096, 1097, 1100, 1116, 1117, 1119, 100000, 1174, 1176, 1177, 1178,
  1185, 1229, 1286, 100018, 100019, 100020, 100033, 100035, 100036, 100039, 100040,
  100041, 100042, 100049, 100050, 100051, 100053, 100054, 100055,
]);

/** 89 genres rejected by BeatMatchedFilteredCrossFade. */
StrategyFamily.FILTERED_DENIED = new Set([
  3, 5, 11, 1160, 1169, 22, 23, 28, 30, 1003, 1005, 1016, 1290, 1067, 1079, 1081,
  1082, 1083, 1084, 1088, 1090, 1092, 1106, 1107, 1108, 1109, 1110, 1112, 1113,
  1114, 1120, 1125, 1126, 1127, 1128, 1129, 1130, 1131, 1140, 1158, 1163, 1165,
  1166, 1168, 1172, 1180, 1181, 1189, 1191, 1192, 1196, 1197, 1198, 1199, 1200,
  1201, 1202, 1203, 1204, 1205, 1206, 1232, 1243, 1257, 1262, 1271, 1275, 1282,
  1283, 1288, 1291, 1293, 1295, 1296, 1297, 1298, 1299, 1300, 100021, 100022,
  100023, 100029, 100032, 100082, 100083, 100084, 100103, 50000061, 50000063,
]);

/**
 * TahoePlanner27.matchesAllowedDenied: neither side may hit a denied genre, the lead needs
 * at least one allowed genre and the follow needs at least one allowed genre.
 */
StrategyFamily.matchesAllowedDenied = function (
  leadGenres,
  followGenres,
  allowed = new Set(),
  denied = new Set()
) {
  if (leadGenres.size === 0 || followGenres.size === 0) return false;
  if (denied.size > 0) {
    for (const genre of leadGenres) {
      if (denied.has(genre)) return false;
    }
    for (const genre of followGenres) {
      if (denied.has(genre)) return false;
    }
  }
  let leadAllowed = false;
  for (const genre of leadGenres) {
    if (allowed.has(genre)) {
      leadAllowed = true;
      break;
    }
  }
  if (!leadAllowed) return false;
  for (const genre of followGenres) {
    if (allowed.has(genre)) return true;
  }
  return false;
};

/**
 * Full family gate. FilteredCrossFade keeps Pop pairs away: both ends
 * being Pop is handled exclusively by BeatMatchedPop.
 *
 * Overloads: (family, leadGenres: Set, followGenres: Set) and
 * (family, lead: GenreTree?, follow: GenreTree?).
 */
StrategyFamily.matches = function (family, leadGenres, followGenres) {
  const lead = leadGenres;
  const follow = followGenres;
  if (lead instanceof Set || follow instanceof Set) {
    const { GenreTree } = require('./genreTree');
    return StrategyFamily.matches(family, GenreTree.flat(lead), GenreTree.flat(follow));
  }
  if (lead == null || follow == null || !lead.allowed || !follow.allowed) return false;
  const both = function (ids) {
    return StrategyFamily.matchesAllowedDenied(lead.significantIds, follow.significantIds, ids);
  };
  switch (family) {
    case StrategyFamily.BEAT_MATCHED_DANCE:
      return both(StrategyFamily.DANCE_ALLOWED);
    case StrategyFamily.BEAT_MATCHED_FILTERED_CROSSFADE:
      return both(StrategyFamily.FILTERED_ALLOWED) && !both(StrategyFamily.POP_ALLOWED);
    case StrategyFamily.BEAT_MATCHED_HIPHOP:
      return both(StrategyFamily.HIPHOP_ALLOWED);
    case StrategyFamily.BEAT_MATCHED_POP:
      return both(StrategyFamily.POP_ALLOWED);
    default:
      return false;
  }
};

Object.freeze(StrategyFamily);

module.exports = { StrategyFamily };