/**
 * The glass frame's layout, decided without a page: which regions take room,
 * and the grid that places them. Pure, so it is tested on its own
 * (test/glass.test.ts).
 *
 * The left side runs the full height, a tall card; top and bottom run across
 * the center and the right; the right stands beside the center. A region with
 * no fills has no track at all, so no gap is left for it.
 */
import type { Region } from "../../spec/slot.ts";

/** The slot behind the panels, filling the window; merge `one`. */
export const BACKDROP = "glass.backdrop";

/** Glass's own page key for the folds, used only while frame's `frame.folded` isn't declared (frame off). */
export const OWN_FOLDED = "glass.folded";

/** The regions that are panels on the page: everything but `center` and `over`. */
export const PANELS = ["top", "left", "right", "bottom"] as const satisfies readonly Region[];
export type Panel = (typeof PANELS)[number];

/** The panels that take room: each with at least one fill. Center always does; over takes none. */
export function shownPanels(count: (region: Panel) => number): Set<Panel> {
  return new Set(PANELS.filter((r) => count(r) > 0));
}

export interface GlassGrid {
  /** `grid-template-columns`. */
  columns: string;
  /** `grid-template-rows`. */
  rows: string;
  /** `grid-template-areas`: one quoted row each. */
  areas: string;
}

/** The grid for the panels shown: a track only for a region that is there. */
export function glassGrid(shown: ReadonlySet<Panel>): GlassGrid {
  const left = shown.has("left"), right = shown.has("right");
  const rowsOf = [shown.has("top") && "top", "center", shown.has("bottom") && "bottom"].filter((r): r is string => !!r);
  const areas = rowsOf.map((row) => {
    const cells = [...(left ? ["left"] : []), row, ...(right ? [row === "center" ? "right" : row] : [])];
    return `"${cells.join(" ")}"`;
  });
  return {
    columns: [left && "auto", "minmax(0,1fr)", right && "auto"].filter(Boolean).join(" "),
    rows: rowsOf.map((r) => (r === "center" ? "minmax(0,1fr)" : "auto")).join(" "),
    areas: areas.join(" "),
  };
}
