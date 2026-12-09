/**
 * The claim plugin's tile on the grid (plugins/grid): Agents now, from the
 * shared plan. How many agents hold files now and how many files are held,
 * then each agent with its current intent, newest first (now.ts), more as
 * the tile is taller; an agent waiting for files says so. A click opens the
 * view Shared plan. It reads the plan as the view does, from `claim.read`,
 * again whenever it changes: what is held now, never the map.
 *
 * Its own entry, `claim-tile`, so the tile goes on and off apart from the
 * view. Injects claim.read, here.set and slot.fill.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { ClaimRead } from "./index.ts";
import { planNow } from "./now.ts";
import type { PlanState } from "./plan.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** The Shared plan view, as `here.view` names it. */
export const VIEW = "claim/plan";
/** How many agents it lists, by the tile's height. */
const SHOWN = (rows: number) => 3 + 4 * (rows - 1);

const STYLE = sheet(`
.ct { display:flex; flex-direction:column; gap:var(--space-3); cursor:pointer; }
.ct-nums { display:flex; gap:var(--space-5); align-items:baseline; }
.ct-n { font-size:var(--text-l); font-weight:var(--bold); font-variant-numeric:tabular-nums; line-height:1; }
.ct-l { color:var(--dim); font-size:var(--text-s); }
.ct-row { display:flex; gap:var(--space-2); font-size:var(--text-s); white-space:nowrap; min-width:0; }
.ct-row .a { color:var(--dim); flex:none; max-width:40%; overflow:hidden; text-overflow:ellipsis; }
.ct-row .why { overflow:hidden; text-overflow:ellipsis; min-width:0; }
.ct-row .w { color:var(--dim); flex:none; font-style:italic; }
.ct-dim { color:var(--dim); font-size:var(--text-s); }
`);

const tile: Plugin = {
  id: "claim-tile",
  about: "Agents now, as a tile on the grid: who holds files on the shared plan, and what each means to do.",
  inject: ["claim.read", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const read = ctx.get<ClaimRead>("claim.read");
    const set = ctx.get<HereSet>("here.set");

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });

    const Tile = ({ size }: { size?: { w: number; h: number } }) => {
      const [state, setState] = useState<PlanState | undefined>(undefined);
      useEffect(() => {
        let live = true;
        void Promise.resolve(read.plan()).then((p) => live && setState(p));
        const stop = read.watch((p) => live && setState(p));
        return () => ((live = false), stop());
      }, []);

      if (!state) return html`<div class="ct-dim">…</div>`;
      const now = planNow(state);
      const shown = now.rows.slice(0, SHOWN(size?.h ?? 1));
      const open = () => set.set(KEYS.view, VIEW);
      return html`<div class="ct" title="Open the Shared plan" onClick=${open}>
        <div class="ct-nums">
          <div><div class="ct-n">${now.agents}</div><div class="ct-l">${now.agents === 1 ? "agent holds" : "agents hold"} files</div></div>
          <div><div class="ct-n">${now.files}</div><div class="ct-l">${now.files === 1 ? "file" : "files"} held</div></div>
        </div>
        ${now.none
          ? html`<div class="ct-dim">No shared plan yet: no agent has claimed a file.</div>`
          : now.rows.length === 0
            ? html`<div class="ct-dim">No agent holds a file now.</div>`
            : html`<div>
                ${shown.map((a) => html`<div class="ct-row" key=${a.run}>
                  <span class="a" title=${a.branch ?? a.run}>${a.title}</span>
                  <span class="why" title=${a.intent}>${a.intent}</span>
                  ${a.waiting ? html`<span class="w">waiting</span>` : null}
                </div>`)}
                ${now.rows.length > shown.length && html`<div class="ct-dim">and ${now.rows.length - shown.length} more</div>`}
              </div>`}
      </div>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "grid.tile", name: "agents", title: "Agents now", view: Tile as any });
  },
};

export default tile;
