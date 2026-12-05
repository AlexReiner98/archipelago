/**
 * The graph-scope plugin, page side: how each plugin reads the map, and the
 * record of scoped reads (graph.reads), live.
 *
 * - On a plugin's page in the Plugins view (docs' slot `docs.page`): whether
 *   it can read every type or only granted ones, what is granted to it, and
 *   its newest scoped reads, background ones too. On graph-scope's own page:
 *   every grant, and every plugin's reads.
 * - On a run in the harness view (the slot `harness.run`, given `{ run }`,
 *   shown when that view is loaded): how many of its reads are kept and how
 *   many were refused; a click lists them.
 *
 * Reads only, and reading the record leaves none. Injects graph.reads and
 * graph-scope.state (over the bridge, serve.ts), bridge.link, here.set and
 * slot.fill. Its styles go when it unloads.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { RunInfo } from "../../spec/agent.ts";
import { LIMIT_MAX, type GraphReads, type ReadFilter, type ReadRecord } from "../../spec/graph.ts";
import { KEYS, type HereSet } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, MARKS } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { BridgeLink } from "../bridge/client.ts";
import type { PluginDoc } from "../docs/read.ts";
import { accessOf, idsOf, newest, outcome, scoped, summary, typesOf } from "./access.ts";
import type { ScopeState } from "./index.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** graph-scope's keys and card (index.ts, named here: the page imports no server code). */
const STATE = "graph-scope.state";
const SELF = "graph-scope";
/** How many records a list starts with. */
const FIRST = 20;
/** Records come in bursts: one reload for those this close together, ms. */
const TOGETHER = 250;

const STYLE = sheet(`
.gs p { margin:var(--space-1) 0; }
.gs-dim { color:var(--dim); }
.gs-no { color:var(--failed); }
.gs-scroll { overflow-x:auto; }
.gs table { border-collapse:collapse; font-size:var(--text-s); }
.gs td, .gs th { padding:2px var(--space-3) 2px 0; vertical-align:top; text-align:left; font-weight:normal; overflow-wrap:anywhere; }
.gs th { color:var(--dim); }
.gs td.gs-time { white-space:nowrap; font-variant-numeric:tabular-nums; }
.gs button, .gs-run > button { background:none; border:0; padding:0; font:inherit; color:var(--pick); cursor:pointer; }
.gs button:hover, .gs-run > button:hover { text-decoration:underline; }
.gs-run { display:inline-block; font-size:var(--text-s); }
.gs-run > button.gs-no { color:var(--failed); }
.gs-run .fd { display:inline-flex; vertical-align:middle; margin-right:var(--space-1); color:var(--dim); }
.gs-run .fd svg { width:10px; height:10px; transition:transform .15s ease-out; }
.gs-run [aria-expanded="true"] .fd svg { transform:rotate(90deg); }
`);

type State = Awaited<ReturnType<ScopeState["state"]>>;
interface Shown {
  reads: ReadRecord[];
  /** There are older records than these. */
  more: boolean;
  state: State;
}

const view: Plugin = {
  id: SELF,
  about: "Shows how each plugin reads the map, and the record of scoped reads.",
  inject: ["graph.reads", STATE, "bridge.link", "here.set", "slot.fill"],
  apply(ctx: Context) {
    addUi(ctx);
    const record = ctx.get<GraphReads>("graph.reads");
    const scope = ctx.get<ScopeState>(STATE);
    const link = ctx.get<BridgeLink>("bridge.link");
    const set = ctx.get<HereSet>("here.set");

    /**
     * The newest records of any of these filters, live: undefined while
     * reading, null when the server doesn't answer. They are read again when
     * one is made, and when the server is back (its record may be a new one).
     */
    const useReads = (filters: ReadFilter[], limit: number): Shown | null | undefined => {
      const [shown, setShown] = useState<{ key: string; value: Shown | null } | undefined>(undefined);
      const what = JSON.stringify(filters);
      useEffect(() => {
        let live = true;
        let asked = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const read = async () => {
          const mine = ++asked;
          const value = await Promise.all([scope.state(), Promise.all(filters.map((f) => record.list(f, { limit })))]).then(
            ([state, pages]): Shown => {
              const all = pages.flatMap((p) => p.items).length;
              return { state, reads: newest(pages.map((p) => p.items), limit), more: all > limit || pages.some((p) => p.next !== undefined) };
            },
            () => null,
          );
          // An answer that a later read overtook is dropped.
          if (live && mine === asked) setShown({ key: what, value });
        };
        const soon = () => {
          timer ??= setTimeout(() => {
            timer = undefined;
            void read();
          }, TOGETHER);
        };
        // Watched before the first read, so a record made between the two isn't missed.
        const stops = [...filters.map((f) => record.watch(f, soon)), link.watch(soon)];
        void read();
        return () => {
          live = false;
          clearTimeout(timer);
          for (const stop of stops) void stop();
        };
      }, [what, limit]);
      // What was read for another run or plugin is never shown as this one's.
      return shown?.key === what ? shown.value : undefined;
    };

    const openRun = (run: string) => set.set(KEYS.run, run);

    /** Records, one per row. `who`: with the plugin that read. `runs`: with the run, as a link. */
    const Rows = ({ reads, who, runs }: { reads: ReadRecord[]; who?: boolean; runs?: boolean }) => html`<div class="gs-scroll"><table>
      <tr><th>When</th>${who && html`<th>Plugin</th>`}<th>Read</th><th>Types</th><th>Result</th>${runs && html`<th>For</th>`}</tr>
      ${reads.map(
        (r) => html`<tr key=${r.id}>
          <td class="gs-time" title=${r.time}>${new Date(r.time).toLocaleTimeString([], { hour12: false })}</td>
          ${who && html`<td>${r.plugin}</td>`}
          <td>${r.method}</td>
          <td>${typesOf(r)}</td>
          <td class=${r.ok ? "" : "gs-no"}>${outcome(r)}</td>
          ${runs &&
          html`<td>
            ${r.run ? html`<a href="#harness" title=${r.run} onClick=${() => openRun(r.run!)}>a run</a>` : html`<span class="gs-dim">no run recorded</span>`}${r.actor ? html` <span class="gs-dim">${r.actor.id}</span>` : ""}
          </td>`}
        </tr>`,
      )}
    </table></div>`;

    /** How much of the record there is: kept in memory, so it starts again with the server or this plugin. */
    const Kept = ({ state }: { state: State }) =>
      html`<p class="gs-dim">The newest ${state.keep.toLocaleString()} reads are kept in memory, so the record starts again when the server restarts or graph-scope reloads, as it does when a grant changes. It began ${new Date(state.since).toLocaleString()}. It never holds an item's id or contents.</p>`;

    /** The record for one page: its newest reads, with more on a click. `quiet`: nothing at all when none is kept and nothing is granted. */
    const Reads = ({ filters, who, quiet, grants }: { filters: ReadFilter[]; who?: boolean; quiet?: boolean; grants: (state: State) => unknown }) => {
      const [limit, setLimit] = useState(FIRST);
      const shown = useReads(filters, limit);
      if (shown === undefined) return null;
      if (shown === null) return html`<p class="gs-no">The record of scoped reads can't be read now.</p>`;
      const granted = grants(shown.state);
      // A plugin that doesn't ask for scoped reads has no record to speak of: its other reads are never in it.
      if (quiet && !granted && !shown.reads.length) return null;
      return html`
        ${granted}
        ${shown.reads.length ? html`<${Rows} reads=${shown.reads} who=${who} runs=${true} />` : html`<p class="gs-dim">No scoped reads recorded.</p>`}
        ${shown.more && (limit < LIMIT_MAX ? html`<p><${Button} link onClick=${() => setLimit(Math.min(limit * 5, LIMIT_MAX))}>Show more</${Button}></p>` : html`<p class="gs-dim">There are older reads than these ${LIMIT_MAX}.</p>`)}
        <${Kept} state=${shown.state} />
      `;
    };

    /** On a plugin's page: how it reads the map, and its scoped reads. */
    const Section = ({ plugin }: { plugin: PluginDoc }) => {
      const ids = idsOf(plugin);
      const self = plugin.id === SELF;
      const own = (state: State) => {
        const given = state.grants.filter((g) => ids.includes(g.plugin));
        if (!given.length) return scoped(plugin) ? html`<p>No types are granted to it, so each of its scoped reads is refused.</p>` : null;
        return given.map((g) => html`<p key=${g.plugin}>Granted to ${g.plugin}: ${g.types.length ? g.types.join(", ") : "no types"}</p>`);
      };
      const every = (state: State) =>
        state.grants.length
          ? html`<p>Grants:</p><ul>${state.grants.map((g) => html`<li key=${g.plugin}>${g.plugin}: ${g.types.length ? g.types.join(", ") : "no types"}</li>`)}</ul>`
          : html`<p>No types are granted to any plugin, so every scoped read is refused.</p>`;
      return html`<section class="dk-sec gs">
        <h4>How it reads the map</h4>
        ${accessOf(plugin).map((s) => html`<p key=${s}>${s}</p>`)}
        ${self ? html`<${Reads} key="all" filters=${[{}]} who=${true} grants=${every} />` : html`<${Reads} key=${plugin.id} filters=${ids.map((id) => ({ plugin: id }))} who=${ids.length > 1} quiet=${!scoped(plugin)} grants=${own} />`}
      </section>`;
    };

    /** On a run in the harness view: its scoped reads, listed on a click. Nothing when none is kept. */
    const RunReads = ({ run }: { run?: RunInfo }) => (run?.run ? html`<${OfRun} key=${run.run} run=${run.run} />` : null);
    const OfRun = ({ run }: { run: string }) => {
      const [open, setOpen] = useState(false);
      const shown = useReads([{ run }], LIMIT_MAX);
      if (shown === undefined) return null;
      if (shown === null) return html`<span class="gs-run gs-no">scoped reads can't be read</span>`;
      const words = summary(shown.reads, shown.more);
      if (!words) return null;
      return html`<div class="gs-run">
        <button class=${shown.reads.some((r) => !r.ok) ? "gs-no" : ""} aria-expanded=${open} title="Reads made through graph.scoped for this run. Other reads aren't recorded." onClick=${() => setOpen(!open)}><span class="fd">${MARKS.fold()}</span>${words}</button>
        ${open && html`<div class="gs"><${Rows} reads=${shown.reads.slice(0, FIRST)} who=${true} />${shown.reads.length > FIRST && html`<p class="gs-dim">The newest ${FIRST} are shown.</p>`}</div>`}
      </div>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "docs.page", name: "reads", view: Section as any });
    fill.fill({ slot: "harness.run", name: "reads", view: RunReads as any });
  },
};

export default view;
