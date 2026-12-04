/**
 * The history plugin's tile on the grid (plugins/grid): today on the map.
 * How many change sets were made since midnight and how many items they
 * touched (`history.diff`), and the last few sets, newest first, each its
 * actor and reason (`history.since`). A click opens the view Then from
 * today. Every call is a read; it reads again a second after the map
 * changes.
 *
 * Its own entry, `history-tile`, so the tile goes on and off apart from
 * the view. Injects action.invoke, graph.watch, here.set and slot.fill.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { GraphWatch } from "../../spec/graph.ts";
import type { HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Entry } from "./journal.ts";
import { pickAt } from "./then.ts";
import { FROM, VIEW } from "./view.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** How many of the last sets it lists, by the tile's height. */
const LAST = (rows: number) => 3 + 4 * (rows - 1);

const STYLE = sheet(`
.ht { display:flex; flex-direction:column; gap:var(--space-3); cursor:pointer; }
.ht-nums { display:flex; gap:var(--space-5); align-items:baseline; }
.ht-n { font-size:var(--text-l); font-weight:var(--bold); font-variant-numeric:tabular-nums; line-height:1; }
.ht-l { color:var(--dim); font-size:var(--text-s); }
.ht-set { display:flex; gap:var(--space-2); font-size:var(--text-s); white-space:nowrap; min-width:0; }
.ht-set .a { color:var(--dim); flex:none; }
.ht-set .why { overflow:hidden; text-overflow:ellipsis; min-width:0; }
.ht-dim { color:var(--dim); font-size:var(--text-s); }
`);

interface Today {
  sets: number;
  total: number;
  last: Entry[];
}

/** An actor's id, short: its last part. */
const who = (e: Entry) => e.header.actor.id.split(/[/:]/).pop() ?? e.header.actor.id;

const tile: Plugin = {
  id: "history-tile",
  about: "Today on the map, as a tile on the grid: change sets since midnight and the last few.",
  inject: ["action.invoke", "graph.watch", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const set = ctx.get<HereSet>("here.set");
    /** An action's output, or an error with its refusal. */
    const read = async <O extends Json>(action: string, input: Json): Promise<O> => {
      const o = await invoke.invoke<O>({ action, input, authority: { of: "human", basis: "looked at on the grid" }, reason: "Today on the map" });
      if (!o.ok) throw new Error(`${o.refused.code}: ${o.refused.message}`);
      return o.output;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });

    const Tile = ({ size }: { size?: { w: number; h: number } }) => {
      const [today, setToday] = useState<Today | undefined>(undefined);
      const [error, setError] = useState<string | undefined>(undefined);
      const n = LAST(size?.h ?? 1);
      useEffect(() => {
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const load = async () => {
          try {
            const diff = await read<{ sets: number; total: number; to: { seq: number } } & Json>("history.diff", { from: pickAt("today", Date.now()), to: "now", limit: 1 });
            // Only today's: no more of the last sets than today has.
            const k = Math.min(n, diff.sets);
            const since = k ? await read<{ items: Entry[] } & Json>("history.since", { after: String(Math.max(0, diff.to.seq - k)), limit: k }) : { items: [] };
            if (live) (setToday({ sets: diff.sets, total: diff.total, last: [...since.items].reverse() }), setError(undefined));
          } catch (e) {
            if (live) setError(e instanceof Error ? e.message : String(e));
          }
        };
        void load();
        const stop = watch.watch({}, () => {
          clearTimeout(timer);
          timer = setTimeout(() => void load(), 1000);
        });
        return () => ((live = false), clearTimeout(timer), stop());
      }, [n]);

      const open = () => (set.set(FROM, pickAt("today", Date.now())), set.set(KEYS.view, VIEW));
      if (error) return html`<div class="ht-dim">${error}</div>`;
      if (!today) return html`<div class="ht-dim">…</div>`;
      return html`<div class="ht" title="Open Then from today" onClick=${open}>
        <div class="ht-nums">
          <div><div class="ht-n">${today.sets}</div><div class="ht-l">${today.sets === 1 ? "change" : "changes"} today</div></div>
          <div><div class="ht-n">${today.total}</div><div class="ht-l">${today.total === 1 ? "item" : "items"} touched</div></div>
        </div>
        ${today.last.length === 0
          ? html`<div class="ht-dim">Nothing changed yet today.</div>`
          : html`<div>${today.last.map((e) => html`<div class="ht-set" key=${e.id}><span class="a">${who(e)}</span><span class="why" title=${e.header.reason}>${e.header.reason || e.header.action}</span></div>`)}</div>`}
      </div>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "grid.tile", name: "today", title: "Today", view: Tile as any });
  },
};

export default tile;
