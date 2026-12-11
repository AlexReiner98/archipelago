/**
 * The map's parts (sdk/ui.ts) for a box view (spec/box.md), drawn with
 * plain DOM: a box has no Preact and imports nothing of the core. The box
 * server serves this file at `/@box/ui.js`, and the parts' sheet, with the
 * style's typeface, at `/@box/ui.css`:
 *
 *   <link rel="stylesheet" href="/@box/ui.css">
 *   import { page, head, status, button } from "/@box/ui.js";
 *
 * Each part makes the same markup as its namesake in sdk/ui.ts, so a box
 * looks like the rest of the map and follows its theme. The marks' paths
 * are defined here once; sdk/ui.ts draws its own from them. No imports.
 */

/** How far along something is, from the person's side (sdk/ui.ts `Tone`). */
export type Tone = "todo" | "check" | "done" | "bad" | "off";

/** The drawn marks, one stroke, one size: what goes inside their 12 × 12 `<svg>`. */
export const MARK_PATHS: Record<Tone | "fold", string> = {
  todo: '<circle cx="6" cy="6" r="3.2" fill="currentColor" stroke="none"/>',
  check: '<circle cx="6" cy="6" r="4.2"/>',
  done: '<path d="M2.2 6.4 4.8 9 9.8 3.4"/>',
  bad: '<path d="M6 2.5v4.2M6 9.3v.01"/>',
  off: '<path d="M3 6h6"/>',
  fold: '<path d="M4.5 2.5 8 6l-3.5 3.5"/>',
};

/** What a part holds: an element, words, or nothing. */
type Child = Node | string | null | undefined | false;

/** An element with its attributes (`on…` ones are listeners) and what it holds. */
export function el(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

/** A drawn mark. */
export function mark(tone: Tone | "fold"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  svg.innerHTML = MARK_PATHS[tone];
  return svg;
}

/** The whole of a view: a centred column of a readable width. Every box starts with one. */
export const page = (...children: Child[]) => el("div", { class: "ui-page" }, el("div", { class: "ui-col" }, ...children));

/** What the screen is for: its heading, and one short line under it. */
export const head = (title: string, lead?: Child) => el("div", { class: "ui-head" }, el("h2", {}, title), lead ? el("p", { class: "ui-lead" }, lead) : null);

/** A status in words, with a drawn mark, so it never rests on colour alone. */
export const status = (tone: Tone, words: string) => el("span", { class: `ui-status ${tone}` }, mark(tone), words);

/**
 * A button. One `primary` per screen: the thing to do next. `link` for a
 * quiet one. `why`, asked at each click, says why the action can't be done
 * yet: the button stays on, and the click shows the reason beside it instead
 * of acting. `disabled` is for what can never be done here.
 */
export function button(words: string, onClick: () => unknown, { primary = false, link = false, disabled = false, why }: { primary?: boolean; link?: boolean; disabled?: boolean; why?: () => string | undefined } = {}): HTMLElement {
  const id = `ui-${Math.random().toString(36).slice(2, 9)}-why`;
  const reason = el("span", { class: "ui-why bad", id, role: "alert", hidden: true });
  const click = () => {
    const w = why?.();
    reason.textContent = w ?? "";
    reason.hidden = !w;
    if (w) b.setAttribute("aria-describedby", id);
    else (b.removeAttribute("aria-describedby"), onClick());
  };
  const b = el("button", { type: "button", class: `ui-btn${primary ? " primary" : ""}${link ? " link" : ""}`, disabled, onClick: click }, words);
  return why ? el("span", { class: "ui-btn-why" }, b, reason) : b;
}

/** A question above its control, a hint under it. The control is given its label's id. */
export function field(label: string, control: (id: string) => Child, hint?: Child): HTMLElement {
  const id = `ui-${Math.random().toString(36).slice(2, 9)}`;
  return el("div", { class: "ui-field" }, el("label", { class: "ui-label", for: id, id: `${id}-label` }, label), el("span", {}, control(id)), hint ? el("span", { class: "ui-hint" }, hint) : null);
}

/** A list: one panel, a hairline between its rows. */
export const list = (...rows: Child[]) => el("div", { class: "ui-list" }, ...rows);

/**
 * One thing in a list: what it is, its status, and its figure or a button on
 * the right; in a narrow list (300 px) the title wraps and the status and the
 * right side go under the text, and what was chosen (`answer`) shows under
 * the title. With `onToggle` the whole row opens, with a downward arrow, and
 * `body` shows inside it while `open`; any number may be open at once. A
 * click in `aside` doesn't open the row.
 */
export function row({ status: s, title, detail, answer, aside, wide = true, open = false, onToggle, body }: { status: Child; title: Child; detail?: Child; answer?: Child; aside?: Child; wide?: boolean; open?: boolean; onToggle?: () => void; body?: Child }): HTMLElement {
  const opens = !!onToggle;
  const headRow = el(
    "div",
    { class: "ui-row-head", ...(opens ? { role: "button", tabindex: "0", "aria-expanded": String(open), onClick: onToggle, onKeyDown: (e: KeyboardEvent) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle!()) } : {}) },
    el("span", {}, el("div", { class: "ui-row-title" }, title), detail ? el("div", { class: "ui-row-detail" }, detail) : null, answer ? el("div", { class: "ui-row-said" }, typeof answer === "object" ? answer.cloneNode(true) : answer) : null),
    el("span", { class: "ui-row-answer" }, answer),
    el("span", {}, s),
    el("span", { class: "ui-row-aside", onClick: (e: Event) => e.stopPropagation() }, aside),
    el("span", { class: "ui-row-fold" }, opens ? mark("fold") : null),
  );
  return el("div", { class: `ui-row${wide ? " wide" : ""}${open ? " open" : ""}` }, headRow, open && body ? el("div", { class: "ui-row-body" }, body) : null);
}

/** What came of the last thing done, above the list; `bad` when it went wrong. */
export const notice = (words: Child, bad = false) => el("div", { class: `ui-notice${bad ? " bad" : ""}`, role: "status", "aria-live": "polite" }, el("span", {}, words));

/** How far along, as a plain bar of what is finished, with words beside it. `check` is kept for older callers and draws nothing. */
export function progress(done: number, total: number, words: Child, _check = 0): HTMLElement {
  const pct = (n: number) => (total ? (n / total) * 100 : 0);
  return el("div", { class: "ui-progress" }, el("span", { class: "ui-bar", role: "progressbar", "aria-valuenow": Math.round(pct(done)), "aria-valuemin": 0, "aria-valuemax": 100 }, el("i", { class: "done", style: `width:${pct(done)}%` })), el("span", {}, words));
}

/** The bar at the foot of a list that stays in view: what will happen, and the one button that does it. What just happened goes in a `toast`. */
export const foot = (words: Child, said = false, ...buttons: Child[]) => el("div", { class: "ui-foot", role: "status", "aria-live": "polite" }, el("span", { class: said ? "said" : "" }, words), ...buttons);

/**
 * What just happened, at the bottom left of the box, with Undo among `buttons`. `bad`
 * when it went wrong. With `onClose` it has a close button and goes by
 * itself after ten seconds (call `onClose` to drop it from your state).
 */
export function toast(words: Child, { bad = false, onClose }: { bad?: boolean; onClose?: () => void } = {}, ...buttons: Child[]): HTMLElement {
  const t = el("div", { class: `ui-toast${bad ? " bad" : ""}`, role: "status", "aria-live": "polite" }, bad ? el("span", { class: "ui-toast-mark" }, mark("bad")) : null, el("span", {}, words), ...buttons, onClose ? el("button", { type: "button", class: "ui-toast-close", "aria-label": "Close", title: "Close", onClick: onClose }, "×") : null);
  if (onClose) setTimeout(() => t.isConnected && onClose(), 10_000);
  return t;
}
