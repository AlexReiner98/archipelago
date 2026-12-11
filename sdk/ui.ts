/**
 * The parts a view is built from, so each view doesn't invent its own: the page, its head, tabs,
 * a filter, a status tag, a list row that opens, a labelled field, a choice,
 * a button, a notice, a progress bar, a toast with Undo, a foot bar, and the
 * top bar's zones and facts. Each looks and works the way people have seen
 * it elsewhere (guide/ui.md, "Boring on purpose"). They draw only with
 * the style's tokens (spec/style.md) and follow guide/ui.md: state is said
 * in words with a drawn mark, what still needs the person stands out, and
 * finished work steps back.
 *
 * Page side only. Add the sheet once with `addUi(ctx)`; every class starts
 * with `ui-`.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { html } from "./page.ts";
import { sheet } from "../spec/style.ts";
import { MARK_PATHS } from "./box-ui.ts";
import type { Context } from "../runtime/core.ts";

/**
 * How far along something is, from the person's side:
 * - `todo`: needs them now (stands out: a tinted tag)
 * - `check`: filled in for them, to look over (a ring)
 * - `done`: finished (steps back: a tick, dim words)
 * - `bad`: wrong, and says how
 * - `off`: not theirs to do
 */
export type Tone = "todo" | "check" | "done" | "bad" | "off";

export const UI_CSS = `
.ui-page { height:100%; overflow:hidden auto; container-type:inline-size; scroll-padding-bottom:6rem; font-variant-numeric:tabular-nums; }
.ui-col { max-width:68rem; margin:0 auto; padding:var(--space-4) var(--space-5) var(--space-5); box-sizing:border-box; }
.ui-col:has(.ui-foot) { padding-bottom:0; }
.ui-head h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.ui-lead { color:var(--dim); margin:0 0 var(--space-5); max-width:65ch; line-height:var(--leading); }
.ui-lead b { color:var(--fg); font-weight:var(--bold); }
.ui-tabs { display:flex; gap:var(--space-5); box-shadow:inset 0 -1px var(--line); margin:0 0 var(--space-5); overflow-x:auto; scrollbar-width:none; }
.ui-tab { flex:none; white-space:nowrap; background:none; border:0; border-bottom:2px solid transparent; padding:var(--space-3) 0; color:var(--dim); font:inherit; cursor:pointer; }
.ui-tab:hover { color:var(--fg); }
.ui-tab[aria-selected="true"] { color:var(--fg); border-bottom-color:var(--pick); }

.ui-filter { display:inline-flex; max-width:100%; overflow-x:auto; scrollbar-width:none; gap:var(--space-1); padding:var(--space-1); border-radius:calc(var(--radius-control) + 2px); background:color-mix(in srgb, var(--line) 45%, transparent); margin:0 0 var(--space-4); }
.ui-filter button { flex:none; white-space:nowrap; font:inherit; font-size:var(--text-m); background:none; border:0; border-radius:calc(var(--radius-control) - 1px); color:var(--dim); padding:var(--space-2) var(--space-4); cursor:pointer; }
.ui-filter button:hover { color:var(--fg); }
.ui-filter button[aria-checked="true"] { background:var(--chosen); color:var(--chosen-fg); box-shadow:0 1px 2px color-mix(in srgb, var(--fg) 18%, transparent), var(--shadow); }
.ui-count { margin-left:var(--space-2); color:var(--dim); font-variant-numeric:tabular-nums; }
.ui-filter button[aria-checked="true"] .ui-count { color:inherit; opacity:.75; }

.ui-status { display:inline-flex; align-items:center; gap:var(--space-2); font-size:var(--text-m); white-space:nowrap; line-height:1; }
.ui-status svg { width:12px; height:12px; flex:none; }
.ui-status.todo { color:color-mix(in srgb, var(--pick) 62%, var(--fg)); background:color-mix(in srgb, var(--pick) 16%, transparent); border-radius:999px; padding:var(--space-2) var(--space-4); font-weight:var(--bold); }
.ui-missing { color:var(--dim); }
.ui-status.bad { color:var(--failed); background:color-mix(in srgb, var(--failed) 14%, transparent); border-radius:999px; padding:var(--space-2) var(--space-4); font-weight:var(--bold); }
.ui-status.check { color:var(--fg); padding:var(--space-2) 0; }
.ui-status.check svg { color:var(--pick); }
.ui-status.done { color:var(--dim); padding:var(--space-2) 0; }
.ui-status.done svg { color:var(--held); }
.ui-status.off { color:var(--dim); padding:var(--space-2) 0; }

.ui-list { border:1px solid var(--line); border-radius:calc(var(--radius) + 4px); background:var(--panel); overflow:hidden; box-shadow:var(--shadow); backdrop-filter:var(--glass); -webkit-backdrop-filter:var(--glass); }
.ui-row { border-bottom:1px solid var(--line); }
.ui-row:last-child { border-bottom:0; }
.ui-row.open { background:color-mix(in srgb, var(--pick) 6%, var(--panel)); }
.ui-row.flash > .ui-row-head { animation:ui-flash 1.6s ease-out; }
@keyframes ui-flash { from { background:color-mix(in srgb, var(--held) 22%, transparent); } to { background:transparent; } }
@media (prefers-reduced-motion: reduce) { .ui-row.flash > .ui-row-head { animation:none; } }
.ui-list { container-type:inline-size; }
.ui-row-head { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1.25fr) 9rem 10rem 1rem; gap:var(--space-5); align-items:center; padding:calc(var(--space-4) + var(--space-1)) var(--space-5); cursor:pointer; }
.ui-row-head:hover { background:color-mix(in srgb, var(--line) 30%, transparent); }
.ui-row.open > .ui-row-head:hover { background:none; }
.ui-row-head:not([role]) { cursor:default; }
.ui-row-head:not([role]):hover { background:none; }
.ui-row-title { font-weight:var(--bold); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ui-row-detail { color:var(--dim); font-size:var(--text-m); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:var(--space-1); }
.ui-row-answer { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ui-row-aside { text-align:right; font-variant-numeric:tabular-nums; }
.ui-row-aside b { font-weight:var(--bold); font-size:calc(var(--text) + 1px); }
.ui-row-aside small { display:block; color:var(--dim); font-size:var(--text-m); margin-top:var(--space-1); }
.ui-row-fold { color:var(--dim); display:flex; justify-content:center; }
.ui-row-fold svg { width:12px; height:12px; transform:rotate(90deg); transition:transform .15s ease-out; }
.ui-row.open .ui-row-fold svg { transform:rotate(-90deg); }
.ui-row-body { padding:0 var(--space-5) var(--space-5); }
.ui-row.wide > .ui-row-head { grid-template-columns:minmax(0, 1fr) 9rem 10rem 1rem; }
.ui-row.wide > .ui-row-head > .ui-row-answer { display:none; }
.ui-row-said { display:none; margin-top:var(--space-1); overflow-wrap:anywhere; }
.ui-row.wide .ui-row-said { display:block; }
.ui-row.wide .ui-row-detail { white-space:normal; }
@container (max-width: 44rem) {
  .ui-row-head, .ui-row.wide > .ui-row-head { grid-template-columns:minmax(0, 1fr) auto auto 1rem; gap:var(--space-4); }
  .ui-row-head > .ui-row-answer { display:none; }
  .ui-row-said { display:block; }
  .ui-row-title, .ui-row-detail { white-space:normal; overflow-wrap:anywhere; }
}
@container (max-width: 30rem) {
  .ui-row-head, .ui-row.wide > .ui-row-head { grid-template-columns:minmax(0, 1fr) auto 1rem; gap:var(--space-2) var(--space-4); padding-inline:var(--space-4); }
  .ui-row-head > span:first-child { grid-area:1 / 1 / 2 / 3; }
  .ui-row-head > .ui-row-fold { grid-area:1 / 3; }
  .ui-row-head > span:nth-child(3) { grid-area:2 / 1; justify-self:start; }
  .ui-row-head > .ui-row-aside { grid-area:2 / 2; min-width:0; overflow-wrap:anywhere; }
  .ui-row-body { padding-inline:var(--space-4); }
}

.ui-field { display:grid; grid-template-columns:minmax(0, 28rem); gap:var(--space-2); margin:var(--space-4) 0 var(--space-5); }
.ui-field > label, .ui-field > .ui-label { color:var(--fg); font-weight:var(--bold); }
.ui-hint { color:var(--dim); font-size:var(--text-m); }
.ui-field input:not([type=checkbox]), .ui-field select { font:inherit; background:var(--bg); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius-control); padding:var(--space-3) var(--space-3); width:100%; box-sizing:border-box; }
.ui-field input::placeholder { color:var(--dim); opacity:1; }
.ui-field input[type=checkbox] { accent-color:var(--fg); }

.ui-choice { display:inline-flex; border:1px solid var(--control-line); border-radius:var(--radius-control); overflow:hidden; }
.ui-choice button { font:inherit; background:var(--bg); color:var(--fg); border:0; border-left:1px solid var(--control-line); padding:var(--space-3) var(--space-4); cursor:pointer; }
.ui-choice button:first-child { border-left:0; }
.ui-choice button:hover { background:color-mix(in srgb, var(--line) 40%, var(--bg)); }
.ui-choice button[aria-checked="true"] { background:var(--fg); color:var(--bg); }

.ui-btn { font:inherit; background:var(--bg); color:var(--fg); border:1px solid var(--control-line); border-radius:var(--radius-control); padding:var(--space-3) var(--space-4); cursor:pointer; }
.ui-btn:hover:not(:disabled) { border-color:var(--fg); }
.ui-btn.primary { background:var(--pick); color:var(--pick-fg); border-color:var(--pick); font-weight:var(--bold); padding:var(--space-3) var(--space-5); box-shadow:var(--shadow); }
.ui-btn.primary:hover:not(:disabled) { border-color:var(--pick); background:color-mix(in srgb, var(--pick) 88%, var(--fg)); }
.ui-btn.link { background:none; border:0; padding:0; color:var(--pick); text-decoration:underline; text-underline-offset:2px; }
.ui-btn:disabled { opacity:.45; cursor:default; }
.ui-btn-why { display:contents; }
.ui-actions { display:flex; gap:var(--space-4); align-items:center; flex-wrap:wrap; margin-top:var(--space-5); }
.ui-actions.top { margin:0 0 var(--space-5); }
.ui-form { border:1px solid var(--line); border-radius:var(--radius); background:var(--panel); padding:var(--space-4) var(--space-5) var(--space-5); margin:0 0 var(--space-5); }
.ui-form > h3 { font-size:var(--text-l); font-weight:var(--bold); margin:0 0 var(--space-2); }
.ui-why { color:var(--dim); }
.ui-why.bad { color:var(--failed); }
.ui-tab:focus-visible, .ui-filter button:focus-visible, .ui-row-head:focus-visible, .ui-btn:focus-visible, .ui-choice button:focus-visible, .ui-toast button:focus-visible, .ui-notice > button:focus-visible { outline:2px solid var(--pick); outline-offset:2px; }
.ui-row-head:focus-visible { outline-offset:-2px; }

.ui-notice { display:flex; gap:var(--space-4); align-items:baseline; padding:var(--space-4) var(--space-5); margin:0 0 var(--space-5); border-radius:var(--radius); background:color-mix(in srgb, var(--held) 10%, transparent); }
.ui-notice.bad { background:color-mix(in srgb, var(--failed) 12%, transparent); color:var(--failed); }
.ui-notice > span { flex:1; }
.ui-notice.has-action { align-items:center; flex-wrap:wrap; }
.ui-notice > span.ui-notice-action { flex:none; }
.ui-notice > button { background:none; border:0; color:var(--dim); cursor:pointer; font:inherit; font-size:var(--text-l); line-height:1; padding:0 var(--space-1); }
.ui-notice > button:hover { color:var(--fg); }

.ui-progress { display:flex; gap:var(--space-5); align-items:center; margin:0 0 var(--space-5); color:var(--dim); }
.ui-progress b { color:var(--fg); font-weight:var(--bold); }
.ui-bar { flex:0 0 12rem; height:6px; border-radius:3px; background:var(--line); overflow:hidden; display:flex; }
.ui-bar > i { display:block; height:100%; }
.ui-bar > i.done { background:var(--pick); }
.ui-gauge { display:flex; gap:var(--space-4); align-items:center; margin:0 0 var(--space-5); color:var(--dim); }
.ui-gauge b { color:var(--fg); font-weight:var(--bold); }
.ui-ring { position:relative; flex:none; width:56px; height:56px; }
.ui-ring svg { width:100%; height:100%; transform:rotate(-90deg); }
.ui-ring circle { fill:none; stroke-width:4; stroke-linecap:round; }
.ui-ring .track { stroke:var(--line); }
.ui-ring .done { stroke:var(--pick); }
.ui-ring .check { stroke:var(--accent-2); }
.ui-ring > span { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; color:var(--fg); font-size:var(--text-m); font-weight:var(--bold); }

.ui-foot { position:sticky; bottom:0; z-index:1; display:flex; gap:var(--space-5); align-items:center; padding:var(--space-4) 0; margin-top:var(--space-5); background:var(--bg); border-top:1px solid var(--line); }
@supports (backdrop-filter:blur(1px)) { .ui-foot { background:color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter:var(--glass); } }
.ui-page .ui-foot { margin-inline:calc((100% - 100cqw) / 2); padding-inline:calc((100cqw - 100%) / 2); }
.ui-foot > span { color:var(--dim); flex:1; }
.ui-foot > span.said { color:var(--fg); }

.ui-toast { position:fixed; left:var(--space-5); bottom:var(--space-5); z-index:2; display:flex; gap:var(--space-4); align-items:center; max-width:min(36rem, calc(100% - 2 * var(--space-5))); box-sizing:border-box; padding:var(--space-3) var(--space-3) var(--space-3) var(--space-5); border-radius:var(--radius); background:var(--fg); color:var(--bg); box-shadow:var(--shadow); }
.ui-toast > span { flex:1; }
.ui-toast > .ui-toast-mark { flex:none; display:flex; color:var(--failed); }
.ui-toast > .ui-toast-mark svg { width:12px; height:12px; }
.ui-toast .ui-btn.link { color:inherit; font-weight:var(--bold); }
.ui-toast > .ui-toast-close { background:none; border:0; color:inherit; opacity:.7; cursor:pointer; font:inherit; font-size:var(--text-l); line-height:1; padding:0 var(--space-2); }
.ui-toast > .ui-toast-close:hover { opacity:1; }
@media (prefers-reduced-motion: no-preference) { .ui-toast { animation:ui-toast-in .15s ease-out; } }
@keyframes ui-toast-in { from { transform:translateY(8px); opacity:0; } }

.ui-top-item { display:inline-flex; align-items:center; gap:var(--space-2); font-size:var(--text-m); color:var(--dim); white-space:nowrap; padding:var(--space-2) var(--space-3); border-radius:var(--radius-control); cursor:default; }
.ui-top-item svg { width:12px; height:12px; flex:none; }
.ui-top-item:hover { color:var(--fg); background:color-mix(in srgb, var(--line) 45%, transparent); }
.ui-top-item.done svg { color:var(--held); }
.ui-top-item.check svg { color:var(--pick); }
.ui-top-item.todo { color:color-mix(in srgb, var(--pick) 62%, var(--fg)); background:color-mix(in srgb, var(--pick) 16%, transparent); font-weight:var(--bold); }
.ui-top-item.bad { color:var(--failed); background:color-mix(in srgb, var(--failed) 12%, transparent); font-weight:var(--bold); }
a.ui-top-item { color:var(--pick); text-decoration:none; cursor:pointer; }
@container (max-width: 30rem) {
  .ui-col { padding-inline:var(--space-4); overflow-wrap:anywhere; }
  .ui-tabs { gap:var(--space-4); }
  .ui-choice { max-width:100%; overflow-x:auto; scrollbar-width:none; }
  .ui-choice button { flex:none; white-space:nowrap; }
  .ui-notice, .ui-progress, .ui-foot { flex-wrap:wrap; gap:var(--space-3) var(--space-4); }
  .ui-bar { flex:1 1 8rem; }
  .ui-toast { left:var(--space-4); max-width:calc(100% - 2 * var(--space-4)); flex-wrap:wrap; }
}
@container ui-top (max-width: 52rem) {
  .ui-top-item:not(.todo):not(.bad) .ui-top-words { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
}
`;

let users = 0;
/** Adds the parts' sheet while the plugin is loaded; several plugins share one copy. */
export function addUi(ctx: Context): void {
  if (typeof document === "undefined") return;
  ctx.effect(() => {
    if (users++ === 0) {
      const style = document.createElement("style");
      style.id = "ui-parts";
      style.textContent = sheet(UI_CSS);
      document.head.append(style);
    }
    return () => {
      if (--users === 0) document.getElementById("ui-parts")?.remove();
    };
  });
}

/** Arrow keys move along a row of buttons (tabs, a filter, a choice), and pick what they land on. */
function arrows(e: KeyboardEvent) {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const all = Array.from((e.currentTarget as HTMLElement).querySelectorAll("button")) as HTMLButtonElement[];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  e.preventDefault();
  const next = all[(at + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length]!;
  next.focus();
  next.click();
}

/**
 * The whole of a view: it scrolls, keeps its content in a centred column
 * of a readable width, and lets a Foot sit flush on the bottom edge, as
 * wide as the view. Every view built from the parts starts with one.
 */
export function Page({ children }: { children: ComponentChildren }) {
  return html`<div class="ui-page"><div class="ui-col">${children}</div></div>`;
}

/** The sections of a view: `[key, label]`. Arrow keys move between them. */
export function Tabs<K extends string>({ items, value, onPick }: { items: readonly (readonly [K, string])[]; value: K; onPick: (k: K) => void }) {
  // On one line, scrolling sideways when narrow: the chosen tab is kept in view.
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = bar.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    on?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [value]);
  return html`<div class="ui-tabs" role="tablist" ref=${bar} onKeyDown=${arrows}>
    ${items.map(([k, label]) => html`<button class="ui-tab" role="tab" aria-selected=${value === k} tabindex=${value === k ? 0 : -1} onClick=${() => onPick(k)}>${label}</button>`)}
  </div>`;
}

/** Which part of a list shows: `[key, label, count]`, so it never reads as another row of tabs. A choice that scopes no list (a range of months) leaves its count out. */
export function Filter<K extends string>({ label, items, value, onPick }: { label: string; items: readonly (readonly [K, string, number?])[]; value: K; onPick: (k: K) => void }) {
  return html`<div class="ui-filter" role="radiogroup" aria-label=${label} onKeyDown=${arrows}>
    ${items.map(([k, text, count]) => html`<button role="radio" aria-checked=${value === k} tabindex=${value === k ? 0 : -1} onClick=${() => onPick(k)}>${text}${count === undefined ? null : html`<span class="ui-count">${count}</span>`}</button>`)}
  </div>`;
}

/** The marks, drawn: one stroke, one size (their paths are in box-ui.ts, which boxes draw them from too). */
const svg = (path: string) => html`<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: path }}></svg>`;
export const MARKS = Object.fromEntries(Object.entries(MARK_PATHS).map(([k, p]) => [k, () => svg(p)])) as Record<Tone | "fold", () => unknown>;

/** What the screen is for: its heading, and one short line under it (guide/ui.md, rule 1). */
export function Head({ title, children }: { title: ComponentChildren; children?: ComponentChildren }) {
  return html`<div class="ui-head"><h2>${title}</h2>${children ? html`<p class="ui-lead">${children}</p>` : null}</div>`;
}

/** A status in words, with a drawn mark, so it never rests on colour alone. */
export function Status({ tone, children }: { tone: Tone; children: ComponentChildren }) {
  return html`<span class=${`ui-status ${tone}`}>${MARKS[tone]()}${children}</span>`;
}

/**
 * One thing in a list: what it is, what was chosen for it, its status, and
 * its figure on the right, as a task list or a tracker lays them out. The
 * whole row opens it, with a downward arrow, and any number may be open at
 * once (`useOpen`); what it holds shows inside its frame while open. With no answer the column is left
 * empty: the status already says so. In a list whose items have no answer,
 * `wide` gives its column to the title, and the detail wraps; the answer
 * then shows under the title, as it does in a narrow column, so what was
 * chosen is never hidden. A title in words also names the row for a screen reader.
 * Statuses and asides keep fixed columns, so they line up from row to row. `flash` marks
 * a row that just changed; `onKeyDown` hears keys anywhere in the row while
 * it is open. A click in `aside` (a switch) doesn't open the row.
 */
export function Row({ status, title, detail, answer, aside, wide, open, flash, onToggle, onKeyDown, children }: { status: ComponentChildren; title: ComponentChildren; detail?: ComponentChildren; answer?: ComponentChildren; aside?: ComponentChildren; wide?: boolean; open?: boolean; flash?: boolean; onToggle?: () => void; onKeyDown?: (e: KeyboardEvent) => void; children?: ComponentChildren }) {
  const key = (e: KeyboardEvent) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle?.());
  return html`<div class=${`ui-row${wide ? " wide" : ""}${open ? " open" : ""}${flash ? " flash" : ""}`} onKeyDown=${open ? onKeyDown : undefined}>
    <div class="ui-row-head" role=${onToggle ? "button" : undefined} tabindex=${onToggle ? "0" : undefined} aria-expanded=${onToggle ? !!open : undefined} aria-label=${typeof title === "string" ? title : undefined} onClick=${onToggle} onKeyDown=${onToggle ? key : undefined}>
      <span><div class="ui-row-title">${title}</div>${detail ? html`<div class="ui-row-detail">${detail}</div>` : null}${answer ? html`<div class="ui-row-said">${answer}</div>` : null}</span>
      <span class="ui-row-answer">${answer}</span>
      <span>${status}</span>
      <span class="ui-row-aside" onClick=${(e: Event) => e.target !== e.currentTarget && e.stopPropagation()}>${aside}</span>
      <span class="ui-row-fold">${onToggle ? MARKS.fold() : null}</span>
    </div>
    ${open ? html`<div class="ui-row-body">${children}</div>` : null}
  </div>`;
}

/**
 * A question above its control, a hint under it, as most forms on the web
 * lay them out. The control gets the label's name: `children` is given the
 * id to put on it.
 */
export function Field({ label, hint, children }: { label: string; hint?: ComponentChildren; children: (id: string) => ComponentChildren }) {
  const id = `ui-${useId()}`;
  return html`<div class="ui-field"><label class="ui-label" for=${id} id=${`${id}-label`}>${label}</label><span>${children(id)}</span>${hint ? html`<span class="ui-hint">${hint}</span>` : null}</div>`;
}

/** One of a few answers, all in view: `[value, label]`. `id` names it after its Field's label. */
export function Choice<V extends string>({ id, options, value, onPick }: { id?: string; options: readonly (readonly [V, string])[]; value: V | undefined; onPick: (v: V) => void }) {
  return html`<span class="ui-choice" role="radiogroup" id=${id} aria-labelledby=${id ? `${id}-label` : undefined} onKeyDown=${arrows}>${options.map(([v, label], i) => html`<button role="radio" aria-checked=${value === v} tabindex=${value === v || (value === undefined && i === 0) ? 0 : -1} onClick=${() => onPick(v)}>${label}</button>`)}</span>`;
}

/**
 * A button. One `primary` per screen: the thing to do next. `link` for a
 * quiet one. `why`, while the action can't be done yet, says why: the button
 * stays on, and a click shows the reason beside it instead of acting, as
 * forms on the web do. `disabled` is for what can never be done here.
 */
export function Button({ primary, link, disabled, why, onClick, children }: { primary?: boolean; link?: boolean; disabled?: boolean; why?: string; onClick: () => unknown; children: ComponentChildren }) {
  const id = `ui-${useId()}-why`;
  const [shown, setShown] = useState(false);
  useEffect(() => void (why || setShown(false)), [why]);
  const said = shown && why;
  const button = html`<button class=${`ui-btn${primary ? " primary" : ""}${link ? " link" : ""}`} disabled=${disabled} aria-describedby=${said ? id : undefined} onClick=${() => (why ? setShown(true) : onClick())}>${children}</button>`;
  return said ? html`<span class="ui-btn-why">${button}<span class="ui-why bad" id=${id} role="alert">${why}</span></span>` : button;
}

/**
 * A message above the list: what came of the last thing done, or what the
 * person should know first. `action` is what to do about it, a `Button`,
 * drawn inside the message so the two read as one; goes when closed.
 */
export function Notice({ bad, action, onClose, children }: { bad?: boolean; action?: ComponentChildren; onClose?: () => void; children: ComponentChildren }) {
  return html`<div class=${`ui-notice${bad ? " bad" : ""}${action ? " has-action" : ""}`} role="status" aria-live="polite"><span>${children}</span>${action ? html`<span class="ui-notice-action">${action}</span>` : null}${onClose ? html`<button aria-label="Close" title="Close" onClick=${onClose}>×</button>` : null}</div>`;
}

/**
 * How far along, as a plain bar of what is finished, with words beside it.
 * Anything else (how many are filled in to look over) goes in the words;
 * `check` is kept for older callers and draws nothing.
 */
export function Progress({ done, total, children }: { done: number; check?: number; total: number; children: ComponentChildren }) {
  const pct = (n: number) => (total ? (n / total) * 100 : 0);
  return html`<div class="ui-progress"><span class="ui-bar" role="progressbar" aria-valuenow=${Math.round(pct(done))} aria-valuemin="0" aria-valuemax="100"><i class="done" style=${`width:${pct(done)}%`}></i></span><span>${children}</span></div>`;
}

/**
 * How far along, as a ring.
 * @deprecated A ring stands in for what a bar says plainly: use `Progress`.
 * Kept while plugins outside the core still draw one.
 */
export function Gauge({ done, check = 0, total, children }: { done: number; check?: number; total: number; children: ComponentChildren }) {
  const C = 2 * Math.PI * 15;
  const part = (n: number) => (total ? (n / total) * C : 0);
  const arc = (cls: string, n: number, from: number) => (n > 0 ? html`<circle class=${cls} cx="18" cy="18" r="15" stroke-dasharray=${`${part(n)} ${C}`} stroke-dashoffset=${-part(from)} />` : null);
  const pct = total ? Math.round((done / total) * 100) : 0;
  return html`<div class="ui-gauge"><span class="ui-ring" role="progressbar" aria-valuenow=${pct} aria-valuemin="0" aria-valuemax="100"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="track" cx="18" cy="18" r="15" />${arc("check", check, done)}${arc("done", done, 0)}</svg><span>${pct}%</span></span><span>${children}</span></div>`;
}

/**
 * The top bar's zones, for a fill of the slot `top`: put one on the fill's
 * root. `start` is what the page is (its name, the view shown), `mid` what
 * the view offers there (find), `end` facts about the map. A fill with
 * none sits at the end. The frame lays them out; nothing jumps when a view
 * has no `mid`.
 */
export const TOP = { start: "ui-top-start", mid: "ui-top-mid", end: "ui-top-end" } as const;

/**
 * A fact in the top bar's end: a drawn mark and a few words, the rest on
 * hover. When the bar is narrow only the mark shows, unless it needs the
 * person (`todo`, `bad`); its words stay for a screen reader.
 */
export function TopItem({ tone, title, children }: { tone: Tone; title?: string; children: ComponentChildren }) {
  return html`<span class=${`${TOP.end} ui-top-item ${tone}`} title=${title} tabindex=${title ? 0 : undefined}>${MARKS[tone]()}<span class="ui-top-words">${children}</span></span>`;
}

/**
 * The bar at the foot of a list that stays in view: what will happen, and
 * the one button that does it ("Install 3 plugins"), as a form's sticky
 * save bar. What just happened goes in a `Toast`, not here.
 */
export function Foot({ children }: { children: ComponentChildren }) {
  return html`<div class="ui-foot" role="status" aria-live="polite">${children}</div>`;
}

/**
 * What just happened, at the bottom left of the window, with Undo, as a mail
 * app says "Message archived. Undo". `bad` when it went wrong. With
 * `onClose` it has a close button and goes by itself after ten seconds;
 * whatever it undoes can still be undone later, from the item itself.
 */
export function Toast({ bad, onClose, children }: { bad?: boolean; onClose?: () => void; children: ComponentChildren }) {
  useEffect(() => {
    if (!onClose) return;
    const timer = setTimeout(onClose, 10_000);
    return () => clearTimeout(timer);
  }, [children]);
  return html`<div class=${`ui-toast${bad ? " bad" : ""}`} role="status" aria-live="polite">${bad ? html`<span class="ui-toast-mark">${MARKS.bad()}</span>` : null}${children}${onClose ? html`<button class="ui-toast-close" aria-label="Close" title="Close" onClick=${onClose}>×</button>` : null}</div>`;
}

/**
 * A row of buttons: the screen's main action and what goes beside it.
 * `top` puts it above a list, spaced from what follows rather than from
 * what comes before.
 */
export function Actions({ top, children }: { top?: boolean; children: ComponentChildren }) {
  return html`<div class=${`ui-actions${top ? " top" : ""}`}>${children}</div>`;
}

/**
 * A form that stands on its own, not inside a row: adding an item, lending
 * one. Fields inside, then its `Actions`; Enter in a field submits it, as
 * on the web. `title` says what it does.
 */
export function Form({ title, onSubmit, children }: { title?: ComponentChildren; onSubmit: () => unknown; children: ComponentChildren }) {
  return html`<form class="ui-form" onSubmit=${(e: Event) => (e.preventDefault(), onSubmit())}>${title ? html`<h3>${title}</h3>` : null}${children}</form>`;
}

/** Half-written answers, by key: kept in the page while it is open, never on the map. */
const DRAFTS = new Map<string, unknown>();

/**
 * A half-written answer that is kept when the person looks elsewhere
 * (guide/ui.md, rule 7): another tab, another view, and back. `key` names
 * it, such as `loans/lend` or `books/vendor/ACME`. `clear` once it is saved.
 * Only this page keeps it: a reload starts afresh.
 */
export function useDraft<T>(key: string, first: T): [T, (v: T) => void, () => void] {
  const [value, setValue] = useState<T>(() => (DRAFTS.has(key) ? (DRAFTS.get(key) as T) : first));
  return [
    value,
    (v) => (DRAFTS.set(key, v), setValue(v)),
    () => (DRAFTS.delete(key), setValue(first)),
  ];
}

/** What to draw: the change expected while the map has not caught up, else what the map says. */
export function ahead<T>(real: T, expected: { from: T; value: T } | undefined): T {
  return expected && Object.is(expected.from, real) ? expected.value : real;
}

/**
 * Draws a change before it is saved (guide/ui.md, rule 11: a click shows
 * its effect within 0.1 s). `expect(v)` shows `v` at once; once the map's
 * own value changes, that is drawn instead, and if the action was refused,
 * `expect(undefined)` takes the guess back.
 */
export function useAhead<T>(real: T): [T, (v: T | undefined) => void] {
  const [expected, setExpected] = useState<{ from: T; value: T }>();
  return [ahead(real, expected), (v) => setExpected(v === undefined ? undefined : { from: real, value: v })];
}

/** The open rows with one more opened, or that one closed: the others stay as they are. */
export function toggled(open: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(open);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Which rows of a list are open: any number at once, as most lists allow.
 * `only` opens one and closes the rest, for moving on to the next item.
 */
export function useOpen(first: Iterable<string> = []): { isOpen: (id: string) => boolean; toggle: (id: string) => void; only: (id?: string) => void } {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(first));
  return {
    isOpen: (id) => open.has(id),
    toggle: (id) => setOpen((now) => toggled(now, id)),
    only: (id) => setOpen(new Set(id === undefined ? [] : [id])),
  };
}
