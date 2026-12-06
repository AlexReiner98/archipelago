/**
 * The activity plugin, page side: what agents are doing and what changed,
 * newest first, with an undo on each change set. Two fills over one store:
 *
 * - `center`, the view "Activity": each run (from `exchange.read`) with the
 *   change sets it made (from the journal, `history.list`), and the changes
 *   made outside a run, grouped by who made them. A change set shows its
 *   action, reason and the items it touched; undo runs `history.undo`.
 * - `bottom`, the status line: the live runs (begun or heard from in the
 *   last 15 minutes; a run not ended but quiet longer is only open), whether the page reaches the
 *   server (`bridge.link`), and the newest change with its undo.
 *
 * It meets the harness through `here.run`: a run picked here is the run the
 * harness shows, and `⇢` opens it there, when the learning loop's harness is
 * loaded. The harness keeps what was said and
 * done in a run; this keeps what it changed. People only look and undo:
 * every write is `history.undo`, through `action.invoke`, but one: a run's
 * "Forget this run…" runs `exchange.forget` on the person's word, after
 * they say so a second time (it can't be undone).
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import { UNDO, attested } from "../../spec/action.ts";
import { runName, type RunInfo } from "../../spec/agent.ts";
import type { Json, Page } from "../../spec/common.ts";
import type { ExchangeRead, ExchangeWatch } from "../../spec/exchange.ts";
import type { GraphRead, GraphWatch } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import { fillKey, type SlotFill, type SlotRead } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { BridgeLink } from "../bridge/client.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Filter, Page as UiPage, Row, Status as Tag, type Tone } from "../../sdk/ui.ts";
import { brief, group, liveness, openAtFirst, standing, status, touches, type Change, type Group } from "./model.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const VIEW = "activity/view";
const HARNESS = "harness/view";
/** The Then view and the point it compares from (plugins/history/view.ts). */
const THEN = "history/then";
const THEN_FROM = "history.from";
/** The view an item opens in from Activity: Landscape, home. */
const OPENS_IN = "field/field";
/** Change sets read per page, and runs. */
const CHANGES = 100;
const RUNS = 50;

const STYLE = sheet(`
.av h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.av-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); }
.av-lead b { color:var(--fg); font-weight:var(--bold); }
.av-changes { display:grid; gap:var(--space-4); padding-top:var(--space-2); }
.av-ch { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:var(--space-2) var(--space-5); align-items:start; }
.av-ch.undone .av-said { opacity:.6; }
.av-said b { font-weight:var(--bold); }
.av-meta { color:var(--dim); font-size:var(--text-m); margin-top:var(--space-1); }
.av-acts { display:flex; gap:var(--space-4); align-items:center; white-space:nowrap; }
.av-items { grid-column:1 / -1; display:grid; gap:var(--space-1); font-size:var(--text-m); }
.av-item { display:flex; gap:var(--space-3); min-width:0; white-space:nowrap; }
.av-item .i { overflow:hidden; text-overflow:ellipsis; max-width:45%; }
.av-item .f { color:var(--dim); overflow:hidden; text-overflow:ellipsis; min-width:0; }
.av-item .k { color:var(--dim); width:1ch; flex:none; }
.av-item .ui-btn.link, .av-acts .ui-btn.link.quiet { color:var(--fg); text-decoration:none; }
.av-acts .ui-btn.link.quiet { color:var(--dim); }
.av-item .ui-btn.link:hover, .av-acts .ui-btn.link.quiet:hover { text-decoration:underline; color:var(--fg); }
.av-ch + .av-ch { border-top:1px solid var(--line); padding-top:var(--space-4); }
.av-err { grid-column:1 / -1; color:var(--failed); font-size:var(--text-m); }
.av-run-acts { margin-top:var(--space-4); display:flex; gap:var(--space-4); align-items:center; flex-wrap:wrap; }
.av-forget { display:flex; gap:var(--space-3); align-items:center; flex-wrap:wrap; }
.av-forget p { margin:0; flex-basis:100%; max-width:65ch; line-height:var(--leading); }
.as { display:flex; gap:var(--space-5); align-items:baseline; white-space:nowrap; min-width:0; flex:1; }
.as > span { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.as .go { cursor:pointer; }
.as .go:hover { color:var(--fg); }
.as .up { color:var(--held); } .as .down { color:var(--failed); }
.as .sp { flex:1; }
.as .av-open { color:var(--fire); }
.av-btn { font:inherit; font-size:var(--text-s); background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:0 var(--space-3); cursor:pointer; flex:none; }
.av-btn:hover { border-color:var(--dim); }
.av-btn:disabled { opacity:.5; cursor:default; }
.av-dim { color:var(--dim); }
`);

const clock = (t?: string) => (t ? new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const day = (t?: string) => {
  if (!t) return "";
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? clock(t) : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${clock(t)}`;
};
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const activity: Plugin = {
  id: "activity",
  about: "Shows what agents and people changed, with an undo on each change.",
  category: "views",
  inject: ["slot.fill", "slot.read", "here.read", "here.set", "exchange.read", "exchange.watch", "graph.read", "graph.watch", "action.invoke", "bridge.link"],
  apply(ctx: Context) {
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    const exchange = ctx.get<ExchangeRead>("exchange.read");
    const exLive = ctx.get<ExchangeWatch>("exchange.watch");
    const graph = ctx.get<GraphRead>("graph.read");
    const graphLive = ctx.get<GraphWatch>("graph.watch");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const link = ctx.get<BridgeLink>("bridge.link");

    // ---------- one store for both fills ----------

    let runs: RunInfo[] = [];
    let changes: Change[] = [];
    let next: string | undefined;
    /** When each run was last heard from, since the page opened. */
    const heard = new Map<string, number>();
    /** Titles of the items the changes touched, read by id. */
    const titles = new Map<string, string>();
    const subs = new Set<() => void>();
    const tell = () => subs.forEach((on) => on());

    const read = <O extends Json>(action: string, input: Json) =>
      invoke.invoke<O>({ action, input, authority: { of: "human", basis: "looked at in the Activity view" }, reason: "Show the activity" });

    const loadRuns = async () => {
      runs = (await exchange.runs({ limit: RUNS })).items;
      tell();
    };
    /** The newest page again, as long as what is shown; older pages stay. */
    const loadChanges = async () => {
      const limit = Math.min(500, Math.max(CHANGES, changes.length));
      const out = await read<Page<Change> & Json>("history.list", { limit });
      if (!out.ok) return;
      changes = out.output.items;
      next = out.output.next;
      tell();
      void loadTitles();
    };
    /** The titles not known yet of the items shown, by id: one bounded read. */
    const loadTitles = async () => {
      const want = new Set<string>();
      for (const c of changes)
        for (const t of touches(c.facts)) {
          if (!t.title && !titles.has(t.id)) want.add(t.id);
          // A link is said by its ends' names.
          for (const [f, v] of t.fields) if ((f === "from" || f === "to") && typeof v === "string" && !titles.has(v)) want.add(v);
        }
      const ids = [...want].slice(0, LIMIT_MAX);
      if (!ids.length) return;
      const items = await graph.get(ids);
      ids.forEach((id, i) => titles.set(id, typeof items[i]?.fields.title === "string" ? (items[i]!.fields.title as string) : ""));
      tell();
    };
    const more = async () => {
      if (!next) return;
      const out = await read<Page<Change> & Json>("history.list", { limit: CHANGES, after: next });
      if (!out.ok) return;
      const seen = new Set(changes.map((c) => c.id));
      changes = [...changes, ...out.output.items.filter((c) => !seen.has(c.id))];
      next = out.output.next;
      tell();
      void loadTitles();
    };
    let soon: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(soon);
      soon = setTimeout(() => void loadChanges(), 150);
    };
    void loadRuns();
    void loadChanges();
    exLive.watch({}, (e) => {
      heard.set(e.run, Date.now());
      if (e.kind === "begin" || e.kind === "end") void loadRuns();
      else tell();
    });
    // Live turns to open after a quiet spell: look again each minute.
    const minute = setInterval(tell, 60_000);
    ctx.effect(() => () => clearInterval(minute));
    graphLive.watch({}, later);
    ctx.effect(() => () => clearTimeout(soon));

    const useStore = () => {
      const [, tick] = useState(0);
      useEffect(() => {
        const on = () => tick((x) => x + 1);
        subs.add(on);
        return () => void subs.delete(on);
      }, []);
      return { runs, changes, next, now: Date.now() };
    };
    const useHere = <T extends Json>(key: string): T | undefined => {
      const [v, setV] = useState<T | undefined>(here.get<T>(key));
      useEffect(() => here.watch(key, (c) => setV(c.value as T | undefined)) as () => void, [key]);
      return v;
    };

    // ---------- undo ----------

    const refused = new Map<string, string>();
    const busy = new Set<string>();
    const undo = async (c: Change) => {
      busy.add(c.id);
      refused.delete(c.id);
      tell();
      const out = await invoke.invoke({
        action: UNDO,
        input: { change: c.id },
        authority: { of: "human", basis: "undone in the Activity view" },
        reason: c.header.undoes ? `Redo ${c.header.undoes}` : `Undo ${c.id}: ${c.header.action}`,
      });
      busy.delete(c.id);
      if (!out.ok) refused.set(c.id, `${out.refused.code}: ${out.refused.message}`);
      await loadChanges();
    };

    const UndoButton = ({ c }: { c: Change }) => {
      const s = standing(c);
      if (!s.button) return html`<span class="av-dim" title=${`undone by ${c.undoneBy}`}>by ${c.undoneBy}</span>`;
      return html`<button class="av-btn" disabled=${busy.has(c.id)} title=${s.button === "redo" ? `Bring back ${c.header.undoes}` : `Take back ${c.id}`} onClick=${(e: Event) => (e.stopPropagation(), void undo(c))}>${s.button}</button>`;
    };
    /** Undo in the view: a quiet link, or what undid it. */
    const UndoLink = ({ c }: { c: Change }) => {
      const s = standing(c);
      if (!s.button) return html`<span class="av-dim">Undone by ${c.undoneBy}</span>`;
      return html`<${Button} link disabled=${busy.has(c.id)} onClick=${() => void undo(c)}>${s.button === "redo" ? "Redo" : "Undo"}</${Button}>`;
    };

    const openItem = (id: string) => {
      set.set(KEYS.item, id);
      set.set(KEYS.view, OPENS_IN);
    };
    /** The Then view (plugins/history), compared from just before a set: its key `history.from`. */
    const since = (c: Change) => {
      set.set(THEN_FROM, `c${c.seq - 1}`);
      set.set(KEYS.view, THEN);
    };
    // The Context interface is the learning loop's (a plugin folder of its own): without it, a run has no ⇢ and is only picked.
    const views = ctx.get<SlotRead>("slot.read");
    const harnessOn = () => views.fills("center").some((f) => fillKey(f) === HARNESS);
    const openRun = (run: string) => {
      set.set(KEYS.run, run);
      if (harnessOn()) set.set(KEYS.view, HARNESS);
    };

    // ---------- the view ----------

    const ChangeRows = ({ c }: { c: Change }) => {
      const s = standing(c);
      const err = refused.get(c.id);
      const t = touches(c.facts);
      const nameOf = (id: string) => t.find((y) => y.id === id)?.title ?? (titles.get(id) || id);
      /** A link's ends, when the touch is a link: said as "Pick a site part of Plan". */
      const ends = (x: (typeof t)[number]) => {
        const from = x.fields.find(([f]) => f === "from")?.[1], to = x.fields.find(([f]) => f === "to")?.[1];
        return typeof from === "string" && typeof to === "string" ? `${nameOf(from)} ${(x.type ?? "linked to").replace(/_/g, " ")} ${nameOf(to)}` : undefined;
      };
      const test = attested(c.header);
      const who = test ? `a test's result: ${test.test} at ${test.version}` : `${c.header.actor.kind} ${c.header.actor.id}, ${c.header.authority.of === "human" ? `told by a person${c.header.authority.basis ? `: ${c.header.authority.basis}` : ""}` : "on its own"}`;
      return html`<div class=${`av-ch ${s.state}`}>
        <div class="av-said">
          <div><b>${c.header.action}</b>${c.header.undoes ? ` undoes ${c.header.undoes}:` : ""} ${c.header.reason}</div>
          <div class="av-meta">${c.id} · ${clock(c.committed)} · ${who}</div>
        </div>
        <span class="av-acts">
          <button class="ui-btn link quiet" onClick=${() => since(c)}>Changes since</button>
          <${UndoLink} c=${c} />
        </span>
        ${t.length > 0 && html`<div class="av-items">
          ${t.slice(0, 6).map(
            (x) => html`<div class="av-item" key=${x.id}>
              <span class="k">${x.kind === "new" ? "+" : x.kind === "gone" ? "−" : "~"}</span>
              ${ends(x) ? html`<span class="i">${ends(x)}</span>` : x.kind === "gone" ? html`<span class="i">${x.title ?? (titles.get(x.id) || x.id)}</span>` : html`<${Button} link onClick=${() => openItem(x.id)}><span class="i">${x.title ?? (titles.get(x.id) || x.id)}</span></${Button}>`}
              <span class="f">${ends(x) ? "" : x.fields
                .filter(([f]) => f !== "title" || x.kind === "set")
                .map(([f, v]) => `${f} ${brief(v, 40)}`)
                .join(" · ")}</span>
            </div>`,
          )}
          ${t.length > 6 && html`<div class="av-item"><span class="av-dim">and ${t.length - 6} more</span></div>`}
        </div>`}
        ${err && html`<div class="av-err">${err}</div>`}
      </div>`;
    };

    // ---------- forget a run ----------

    /** Forgets a run for good, on the person's word: what it said and did, never what it changed on the map. */
    const ForgetRun = ({ run }: { run: string }) => {
      const [asking, setAsking] = useState(false);
      const [said, setSaid] = useState("");
      const [busyNow, setBusy] = useState(false);
      const go = async () => {
        setBusy(true);
        const out = await invoke.invoke({ action: "exchange.forget", input: { run }, authority: { of: "human", basis: "chose Forget this run in the Activity view" }, reason: "Forget this run" });
        setBusy(false);
        setAsking(false);
        if (!out.ok) return setSaid(out.refused.code === "action.unknown" ? "This map can't forget runs." : out.refused.message);
        if (here.get<string>(KEYS.run) === run) set.set(KEYS.run, undefined);
        await loadRuns();
      };
      if (!asking) return html`<${Button} link onClick=${() => (setSaid(""), setAsking(true))}>Forget this run…</${Button}>${said && html`<span class="av-dim"> ${said}</span>`}`;
      return html`<div class="av-forget">
        <p>Forget this run for good? What was said to the agent and what it did (prompts, tool output, replies) goes, from this map and from every backup of it. What it changed on the map stays, with its undo. This can't be undone.</p>
        <${Button} primary disabled=${busyNow} onClick=${() => void go()}>Forget it</${Button}>
        <${Button} link onClick=${() => setAsking(false)}>Keep it</${Button}>
      </div>`;
    };

    const TONE: Record<"live" | "open" | "ended", [Tone, string]> = { live: ["check", "Live"], open: ["off", "Quiet"], ended: ["done", "Ended"] };

    const GroupRow = ({ g, now, open, onToggle }: { g: Group; now: number; open: boolean; onToggle(): void }) => {
      const state = g.run ? liveness(g.run, heard.get(g.run.run), now) : "ended";
      const [tone, word] = g.run ? TONE[state] : (["off", "No run"] as [Tone, string]);
      const title = g.run ? runName(g.run) : g.actor;
      const when = g.run ? `${day(g.run.started)}${g.run.ended ? `–${clock(g.run.ended)}` : ""}` : day(g.last);
      return html`<${Row}
        status=${html`<${Tag} tone=${tone}>${word}</${Tag}>`}
        title=${title ?? g.key.slice(4, 12)}
        detail=${g.run?.task ? `on ${g.run.task}` : g.run ? undefined : "changes made outside a run"}
        answer=${g.changes.length ? plural(g.changes.length, "change") : "changed nothing"}
        aside=${html`<b>${when}</b>`}
        open=${open}
        onToggle=${onToggle}>
        ${g.changes.length ? html`<div class="av-changes">${g.changes.map((c) => html`<${ChangeRows} key=${c.id} c=${c} />`)}</div>` : html`<p class="av-dim">This run changed nothing on the map.</p>`}
        ${g.key.startsWith("run:") && (harnessOn() || g.run) && html`<div class="av-run-acts">
          ${harnessOn() && html`<${Button} onClick=${() => openRun(g.key.slice(4))}>Open its run</${Button}>`}
          ${g.run && html`<${ForgetRun} run=${g.run.run} />`}
        </div>`}
      </${Row}>`;
    };

    const View = () => {
      const store = useStore();
      const pinned = useHere<string>(KEYS.run);
      const [show, setShow] = useState<"changed" | "all">("changed");
      // What a click has opened or folded, over what is open at first (openAtFirst).
      const [flip, setFlip] = useState<ReadonlySet<string>>(new Set());
      const groups = group(store.runs, store.changes);
      const changed = groups.filter((g) => g.changes.length > 0 || (!!g.run && liveness(g.run, heard.get(g.run.run), store.now) === "live"));
      const shown = show === "all" ? groups : changed;
      const st = status(store.runs, [], heard, store.now);
      const first = openAtFirst(shown, (g) => !!g.run && liveness(g.run, heard.get(g.run.run), store.now) === "live", pinned);
      const isOpen = (k: string) => first.has(k) !== flip.has(k);
      const toggle = (g: Group) => {
        if (g.run) set.set(KEYS.run, g.run.run);
        setFlip((f) => {
          const n = new Set(f);
          if (n.has(g.key)) n.delete(g.key);
          else n.add(g.key);
          return n;
        });
      };
      const live = st.live.length;
      return html`<${UiPage}><div class="av">
        <h2>Activity</h2>
        <p class="av-lead">What agents and people changed on the map, newest first. Each change can be undone. ${live ? html`<b>${plural(live, "run")} live now.</b>` : "No run is live now."}</p>
        <${Filter} label="Show" value=${show} onPick=${setShow} items=${[
          ["changed", "Changed the map", changed.length],
          ["all", "All runs", groups.length],
        ] as const} />
        ${shown.length === 0
          ? html`<p class="av-lead">Nothing yet. Changes show here as agents and people make them.</p>`
          : html`<div class="ui-list">${shown.map((g) => html`<${GroupRow} key=${g.key} g=${g} now=${store.now} open=${isOpen(g.key)} onToggle=${() => toggle(g)} />`)}</div>`}
        ${store.next && html`<p><${Button} onClick=${() => void more()}>Show older changes</${Button}></p>`}
      </div></${UiPage}>`;
    };

    // ---------- the status line ----------

    const useLink = () => {
      const [s, setS] = useState(link.state());
      useEffect(() => {
        setS(link.state());
        return link.watch(setS) as () => void;
      }, []);
      return s;
    };

    const Status = () => {
      const store = useStore();
      const up = useLink();
      const { live, open, last } = status(store.runs, store.changes, heard, store.now);
      const newest = live[0];
      const t = last && touches(last.facts);
      return html`
        <div class="as">
          <span class="go" onClick=${() => set.set(KEYS.view, VIEW)} title=${`${live.length} live, ${open.length} open but quiet`}>
            <span class=${live.length ? "av-open" : ""}>●</span> ${live.length}${newest ? html` · ${runName(newest)}` : " live"}
          </span>
          <span class=${up === "open" ? "up" : "down"} title=${up === "open" ? "The page reaches the server" : "The page lost the server. It keeps trying."}>${up === "open" ? "● connected" : "✕ not connected"}</span>
          <span class="sp"></span>
          ${last &&
          html`<span class="go" onClick=${() => set.set(KEYS.view, VIEW)} title=${`${last.id} · ${last.header.reason}`}>
              ${standing(last).mark} ${last.header.action} · ${t && t.length === 1 ? (t[0]!.title ?? (titles.get(t[0]!.id) || t[0]!.id)) : plural(t?.length ?? 0, "item")} · ${clock(last.committed)}
            </span>
            <${UndoButton} c=${last} />`}
        </div>
      `;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    addUi(ctx);
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "center", name: "view", title: "Activity", view: View });
    fill.fill({ slot: "bottom", name: "status", view: Status });
  },
};

export default activity;
