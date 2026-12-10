/**
 * The docs plugin, page side: the Plugins view, read only. Like other apps'
 * plugin lists: one card per plugin as a person sees it (the plugins in one
 * folder are one), drawn as a row of the shared list (sdk/ui.ts): its status
 * in a word, its name and the line it declares (`about`), its switch;
 * opened, counts of what it adds, live where they can be (items of each kind
 * on the map, what it did in the newest run), each opening its list, and
 * what it declares it does outside the map (spec/effect.md).
 *
 * It lists the plugins a person can turn on or off (`listed`): what the view
 * and its switch stand on is left out while it runs. Problems come first,
 * and only when there are any; then one list per category the plugins
 * declare (`CATEGORIES`). A plugin's name opens its own page (page.ts),
 * where the wiring is too, folded. Every plugin's page still opens from the
 * links in another's row.
 *
 * The server's plugins come through `docs.read` (the bridge), the page's own
 * are read from the page's runtime the same way (read.ts).
 *
 * Composable: a card's title line is the slot `docs.card.head`, its body
 * `docs.card`, a plugin's page `docs.page`, all `many`, each fill given
 * `{ plugin, all }`. This plugin fills the body and the page; an on/off switch
 * goes in the head. After the cards, `docs.list` (`many`, each fill given
 * `{ all }`) holds what belongs to no card, such as the switch's kinds whose
 * plugin is gone; before them, `docs.top` (`many`, each fill given `{ all }`)
 * what adds to the list, such as giving the map a plugin.
 *
 * It invokes no action. What it opens it opens through `here` keys
 * (`find.query` for the Map, `here.run` for the context interface, `docs.plugin` for a
 * plugin's page), which are not actions. Its styles go when it unloads.
 */
import { h } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import htm from "htm";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { LoaderTree } from "../../spec/loader.ts";
import type { SlotDeclare, SlotFill, SlotRead } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Filter, Page as UiPage, Row, Status, useOpen as useOpenRows } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { byFolder, countsOf, listed, effectsMissing, failureOf, keptWords, LABEL, listsOf, matches, originWords, shows, stateWords, statusOf, troubled, undoTag, type Count, type Named, type Show } from "./cards.ts";
import { sections } from "./page.ts";
import { digest, failures, KEY, reference, Seen, type DocsRead, type Origin as Came, type PluginDoc } from "./read.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const HEAD = "docs.card.head";
export const BODY = "docs.card";
export const PAGE = "docs.page";
/** The list of cards, after its sections: what belongs to no card. */
export const LIST = "docs.list";
/** Before the cards: what adds to the list. */
export const TOP = "docs.top";
/** The plugin whose page is open. */
export const OPEN = "docs.plugin";
/** The page's query, which the Map draws (the find plugin's `here` key). */
const QUERY = "find.query";
/** This repository's root, as the page sees it: a plugin loaded from under it is built in. */
const ROOT = new URL("../../", import.meta.url).href;

const SHEET = sheet(`
.dk > h2 { font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; font-weight:var(--bold); margin:var(--space-3) 0 var(--space-2); }
.dk-intro { color:var(--dim); margin:0 0 var(--space-4); max-width:65ch; line-height:var(--leading); }
.dk-core { margin:var(--space-5) 0 var(--space-4); }
.dk-bar { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-3) var(--space-4); margin:0 0 var(--space-4); }
.dk-bar .ui-filter { margin:0; }
.dk-bar input { font:inherit; padding:var(--space-3) var(--space-4); border:1px solid var(--control-line); border-radius:var(--radius-control); background:var(--control); color:var(--control-fg); flex:1 1 16rem; min-width:0; box-sizing:border-box; }
.dk-bar input::placeholder { color:var(--dim); }
.dk-list { margin-top:var(--space-5); }
.dk-list > h3 { margin:0 0 var(--space-3); font-size:var(--text); font-weight:var(--bold); }
.dk-list > h3 span { color:var(--dim); font-weight:normal; margin-left:var(--space-3); font-size:var(--text-m); }
.dk-tag { font-size:var(--text-xs); color:var(--dim); font-weight:normal; margin-left:var(--space-2); }
.dk-none { color:var(--quiet); font-style:italic; }
.dk-lead.none { color:var(--quiet); font-style:italic; }
.dk-body > * + * { margin-top:var(--space-3); }
.dk-empty { color:var(--dim); padding:var(--space-5); }
.dk-warn { color:var(--failed); margin-top:2px; }
.dk-err { display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; }
.dk-fail { font-size:var(--text-s); }
.dk-fail .dk-dim { margin-top:2px; overflow-wrap:anywhere; }
.dk-origin { margin-top:var(--space-1); font-size:var(--text-xs); color:var(--quiet); }
.dk-fx { margin-top:var(--space-1); font-size:var(--text-s); overflow-wrap:anywhere; }
.dk-fx.none { color:var(--quiet); }
.dk-fx > div { margin-top:2px; }
.dk-undo { font-size:var(--text-xs); color:var(--dim); border:1px solid var(--line); border-radius:var(--radius); padding:0 var(--space-1); white-space:nowrap; }
.dk-undo.no { color:var(--failed); border-color:var(--failed); }
.dk-dim { color:var(--dim); }
.dk-counts { display:flex; flex-wrap:wrap; gap:2px var(--space-3); font-size:var(--text-s); }
.dk a, .dk-counts button { color:var(--pick); text-decoration:none; background:none; border:0; padding:0; font:inherit; cursor:pointer; }
.dk a:hover, .dk-counts button:hover { text-decoration:underline; }
.dk-counts button.on { color:var(--fg); }
.dk-open { margin:var(--space-1) 0 0; padding-left:var(--space-4); font-size:var(--text-s); }
.dk-page { max-width:50rem; }
.dk-page h2 { margin:var(--space-3) 0 var(--space-2); font-size:calc(var(--text-l) + 6px); letter-spacing:-0.015em; }
.dk-lead { color:var(--dim); line-height:var(--leading); margin:0 0 var(--space-4); max-width:65ch; }
.dk-sec { margin-top:var(--space-5); padding-top:var(--space-4); border-top:1px solid var(--line); }
.dk-sec h4 { display:inline; margin:0; font-size:var(--text-m); color:var(--dim); font-weight:var(--bold); }
.dk-sec > h4 { display:block; margin-bottom:var(--space-2); }
.dk-sec p { margin:var(--space-1) 0; }
.dk-sec summary { cursor:pointer; }
.dk-act { margin:var(--space-2) 0; }
.dk-table { border-collapse:collapse; }
.dk-table td { padding:2px var(--space-3) 2px 0; vertical-align:top; }
.dk-table td.num { text-align:right; font-variant-numeric:tabular-nums; }
.dk-table td:first-child { white-space:nowrap; }
.dk-page code, .dk-page pre { font-family:var(--mono); font-size:var(--text-s); }
.dk-page pre { white-space:pre-wrap; word-break:break-all; color:var(--dim); }
`);

const view: Plugin = {
  id: "docs",
  about: "Shows every plugin: what it is for and what it adds.",
  category: "views",
  inject: [KEY, "slot.declare", "slot.fill", "slot.read", "here.declare", "here.read", "here.set", "loader.tree"],
  apply(ctx: Context) {
    const server = ctx.get<DocsRead>(KEY);
    // Read only: each entry's id and state, so a card knows what turns it on and off.
    const loader = ctx.get<LoaderTree>("loader.tree");
    const slots = ctx.get<SlotRead>("slot.read");
    const declare = ctx.get<SlotDeclare>("slot.declare");
    const fill = ctx.get<SlotFill>("slot.fill");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    // When each of the page's failures was first seen: noted on every look.
    const seen = new Seen();
    ctx.get<HereDeclare>("here.declare").declare({ key: OPEN, scope: "page", doc: "The plugin whose page the Plugins view shows." });

    /** Sets a `here` key; a key nobody declared (its plugin isn't loaded) is let go. */
    const put = (key: string, value: string | undefined) => {
      try {
        set.set(key, value);
      } catch {
        // Nothing to show it on this page: the tab still opens.
      }
    };

    /** A plugin's name in words, as a person reads it: `books-dashboard` is "Books dashboard". */
    const named = (id: string) => id.charAt(0).toUpperCase() + id.slice(1).replace(/[-_]+/g, " ");

    /** A thing the view names, as a link to where it opens. */
    const Link = ({ to }: { to: Named }) => {
      if (to.plugin) return html`<a href="#docs" onClick=${() => put(OPEN, to.plugin)}>${to.title}</a>`;
      if (to.run) return html`<a href="#harness" onClick=${() => put(KEYS.run, to.run)}>${to.title}</a>`;
      if (to.query) return html`<a href="#map" onClick=${() => put(QUERY, to.query)} title=${`The Map on ${to.query}`}>${to.title}</a>`;
      if (to.view) return html`<a href=${`#${to.view}`}>${to.title}</a>`;
      return html`<span>${to.title}</span>`;
    };

    /** Its state when it needs the person (the row's line already says what it is for): a failure says what went wrong, when, and where to look. */
    const About = ({ plugin }: { plugin: PluginDoc }) => {
      const f = failureOf(plugin);
      return html`
        ${f
          ? html`<div class="dk-fail">
              <div class="dk-warn dk-err" title=${f.error}>Failed: ${f.error}</div>
              ${f.when && html`<div class="dk-dim" title=${plugin.failedAt}>${f.when}</div>`}
              ${f.look.length > 0 && html`<div class="dk-dim">Look at ${f.look.join("; ")}.</div>`}
            </div>`
          : (troubled(plugin) || plugin.stuck) && html`<div class="dk-warn">${stateWords(plugin)}</div>`}
        ${keptWords(plugin) && html`<div class="dk-warn dk-kept" title=${plugin.kept?.time}>${keptWords(plugin)}</div>`}
      `;
    };

    /** What it declares it does outside the map, on or off; none declared says so. */
    const Effects = ({ plugin }: { plugin: PluginDoc }) => {
      const missing = effectsMissing(plugin);
      return html`
        ${plugin.effects?.length
          ? html`<div class="dk-fx" title=${LABEL}>
              <span class="dk-dim">Outside the map:</span>
              ${plugin.effects.map(
                (e, i) => html`<div key=${i}>
                  ${e.does} <span class=${`dk-undo ${e.undo}`}>${undoTag(e)}</span>
                  <div class="dk-dim">${e.starts}${e.actions?.length ? ` Started by ${e.actions.join(", ")}.` : ""}</div>
                </div>`,
              )}
            </div>`
          : null}
        ${missing && html`<div class="dk-fx none" title=${LABEL}>${missing}</div>`}
      `;
    };

    /** Where it came from, at what commit or version, and when it last changed. */
    const Origin = ({ plugin }: { plugin: PluginDoc }) => {
      const words = originWords(plugin);
      return words ? html`<div class="dk-origin" title=${plugin.origin?.changed ?? ""}>${words}</div>` : null;
    };

    /** What it adds, as counts; a count opens its list, or goes where it points. */
    const Counts = ({ plugin, all }: { plugin: PluginDoc; all: PluginDoc[] }) => {
      const counts = countsOf(plugin, all);
      const [open, setOpen] = useState<string | undefined>(undefined);
      if (!counts.length) return null;
      const shown = counts.find((c) => c.key === open);
      const one = (c: Count) =>
        c.to
          ? html`<${Link} key=${c.key} to=${{ ...c.to, title: c.label }} />`
          : html`<button key=${c.key} class=${open === c.key ? "on" : ""} onClick=${() => setOpen(open === c.key ? undefined : c.key)}>${c.label}</button>`;
      return html`
        <div class="dk-counts">${counts.map(one)}</div>
        ${shown?.items && html`<ul class="dk-open">${shown.items.map((i, k) => html`<li key=${k}><${Link} to=${i} /></li>`)}</ul>`}
      `;
    };

    declare.declare({ name: HEAD, merge: "many", doc: "A plugin's card, its title line: each fill gets { plugin, all }." });
    declare.declare({ name: BODY, merge: "many", doc: "A plugin's card, its body: each fill gets { plugin, all }." });
    declare.declare({ name: PAGE, merge: "many", doc: "A plugin's own page, section by section: each fill gets { plugin, all }." });
    declare.declare({ name: TOP, merge: "many", doc: "Before the cards: what adds to the list, such as giving the map a plugin. Each fill gets { all }." });
    declare.declare({ name: LIST, merge: "many", doc: "The list of cards, after its sections: what belongs to no card. Each fill gets { all }." });
    fill.fill({ slot: BODY, name: "about", view: About as any });
    fill.fill({ slot: BODY, name: "effects", view: Effects as any });
    fill.fill({ slot: BODY, name: "counts", view: Counts as any });
    fill.fill({ slot: BODY, name: "origin", view: Origin as any });
    for (const [name, v] of sections(Link)) fill.fill({ slot: PAGE, name, view: v as any });

    const Fills = ({ name, plugin, all }: { name: string; plugin: PluginDoc; all: PluginDoc[] }) => {
      const [, tick] = useState(0);
      useEffect(() => slots.watch(name, () => tick((x) => x + 1)) as () => void, [name]);
      return html`${slots.fills(name).map((f) => html`<${f.view} key=${`${f.plugin}/${f.name}`} plugin=${plugin} all=${all} />`)}`;
    };
    /** What fills the list's end, or its top: each gets every card. */
    const ListFills = ({ all, slot = LIST }: { all: PluginDoc[]; slot?: string }) => {
      const [, tick] = useState(0);
      useEffect(() => slots.watch(slot, () => tick((x) => x + 1)) as () => void, [slot]);
      return html`${slots.fills(slot).map((f) => html`<${f.view} key=${`${f.plugin}/${f.name}`} all=${all} />`)}`;
    };

    /**
     * One plugin, one row: where it stands, its name and what it is for, its
     * switch (the head's fills); opened, the body's fills and its own page.
     */
    const Card = ({ plugin, all, open, onToggle }: { plugin: PluginDoc; all: PluginDoc[]; open: boolean; onToggle: () => void }) => {
      const st = statusOf(plugin);
      return html`<div data-plugin=${plugin.id}><${Row}
        wide
        open=${open}
        onToggle=${onToggle}
        status=${html`<${Status} tone=${st.tone}>${st.words}</${Status}>`}
        title=${html`<span title=${plugin.id}>${named(plugin.id)}</span>`}
        detail=${plugin.about ?? html`<span class="dk-none">It doesn't say what it is for.</span>`}
        aside=${html`<${Fills} name=${HEAD} plugin=${plugin} all=${all} />`}
      >
        <div class="dk-body">
          <${Fills} name=${BODY} plugin=${plugin} all=${all} />
          <div><${Button} link onClick=${() => put(OPEN, plugin.id)}>Its page</${Button}></div>
        </div>
      </${Row}></div>`;
    };

    /** One plugin's page. */
    const Page = ({ plugin, all }: { plugin: PluginDoc; all: PluginDoc[] }) => html`
      <div class="dk-page">
        <a href="#docs" onClick=${() => put(OPEN, undefined)}>All plugins</a>
        <h2>${plugin.id}</h2>
        <${Fills} name=${PAGE} plugin=${plugin} all=${all} />
      </div>
    `;

    const usePlugins = () => {
      const [docs, setDocs] = useState<PluginDoc[]>([]);
      useEffect(() => {
        let live = true;
        const read = async () => {
          const remote = await server.plugins().catch(() => [] as PluginDoc[]);
          const entries = loader.status();
          seen.note(failures(ctx.runtime, "page", entries));
          const own = reference(ctx.runtime, { side: "page", root: ROOT, slots, entries, tree: loader.tree(), seen: seen.at, log: "the browser's console" });
          // The page's own plugins come from this repository's folders: the server reads where from.
          const known = new Set(remote.filter((d) => d.origin).map((d) => d.folder));
          const ask = [...new Set(own.filter((d) => d.folder && d.builtIn !== false && !known.has(d.folder)).map((d) => d.folder!))];
          const got: Record<string, Came> = ask.length ? await server.origins(ask).catch(() => ({})) : {};
          for (const d of own) if (d.folder && got[d.folder]) d.origin = got[d.folder];
          if (live) setDocs(byFolder([...remote, ...own]));
        };
        void read();
        const stop = server.watch(() => void read());
        let last = digest(ctx.runtime);
        const timer = setInterval(() => {
          const now = digest(ctx.runtime);
          seen.note(failures(ctx.runtime, "page", loader.status()));
          if (now !== last) (last = now), void read();
        }, 1000);
        const tree = loader.watch(() => void read());
        return () => {
          live = false;
          clearInterval(timer);
          void stop();
          void tree();
        };
      }, []);
      return docs;
    };

    const useOpen = () => {
      const [v, setV] = useState<string | undefined>(here.get<string>(OPEN));
      useEffect(() => here.watch(OPEN, (c) => setV(typeof c.value === "string" ? c.value : undefined)) as () => void, []);
      return v;
    };

    /**
     * The Plugins view, as an app's add-ons page: what needs the person first, then the plugins added to this map,
     * each a row with its switch. The parts Archipelago is built from are folded under one link at the foot, with
     * their filter and search, as plumbing (guide/ui.md, "Useful first").
     */
    const View = () => {
      const docs = usePlugins();
      const opened = useOpen();
      const [q, setQ] = useState("");
      const [show, setShow] = useState<Show>("all");
      const [core, setCore] = useState(false);
      const rows = useOpenRows();
      const mine = useMemo(() => listed(docs), [docs]);
      const trouble = mine.filter((d) => shows(d, "trouble"));
      const added = mine.filter((d) => d.builtIn === false && !shows(d, "trouble"));
      const builtIn = mine.filter((d) => d.builtIn !== false && !shows(d, "trouble"));
      const lists = useMemo(() => listsOf(builtIn.filter((d) => shows(d, show) && matches(d, q))), [docs, q, show]);
      const count = (s: Show) => builtIn.filter((d) => shows(d, s)).length;
      const filters: [Show, string, number][] = [
        ["all", "All", builtIn.length],
        ["on", "On", count("on")],
        ["off", "Off", count("off")],
      ];
      const card = (d: PluginDoc) => html`<${Card} key=${d.id} plugin=${d} all=${docs} open=${rows.isOpen(d.id)} onToggle=${() => rows.toggle(d.id)} />`;
      const page = opened && docs.find((d) => d.id === opened);
      if (page) return html`<${UiPage}><div class="dk"><${Page} plugin=${page} all=${docs} /></div></${UiPage}>`;
      return html`<${UiPage}>
        <div class="dk">
          <h2>Plugins</h2>
          <p class="dk-intro">${
            !docs.length
              ? "Reading the plugins…"
              : added.length
                ? "What's added to this map, each a view for one problem. To add another, ask your agent to make or add one."
                : "Nothing is added yet. A plugin gives a problem a view of its own: your books, a shop, a project. To add one, ask your agent to make or add one for what you work on."
          }</p>
          <${ListFills} all=${docs} slot=${TOP} />
          ${trouble.length > 0 && html`<section class="dk-list trouble"><h3>Needs you</h3><div class="ui-list">${trouble.map(card)}</div></section>`}
          ${added.length > 0 && html`<section class="dk-list added"><h3>Added</h3><div class="ui-list">${added.map(card)}</div></section>`}
          ${builtIn.length > 0 &&
          html`<p class="dk-core"><${Button} link onClick=${() => setCore(!core)}>${core ? "Hide" : "Show"} the ${builtIn.length} parts Archipelago is built from</${Button}></p>`}
          ${core &&
          html`<div class="dk-bar">
              <${Filter} label="Show" items=${filters} value=${show} onPick=${setShow} />
              <input aria-label="Find a part" placeholder="Find a part, or what it does" value=${q} onInput=${(e: any) => setQ(e.currentTarget.value)} />
            </div>
            ${!lists.length && html`<div class="ui-list"><p class="dk-empty">No part ${q ? `matches “${q}”` : "here"}. ${[q && "Clear the search", show !== "all" && "show all"].filter(Boolean).join(" or ")}.</p></div>`}
            ${lists.map(
              (l) => html`<section key=${l.key} class=${`dk-list ${l.key}`}>
                <h3>${l.title}<span>${l.doc}</span></h3>
                <div class="ui-list">${l.docs.map(card)}</div>
              </section>`,
            )}
            <${ListFills} all=${docs} />`}
        </div>
      </${UiPage}>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = SHEET;
      document.head.append(style);
      return () => style.remove();
    });
    addUi(ctx);
    fill.fill({ slot: "center", name: "view", title: "Plugins", view: View });
  },
};

export default view;
