/**
 * The find plugin's tile on the grid (plugins/grid): what is being worked
 * on now, `status:doing` in the page's index. How many, then the first of
 * them by title, more as the tile is taller. A click on one jumps to it.
 * Reads only the index the page already holds, again whenever it changes.
 *
 * Its own entry, `find-tile`. Injects find.index, find.line and slot.fill.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { FindIndex, FindLine } from "./index.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const QUERY = "status:doing";
/** How many it lists, by the tile's height. */
const SHOWN = (rows: number) => 3 + 5 * (rows - 1);

const STYLE = sheet(`
.ft-n { font-size:var(--text-l); font-weight:var(--bold); font-variant-numeric:tabular-nums; line-height:1; }
.ft-l { color:var(--dim); font-size:var(--text-s); margin-bottom:var(--space-3); }
.ft-row { font-size:var(--text-s); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; }
.ft-row:hover { color:var(--pick); }
.ft-dim { color:var(--dim); font-size:var(--text-s); }
`);

const tile: Plugin = {
  id: "find-tile",
  about: "What is being worked on now, as a tile on the grid.",
  inject: ["find.index", "find.line", "slot.fill"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const line = ctx.get<FindLine>("find.line");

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
  },
};

export default tile;
