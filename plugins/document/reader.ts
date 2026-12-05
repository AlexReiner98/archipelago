/**
 * The reader: how a document is read, the Guide's way. Shared by the
 * Document view (a part of the map) and the Guide (the repository's own
 * Markdown), so one is read like the other.
 *
 * - **Contents** on the left, one line each, in named parts; narrow, it is
 *   one picker.
 * - **One chapter at a time**: its title, a line under it, its lead open,
 *   then each section folded to its first lines; a click opens it. A
 *   section short enough to fit its fold starts open.
 * - **Previous and next** at the foot, within the chapter's part.
 *
 * Only drawing: what a chapter holds and where a click goes are the
 * caller's. Its styles are `READER`, added by the plugin that draws it.
 */
import { h, type ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import { sheet } from "../../spec/style.ts";
import { MARKS } from "../../sdk/ui.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** One line of the contents. */
export interface Entry {
  key: string;
  label: string;
  /** On hover: the whole name, or where it comes from. */
  hint?: string;
}

/** A named part of the contents. */
export interface Part {
  title: string;
  entries: Entry[];
}

/** The entries before and after `key`, within its part. */
export function around(parts: Part[], key: string | undefined): { prev?: Entry; next?: Entry } {
  const part = parts.find((p) => p.entries.some((e) => e.key === key));
  if (!part) return {};
  const k = part.entries.findIndex((e) => e.key === key);
  return { prev: part.entries[k - 1], next: part.entries[k + 1] };
}

export const READER = sheet(`
.rd { height:100%; display:grid; grid-template-columns:minmax(180px, 260px) minmax(0, 1fr); box-sizing:border-box; }
.rd-nav { overflow:auto; border-right:1px solid var(--line); background:var(--panel); padding:var(--space-4) 0 var(--space-5); }
.rd-nav h3 { margin:var(--space-5) var(--space-5) var(--space-2); font-size:var(--text-s); color:var(--dim); font-weight:var(--bold); text-transform:uppercase; letter-spacing:.06em; }
.rd-nav h3:first-child { margin-top:var(--space-2); }
.rd-nav a { display:block; padding:var(--space-2) var(--space-5); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:var(--fg); text-decoration:none; border-left:2px solid transparent; cursor:pointer; }
.rd-nav a:hover { color:var(--pick); }
.rd-nav a.on { color:var(--pick); font-weight:var(--bold); border-left-color:var(--pick); background:color-mix(in srgb, var(--pick) 8%, transparent); }
.rd-pick { display:none; }
.rd-main { overflow:auto; padding:var(--space-5) var(--space-5) calc(var(--space-5) * 2); min-width:0; container-type:inline-size; }
.rd-doc { max-width:46rem; margin:0 auto; line-height:var(--leading); }
.rd-doc h2 { margin:var(--space-3) 0 var(--space-2); font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; line-height:1.25; }
.rd-meta { display:flex; gap:var(--space-3); color:var(--dim); font-size:var(--text-m); margin:0 0 var(--space-5); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.rd-doc a { color:var(--pick); text-decoration:none; cursor:pointer; }
.rd-doc a:hover { text-decoration:underline; }
.rd-doc p { margin:var(--space-3) 0; }
.rd-doc ul, .rd-doc ol { margin:var(--space-3) 0; padding-left:var(--space-5); }
.rd-doc li { margin:var(--space-1) 0; }
.rd-doc li > p { margin:0; }
.rd-doc code, .rd-doc pre { font-family:var(--mono); font-size:var(--text-m); }
.rd-doc pre { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:var(--space-4); overflow:auto; margin:var(--space-3) 0; line-height:1.45; }
.rd-doc blockquote { margin:var(--space-3) 0; padding-left:var(--space-4); border-left:2px solid var(--line); color:var(--dim); }
.rd-table { overflow:auto; margin:var(--space-3) 0; }
.rd-doc table { border-collapse:collapse; font-size:var(--text-m); }
.rd-doc th, .rd-doc td { text-align:left; vertical-align:top; padding:var(--space-2) var(--space-4) var(--space-2) 0; border-bottom:1px solid var(--line); }
.rd-sub { margin:var(--space-3) 0 0; font-size:var(--text-m); font-weight:var(--bold); }
.rd-sec { margin-top:var(--space-5); border-top:1px solid var(--line); padding-top:var(--space-4); }
.rd-sec > h3 { margin:0; font-size:var(--text-l); }
.rd-sec > h3 button { font:inherit; color:var(--fg); background:none; border:0; padding:0; cursor:pointer; text-align:left; }
.rd-sec > h3 button:hover { color:var(--pick); }
.rd-sec > h3 span { color:var(--dim); display:inline-flex; width:1.2em; vertical-align:middle; }
.rd-sec > h3 span svg { width:12px; height:12px; transition:transform .15s ease-out; }
.rd-sec > h3 button[aria-expanded="true"] span svg { transform:rotate(90deg); }
.rd-fold { max-height:4lh; overflow:hidden; cursor:pointer; color:var(--dim); -webkit-mask-image:linear-gradient(to bottom, var(--fg) 50%, transparent); mask-image:linear-gradient(to bottom, var(--fg) 50%, transparent); }
.rd-fold pre { overflow:hidden; }
.rd-next { margin-top:var(--space-5); padding-top:var(--space-4); border-top:1px solid var(--line); display:flex; justify-content:space-between; gap:var(--space-3); white-space:nowrap; }
.rd-next span { overflow:hidden; text-overflow:ellipsis; }
.rd-none { color:var(--quiet); font-style:italic; }
@media (max-width: 640px) {
  .rd { grid-template-columns:minmax(0, 1fr); grid-template-rows:auto minmax(0, 1fr); }
  .rd-nav { display:none; }
  .rd-pick { display:block; padding:var(--space-4) var(--space-5) 0; }
  .rd-pick select { font:inherit; width:100%; padding:var(--space-3) var(--space-3); border:1px solid var(--control-line); border-radius:var(--radius); background:var(--control); color:var(--control-fg); }
}
`);

/** The page: contents on the left (a picker when narrow), the chapter beside them. */
export const Reader = ({ parts, open, onOpen, href, children }: { parts: Part[]; open?: string; onOpen(key: string): void; href?: string; children: ComponentChildren }) => {
  const shown = parts.filter((p) => p.entries.length > 0);
  const named = shown.length > 1 || (shown[0]?.title ?? "") !== "";
  return html`<div class="rd">
    <nav class="rd-nav">
      ${shown.map(
        (p) => html`${named && html`<h3 key=${`h:${p.title}`}>${p.title}</h3>`}${p.entries.map(
          (e) => html`<a key=${e.key} href=${href} class=${e.key === open ? "on" : ""} title=${e.hint ?? e.label} onClick=${(ev: Event) => (href ? undefined : ev.preventDefault(), onOpen(e.key))}>${e.label}</a>`,
        )}`,
      )}
    </nav>
    <div class="rd-pick">
      <select value=${open} onChange=${(e: any) => onOpen(e.currentTarget.value)}>
        ${shown.map((p) => html`<optgroup key=${p.title} label=${p.title || "Contents"}>${p.entries.map((e) => html`<option key=${e.key} value=${e.key}>${e.label}</option>`)}</optgroup>`)}
      </select>
    </div>
    <div class="rd-main">${children}</div>
  </div>`;
};

/** A chapter: its title, a line under it, its body, and the way on. */
export const Chapter = ({ title, meta, parts, open, onOpen, href, children }: { title: ComponentChildren; meta?: ComponentChildren; parts: Part[]; open?: string; onOpen(key: string): void; href?: string; children: ComponentChildren }) => {
  const { prev, next } = around(parts, open);
  const go = (e: Entry) => (ev: Event) => (href ? undefined : ev.preventDefault(), onOpen(e.key));
  return html`<div class="rd-doc">
    <h2>${title}</h2>
    ${meta && html`<div class="rd-meta">${meta}</div>`}
    ${children}
    <div class="rd-next">
      <span>${prev && html`<a href=${href} title=${prev.label} onClick=${go(prev)}>← ${prev.label}</a>`}</span>
      <span>${next && html`<a href=${href} title=${next.label} onClick=${go(next)}>${next.label} →</a>`}</span>
    </div>
  </div>`;
};

/** A section, folded to its first lines until opened; `short` starts it open, as does `opened`. */
export const Fold = ({ id, head, short, opened, preview, children }: { id: string; head: ComponentChildren; short?: boolean; opened?: boolean; preview?: ComponentChildren; children: ComponentChildren }) => {
  const [isOpen, setOpen] = useState(!!opened || !!short);
  useEffect(() => void (opened && setOpen(true)), [opened]);
  return html`<section class="rd-sec">
    <h3 id=${id}><button aria-expanded=${isOpen} onClick=${() => setOpen(!isOpen)}><span>${MARKS.fold()}</span>${head}</button></h3>
    ${isOpen ? children : html`<div class="rd-fold" onClick=${() => setOpen(true)}>${preview ?? children}</div>`}
  </section>`;
};
