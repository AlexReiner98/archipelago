/**
 * Where the grid's tiles go: their order and their sizes, from the grid's
 * config and the room there is. No DOM here, so it is tested on its own.
 */

/** A tile's size in cells. */
export interface Size {
  w: number;
  h: number;
}

/** The grid's config (`page.set { plugin: "grid", config }`). */
export interface GridConfig {
  /** The most columns the grid makes, however wide it is (default 4). */
  columns?: number;
  /** The narrowest a column gets, in px (default 260). */
  min?: number;
  /** A tile's size, keyed by `plugin/name`; a tile not named is 1 by 1. */
  sizes?: Record<string, Partial<Size>>;
  /** Tiles to put first, by `plugin/name`, in this order; the rest follow in the config tree's. */
  order?: string[];
}

export interface Tile extends Size {
  key: string;
}

export const COLUMNS = 4;
export const MIN = 260;
/** The tallest a tile is, in rows. */
export const ROWS_MAX = 4;

/** A whole number from 1 to `max`; anything else is 1. */
const cells = (v: unknown, max: number): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : 1;
  return Math.max(1, Math.min(max, n));
};

/** How many columns fit in `width` px, from 1 to the config's most. */
export function columnsFor(width: number, cfg: GridConfig = {}): number {
  const most = cells(cfg.columns ?? COLUMNS, 12);
  const min = typeof cfg.min === "number" && cfg.min > 0 ? cfg.min : MIN;
  return Math.max(1, Math.min(most, Math.floor(width / min)));
}

/**
 * The tiles in order, each sized and fitted to `cols`: those `order` names
 * first, in its order, then the rest as `keys` has them. A key `order`
 * names that isn't among `keys` is passed over.
 */
export function layout(keys: readonly string[], cfg: GridConfig, cols: number): Tile[] {
  const have = new Set(keys);
  const first = [...new Set((cfg.order ?? []).filter((k) => have.has(k)))];
  const rest = keys.filter((k) => !first.includes(k));
  return [...first, ...rest].map((key) => {
    const s = cfg.sizes?.[key] ?? {};
    return { key, w: cells(s.w, Math.max(1, cols)), h: cells(s.h, ROWS_MAX) };
  });
}
