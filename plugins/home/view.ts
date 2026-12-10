/**
 * The home plugin, page side: the view Home, the page's home. Everything on
 * the map in one list, as a mail app or a file browser opens on: a title,
 * its kind and its status per line, newest first, in Open and Closed tabs
 * as an issue tracker has them. The find line in the top bar narrows it
 * (find.query, the same terms); a line opens the item page at the right
 * (`here.item`).
 *
 * Injects find.index, here.read, here.set and slot.fill. It writes nothing.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { Json } from "../../spec/common.ts";
import type { HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Filter, Head, Page } from "../../sdk/ui.ts";
import { QUERY, type FindIndex, type Row } from "../find/index.ts";

// htm ships CommonJS types; in the page its module export is the function itself.
const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const VIEW = "home/view";
/** Lines shown at first, and added by Show more. */
export const PAGE = 50;

export type Show = "open" | "closed";

/** A type's name in words, without the plugin that defined it: `plants_plant` of plants → "Plant", `email.channel` → "Channel". */
export function kindOf(type: string, plugin?: string): string {
  const own = plugin && plugin !== type && /^[._-]/.test(type.slice(plugin.length)) && type.startsWith(plugin) ? type.slice(plugin.length + 1) : type;
  const w = (own.split(".").at(-1) ?? own).replace(/[_-]+/g, " ").trim();
  return w ? w[0]!.toUpperCase() + w.slice(1) : type;
}

/** The query for one tab: the find line's, with the tab's side unless it names one itself. */
export function tabQuery(query: string, show: Show): string {
  return /(^|\s)is:/.test(query) ? query : `${query} is:${show}`.trim();
}

/** Newest first: ids grow with time. */
export function newest(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** Items one tab reads at most from the page's index. */
const READ = 5000;

const STYLE = sheet(`
.hm-list { display:flex; flex-direction:column; border:1px solid var(--line); border-radius:var(--radius); overflow:hidden; }
.hm-line { display:grid; grid-template-columns:minmax(0, 1fr) 10rem 7rem; gap:var(--space-4); align-items:center; text-align:left; background:none; border:0; border-top:1px solid var(--line); padding:var(--space-3) var(--space-4); font:inherit; color:var(--fg); cursor:pointer; }
.hm-line:first-child { border-top:0; }
.hm-line:hover { background:color-mix(in srgb, var(--line) 45%, transparent); }
.hm-line[aria-current="true"] { background:color-mix(in srgb, var(--pick) 14%, transparent); }
.hm-line:focus-visible { outline:2px solid var(--pick); outline-offset:-2px; }
.hm-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.hm-kind, .hm-status { color:var(--dim); font-size:var(--text-s); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
@container (max-width: 560px) { .hm-line { grid-template-columns:minmax(0, 1fr) auto; } .hm-kind { display:none; } }
`);

const home: Plugin = {
  id: "home",
  about: "Home: everything on the map in one list, with the find line to narrow it.",
  category: "views",
  inject: ["find.index", "here.read", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const index = ctx.get<FindIndex>("find.index");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });

    const useHere = <T extends Json>(key: string): T | undefined => {
      const [v, setV] = useState<T | undefined>(here.get<T>(key));
      useEffect(() => here.watch(key, (c) => setV(c.value as T | undefined)) as () => void, [key]);
      return v;
    };

    const View = () => {
      const [, tick] = useState(0);
      useEffect(() => index.watch(() => tick((x) => x + 1)) as () => void, []);
      const query = (useHere<string>(QUERY) ?? "").trim();
      const item = useHere<string>(KEYS.item);
      const [show, setShow] = useState<Show>("open");
      const [limit, setLimit] = useState(PAGE);
      useEffect(() => setLimit(PAGE), [query, show]);

      if (!index.ready()) return html`<${Page}><${Head} title="Home"><p>Reading the map…</p></${Head}></${Page}>`;
      const open = index.run(tabQuery(query, "open"), READ).items;
      const closed = index.run(tabQuery(query, "closed"), READ).items;
      const own = /(^|\s)is:/.test(query);
      const found = own ? open : [...open, ...closed];
      const rows = newest(own ? open : show === "open" ? open : closed);
      const shown = rows.slice(0, limit);
      const kind = (r: Row) => kindOf(r.type, index.type(r.type)?.plugin);
      const status = (r: Row) => (typeof r.fields.status === "string" ? r.fields.status : "");
      const lead = !found.length
        ? query
          ? `Nothing matches “${query}”.`
          : "Nothing on the map yet. What you and your agents add shows here."
        : query
          ? `${found.length} ${found.length === 1 ? "item matches" : "items match"} “${query}”.`
          : `${found.length} ${found.length === 1 ? "item" : "items"} on the map. Find one with the line above, or open one below.`;

      return html`<${Page}>
        <${Head} title="Home"><p>${lead}</p></${Head}>
        ${found.length && !own
          ? html`<${Filter} label="Show" items=${[["open", "Open", open.length], ["closed", "Closed", closed.length]] as const} value=${show} onPick=${setShow} />`
          : null}
        ${shown.length
          ? html`<div class="hm-list" role="list">
              ${shown.map(
                (r) => html`<button class="hm-line" role="listitem" key=${r.id} aria-current=${r.id === item ? "true" : undefined} onClick=${() => set.set(KEYS.item, r.id)}>
                  <span class="hm-title">${typeof r.fields.title === "string" && r.fields.title ? r.fields.title : r.id}</span>
                  <span class="hm-kind">${kind(r)}</span>
                  <span class="hm-status">${status(r)}</span>
                </button>`,
              )}
            </div>`
          : found.length
            ? html`<p>None ${show === "open" ? "open" : "closed"}.</p>`
            : null}
        ${rows.length > limit ? html`<p><${Button} link onClick=${() => setLimit(limit + PAGE)}>Show ${Math.min(PAGE, rows.length - limit)} more</${Button}></p>` : null}
      </${Page}>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "view", title: "Home", view: View });
  },
};

export default home;
