/**
 * The grid, page side: a view in center that lays out tiles. A tile is a
 * small component another plugin puts in the slot `grid.tile`: a plugin
 * adds a part of a page, not a whole view. Each tile shows under its fill's
 * title, in a glass card (the style's glass tokens, edition 16), and gets `{ size }`, its width and height in cells, so
 * it can show more when it is bigger.
 *
 * Order and sizes are the grid's config (layout.ts), keyed by
 * `plugin/name`, so a person or an agent changes them with `page.set`, and
 * `history.undo` takes that back. A tile is hidden as any fill is, by the
 * renderer's `arrange` (`"off"`). The grid keeps nothing of its own.
 *
 * Injects slot.declare, slot.fill and slot.read.
 */
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import { fillKey, type SlotDeclare, type SlotFill, type SlotRead } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { columnsFor, layout, type GridConfig } from "./layout.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** The slot tiles go in. */
export const TILE = "grid.tile";
export const VIEW = "grid/grid";

const STYLE = sheet(`
.gr { height:100%; overflow:auto; padding:var(--space-4); box-sizing:border-box; background:transparent; }
.gr-grid { display:grid; gap:var(--space-4); grid-auto-rows:minmax(10em, auto); grid-auto-flow:row dense; }
.gr-tile { display:flex; flex-direction:column; min-width:0; min-height:0; background:var(--surface); border:1px solid var(--surface-line); border-radius:var(--radius-l); box-shadow:var(--shadow); backdrop-filter:blur(var(--surface-blur)); -webkit-backdrop-filter:blur(var(--surface-blur)); overflow:hidden; }
.gr-head { padding:var(--space-4) var(--space-5) var(--space-2); color:var(--fg); font-size:var(--text-s); font-weight:var(--bold); letter-spacing:0.02em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.gr-body { flex:1; min-height:0; overflow:auto; padding:0 var(--space-5) var(--space-4); }
.gr-empty { color:var(--dim); max-width:36em; line-height:var(--leading); }
.gr-empty code { font-family:var(--mono); font-size:var(--text-s); }
`);

const grid: Plugin = {
  id: "grid",
  about: "A view of tiles: small parts other plugins add, laid out on a grid.",
  inject: ["slot.declare", "slot.fill", "slot.read"],
  apply(ctx: Context, config: GridConfig = {}) {
    const read = ctx.get<SlotRead>("slot.read");

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });

    ctx.get<SlotDeclare>("slot.declare").declare({
      name: TILE,
      merge: "many",
      props: {
        type: "object",
        properties: { size: { type: "object", properties: { w: { type: "number" }, h: { type: "number" } } } },
      },
      doc: "A tile on the grid: a small component under its fill's title. Each gets { size: { w, h } }, in cells.",
    });

    const Grid = () => {
      const [, tick] = useState(0);
      useEffect(() => read.watch(TILE, () => tick((x) => x + 1)) as () => void, []);
      const box = useRef<HTMLDivElement>(null);
      const [cols, setCols] = useState(1);
      useEffect(() => {
        const el = box.current;
        if (!el) return;
        const fit = () => setCols(columnsFor(el.clientWidth, config));
        fit();
        const seen = new ResizeObserver(fit);
        seen.observe(el);
        return () => seen.disconnect();
      }, []);

      const fills = read.fills(TILE);
      const byKey = new Map(fills.map((f) => [fillKey(f), f]));
      const tiles = layout([...byKey.keys()], config, cols);
      return html`<div class="gr" ref=${box}>
        ${tiles.length === 0
          ? html`<div class="gr-empty">No tiles yet. A plugin adds one by filling the slot <code>${TILE}</code> with a small component.</div>`
          : html`<div class="gr-grid" style=${`grid-template-columns:repeat(${cols}, minmax(0, 1fr))`}>
              ${tiles.map((t) => {
                const f = byKey.get(t.key)!;
                return html`<section class="gr-tile" key=${t.key} data-tile=${t.key} style=${`grid-column:span ${t.w}; grid-row:span ${t.h}`}>
                  <div class="gr-head">${f.title ?? f.name}</div>
                  <div class="gr-body"><${f.view} size=${{ w: t.w, h: t.h }} /></div>
                </section>`;
              })}
            </div>`}
      </div>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "grid", title: "Grid", view: Grid });
  },
};

export default grid;
