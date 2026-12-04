/**
 * The parts a view is built from, so each view doesn't invent its own: tabs,
 * a status tag, a list row that opens, a labelled field, a choice, a button,
 * a notice and a progress line. They draw only with the style's tokens
 * (spec/style.md) and follow the rules in guide/ui.md: state is said in
 * words, what still needs the person stands out, and finished work steps
 * back.
 *
 * Page side only. Add the sheet once with `addUi(ctx)`; every class starts
 * with `ui-`.
 */
import type { ComponentChildren } from "preact";
import { html } from "./page.ts";
import { sheet } from "../spec/style.ts";
import type { Context } from "../runtime/core.ts";

/**
 * How far along something is, from the person's side:
 * - `todo`: needs them now (stands out)
 * - `ready`: their part is done, something is left to do (confirm, send)
 * - `done`: finished (steps back)
 * - `bad`: wrong, and says how
 * - `off`: not theirs to do
 */
export type Tone = "todo" | "ready" | "done" | "bad" | "off";

export const UI_CSS = `
.ui-tabs { display:flex; gap:var(--space-5); border-bottom:1px solid var(--line); margin:0 0 var(--space-5); }
.ui-tab { background:none; border:0; border-bottom:2px solid transparent; margin-bottom:-1px; padding:var(--space-3) 0; color:var(--dim); font:inherit; cursor:pointer; }
.ui-tab:hover { color:var(--fg); }
.ui-tab[aria-selected="true"] { color:var(--fg); border-bottom-color:var(--fg); }
.ui-count { margin-left:var(--space-2); color:var(--dim); font-size:var(--text-s); }

.ui-status { display:inline-flex; align-items:center; gap:var(--space-2); font-size:var(--text-s); white-space:nowrap; }
.ui-status.todo { color:var(--pick); background:color-mix(in srgb, var(--pick) 13%, transparent); border-radius:var(--radius); padding:1px var(--space-3); font-weight:var(--bold); }
.ui-status.bad { color:var(--failed); background:color-mix(in srgb, var(--failed) 12%, transparent); border-radius:var(--radius); padding:1px var(--space-3); font-weight:var(--bold); }
.ui-status.ready { color:var(--fg); }
.ui-status.ready .ui-mark { color:var(--held); }
.ui-status.done, .ui-status.off { color:var(--dim); }

.ui-list { border-top:1px solid var(--line); }
.ui-row { border-bottom:1px solid var(--line); }
.ui-row-head { display:grid; grid-template-columns:7.5rem minmax(0, 1fr) minmax(0, 1.2fr) auto 1rem; gap:var(--space-5); align-items:center; padding:var(--space-4) var(--space-3); cursor:pointer; }
.ui-row-head:hover { background:color-mix(in srgb, var(--line) 35%, transparent); }
.ui-row.open > .ui-row-head { background:var(--panel); }
.ui-row-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ui-row-detail { color:var(--dim); font-size:var(--text-s); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ui-row-answer { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ui-row-aside { text-align:right; font-variant-numeric:tabular-nums; }
.ui-row-fold { color:var(--dim); font-size:var(--text-s); text-align:center; }
.ui-row-body { background:var(--panel); padding:var(--space-3) var(--space-3) var(--space-5) calc(7.5rem + var(--space-5) + var(--space-3)); }

.ui-field { display:grid; grid-template-columns:11rem minmax(0, 32rem); gap:var(--space-4); align-items:center; margin:var(--space-4) 0; }
.ui-field > label, .ui-field > .ui-label { color:var(--dim); }
.ui-hint { grid-column:2; color:var(--dim); font-size:var(--text-s); margin-top:calc(-1 * var(--space-3)); }
.ui-field input:not([type=checkbox]), .ui-field select { font:inherit; background:var(--control); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius); padding:var(--space-2) var(--space-3); width:100%; box-sizing:border-box; }

.ui-choice { display:inline-flex; border:1px solid var(--control-line); border-radius:var(--radius); overflow:hidden; }
.ui-choice button { font:inherit; background:none; color:var(--dim); border:0; border-left:1px solid var(--control-line); padding:var(--space-2) var(--space-4); cursor:pointer; }
.ui-choice button:first-child { border-left:0; }
.ui-choice button[aria-checked="true"] { background:var(--fg); color:var(--bg); }

.ui-btn { font:inherit; background:none; color:var(--fg); border:1px solid var(--control-line); border-radius:var(--radius); padding:var(--space-2) var(--space-4); cursor:pointer; }
.ui-btn.primary { background:var(--fg); color:var(--bg); border-color:var(--fg); font-weight:var(--bold); }
.ui-btn:disabled { opacity:.45; cursor:default; }
.ui-actions { display:flex; gap:var(--space-4); align-items:center; margin-top:var(--space-5); }
.ui-tabs button:focus-visible, .ui-row-head:focus-visible, .ui-btn:focus-visible, .ui-choice button:focus-visible { outline:2px solid var(--pick); outline-offset:1px; }

.ui-notice { display:flex; gap:var(--space-4); align-items:baseline; padding:var(--space-4) var(--space-5); margin:0 0 var(--space-5); border-radius:var(--radius); background:color-mix(in srgb, var(--held) 10%, transparent); }
.ui-notice.bad { background:color-mix(in srgb, var(--failed) 12%, transparent); color:var(--failed); }
.ui-notice > span { flex:1; }
.ui-notice button { background:none; border:0; color:var(--dim); cursor:pointer; font:inherit; }

.ui-progress { display:flex; gap:var(--space-5); align-items:center; margin:0 0 var(--space-5); color:var(--dim); }
.ui-progress b { color:var(--fg); font-weight:var(--bold); }
.ui-bar { flex:0 0 10rem; height:4px; border-radius:2px; background:var(--line); overflow:hidden; }
.ui-bar > i { display:block; height:100%; background:var(--held); }

.ui-foot { position:sticky; bottom:0; display:flex; gap:var(--space-5); align-items:center; padding:var(--space-4) 0; margin-top:var(--space-5); background:var(--bg); border-top:1px solid var(--line); }
.ui-foot > span { color:var(--dim); }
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

/** Tabs across the top of a view or a section: `[key, label, count?]`. */
export function Tabs<K extends string>({ items, value, onPick }: { items: readonly (readonly [K, string, number?])[]; value: K; onPick: (k: K) => void }) {
  return html`<div class="ui-tabs" role="tablist">
    ${items.map(([k, label, count]) => html`<button class="ui-tab" role="tab" aria-selected=${value === k} onClick=${() => onPick(k)}>${label}${count === undefined ? null : html`<span class="ui-count">${count}</span>`}</button>`)}
  </div>`;
}

const MARK: Record<Tone, string> = { todo: "●", ready: "✓", done: "✓", bad: "!", off: "–" };

/** A status in words, with a mark, so it never rests on colour alone. */
export function Status({ tone, children }: { tone: Tone; children: ComponentChildren }) {
  return html`<span class=${`ui-status ${tone}`}><span class="ui-mark" aria-hidden="true">${MARK[tone]}</span>${children}</span>`;
}

/**
 * One thing in a list: its status first, then what it is, what was chosen
 * for it (or that nothing was), and a figure on the right. The whole row
 * opens it; what it holds shows under it while open. With no answer the
 * column is left empty: the status already says so.
 */
export function Row({ status, title, detail, answer, aside, open, onToggle, children }: { status: ComponentChildren; title: ComponentChildren; detail?: ComponentChildren; answer?: ComponentChildren; aside?: ComponentChildren; open?: boolean; onToggle?: () => void; children?: ComponentChildren }) {
  const key = (e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle?.());
  return html`<div class=${`ui-row${open ? " open" : ""}`}>
    <div class="ui-row-head" role="button" tabindex="0" aria-expanded=${!!open} onClick=${onToggle} onKeyDown=${key}>
      <span>${status}</span>
      <span><div class="ui-row-title">${title}</div>${detail ? html`<div class="ui-row-detail">${detail}</div>` : null}</span>
      <span class="ui-row-answer">${answer}</span>
      <span class="ui-row-aside">${aside}</span>
      <span class="ui-row-fold" aria-hidden="true">${open ? "▾" : "▸"}</span>
    </div>
    ${open ? html`<div class="ui-row-body">${children}</div>` : null}
  </div>`;
}

/** A label on the left, its control on the right, a hint under it. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) {
  return html`<div class="ui-field"><span class="ui-label">${label}</span><span>${children}</span>${hint ? html`<span class="ui-hint">${hint}</span>` : null}</div>`;
}

/** One of a few answers, all in view: `[value, label]`. */
export function Choice<V extends string>({ options, value, onPick }: { options: readonly (readonly [V, string])[]; value: V | undefined; onPick: (v: V) => void }) {
  return html`<span class="ui-choice" role="radiogroup">${options.map(([v, label]) => html`<button role="radio" aria-checked=${value === v} onClick=${() => onPick(v)}>${label}</button>`)}</span>`;
}

/** A button. One `primary` per screen: the thing to do next. */
export function Button({ primary, disabled, onClick, children }: { primary?: boolean; disabled?: boolean; onClick: () => unknown; children: ComponentChildren }) {
  return html`<button class=${`ui-btn${primary ? " primary" : ""}`} disabled=${disabled} onClick=${onClick}>${children}</button>`;
}

/** What came of the last thing done; goes when closed. */
export function Notice({ bad, onClose, children }: { bad?: boolean; onClose?: () => void; children: ComponentChildren }) {
  return html`<div class=${`ui-notice${bad ? " bad" : ""}`} role="status" aria-live="polite"><span>${children}</span>${onClose ? html`<button aria-label="Close" onClick=${onClose}>✕</button>` : null}</div>`;
}

/** How far along: "7 of 13 answered", with a bar. */
export function Progress({ done, total, children }: { done: number; total: number; children: ComponentChildren }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return html`<div class="ui-progress"><span class="ui-bar" role="progressbar" aria-valuenow=${pct} aria-valuemin="0" aria-valuemax="100"><i style=${`width:${pct}%`}></i></span><span>${children}</span></div>`;
}

/** The bar at the foot of a list: what will happen, and the one button that does it. */
export function Foot({ children }: { children: ComponentChildren }) {
  return html`<div class="ui-foot">${children}</div>`;
}
