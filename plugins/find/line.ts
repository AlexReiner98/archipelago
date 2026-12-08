/**
 * The find line, drawn: an input that sets `find.query`, and under it what
 * `suggest` offers, terms by kind and then items. Arrows move, Enter picks,
 * Escape closes. A term goes into the line; an item is jumped to.
 *
 * `command` is the Ctrl+K form: it takes the focus, an item is highlighted
 * from the start so Enter jumps, and it calls `done` when it has done its
 * work or is dismissed.
 */
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import type { Id } from "../../spec/common.ts";
import type { HereRead, HereSet } from "../../spec/here.ts";
import { markGlyph, markShape, read, side, sheet, type MarkShape } from "../../spec/style.ts";
import type { TypeInfo } from "../../spec/types.ts";
import { TOP } from "../../sdk/ui.ts";
import { run, type Index, type Result } from "./query.ts";
import { offered, suggest, type Offer, type OfferRow, type Suggestion } from "./suggest.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export interface LineProps {
  command?: boolean;
  done?: () => void;
}

export const STYLE = sheet(`
.fd { position:relative; display:flex; align-items:center; gap:var(--space-3); flex:1; min-width:0; }
.fd input { flex:1; min-width:0; font:inherit; font-size:var(--text-m); background:var(--control); color:var(--fg); border:1px solid var(--control-line); border-radius:var(--radius-control); padding:var(--space-2) var(--space-4); }
.fd input::placeholder { color:var(--dim); opacity:1; }
.fd input:focus-visible { outline:2px solid var(--pick); outline-offset:1px; }
.fd .n { color:var(--dim); font-size:var(--text-m); white-space:nowrap; font-variant-numeric:tabular-nums; }
.fd .why { color:var(--dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:18em; }
.fd-list.out { animation:fd-out var(--fd-out, .14s) ease-in both; pointer-events:none; }
@keyframes fd-out { to { opacity:0; transform:translateY(-3px); } }
.fd-list { animation:fd-in .14s ease-out both; position:absolute; top:calc(100% + var(--space-1)); left:0; right:0; z-index:20; background:var(--panel); border:1px solid var(--control-line); border-radius:var(--radius); padding:var(--space-1) 0; white-space:nowrap; box-shadow:0 4px 14px color-mix(in srgb, var(--fg) 14%, transparent); }
@keyframes fd-in { from { opacity:0; transform:translateY(-3px); } }
.fd-row { display:flex; gap:var(--space-3); align-items:baseline; padding:var(--space-1) var(--space-3); cursor:pointer; }
.fd-row.on { background:color-mix(in srgb, var(--pick) 16%, transparent); }
.fd-row .k { color:var(--dim); width:3.6em; flex:none; font-size:var(--text-s); }
.fd-row .t { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.fd-row .hn { color:var(--dim); font-size:var(--text-s); overflow:hidden; text-overflow:ellipsis; max-width:45%; }
.fd-row .mk { width:3.6em; flex:none; text-align:center; }
.fd-row .mk.s-fresh { color:var(--mark-fresh); } .fd-row .mk.s-moving { color:var(--mark-moving); } .fd-row .mk.s-done { color:var(--mark-done); } .fd-row .mk.s-gone { color:var(--mark-gone); }
.fd-sep { border-top:1px solid var(--line); margin:var(--space-1) 0; }
.fd-head { display:flex; gap:var(--space-3); align-items:baseline; padding:var(--space-3) var(--space-3) var(--space-1); color:var(--dim); font-size:var(--text-s); cursor:default; }
.fd-head:first-child { padding-top:var(--space-1); }
.fd-head .t { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; color:var(--fg); opacity:.72; }
.fd-head .hn { overflow:hidden; text-overflow:ellipsis; max-width:55%; }
.fd.cmd { flex-direction:column; align-items:stretch; gap:0; }
.fd.cmd input { font-size:var(--text-l); padding:var(--space-3) var(--space-4); }
.fd.cmd .fd-list { position:static; margin-top:var(--space-2); box-shadow:none; max-height:min(60vh, 520px); overflow-y:auto; }
`);

/** What the line draws with: `find`'s copy of the map, its watchers, and here. */
export interface LineDeps {
  index: Index;
  types: () => TypeInfo[];
  /** Every base's mark shape (types.mark). */
  marks: () => Record<string, MarkShape>;
  watchers: Set<() => void>;
  here: HereRead;
  set: HereSet;
  query: string;
  jump: (id: Id) => void;
  /** What other plugins offer the command line (`find.offer`). */
  offers: Set<Offer>;
}

/**
 * The heading drawn before row `i`: its group, when it is an offered row whose
 * group differs from the row before it. Only where the list holds more than
 * one group: a lone group needs no heading.
 */
export function headAt(list: Suggestion[], i: number): OfferRow["group"] | undefined {
  const s = list[i];
  if (s?.kind !== "offer" || !s.group) return undefined;
  const titles = new Set(list.map((x) => (x.kind === "offer" ? x.group?.title : undefined)).filter(Boolean));
  if (titles.size < 2) return undefined;
  const before = list[i - 1];
  return before?.kind === "offer" && before.group?.title === s.group.title ? undefined : s.group;
}

/** The command line's rows: terms, then what plugins offer (views), then items. */
export function commandList(list: Suggestion[], offers: Suggestion[]): Suggestion[] {
  const at = list.findIndex((s) => s.kind === "item");
  return at < 0 ? [...list, ...offers] : [...list.slice(0, at), ...offers, ...list.slice(at)];
}

/** Why a query came back with nothing: the words no title holds, or the term that left nothing. */
export function why(r: Result | undefined): string | undefined {
  if (!r) return undefined;
  if (r.missing?.length) return `no title holds ${r.missing.map((w) => `“${w}”`).join(", ")}`;
  if (r.empty_by) return `${r.empty_by} leaves nothing`;
  return undefined;
}

/** How long the query holds still before the suggestions and the count follow it, in ms: typing does not flicker them. */
export const LIST_WAIT_MS = 220;
/** How long the suggestions take to fade out as they close, in ms. */
export const LIST_OUT_MS = 140;

export function makeLine(d: LineDeps) {
  return function Line({ command, done }: LineProps) {
    const [q, setQ] = useState(command ? "" : (d.here.get<string>(d.query) ?? ""));
    const [n, setN] = useState<Result | undefined>();
    const [open, setOpen] = useState(!!command);
    // What the suggestions and the count follow: the query once it holds still (the command line's at once).
    const [still, setStill] = useState(q);
    const stillTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => {
      clearTimeout(stillTimer.current);
      if (command || still === q) setStill(q);
      else stillTimer.current = setTimeout(() => setStill(q), LIST_WAIT_MS);
      return () => clearTimeout(stillTimer.current);
    }, [q]);
    const [sel, setSel] = useState(-1);
    const [, tick] = useState(0);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
      if (command) return input.current?.focus();
      return d.here.watch(d.query, (c) => setQ(typeof c.value === "string" ? c.value : "")) as () => void;
    }, []);
    useEffect(() => {
      const count = () => (setN(run(d.index, still)), tick((x) => x + 1));
      count();
      d.watchers.add(count);
      return () => void d.watchers.delete(count);
    }, [still]);

    const list = !open ? [] : command ? commandList(suggest(d.index, q), offered(d.offers, q)) : suggest(d.index, still);
    // A list that closes stays a moment, fading out, rather than going in one frame.
    const [leaving, setLeaving] = useState<typeof list>([]);
    const shownList = useRef<typeof list>([]);
    useEffect(() => {
      if (list.length) return void ((shownList.current = list), setLeaving([]));
      if (!shownList.current.length) return;
      setLeaving(shownList.current);
      shownList.current = [];
      const t = setTimeout(() => setLeaving([]), LIST_OUT_MS);
      return () => clearTimeout(t);
    }, [list.length]);
    // The command line starts on the first thing to go to (a view or an item), so Enter goes there.
    useEffect(() => setSel(command ? list.findIndex((s) => s.kind !== "term") : -1), [q, open]);
    // Arrows keep the picked row in sight when the list scrolls (every view, in the command line).
    const listEl = useRef<HTMLDivElement>(null);
    useEffect(() => (listEl.current?.querySelector(".fd-row.on") as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" }), [sel]);

    const setQuery = (v: string, now = false) => {
      clearTimeout(timer.current);
      if (now) d.set.set(d.query, v.trim() || undefined);
      else timer.current = setTimeout(() => d.set.set(d.query, v.trim() || undefined), 150);
    };
    const type = (v: string) => {
      setQ(v);
      setOpen(true);
      if (!command) setQuery(v);
    };
    const pick = (s: Suggestion) => {
      if (s.kind === "term") {
        setQ(s.line);
        if (!command) setQuery(s.line, true);
        input.current?.focus();
        return;
      }
      if (s.kind === "offer") {
        s.run();
        setOpen(false);
        done?.();
        return;
      }
      clearTimeout(timer.current);
      // The line's words, not yet sent, are the query the jump keeps or replaces.
      if (!command) d.set.set(d.query, q.trim() || undefined);
      d.jump(s.id);
      setOpen(false);
      done?.();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!list.length) return;
        const step = e.key === "ArrowDown" ? 1 : -1;
        // Through -1 (none) and each row, round.
        setSel((s) => ((s + 1 + step + list.length + 1) % (list.length + 1)) - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const s = list[sel];
        if (s) return pick(s);
        setOpen(false);
        if (command) setQuery(q, true), done?.();
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (command) return done?.();
        setOpen(false);
        input.current?.blur();
      }
    };

    const marks = d.marks();
    const row = (s: Suggestion, i: number) => {
      const on = i === sel ? " on" : "";
      const hold = (e: Event) => e.preventDefault();
      // An item as a term (in:, near:, id:) shows by its title; the id is in the tooltip.
      if (s.kind === "term" && s.of === "item")
        return html`<div class=${`fd-row${on}`} key=${s.term} onMouseDown=${hold} onClick=${() => pick(s)} onMouseEnter=${() => setSel(i)} title=${s.term}>
          <span class="k">${s.term.slice(0, s.term.indexOf(":") + 1)}</span><span class="t">${s.hint}</span>
        </div>`;
      if (s.kind === "term")
        return html`<div class=${`fd-row${on}`} key=${s.term} onMouseDown=${hold} onClick=${() => pick(s)} onMouseEnter=${() => setSel(i)} title=${s.hint ?? ""}>
          <span class="k">${s.of}</span><span class="t">${s.term}</span>
        </div>`;
      if (s.kind === "offer")
        return html`<div class=${`fd-row${on}`} key=${s.key} onMouseDown=${hold} onClick=${() => pick(s)} onMouseEnter=${() => setSel(i)} title=${s.detail ?? s.hint ?? ""}>
          <span class="k">${s.of}</span><span class="t">${s.title}</span>${s.hint && html`<span class="hn">${s.hint}</span>`}
        </div>`;
      const t = d.index.type(s.type);
      return html`<div class=${`fd-row${on}`} key=${s.id} onMouseDown=${hold} onClick=${() => pick(s)} onMouseEnter=${() => setSel(i)} title=${s.id}>
        <span class=${`mk s-${side(t, s.status)}`}>${read(markGlyph(markShape(marks, t), side(t, s.status)))}</span><span class="t">${s.title}</span><span class="hn">${s.type} · ${s.status}</span>
      </div>`;
    };
    const firstItem = list.findIndex((s) => s.kind !== "term");
    /** A group's quiet heading, before the first row of each group an offer names (not a row: arrows pass it). */
    const head = (all: Suggestion[], i: number) => {
      const g = headAt(all, i);
      return g && html`<div class="fd-head" key=${`head:${g.title}`} title=${g.detail ?? ""} onMouseDown=${(e: Event) => e.preventDefault()}>
        <span class="t">${g.title}</span>${g.note && html`<span class="hn">${g.note}</span>`}
      </div>`;
    };

    return html`
      <div class=${command ? "fd cmd" : `fd ${TOP.mid}`}>
        <input
          ref=${input}
          autoFocus=${!!command}
          value=${q}
          placeholder=${command ? "Go to a view or an item, or search the map" : "Find on the map"}
          aria-label="Find on the map"
          title="words match titles · is:open is:closed · status:x · type:x · in:<id> · near:<id> · as_of:<date> records true then · context:<title> arranges the Landscape into that context filter's tree · Ctrl+K jumps"
          onInput=${(e: Event) => type((e.target as HTMLInputElement).value)}
          onFocus=${() => setOpen(true)}
          onBlur=${() => !command && setOpen(false)}
          onKeyDown=${key}
        />
        ${!command && html`<span class="n">${n ? `${n.items.length}${n.more ? ` of ${n.items.length + n.more}` : ""} ${n.items.length === 1 && !n.more ? "item" : "items"}` : ""}</span>`}
        ${!command && why(n) && html`<span class="why" title=${why(n)}>${why(n)}</span>`}
        ${list.length > 0 &&
        html`<div class="fd-list" ref=${listEl}>${list.map((s, i) => [i === firstItem && i > 0 && html`<div class="fd-sep" key="sep" />`, head(list, i), row(s, i)])}</div>`}
        ${list.length === 0 && leaving.length > 0 && html`<div class="fd-list out" style=${`--fd-out:${LIST_OUT_MS}ms`}>${leaving.map((s, i) => row(s, i))}</div>`}
      </div>
    `;
  };
}
