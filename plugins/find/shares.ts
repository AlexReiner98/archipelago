/**
 * The Map tile's numbers (tile.ts): how many items of each type the index
 * holds, the biggest first, and each one's share. Pure: the types and a
 * count per query in, the rows out.
 */

/** A type as `find.index` gives it: its name and its base's (a base's is its own). */
export interface TypeName {
  name: string;
  base: string;
}

export interface TypeCount {
  type: string;
  count: number;
}

/**
 * Each type's own count. `type:<base>` also finds the base's flavours
 * (query.ts), so a base's own is its count less its flavours'. `countOf`
 * answers `type:<name>`.
 */
export function ownCounts(types: readonly TypeName[], countOf: (type: string) => number): TypeCount[] {
  const flavours = types.filter((t) => t.name !== t.base);
  const own = new Map<string, number>();
  for (const f of flavours) own.set(f.name, Math.max(0, countOf(f.name)));
  return types.map((t) => {
    if (t.name !== t.base) return { type: t.name, count: own.get(t.name)! };
    const under = flavours.filter((f) => f.base === t.name).reduce((s, f) => s + own.get(f.name)!, 0);
    return { type: t.name, count: Math.max(0, countOf(t.name) - under) };
  });
}

export interface Share extends TypeCount {
  /** Of the total, 0 to 1. */
  share: number;
}

export interface Shares {
  total: number;
  /** The biggest types first (ties by name), at most `shown`. */
  rows: Share[];
  /** The types past `shown`, together. */
  rest: { types: number; count: number };
}

/** The types with items, the biggest first, each its share of the total. */
export function shares(counts: readonly TypeCount[], shown: number): Shares {
  const some = counts.filter((c) => c.count > 0).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const total = some.reduce((s, c) => s + c.count, 0);
  const n = Math.max(0, Math.floor(shown));
  const rows = some.slice(0, n).map((c) => ({ ...c, share: total ? c.count / total : 0 }));
  const past = some.slice(n);
  return { total, rows, rest: { types: past.length, count: past.reduce((s, c) => s + c.count, 0) } };
}
