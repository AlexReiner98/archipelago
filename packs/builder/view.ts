/**
 * The builder pack, page side: the Profile builder view (`builder/view`).
 *
 * One read, `builder.state`, again whenever the map or a run changes (at
 * most once a second), handed to each fill of the slot `builder.section`:
 * the view is its sections, and any pack can add one. This pack fills five:
 * first moments, the person's profiles (each node with where it came from,
 * its sources and evidence), what improved, benchmarks, and where research
 * starts. A node opens in the Sensory interface; so does a bench's run.
 *
 * Injects action.invoke, graph.watch, exchange.watch, here.set,
 * slot.declare, slot.fill, slot.read. Nothing here writes to the map.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { ExchangeWatch } from "../../spec/exchange.ts";
import type { GraphWatch } from "../../spec/graph.ts";
import type { HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotDeclare, SlotFill, SlotRead } from "../../spec/slot.ts";
import type { Context, Pack } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import type { NodeRow, Step } from "./state.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const SECTION = "builder.section";
const HARNESS = "harness/view";
const VIEW = "builder/view";

interface Row {
  key: string;
  label: string;
  a: number | string;
  b: number | string;
  better: "a" | "b" | "even";
}
interface Bench {
  id: string;
  title: string;
  status: string;
  task: string;
  check: string;
  a: string;
  b: string;
  run_a: string;
  run_b: string;
  result?: { rows?: Row[]; better?: string };
}
export interface BuilderState {
  starter: { id: string; title: string } | null;
  steps: Step[];
  profiles: { id: string; title: string; status: string; version_of?: string; note?: string; nodes: NodeRow[] }[];
  feed: NodeRow[];
  sources: { id: string; title: string; url: string; domain: string; note: string }[];
  benches: Bench[];
}
export interface SectionProps {
  state: BuilderState;
  open: { node(id: string): void; run(run: string): void };
}

const STYLE = sheet(`
.pb { height:100%; overflow:auto; padding:var(--space-5); box-sizing:border-box; color:var(--fg); background:var(--bg); }
.pb-in { max-width:760px; margin:0 auto; display:flex; flex-direction:column; gap:calc(var(--space-5) * 1.5); }
.pb-head { display:flex; align-items:baseline; gap:var(--space-4); }
.pb-head .t { font-size:var(--text-l); font-weight:var(--bold); }
.pb-head .s { color:var(--dim); font-size:var(--text-s); }
.pb-sec { display:flex; flex-direction:column; gap:var(--space-2); }
.pb-sec > .h { font-weight:var(--bold); display:flex; gap:var(--space-4); align-items:baseline; border-bottom:1px solid var(--line); padding-bottom:var(--space-2); margin-bottom:var(--space-2); }
.pb-sec > .h .n { color:var(--dim); font-weight:normal; font-size:var(--text-s); }
.pb-none { color:var(--dim); font-size:var(--text-s); }
.pb-row { display:flex; gap:var(--space-4); align-items:baseline; min-width:0; }
.pb-row .m { flex:none; width:1.2em; text-align:center; }
.pb-row .x { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pb-row .d { flex:none; color:var(--dim); font-size:var(--text-s); white-space:nowrap; }
.pb-row .at { flex:none; color:var(--dim); font-family:var(--mono); font-size:var(--text-s); max-width:14em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pb-go { color:var(--pick); cursor:pointer; }
.pb-go:hover { text-decoration:underline; }
.pb-done { color:var(--held); }
.pb-todo { color:var(--dim); }
.pb-chip { flex:none; font-size:var(--text-s); border:1px solid var(--line); border-radius:var(--radius); padding:0 var(--space-2); color:var(--dim); }
.pb-chip.research { color:var(--pick); border-color:var(--pick); }
.pb-chip.correction, .pb-chip.refusal, .pb-chip.miss { color:var(--fg); }
.pb-ev { margin:0 0 var(--space-3) calc(1.2em + var(--space-4)); display:flex; flex-direction:column; gap:var(--space-1); font-size:var(--text-s); }
.pb-ev a { color:var(--pick); text-decoration:none; }
.pb-ev a:hover { text-decoration:underline; }
.pb-ev .k { color:var(--dim); margin-right:var(--space-3); }
.pb-prof { display:flex; flex-direction:column; gap:var(--space-2); margin-bottom:var(--space-4); }
.pb-prof .pt { display:flex; gap:var(--space-4); align-items:baseline; }
.pb-prof .pt .t { font-weight:var(--bold); }
.pb-prof .pt .s { color:var(--dim); font-size:var(--text-s); }
.pb-bench { display:flex; flex-direction:column; gap:var(--space-2); margin-bottom:var(--space-4); }
.pb-bench table { border-collapse:collapse; font-size:var(--text-m); }
.pb-bench td, .pb-bench th { padding:var(--space-1) var(--space-4); text-align:left; border-bottom:1px solid var(--line); }
.pb-bench th { color:var(--dim); font-weight:normal; }
.pb-bench td.win { color:var(--held); font-weight:var(--bold); }
.pb-bench .v { font-weight:var(--bold); }
.pb-top { color:var(--dim); font-size:var(--text-s); cursor:pointer; white-space:nowrap; margin-right:var(--space-4); }
.pb-top:hover { color:var(--pick); }
`);

/** A node's mark: hollow on trial, full kept, struck retired. */
const markOf = (n: NodeRow) => (n.status === "trial" ? "○" : n.status === "retired" ? "⊘" : "●");
const standingOf = (n: NodeRow) => {
  const d = n.decided as { state?: string; why?: string } | undefined;
  if (d?.state) return d.state === "promote" ? "kept by its record" : `retired${d.why ? `: ${d.why}` : ""}`;
  const s = n.standing as { state?: string; why?: string } | undefined;
  if (s?.state && s.state !== "trial") return `${s.state}${s.why ? `: ${s.why}` : ""}`;
  return n.status === "trial" ? `on trial${s?.why ? `: ${s.why}` : ""}` : n.status;
};

const Steps = ({ state }: SectionProps) => {
  const done = state.steps.filter((s) => s.done).length;
  return html`<div class="pb-sec">
    <div class="h">First moments <span class="n">${done} of ${state.steps.length}</span></div>
    ${state.steps.map((s) => html`<div class="pb-row" title=${s.tip}><span class=${`m ${s.done ? "pb-done" : "pb-todo"}`}>${s.done ? "✓" : "○"}</span><span class=${`x${s.done ? "" : " pb-todo"}`}>${s.title}</span></div>`)}
  </div>`;
};

const Evidence = ({ n }: { n: NodeRow }) =>
  !n.sources?.length && !n.evidence?.length
    ? null
    : html`<div class="pb-ev">
        ${n.prevents && html`<div><span class="k">prevents</span>${n.prevents}</div>`}
        ${(n.sources ?? []).map((s) => html`<div><span class="k">source</span><a href=${s.url} target="_blank" rel="noopener noreferrer" title=${s.url}>${s.title || s.url}</a></div>`)}
        ${(n.evidence ?? []).map((e) => html`<div><span class="k">evidence</span>${e.claim} · <a href=${e.url} target="_blank" rel="noopener noreferrer" title=${e.url}>${new URL(e.url).host}</a></div>`)}
      </div>`;

const NodeLine = ({ n, open }: { n: NodeRow; open: SectionProps["open"] }) => html`<div class="pb-row">
    <span class="m" title=${n.status}>${markOf(n)}</span>
    <span class="x pb-go" onClick=${() => open.node(n.id)} title=${`${n.title}\nOpen it in the Sensory interface`}>${n.title}</span>
    <span class=${`pb-chip ${n.origin}`} title="Where it came from">${n.origin}</span>
    <span class="at" title=${n.at.join(", ")}>${n.at.join(", ")}</span>
  </div>`;

const Profiles = ({ state, open }: SectionProps) => html`<div class="pb-sec">
    <div class="h">Your profiles <span class="n">${state.profiles.length || ""}</span></div>
    ${!state.profiles.length && html`<div class="pb-none">None yet: a session offers to make one in its third run, or ask it for builder.make.</div>`}
    ${state.profiles.map(
      (p) => html`<div class="pb-prof">
        <div class="pt"><span class="t">${p.title}</span><span class="s">${p.version_of ? "a version, to benchmark" : p.note || "used by this repository's sessions"}</span><span class="s">${p.nodes.length} nodes</span></div>
        ${!p.nodes.length && html`<div class="pb-none">No nodes yet. Research brings in proven ones; a miss or a correction adds trials.</div>`}
        ${p.nodes.map((n) => html`<${NodeLine} n=${n} open=${open} /><${Evidence} n=${n} />`)}
      </div>`,
    )}
  </div>`;

const Feed = ({ state, open }: SectionProps) => html`<div class="pb-sec">
    <div class="h">Improving <span class="n">from misses, refusals, corrections and research; kept or retired by their record</span></div>
    ${!state.feed.length && html`<div class="pb-none">Nothing yet. When a run misses, is refused, or is corrected, a trial node shows here.</div>`}
    ${state.feed.map(
      (n) => html`<div class="pb-row">
        <span class="m">${markOf(n)}</span>
        <span class="x pb-go" onClick=${() => open.node(n.id)} title=${n.title}>${n.title}</span>
        <span class=${`pb-chip ${n.origin}`}>${n.origin}</span>
        <span class="at" title=${n.at.join(", ")}>${n.at.join(", ")}</span>
      </div>
      <div class="pb-ev"><div><span class="k">standing</span>${standingOf(n)}</div>${n.prevents && html`<div><span class="k">${n.origin === "correction" ? "the person said" : "prevents"}</span>${n.prevents}</div>`}</div>`,
    )}
  </div>`;

const titleOf = (state: BuilderState, id: string) => state.profiles.find((p) => p.id === id)?.title ?? id;
const Benches = ({ state, open }: SectionProps) => html`<div class="pb-sec">
    <div class="h">Benchmarks <span class="n">one task under two versions</span></div>
    ${!state.benches.length && html`<div class="pb-none">None yet. Once your profile has trials, a session offers one: builder.version, builder.bench, then a subagent per side.</div>`}
    ${state.benches.map((b) => {
      const rows = b.result?.rows ?? [];
      const verdict = b.result?.better === "a" ? titleOf(state, b.a) : b.result?.better === "b" ? titleOf(state, b.b) : b.status === "done" ? "even" : b.status;
      return html`<div class="pb-bench">
        <div class="pb-row"><span class="x" title=${b.task}><b>${b.task}</b>${b.check ? html` · <code>${b.check}</code>` : ""}</span><span class="d">${b.status === "done" ? "better: " : ""}<span class="v">${verdict}</span></span></div>
        <table>
          <tr><th></th><th>A · ${titleOf(state, b.a)}</th><th>B · ${titleOf(state, b.b)}</th></tr>
          <tr><th>run</th>
            <td>${b.run_a ? html`<span class="pb-go" onClick=${() => open.run(b.run_a)}>open</span>` : "not yet"}</td>
            <td>${b.run_b ? html`<span class="pb-go" onClick=${() => open.run(b.run_b)}>open</span>` : "not yet"}</td></tr>
          ${rows.map((r) => html`<tr><th>${r.label}</th><td class=${r.better === "a" ? "win" : ""}>${r.a}</td><td class=${r.better === "b" ? "win" : ""}>${r.b}</td></tr>`)}
        </table>
      </div>`;
    })}
  </div>`;

const Sources = ({ state }: SectionProps) => html`<div class="pb-sec">
    <div class="h">Where research starts <span class="n">records on the map: edit or add to them</span></div>
    ${state.sources.map((s) => html`<div class="pb-row"><span class="pb-chip">${s.domain}</span><a class="x pb-go" href=${s.url} target="_blank" rel="noopener noreferrer" title=${`${s.note}\n${s.url}`}>${s.title}</a></div>`)}
  </div>`;

const builderView: Pack = {
  id: "builder",
  about: "The Profile builder view: first moments, your profiles, what improved, benchmarks.",
  inject: ["action.invoke", "graph.watch", "exchange.watch", "here.set", "slot.declare", "slot.fill", "slot.read"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const set = ctx.get<HereSet>("here.set");
    const slots = ctx.get<SlotRead>("slot.read");

    // One read shared by every view open, again on change, at most once a second.
    let now: BuilderState | undefined;
    let failed: string | undefined;
    const subs = new Set<() => void>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () =>
      invoke.invoke({ action: "builder.state", input: {}, authority: { of: "human", basis: "opened the Profile builder" }, reason: "Show the Profile builder" }).then(
        (o) => ((o.ok ? ((now = o.output as unknown as BuilderState), (failed = undefined)) : (failed = o.refused.message)), subs.forEach((f) => f())),
        (e) => ((failed = String(e?.message ?? e)), subs.forEach((f) => f())),
      );
    const again = () => {
      if (timer || !subs.size) return;
      timer = setTimeout(() => ((timer = undefined), void read()), 1000);
    };
    ctx.effect(() => ctx.get<GraphWatch>("graph.watch").watch({}, again));
    ctx.effect(() => ctx.get<ExchangeWatch>("exchange.watch").watch({ kinds: ["begin", "end", "say"] }, again));
    ctx.effect(() => () => timer && clearTimeout(timer));

    const open: SectionProps["open"] = {
      node: (id) => (set.set(KEYS.view, HARNESS), set.set(KEYS.node, `words/${id}`)),
      run: (run) => (set.set(KEYS.view, HARNESS), set.set(KEYS.run, run)),
    };

    const View = () => {
      const [, tick] = useState(0);
      const [, fills] = useState(0);
      useEffect(() => {
        const f = () => tick((x) => x + 1);
        subs.add(f);
        void read();
        const off = slots.watch(SECTION, () => fills((x) => x + 1));
        return () => (subs.delete(f), off());
      }, []);
      return html`<div class="pb"><div class="pb-in">
        <div class="pb-head"><span class="t">Profile builder</span><span class="s" title="The profile every new map starts with. Its nodes guide your sessions; what they hear and do shows in the Sensory interface.">your profile, built with your sessions</span></div>
        ${failed && html`<div class="pb-none" title=${failed}>${failed}</div>`}
        ${!now && !failed && html`<div class="pb-none">Reading…</div>`}
        ${now && !now.starter && html`<div class="pb-none">This map has no Profile builder: it starts with the first session on a new map.</div>`}
        ${now && now.starter && slots.fills(SECTION).map((f) => h(f.view as never, { state: now, open } as never))}
      </div></div>`;
    };

    /** In the top bar while the first moments aren't all done: how far, and a click to the view. */
    const Top = () => {
      const [, tick] = useState(0);
      useEffect(() => {
        const f = () => tick((x) => x + 1);
        subs.add(f);
        if (!now) void read();
        return () => void subs.delete(f);
      }, []);
      if (!now?.starter) return null;
      const done = now.steps.filter((x) => x.done).length;
      if (done === now.steps.length) return null;
      const next = now.steps.find((x) => !x.done);
      return html`<span class="pb-top" onClick=${() => set.set(KEYS.view, VIEW)} title=${`Profile builder: ${done} of ${now.steps.length} first moments done.${next ? ` Next: ${next.title}.` : ""}`}>profile ${done}/${now.steps.length}</span>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotDeclare>("slot.declare").declare({ name: SECTION, merge: "many", doc: "A section of the Profile builder view: each fill gets { state (builder.state), open: { node, run } }." });
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "center", name: "view", title: "Profile builder", view: View });
    fill.fill({ slot: "top", name: "progress", view: Top });
    fill.fill({ slot: SECTION, name: "steps", view: Steps });
    fill.fill({ slot: SECTION, name: "profiles", view: Profiles });
    fill.fill({ slot: SECTION, name: "feed", view: Feed });
    fill.fill({ slot: SECTION, name: "benches", view: Benches });
    fill.fill({ slot: SECTION, name: "sources", view: Sources });
  },
};

export default builderView;
