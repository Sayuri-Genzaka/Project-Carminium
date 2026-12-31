// Ported from AM-plus-plus automix (AGPL-3.0): planner/GenreTree.kt

const { StrategyFamily } = require('./strategyFamily');

/** Catalog ordering selects the first non-root genre as the main genre. */
class GenreTree {
  constructor(opts) {
    opts = opts || {};
    this.rootId = opts.rootId !== undefined ? opts.rootId : null;
    this.mainId = opts.mainId !== undefined ? opts.mainId : null;
    this.ancestorIds = opts.ancestorIds !== undefined ? opts.ancestorIds : new Set();
    this.descendantIds = opts.descendantIds !== undefined ? opts.descendantIds : new Set();
    this.significantIds = opts.significantIds !== undefined ? opts.significantIds : new Set();
  }

  get allowed() {
    let denied = false;
    for (const id of this.significantIds) {
      if (StrategyFamily.FILTERED_DENIED.has(id)) {
        denied = true;
        break;
      }
    }
    if (!denied) return true;
    const allowed = StrategyFamily.FILTERED_ALLOWED;
    if (this.mainId != null && allowed.has(this.mainId)) return true;
    for (const id of this.descendantIds) {
      if (allowed.has(id)) return true;
    }
    return false;
  }
}

/**
 * [orderedIds] is a List<Int>; [parentById] is a Map<Int, Int> (a plain object with numeric
 * keys is also accepted and converted to a Map).
 */
GenreTree.build = function (orderedIds, parentById) {
  const ids = new Set(orderedIds);
  const parents =
    parentById instanceof Map
      ? parentById
      : new Map(Object.keys(parentById || {}).map((k) => [Number(k), parentById[k]]));
  for (const id of ids) {
    if (id <= 0) return null;
  }
  for (const [id, p] of parents) {
    if (!ids.has(id) || !ids.has(p)) return null;
  }
  const roots = [];
  for (const id of ids) {
    if (!parents.has(id)) roots.push(id);
  }
  if (roots.length !== 1) return null;
  const root = roots[0];
  let main = null;
  for (const id of ids) {
    if (id !== root) {
      main = id;
      break;
    }
  }
  if (main == null) main = root;
  const descendants = new Set();
  const ancestors = new Set();
  for (const id of ids) {
    let node = id;
    const visited = new Set();
    while (node !== root) {
      if (visited.has(node)) return null;
      visited.add(node);
      if (!parents.has(node)) {
        throw new Error('GenreTree.build: missing parent for genre ' + node);
      }
      node = parents.get(node);
      if (node === main) descendants.add(id);
      if (id === main) ancestors.add(node);
    }
  }
  let significant;
  if (ids.size === 1) {
    significant = ids;
  } else {
    significant = new Set();
    for (const id of ids) {
      if (id !== root) significant.add(id);
    }
  }
  return new GenreTree({
    rootId: root,
    mainId: main,
    ancestorIds: ancestors,
    descendantIds: descendants,
    significantIds: significant,
  });
};

// Flat IDs are only for direct planner calls. Catalog BeatMatched requires a built tree.
GenreTree.flat = function (ids) {
  if (ids == null || ids.size === 0) return null;
  return new GenreTree({
    rootId: null,
    mainId: null,
    ancestorIds: new Set(),
    descendantIds: new Set(),
    significantIds: ids instanceof Set ? ids : new Set(ids),
  });
};

module.exports = { GenreTree };