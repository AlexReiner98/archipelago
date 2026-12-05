/**
 * The document plugin, page side: the view "Document", in the region
 * `center`. It reads a part of the map as a document, the Guide's way
 * (reader.ts, which the Guide draws with too): contents on the left, one
 * section at a time, its parts folded to their first lines, previous and
 * next at the foot. Each section is an item with its note, what is part of
 * it beneath, work as a checklist (outline.ts says what goes where).
 *
 * - The sections are the view's `document.sections` (ids, in order), else
 *   the roots of its query (`find.query`). The one open is
 *   `document.open`, else the first.
 * - A title opens its item (`here.item`), the same page as anywhere else.
 * - It only shows, live: the map changes, the document follows.
 * - Printed, it is the whole document, every part open.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { Id, Json } from "../../spec/common.ts";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { Chapter, Fold, READER, Reader, type Part } from "./reader.ts";
import type { FindIndex } from "../find/index.ts";
import { mark } from "./marks.ts";
import { inline, parse, type Block, type Span } from "../item/note.ts";
import { outline, sections, workLine, type Node } from "./outline.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const QUERY = "find.query";
/** A view's sections, in order: item ids. */
export const SECTIONS = "document.sections";
/** The section open: an item id. */
export const OPEN = "document.open";
/** The most items a query's roots are read from. */
const LIMIT = 1000;

const STYLE = sheet(`
.dc { height:100%; }
.dc-note p { margin:var(--space-2) 0; }
.dc-note table { border-collapse:collapse; margin:var(--space-3) 0; font-size:var(--text-m); }
.dc-note th, .dc-note td { border-bottom:1px solid var(--line); padding:var(--space-2) var(--space-4) var(--space-2) 0; text-align:left; vertical-align:top; }
.dc-pic { display:block; margin:.8em 0 1em; text-align:center; }
.dc-pic a { display:inline-block; max-width:100%; cursor:zoom-in; }
.dc-pic img { display:block; box-sizing:border-box; max-width:100%; height:auto; border:1px solid var(--line); border-radius:var(--radius); }
.dc-cap { display:block; margin:.35em auto 0; color:var(--dim); font-size:var(--text-m); }
.dc-h { cursor:pointer; margin:var(--space-4) 0 var(--space-1); font-size:var(--text-l); }
.dc-h:hover { color:var(--pick); }
.dc-work { list-style:none; padding-left:0 !important; margin:var(--space-2) 0 var(--space-3); }
.dc-work li { margin:var(--space-1) 0; }
.dc-work .mk { display:inline-block; width:1.3em; }
.dc-work .t { cursor:pointer; }
.dc-work .t:hover { color:var(--pick); }
.dc-work .done { color:var(--dim); text-decoration:line-through; }
.dc-work .dc-work { margin-left:1.3em; }
.dc-empty { color:var(--dim); padding:40px 0; text-align:center; }
.dc-print { display:none; }
@media print {
  body * { visibility:hidden; }
  .dc-print, .dc-print * { visibility:visible; }
  .dc-print { display:block; position:absolute; left:0; top:0; color:#000; }
  .dc-print .rd-doc { max-width:none; break-after:page; }
  .dc-print .rd-next, .dc-print .rd-sec > h3 span { display:none; }
  .dc-h, .rd-sec > h3 { break-after:avoid; }
  .dc-pic { break-inside:avoid; }
}
`);

const document_: Plugin = {
  id: "document",
  about: "Read part of the map as one page, with its work as a checklist.",
  category: "views",
  inject: ["find.index", "here.declare", "here.read", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    ctx.get<HereDeclare>("here.declare").declare({ key: SECTIONS, scope: "page", doc: "The sections the Document view reads, in order: item ids." });
    ctx.get<HereDeclare>("here.declare").declare({ key: OPEN, scope: "page", doc: "The section the Document view has open: an item id." });

    const useHere = <T extends Json>(key: string): T | undefined => {
      const [v, setV] = useState<T | undefined>(here.get<T>(key));
      useEffect(() => here.watch(key, (c) => setV(c.value as T | undefined)) as () => void, [key]);
      return v;
    };
    const useIndex = () => {
      const [, tick] = useState(0);
      useEffect(() => index.watch(() => tick((x) => x + 1)) as () => void, []);
      return index;
    };

    const open = (id: Id) => set.set(KEYS.item, id);
    const base = (type: string) => index.type(type)?.base ?? type;
    const isWork = (n: Node) => base(n.row.type) === "work";
    const title = (id: Id) => {
      const r = index.item(id);
      return r ? String(r.fields.title ?? id) : undefined;
    };

    const Spans = ({ text }: { text: string }) =>
      inline(text, location.origin).map((s: Span) =>
        s.k === "t" ? s.text
        : s.k === "img" ? html`<span class="dc-pic"><a href=${s.src} target="_blank" rel="noopener" title="Open full size"><img src=${s.src} alt=${s.alt} loading="lazy" /></a>${s.alt ? html`<span class="dc-cap">${s.alt}</span>` : null}</span>`
        : s.k === "code" ? html`<code>${s.text}</code>`
        : s.k === "b" ? html`<b>${s.text}</b>`
        : s.k === "i" ? html`<i>${s.text}</i>`
        : s.k === "a" ? html`<a href=${s.href} target="_blank" rel="noopener noreferrer">${s.text}</a>`
        : title(s.id) ? html`<a class="t" onClick=${() => open(s.id)}>${s.text ?? title(s.id)}</a>` : (s.text ?? s.id),
      );
    const BlockView = ({ b }: { b: Block }) =>
      b.k === "p" ? html`<p><${Spans} text=${b.text} /></p>`
      : b.k === "ul" ? html`<ul>${b.items.map((t) => html`<li><${Spans} text=${t} /></li>`)}</ul>`
      : b.k === "ol" ? html`<ol>${b.items.map((t) => html`<li><${Spans} text=${t} /></li>`)}</ol>`
      : b.k === "quote" ? html`<blockquote><${Spans} text=${b.text} /></blockquote>`
      : b.k === "code" ? html`<pre>${b.text}</pre>`
      : html`<table><thead><tr>${b.head.map((c) => html`<th><${Spans} text=${c} /></th>`)}</tr></thead><tbody>${b.rows.map((r) => html`<tr>${r.map((c) => html`<td><${Spans} text=${c} /></td>`)}</tr>`)}</tbody></table>`;
    /** A note: its lead, and each of its own headings as a subheading. */
    const Note = ({ text }: { text: string }) => {
      if (!text.trim()) return null;
      const n = parse(text);
      return html`<div class="dc-note">
        ${n.lead.map((b) => html`<${BlockView} b=${b} />`)}
        ${n.sections.map((s) => html`<div class="rd-sub">${s.title}</div>${s.blocks.map((b) => html`<${BlockView} b=${b} />`)}`)}
      </div>`;
    };
    /** A note's first paragraph or so: what a folded part shows. */
    const Lead = ({ text }: { text: string }) => {
      const b = parse(text).lead[0];
      return b ? html`<div class="dc-note"><${BlockView} b=${b} /></div>` : null;
    };
    const noteOf = (n: Node) => (typeof n.row.fields.note === "string" ? n.row.fields.note : "");

    /** Work, and what is under it, as a checklist. */
    const Work = ({ nodes }: { nodes: Node[] }) => html`<ul class="dc-work">
      ${nodes.map((n) => {
        const t = index.type(n.row.type);
        const done = index.closed(n.row);
        const line = workLine(String(n.row.fields.title ?? n.row.id), noteOf(n));
        return html`<li key=${n.row.id}>
          <span class="mk">${mark(index.marks(), t, n.row.fields.status)}</span><span class=${`t${done ? " done" : ""}`} title="Open this item" onClick=${() => open(n.row.id)}><${Spans} text=${line} /></span>
          ${n.children.length > 0 && html`<${Work} nodes=${n.children} />`}
        </li>`;
      })}
    </ul>`;

    /** Parts under a heading: work gathered as a checklist where it falls, the rest as headings with their notes. */
    const runsOf = (nodes: Node[]) => {
      const runs: Node[][] = [];
      for (const c of nodes) {
        const last = runs[runs.length - 1];
        if (isWork(c) && last && isWork(last[0]!)) last.push(c);
        else runs.push([c]);
      }
      return runs;
    };
    const Parts = ({ nodes }: { nodes: Node[] }): unknown =>
      runsOf(nodes).map((run) => (isWork(run[0]!) ? html`<${Work} nodes=${run} />` : html`<${Section} n=${run[0]} />`));
    /** A part inside a part: its title as a heading, its note, its own parts. */
    const Section = ({ n }: { n: Node }): unknown => html`<div id=${`dc-${n.row.id}`}>
      ${h(`h${Math.min(5, n.depth + 2)}`, { class: "dc-h", title: "Open this item", onClick: () => open(n.row.id) }, String(n.row.fields.title ?? n.row.id))}
      <${Note} text=${noteOf(n)} />
      <${Parts} nodes=${n.children} />
    </div>`;
    /** A part of the open section: folded to its first lines, as the Guide's sections are. */
    const Part_ = ({ n, opened }: { n: Node; opened: boolean }) => {
      const note = noteOf(n);
      const short = !n.children.length && note.length <= 280;
      return html`<${Fold} id=${`dc-${n.row.id}`} head=${String(n.row.fields.title ?? n.row.id)} short=${short} opened=${opened} preview=${html`<${Lead} text=${note} />`}>
        <p><a title="Open this item" onClick=${() => open(n.row.id)}>Open its page</a></p>
        <${Note} text=${note} />
        <${Parts} nodes=${n.children} />
      </${Fold}>`;
    };
    /** One section of the document: its note, then its parts, work as a checklist. */
    const Body = ({ n, all }: { n: Node; all: boolean }) =>
      isWork(n)
        ? html`<${Note} text=${noteOf(n)} /><${Work} nodes=${n.children} />`
        : html`<${Note} text=${noteOf(n)} />
          ${runsOf(n.children).map((run) => (isWork(run[0]!) ? html`<${Work} nodes=${run} />` : html`<${Part_} key=${run[0]!.row.id} n=${run[0]} opened=${all} />`))}`;

    const View = () => {
      const idx = useIndex();
      const q = useHere<string>(QUERY) ?? "";
      const named = useHere<Id[]>(SECTIONS);
      const at = useHere<Id>(OPEN);
      const [printing, setPrinting] = useState(false);
      useEffect(() => {
        const on = () => setPrinting(true);
        const off = () => setPrinting(false);
        addEventListener("beforeprint", on);
        addEventListener("afterprint", off);
        return () => (removeEventListener("beforeprint", on), removeEventListener("afterprint", off));
      }, []);
      const src = { item: (id: Id) => idx.item(id), linksOf: (id: Id) => idx.linksOf(id), hidden: (r: { type: string; fields: Record<string, Json> }) => idx.closed(r as never) && base(r.type) !== "work" };
      const found = Array.isArray(named) && named.length ? [] : idx.run(q, LIMIT).items.map((r) => r.id);
      const nodes = outline(sections(Array.isArray(named) ? named : undefined, found, src), src);
      const shown = nodes.find((n) => n.row.id === at) ?? nodes[0];
      useEffect(() => void document.querySelector(".dc .rd-main")?.scrollTo(0, 0), [shown?.row.id]);
      if (!shown) return html`<div class="dc-empty">${idx.ready() ? "Nothing to read here." : "Reading the map…"}</div>`;
      const name = (n: Node) => String(n.row.fields.title ?? n.row.id);
      const parts: Part[] = [{ title: "Contents", entries: nodes.map((n) => ({ key: n.row.id, label: name(n) })) }];
      const go = (id: string) => set.set(OPEN, id);
      const meta = (n: Node) => html`<a title="Open this item" onClick=${() => open(n.row.id)}>Open its page</a>${n.children.length > 0 && html`<span>${n.children.length === 1 ? "1 part" : `${n.children.length} parts`}</span>`}`;
      return html`<div class="dc">
        <${Reader} parts=${parts} open=${shown.row.id} onOpen=${go}>
          <${Chapter} title=${name(shown)} meta=${meta(shown)} parts=${parts} open=${shown.row.id} onOpen=${go}>
            <${Body} key=${shown.row.id} n=${shown} all=${false} />
          </${Chapter}>
        </${Reader}>
        ${printing && html`<div class="dc-print">${nodes.map((n) => html`<div class="rd-doc" key=${n.row.id}><h2>${name(n)}</h2><${Body} n=${n} all=${true} /></div>`)}</div>`}
      </div>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = READER + STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "document", title: "Document", view: View });
  },
};

export default document_;
