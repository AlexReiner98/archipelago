/**
 * The find plugin's tile on the grid (plugins/grid): what is being worked
 * on now, `status:doing` in the page's index. How many, then the first of
 * them by title, more as the tile is taller. A click on one jumps to it.
 * Reads only the index the page already holds, again whenever it changes.
 *
 * A second tile, The map: how many items of each type the index holds,
 * the biggest first, each a thin bar of its share, and the total
 * (shares.ts). A click on a type sets the query to `type:<it>` and opens
 * the Map view, or Landscape when Map is not loaded.
 *
 * Its own entry, `find-tile`. Injects find.index, find.line, here.set,
 * slot.fill and slot.read.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import { fillKey, type SlotFill, type SlotRead } from "../../spec/slot.ts";
import { HUES, sheet, v } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { DRAWS, QUERY as FIND_QUERY, type FindIndex, type FindLine } from "./index.ts";
import { ownCounts, shares } from "./shares.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const QUERY = "status:doing";
/** How many it lists, by the tile's height. */
const SHOWN = (rows: number) => 3 + 5 * (rows - 1);
/** How many types The map lists, by the tile's height. */
const TYPES = (rows: number) => 4 + 5 * (rows - 1);
/** The Map view, as `here.view` names it. */
const MAP = "map/map";

const STYLE = sheet(`
.ft-n { font-size:var(--text-l); font-weight:var(--bold); font-variant-numeric:tabular-nums; line-height:1; }
.ft-l { color:var(--dim); font-size:var(--text-s); margin-bottom:var(--space-3); }
.ft-row { font-size:var(--text-s); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; }
.ft-row:hover { color:var(--pick); }
.ft-dim { color:var(--dim); font-size:var(--text-s); }
.ft-type { font-size:var(--text-s); cursor:pointer; margin-bottom:var(--space-2); }
.ft-type:hover { color:var(--pick); }
.ft-type-head { display:flex; gap:var(--space-2); white-space:nowrap; min-width:0; }
.ft-type-name { overflow:hidden; text-overflow:ellipsis; min-width:0; flex:1; }
.ft-type-n { color:var(--dim); font-variant-numeric:tabular-nums; flex:none; }
.ft-bar { position:relative; height:3px; margin-top:var(--space-1); }
.ft-bar::before { content:""; position:absolute; inset:0; border-radius:var(--radius); background:var(--line); opacity:0.35; }
.ft-fill { position:absolute; left:0; top:0; bottom:0; border-radius:var(--radius); }
`);

const tile: Plugin = {
  id: "find-tile",
  about: "What is being worked on now, as a tile on the grid.",
  inject: ["find.index", "find.line", "here.set", "slot.fill", "slot.read"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const line = ctx.get<FindLine>("find.line");
    const set = ctx.get<HereSet>("here.set");
    const views = ctx.get<SlotRead>("slot.read");

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });

    const Tile = ({ size }: { size?: { w: number; h: number } }) => {
      const [, tick] = useState(0);
      useEffect(() => index.watch(() => tick((x) => x + 1)) as () => void, []);
      if (!index.ready()) return html`<div class="ft-dim">…</div>`;
      const found = index.run(QUERY, SHOWN(size?.h ?? 1));
      const count = found.items.length + found.more;
      return html`<div>
        <div class="ft-n">${count}</div>
        <div class="ft-l">${count === 1 ? "item" : "items"} in progress</div>
        ${found.items.map((r) => html`<div class="ft-row" key=${r.id} title=${r.id} onClick=${() => line.jump(r.id)}>${String(r.fields.title ?? r.id)}</div>`)}
        ${found.more > 0 && html`<div class="ft-dim">and ${found.more} more</div>`}
      </div>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "grid.tile", name: "doing", title: "In progress", view: Tile as any });

    /** Sets the query to one type and shows it: in Map when it is loaded, else in Landscape. */
    const show = (type: string) => {
      set.set(FIND_QUERY, `type:${type}`);
      set.set(KEYS.view, views.fills("center").some((f) => fillKey(f) === MAP) ? MAP : DRAWS[0]!);
    };

    const MapTile = ({ size }: { size?: { w: number; h: number } }) => {
      const [, tick] = useState(0);
      useEffect(() => index.watch(() => tick((x) => x + 1)) as () => void, []);
      if (!index.ready()) return html`<div class="ft-dim">…</div>`;
      // One item back per type: the count is what came back and how many more matched.
      const counts = ownCounts(index.types(), (t) => {
        const r = index.run(`type:${t}`, 1);
        return r.items.length + r.more;
      });
      const s = shares(counts, TYPES(size?.h ?? 1));
      return html`<div>
        <div class="ft-n">${s.total}</div>
        <div class="ft-l">${s.total === 1 ? "item" : "items"} on the map</div>
        ${s.total === 0 && html`<div class="ft-dim">Nothing on the map yet.</div>`}
        ${s.rows.map((r, i) => html`<div class="ft-type" key=${r.type} title=${`Show type:${r.type}`} onClick=${() => show(r.type)}>
          <div class="ft-type-head"><span class="ft-type-name">${r.type}</span><span class="ft-type-n">${r.count}</span></div>
          <div class="ft-bar"><div class="ft-fill" style=${{ width: `${Math.max(1, r.share * 100)}%`, background: v(HUES[i % HUES.length]!) }}></div></div>
        </div>`)}
        ${s.rest.types > 0 && html`<div class="ft-dim">and ${s.rest.types} more ${s.rest.types === 1 ? "type" : "types"}, ${s.rest.count} ${s.rest.count === 1 ? "item" : "items"}</div>`}
      </div>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "grid.tile", name: "map", title: "The map", view: MapTile as any });
  },
};

export default tile;
