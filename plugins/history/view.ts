/**
 * The history plugin, page side: the view "Then", what changed on the map
 * between two points in its log (`history.diff`), and an item as it was at
 * each (`history.at`). The log is the truth, so any point it holds can be
 * read back: a change set (`c120`), a time, or a quick pick (an hour ago,
 * today, a week ago).
 *
 * Each item that differs is a row: + made, ~ changed, − gone, its title
 * (a click opens it), each field from its value then to its value after,
 * and the change sets between that touched it. Its arrow shows the item whole at
 * both points. People only look here: every call is a read.
 *
 * "By change set" shows the same stretch of the log as its change sets
 * instead, oldest first, each one change with its steps (`steps` in
 * then.ts): what a batch did, in order. A set's id on an item's row opens
 * just that set this way.
 *
 * Declares two page keys. `history.from` is the point the view compares
 * from, so another view can open it at a change ("what changed since
 * this"); `history.by`, `item` or `change`, is how it shows what it finds.
 * Injects slot.fill, here.declare, here.read, here.set and action.invoke.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Filter, MARKS, Page } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Difference } from "./journal.ts";
import type { Entry } from "./journal.ts";
import { called, counts, MARK, named, pickAt, shown, STEP_MARK, steps, type Quick, type Step } from "./then.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const VIEW = "history/then";
export const FROM = "history.from";
export const BY = "history.by";
type By = "item" | "change";
/** The view an item opens in: Landscape, home. */
const OPENS_IN = "field/field";
const PAGE = 100;
/** A set with more steps than this shows the first of them until a click shows the rest. */
const STEPS = 20;

interface Point {
  seq: number;
  time?: string;
}
interface Diff {
  from: Point;
  to: Point;
  sets: number;
  total: number;
  items: Difference[];
  next?: string;
}

const STYLE = sheet(`
.th h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.th-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); }
.th-lead b { color:var(--fg); font-weight:var(--bold); }
.th-pick { display:grid; grid-template-columns:4rem minmax(0, 1fr); gap:var(--space-4) var(--space-5); align-items:center; margin:0 0 var(--space-5); }
.th-pick > label { color:var(--dim); }
.th-pick > span { display:flex; flex-wrap:wrap; gap:var(--space-3); align-items:center; }
.th-in { font:inherit; width:14em; background:var(--bg); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-2) var(--space-3); }
.th-btn { font:inherit; font-size:var(--text-m); background:var(--bg); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-2) var(--space-4); cursor:pointer; flex:none; }
.th-btn:hover { border-color:var(--fg); }
.th-list { padding:var(--space-3) 0; }
.th-it { display:flex; gap:var(--space-3); align-items:baseline; padding:var(--space-3) var(--space-5) var(--space-1); white-space:nowrap; }
.th-it + .th-f { padding-bottom:var(--space-2); }
.th-fold { background:none; border:0; padding:0; color:var(--dim); cursor:pointer; width:1em; align-self:center; display:flex; }
.th-fold svg { width:12px; height:12px; transition:transform .15s ease-out; }
.th-fold[aria-expanded="true"] svg { transform:rotate(90deg); }
.th-fold:hover { color:var(--fg); }
.th-mk { width:1em; text-align:center; flex:none; font-weight:var(--bold); }
.th-mk.made { color:var(--write); } .th-mk.gone { color:var(--failed); } .th-mk.changed { color:var(--pick); }
.th-it .x { cursor:pointer; overflow:hidden; text-overflow:ellipsis; min-width:0; }
.th-it .x:hover { text-decoration:underline; }
.th-it.gone .x { text-decoration:line-through; cursor:default; }
.th-dim { color:var(--dim); }
.th-n { color:var(--dim); font-size:var(--text-s); font-variant-numeric:tabular-nums; overflow:hidden; text-overflow:ellipsis; }
.th-f { display:grid; grid-template-columns:minmax(6em,max-content) minmax(0,max-content) auto minmax(0,1fr); max-width:60em; gap:0 var(--space-3); padding:0 var(--space-5) 0 calc(var(--space-5) + 2.6em); font-size:var(--text-m); }
.th-f > span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.th-f .k { color:var(--dim); }
.th-f .was { color:var(--dim); text-decoration:line-through; }
.th-whole { display:grid; grid-template-columns:1fr 1fr; gap:var(--space-4); margin:var(--space-2) var(--space-5) var(--space-3) calc(var(--space-5) + 2.6em); font-size:var(--text-m); }
.th-whole > div { border:1px solid var(--line); border-radius:var(--radius); padding:var(--space-2) var(--space-3); min-width:0; }
.th-whole .h { color:var(--dim); margin-bottom:var(--space-1); }
.th-whole .r { display:flex; gap:var(--space-3); white-space:nowrap; }
.th-whole .r > span:first-child { color:var(--dim); min-width:6em; }
.th-whole .r > span:last-child { overflow:hidden; text-overflow:ellipsis; }
.th-id { font:inherit; font-size:var(--text-s); background:none; border:0; padding:0; color:var(--dim); cursor:pointer; font-variant-numeric:tabular-nums; }
.th-id:hover { color:var(--fg); text-decoration:underline; }
.th-set { display:flex; gap:var(--space-3); align-items:baseline; padding:var(--space-4) var(--space-5) var(--space-1); white-space:nowrap; }
.th-set:not(:first-child) { border-top:1px solid var(--line); }
.th-set .a { font-weight:var(--bold); flex:none; }
.th-set .why { overflow:hidden; text-overflow:ellipsis; min-width:0; }
.th-set.undone .a, .th-set.undone .why { color:var(--dim); text-decoration:line-through; }
.th-set .th-n { flex:none; }
.th-step { display:flex; gap:var(--space-3); align-items:baseline; padding:1px var(--space-5) 0 calc(var(--space-5) + 1.6em); font-size:var(--text-m); white-space:nowrap; }
.th-step > span { overflow:hidden; text-overflow:ellipsis; min-width:0; }
.th-step > .th-mk, .th-step > .kind { flex:none; }
.th-step .kind { color:var(--dim); width:5em; }
.th-step .x { cursor:pointer; }
.th-step .x:hover { text-decoration:underline; }
.th-step s { color:var(--dim); }
.th-mk.linked { color:var(--write); } .th-mk.unlinked { color:var(--failed); } .th-mk.set { color:var(--pick); }
.th-step.more { color:var(--dim); }
.th-err { margin:0 0 var(--space-4); color:var(--failed); }
.th-empty { padding:var(--space-4) var(--space-5); color:var(--dim); }
.th-more { margin:var(--space-4) 0; }
`);

const when = (t?: string) => (t ? new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "the start");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const view: Plugin = {
  id: "history",
  about: "Compare the map now with how it was before.",
  category: "system",
  inject: ["slot.fill", "here.declare", "here.read", "here.set", "action.invoke"],
  apply(ctx: Context) {
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    ctx.get<HereDeclare>("here.declare").declare({
      key: FROM,
      scope: "page",
      value: { type: ["string", "number"] },
      doc: "The point the Then view compares from: a seq, c<seq>, or an ISO time.",
    });

    ctx.get<HereDeclare>("here.declare").declare({
      key: BY,
      scope: "page",
      value: { enum: ["item", "change"] },
      doc: "How the Then view shows what changed: item, each item that differs (the default), or change, each change with its steps.",
    });

    const read = <O extends Json>(action: string, input: Json) =>
      invoke.invoke<O>({ action, input, authority: { of: "human", basis: "looked at in the Then view" }, reason: "Compare the map at two points" });

    const openItem = (id: string) => {
      set.set(KEYS.item, id);
      set.set(KEYS.view, OPENS_IN);
    };

    /** An item whole at both points, read by id when its row opens. */
    const Whole = ({ id, from, to }: { id: string; from: number; to: number }) => {
      const [sides, setSides] = useState<(Record<string, Json> | undefined)[] | string>();
      useEffect(() => {
        let gone = false;
        void Promise.all([from, to].map((at) => read<{ items: { id: string; fields: Record<string, Json> }[] } & Json>("history.at", { at, ids: [id] }))).then((outs) => {
          if (gone) return;
          const bad = outs.find((o) => !o.ok);
          if (bad && !bad.ok) return setSides(`${bad.refused.code}: ${bad.refused.message}`);
          setSides(outs.map((o) => (o.ok ? o.output.items[0]?.fields : undefined)));
        });
        return () => void (gone = true);
      }, [id, from, to]);
      if (typeof sides === "string") return html`<div class="th-err">${sides}</div>`;
      if (!sides) return html`<div class="th-whole"><div class="th-dim">reading…</div></div>`;
      const side = (label: string, f: Record<string, Json> | undefined) => html`
        <div>
          <div class="h">${label}</div>
          ${f
            ? Object.entries(f).map(([k, v]) => html`<div class="r" key=${k}><span>${k}</span><span title=${shown(v, 2000)}>${shown(v, 120)}</span></div>`)
            : html`<div class="th-dim">not on the map</div>`}
        </div>`;
      return html`<div class="th-whole">${side(`at c${from}`, sides[0])}${side(`at c${to}`, sides[1])}</div>`;
    };

    /** The change sets from one point to another, oldest first, each with its steps. */
    const Sets = ({ from, to, only }: { from: number; to: number; only(seq: number): void }) => {
      const [sets, setSets] = useState<{ e: Entry; steps: Step[] }[]>();
      const [next, setNext] = useState<string>();
      const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
      const [err, setErr] = useState<string>();
      /** A page of the log, and what its items are called: as the sets say, else as the map had them at `to`. */
      const page = async (after: string) => {
        const o = await read<{ items: Entry[]; next?: string } & Json>("history.since", { after, limit: Math.min(PAGE, to - Number(after)) });
        if (!o.ok) throw new Error(`${o.refused.code}: ${o.refused.message}`);
        const got = (o.output.items as Entry[]).filter((e) => e.seq <= to).map((e) => ({ e, steps: steps(e.facts) }));
        const all = got.flatMap((s) => s.steps);
        const said = called(all);
        const want = named(all);
        const titles = new Map<string, string>();
        for (let i = 0; i < want.length; i += LIMIT_MAX) {
          const at = await read<{ items: { id: string; fields: Record<string, Json> }[] } & Json>("history.at", { at: to, ids: want.slice(i, i + LIMIT_MAX) });
          if (!at.ok) break;
          for (const { id, fields } of at.output.items) if (typeof fields.title === "string") titles.set(id, fields.title);
        }
        const more = o.output.next !== undefined && Number(o.output.next) < to ? o.output.next : undefined;
        return { got, names: new Map([...said, ...titles]), next: more };
      };
      useEffect(() => {
        let gone = false;
        setSets(undefined);
        setErr(undefined);
        if (from >= to) return setSets([]), setNext(undefined);
        page(String(from)).then(
          (p) => gone || (setSets(p.got), setNames(p.names), setNext(p.next)),
          (e: Error) => gone || setErr(e.message),
        );
        return () => void (gone = true);
      }, [from, to]);
      const more = async () => {
        if (!next) return;
        try {
          const p = await page(next);
          setSets((was) => [...(was ?? []), ...p.got]);
          setNames((was) => new Map([...was, ...p.names]));
          setNext(p.next);
        } catch (e) {
          setErr((e as Error).message);
        }
      };
      if (!sets) return err ? html`<div class="th-err">${err}</div>` : html`<div class="th-empty">Reading what changed…</div>`;
      return html`
        ${!!sets[0] && sets[0].e.seq > from + 1 && html`<div class="th-empty">Changes before ${sets[0].e.id} are left out here. By item shows them.</div>`}
        ${sets.map((s) => html`<${SetRows} key=${s.e.id} e=${s.e} all=${s.steps} names=${names} only=${only} />`)}
        ${err && html`<div class="th-err">${err}</div>`}
        ${next && html`<button class="th-btn th-more" onClick=${() => void more()}>more changes</button>`}
      `;
    };

    /** One change set: its line, then its steps. */
    const SetRows = ({ e, all, names, only }: { e: Entry; all: Step[]; names: ReadonlyMap<string, string>; only(seq: number): void }) => {
      const [open, setOpen] = useState(false);
      const list = open ? all : all.slice(0, STEPS);
      const { action, actor, authority, reason, undoes } = e.header;
      const who = `${actor.kind} ${actor.id} · on ${authority.of}'s say${authority.basis ? `: ${authority.basis}` : ""}`;
      return html`
        <div class=${`th-set${e.undoneBy ? " undone" : ""}`} title=${`${who}\n${reason}`}>
          <button class="th-id" title="Show this change alone" onClick=${() => only(e.seq)}>${e.id}</button>
          <span class="a">${action}</span>
          <span class="why">${reason}</span>
          <span class="th-n">${plural(all.length, "step")} · ${when(e.committed)}${undoes ? ` · undoes ${undoes}` : ""}${e.undoneBy ? ` · undone by ${e.undoneBy}` : ""}</span>
        </div>
        ${list.map((s, i) => html`<${StepRow} key=${i} s=${s} names=${names} />`)}
        ${all.length > list.length && html`<div class="th-step more"><button class="th-id" onClick=${() => setOpen(true)}>${plural(all.length - list.length, "more step")}</button></div>`}
      `;
    };

    const StepRow = ({ s, names }: { s: Step; names: ReadonlyMap<string, string> }) => {
      const name = (id: string) => html`<span class="x" title=${id} onClick=${() => openItem(id)}>${names.get(id) ?? id}</span>`;
      const link = s.kind === "linked" || s.kind === "unlinked";
      const what = link ? html`${name(s.from!)} <span class="th-dim">${s.type} →</span> ${name(s.to!)}` : name(s.id);
      const fields = s.fields.filter((f) => f.field !== "title" || s.kind === "set");
      const value = (f: Step["fields"][number]) => {
        if (s.kind !== "set") return shown(f.after ?? f.before, 40);
        return html`${f.before !== undefined && html`<s>${shown(f.before, 40)}</s> → `}${shown(f.after, 40)}`;
      };
      return html`<div class="th-step">
        <span class=${`th-mk ${s.kind}`}>${STEP_MARK[s.kind]}</span>
        <span class="kind">${s.kind}</span>
        <span>${what}</span>
        ${!link && s.type && html`<span class="th-dim">${s.type}</span>`}
        <span title=${fields.map((f) => `${f.field}: ${shown(f.before, 300)} → ${shown(f.after, 300)}`).join("\n")}>
          ${fields.map((f, i) => html`${i > 0 && " · "}<span class="th-dim">${f.field}</span> ${value(f)}`)}
        </span>
      </div>`;
    };

    const Row = ({ d, from, to, only, titles }: { d: Difference; from: number; to: number; only(seq: number): void; titles: ReadonlyMap<string, string> }) => {
      // A link is said by its ends' names: "Pick a site part of Plan".
      const end = (k: string) => {
        const f = d.fields.find((x) => x.field === k);
        const v = f?.after ?? f?.before;
        return typeof v === "string" ? titles.get(v) ?? v : undefined;
      };
      const ends = !d.title && end("from") && end("to") ? `${end("from")} ${(d.type ?? "linked to").replace(/_/g, " ")} ${end("to")}` : undefined;
      const [open, setOpen] = useState(false);
      return html`
        <div class=${`th-it ${d.change}`}>
          <button class="th-fold" aria-expanded=${open} title=${open ? "Fold" : "Show the item whole, then and after"} onClick=${() => setOpen(!open)}>${MARKS.fold()}</button>
          <span class=${`th-mk ${d.change}`} title=${d.change}>${MARK[d.change]}</span>
          <span class="x" title=${d.id} onClick=${() => d.change !== "gone" && openItem(d.id)}>${ends ?? d.title ?? d.id}</span>
          <span class="th-n">${d.type ?? ""}</span>
          <span class="th-n" title=${`Changes to it: ${d.changes.join(", ")}`}>
            ${d.changes.slice(0, 4).map((c) => html`<button class="th-id" title=${`Show ${c} alone, with its steps`} onClick=${() => only(Number(c.slice(1)))}>${c}</button> `)}${d.changes.length > 4 ? "…" : ""}
          </span>
        </div>
        ${d.change === "changed" &&
        html`<div class="th-f">
          ${d.fields.map(
            (f) => html`<span class="k">${f.field}</span><span class="was" title=${shown(f.before, 2000)}>${shown(f.before)}</span><span class="th-dim">→</span><span title=${shown(f.after, 2000)}>${shown(f.after)}</span>`,
          )}
        </div>`}
        ${open && html`<${Whole} id=${d.id} from=${from} to=${to} />`}
      `;
    };

    const View = () => {
      const [from, setFrom] = useState<string>(() => {
        const v = here.get<Json>(FROM);
        return v === undefined ? pickAt("today", Date.now()) : String(v);
      });
      const [to, setTo] = useState("now");
      const [by, setBy] = useState<By>(here.get<By>(BY) ?? "item");
      useEffect(() => here.watch(BY, (c) => setBy(c.value === "change" ? "change" : "item")) as () => void, []);
      /** One change set alone, with its steps. */
      const only = (seq: number) => {
        setFrom(`c${seq - 1}`);
        setTo(`c${seq}`);
        set.set(BY, "change");
      };
      const [diff, setDiff] = useState<Diff>();
      const [err, setErr] = useState<string>();
      const [busy, setBusy] = useState(false);
      useEffect(() => here.watch(FROM, (c) => c.value !== undefined && setFrom(String(c.value))) as () => void, []);
      useEffect(() => {
        let gone = false;
        setBusy(true);
        void read<Diff & Json>("history.diff", { from, to: to || "now", limit: PAGE }).then((o) => {
          if (gone) return;
          setBusy(false);
          if (!o.ok) return (setErr(`${o.refused.code}: ${o.refused.message}`), setDiff(undefined));
          setErr(undefined);
          setDiff(o.output);
        });
        return () => void (gone = true);
      }, [from, to]);
      const more = async () => {
        if (!diff?.next) return;
        const o = await read<Diff & Json>("history.diff", { from: diff.from.seq, to: diff.to.seq, limit: PAGE, after: diff.next });
        if (o.ok) setDiff({ ...(o.output as Diff), items: [...diff.items, ...(o.output as Diff).items] });
      };
      const quick = (q: Quick, label: string) => html`<button class="th-btn" onClick=${() => setFrom(pickAt(q, Date.now()))}>${label}</button>`;
      const c = diff ? counts(diff.items) : undefined;
      const titles = new Map((diff?.items ?? []).flatMap((d) => (d.title ? [[d.id, d.title] as const] : [])));
      return html`<${Page}><div class="th">
        <h2>Then</h2>
        <p class="th-lead">What changed on the map since a time you pick.</p>
        <div class="th-pick">
          <label for="th-from">From</label>
          <span><input id="th-from" class="th-in" value=${from} title="A date such as 2026-11-20, a time such as 2026-11-20T14:00, or a change such as c120" onChange=${(e: Event) => setFrom((e.target as HTMLInputElement).value.trim())} />${quick("hour", "An hour ago")}${quick("today", "Today")}${quick("week", "A week ago")}</span>
          <label for="th-to">To</label>
          <span><input id="th-to" class="th-in" value=${to} title="now, a date, a time, or a change such as c120" onChange=${(e: Event) => setTo((e.target as HTMLInputElement).value.trim() || "now")} /></span>
        </div>
        ${err && html`<p class="th-err">${err}</p>`}
        ${busy && !diff && html`<p class="th-lead">Reading what changed…</p>`}
        ${diff &&
        html`<p class="th-lead" title=${`From change c${diff.from.seq} to c${diff.to.seq}`}>
          From ${when(diff.from.time)} to ${when(diff.to.time)}: <b>${plural(diff.sets, "change")}</b>, and <b>${plural(diff.total, "item")}</b> differ${c && diff.total ? `: ${c.made} made, ${c.changed} changed, ${c.gone} gone${diff.next ? " in the first page" : ""}` : ""}.
        </p>`}
        ${diff && html`<${Filter} label="Show" value=${by} onPick=${(k: By) => set.set(BY, k)} items=${[["item", "By item", diff.total], ["change", "By change", diff.sets]] as const} />`}
        ${diff && by === "change" && html`<div class="ui-list th-list"><${Sets} key=${`${diff.from.seq}-${diff.to.seq}`} from=${diff.from.seq} to=${diff.to.seq} only=${only} /></div>`}
        ${diff && by === "item" && html`<div class="ui-list th-list">
          ${diff.total === 0 && html`<div class="th-empty">Nothing differs between these two points.</div>`}
          ${diff.items.map((d) => html`<${Row} key=${d.id} d=${d} from=${diff.from.seq} to=${diff.to.seq} only=${only} titles=${titles} />`)}
        </div>`}
        ${by === "item" && diff?.next && html`<button class="th-btn th-more" onClick=${() => void more()}>Show more items</button>`}
      </div></${Page}>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    addUi(ctx);
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "then", title: "Then", view: View });
  },
};

export default view;
