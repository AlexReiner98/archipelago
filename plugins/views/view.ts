/**
 * The views plugin, page side: which view shows. It lists the views
 * (pick.ts) from the fills in center and the `view` items in the page's
 * copy of the map, shows one (apply.ts), and draws, as most apps do:
 *
 * - in `top`: the page's name.
 * - in `left`: Home, then the views plugins added, grouped by plugin, and
 *   at the foot Settings and Help. Settings holds the views that run the
 *   map (plugins, roles, agents, history): opened, the list shows those
 *   with Back above them, as a settings screen does.
 * - in `center`, as Home: the plugins' views, one card each, and what to
 *   do when there are none (guide/ui.md, "Useful first"); last, where the
 *   map takes plugins, a tile to add one (`views.add`).
 *
 * The URL's hash names the view shown, so a link opens it. Home opens when
 * the hash names none. Each view picked is a history entry of its own, so the
 * browser's Back and Forward step through them. When something else sets
 * `here.view` (an agent, a link in a panel), the view of that kind shows.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { Id } from "../../spec/common.ts";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { LoaderTree } from "../../spec/loader.ts";
import type { SlotArrange, SlotDeclare, SlotFill, SlotRead } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Head, MARKS, Page, TOP } from "../../sdk/ui.ts";

/** Home's slot for the first step on a new map, such as connecting an AI tool: while it has a fill, that step leads. */
export const FIRST_STEP = "views.first";
/**
 * Home's slot for a view's card: a fill named as the view's own center fill, by the same plugin, draws a short
 * summary of it on its card (what needs the person, a figure or two). No buttons: the whole card opens the view.
 */
export const CARD = "views.card";
/**
 * Home's slot for the way to add a plugin: a tile after the cards (and under the words when there are none), drawn
 * as a card (`vw-card vw-card-add`). The plugins plugin fills it where the map takes plugins; elsewhere it is empty.
 */
export const ADD = "views.add";
import type { FindIndex } from "../find/index.ts";
import { SHOWN, shower } from "./apply.ts";
import { byHash, byUrl, cardFor, firstView, groups, hashStep, place, plainName, sections, sources, TYPE, views, type Config, type From, type View } from "./pick.ts";

// htm ships CommonJS types; in the page its module export is the function itself.
const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const STYLE = sheet(`
.vw-name { display:flex; align-items:center; gap:var(--space-4); color:var(--fg); }
.vw-name b { font-weight:var(--bold); letter-spacing:-0.01em; }
.vw-nav { display:flex; flex-direction:column; gap:var(--space-4); padding:var(--space-3) var(--space-2); overflow:auto; }
.vw-group { display:flex; flex-direction:column; gap:1px; }
.vw-group-title { padding:var(--space-2) var(--space-3) var(--space-1); color:var(--dim); font-size:var(--text-s); }
.vw-item { text-align:left; background:none; border:0; border-radius:var(--radius-control); padding:var(--space-2) var(--space-3); font:inherit; color:var(--fg); cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.vw-item:hover { background:color-mix(in srgb, var(--line) 45%, transparent); }
.vw-item[aria-current="page"] { background:color-mix(in srgb, var(--pick) 14%, transparent); font-weight:var(--bold); }
.vw-item:focus-visible { outline:2px solid var(--pick); outline-offset:-2px; }
.vw-nav { height:100%; box-sizing:border-box; }
.vw-foot { margin-top:auto; display:flex; flex-direction:column; gap:1px; border-top:1px solid var(--line); padding-top:var(--space-3); }
.vw-back { display:flex; align-items:center; gap:var(--space-2); color:var(--dim); }
.vw-back svg { width:12px; height:12px; transform:rotate(180deg); }
.vw-cards { margin-top:var(--space-5); display:grid; grid-template-columns:repeat(auto-fill, minmax(14rem, 1fr)); gap:var(--space-4); }
.vw-card { text-align:left; background:none; border:1px solid var(--line); border-radius:var(--radius); padding:var(--space-4); font:inherit; color:var(--fg); cursor:pointer; display:flex; flex-direction:column; gap:var(--space-1); }
.vw-card:hover { background:color-mix(in srgb, var(--line) 45%, transparent); }
.vw-card:focus-visible { outline:2px solid var(--pick); outline-offset:2px; }
.vw-card { gap:var(--space-3); }
.vw-card-head { display:flex; gap:var(--space-3); align-items:baseline; justify-content:space-between; }
.vw-card-head b { font-weight:var(--bold); font-size:var(--text-l); }
.vw-card-from, .vw-card-about { color:var(--dim); font-size:var(--text-s); }
.vw-card-body { display:flex; flex-direction:column; align-items:flex-start; gap:var(--space-2); }
.vw-card-body small { color:var(--dim); font-size:var(--text-s); }
.vw-card-add { border-style:dashed; }
.vw-card-add .vw-card-head { justify-content:flex-start; align-items:center; gap:var(--space-2); }
.vw-card-add .vw-card-head svg { width:14px; height:14px; flex:none; }
`);

const views_: Plugin<Config> = {
  id: "views",
  about: "Pick a view, and the whole page changes to it.",
  category: "views",
  inject: ["slot.declare", "slot.fill", "slot.read", "slot.arrange", "here.declare", "here.read", "here.set", "find.index", "loader.tree"],
  apply(ctx: Context, config: Config = {}) {
    const read = ctx.get<SlotRead>("slot.read");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    const index = ctx.get<FindIndex>("find.index");
    ctx.get<SlotDeclare>("slot.declare").declare({ name: FIRST_STEP, merge: "many", doc: "Home's first step on a new map, above the cards: what leads while it shows." });
    ctx.get<SlotDeclare>("slot.declare").declare({ name: CARD, merge: "many", doc: "A view's summary on its Home card: a fill named as the view's center fill, by its plugin. No buttons." });
    ctx.get<SlotDeclare>("slot.declare").declare({ name: ADD, merge: "many", doc: "Home's way to add a plugin: a tile after the cards, a button with the classes vw-card vw-card-add." });
    ctx.get<HereDeclare>("here.declare").declare({ key: SHOWN, scope: "page", doc: "The view shown: a view item's id, or a kind's (map, field)." });
    const show = shower(here, set, ctx.get<SlotArrange>("slot.arrange"), (err) => ctx.runtime.report(ctx.fiber, err));
    ctx.effect(() => () => show.stop());

    const parent = (id: Id) => {
      const up = index.linksOf(id).find((l) => l.type === "part_of" && l.from === id);
      const row = up && index.item(up.to);
      return row ? { id: row.id, title: String(row.fields.title ?? row.id) } : undefined;
    };
    // Where each view came from: read only, from the page's config tree (pick.ts `sources`).
    const loader = ctx.get<LoaderTree>("loader.tree");
    const list = (): View[] =>
      views(read.fills("center"), index.ready() ? index.run(`type:${TYPE}`, 200).items : [], parent, config, sources(loader.tree(), loader.status()));

    // Listeners: a list that changes.
    const heard = new Set<() => void>();
    const tell = () => heard.forEach((on) => on());

    /** Whether the view the page opened with has been settled: until then, here.view from the frame is not a pick. */
    let settled = false;
    /** Home was shown because nothing was picked: while so, home follows the list as plugins and items arrive. */
    let auto = false;
    /**
     * The view picked whose fill went away for a moment (its plugin reloading, a hot update): it stays
     * picked, with its hash, and shows again as soon as its fill is back. Only if it is still gone after
     * AWAY does home stand in, the hash kept, so a reload still opens it.
     */
    let away: string | undefined;
    const AWAY = 2000;
    let awayTimer: ReturnType<typeof setTimeout> | undefined;
    ctx.effect(() => () => clearTimeout(awayTimer));
    const pick = (v: View, chosen = true, keepHash = false) => {
      auto = !chosen;
      if (!keepHash) (away = undefined), clearTimeout(awayTimer);
      show.show(v);
      // Only a choice goes in the URL, as an entry of its own, so the browser's Back and Forward step through
      // the views picked. Home shown on its own leaves it bare, so a reload opens home again.
      const step = hashStep(location.hash, v.id, chosen, keepHash);
      if (step === "push") history.pushState(null, "", `#${v.id}`);
      else if (step === "clear") history.replaceState(null, "", location.pathname + location.search);
      tell();
    };
    /**
     * A view a person (or an agent through the URL) picks: shown at once, as the apps people know switch
     * (10 Dec 2026: a fade of the whole page read as a reload and took half a second). The side list and
     * the top bar stay still; a view that is still reading says so itself.
     */
    const switchTo = (v: View) => pick(v);
    /** How long the first view waits for home's own plugin before taking what there is. */
    const WAIT = 3000;
    let waited = false;
    const giveUp = setTimeout(() => ((waited = true), follow()), WAIT);
    ctx.effect(() => () => clearTimeout(giveUp));
    /** Looks again at what there is: the view the hash names, the one shown, else home. */
    const follow = () => {
      const all = list();
      if (!all.length) return;
      if (!settled) {
        // The hash's view, once it is there; else wait for it (its plugin may load after home's) and for home
        // itself, up to WAIT. Then home stands in, and the hash's view is held: away, shown when it comes.
        const first = firstView(all, location.hash, { ready: index.ready(), waited, ...(config.home ? { home: config.home } : {}) });
        if (!first) return;
        settled = true;
        if (first.held) {
          pick(first.pick, false, true);
          away = first.held;
        } else pick(first.pick, first.chosen);
        return;
      }
      const back = away ? byHash(all, `#${away}`) : undefined;
      if (back) return pick(back);
      const now = show.shown();
      const fresh = now && all.find((v) => v.id === now.id);
      const home = all.find((v) => v.home)!;
      if (now && !fresh && !auto) {
        // The view picked is gone for now: keep it, and its hash; home stands in only if it stays gone.
        if (away !== now.id) {
          away = now.id;
          clearTimeout(awayTimer);
          awayTimer = setTimeout(() => {
            if (!away || list().some((v) => v.id === away)) return;
            const wanted = away;
            pick(list().find((v) => v.home)!, false, true);
            away = wanted;
          }, AWAY);
        }
        tell();
      } else if (!fresh || (auto && home.id !== now?.id)) pick(home, false, !!away);
      else if (JSON.stringify(fresh) !== JSON.stringify(now)) pick(fresh, !auto); // an agent changed it
      else tell();
    };
    /** Whether a view's center fill is gone now, so whatever the frame shows stands in for it. */
    const standIn = (center: string | undefined) => !!center && !read.fills("center").some((f) => `${f.plugin}/${f.name}` === center);
    /** The hash changed under the page (Back, Forward, a link): show what it names, home for a bare one. */
    const fromHash = () => {
      const v = byUrl(list(), location.hash);
      if (!v || v.id === show.shown()?.id) return;
      const named = !!location.hash.slice(1);
      pick(v, named);
    };
    ctx.effect(() => read.watch("center", follow) as () => void);
    ctx.effect(() => index.watch(follow) as () => void);
    // Something else set here.view: show its kind, unless it is the shown view's own center.
    ctx.effect(
      () =>
        here.watch(KEYS.view, (c) => {
          // While the view picked is away, the frame shows another center fill for the moment: not a pick.
          if (!settled || away || typeof c.value !== "string" || c.value === show.shown()?.center) return;
          // The shown view's own fill is gone (its plugin reloading): the frame stands another fill in and says
          // so in here.view. That is not a pick; follow() holds the view away and brings it back.
          if (standIn(show.shown()?.center)) return;
          const kind = list().find((v) => v.kind && v.center === c.value);
          if (kind) pick(kind);
        }) as () => void,
    );

    const useList = () => {
      const [, tick] = useState(0);
      useEffect(() => {
        const on = () => tick((x) => x + 1);
        heard.add(on);
        return () => void heard.delete(on);
      }, []);
      return list();
    };

    const Name = () => html`<span class=${`${TOP.start} vw-name`}><b>Archipelago</b></span>`;

    /**
     * Down the left side: Home and the plugins' views, grouped by plugin; at the foot, Settings and Help. While a
     * settings view shows, the list is the settings views, with Back to Home above them.
     */
    const Nav = () => {
      const all = useList();
      const now = show.shown();
      const item = (v: View, title = v.title) =>
        html`<button class="vw-item" key=${v.id} aria-current=${v.id === now?.id ? "page" : undefined} title=${v.from ? said(v.from) : undefined} onClick=${() => switchTo(v)}>${title}</button>`;
      const settings = all.filter((v) => place(v) === "settings");
      const help = all.find((v) => place(v) === "help");
      const home = all.find((v) => v.home);
      if (now && place(now) === "settings")
        return html`<nav class="vw-nav" aria-label="Settings">
          ${home && html`<button class="vw-item vw-back" onClick=${() => switchTo(home)}>${MARKS.fold()} Back</button>`}
          <div class="vw-group"><div class="vw-group-title">Settings</div>${settings.map((v) => item(v))}</div>
        </nav>`;
      const added = groups(all.filter((v) => place(v) === "added"));
      return html`<nav class="vw-nav" aria-label="Views">
        <div class="vw-group">${home && item(home)}</div>
        ${added.map(
          (g) => html`<div class="vw-group" key=${g.title}>
            ${added.length > 1 && html`<div class="vw-group-title" title=${g.from ? said(g.from) : undefined}>${g.title}</div>`}
            ${sections(g.views)
              .flatMap((s) => s.views)
              .map((v) => item(v))}
          </div>`,
        )}
        <div class="vw-foot">
          ${settings[0] && html`<button class="vw-item" onClick=${() => switchTo(settings[0]!)}>Settings</button>`}
          ${help && item(help, "Help")}
        </div>
      </nav>`;
    };

    /** What a plugin says it is for (its `about`), for a card with no summary of its own. */
    const aboutOf = (plugin: string): string | undefined => {
      for (const f of ctx.runtime.fibers) if (f.plugin?.id === plugin && typeof f.plugin.about === "string") return f.plugin.about;
      return undefined;
    };

    /**
     * Home: the plugins' views, one card each, as a phone's home screen. A card is worth more than the side list's
     * line: it shows the view's own summary (`views.card`), else what its plugin is for. Home has no main button of
     * its own (guide/ui.md): only a first step on a new map leads (`views.first`), and the cards say what needs you.
     */
    const Home = () => {
      const all = useList();
      const added = all.filter((v) => place(v) === "added");
      const [, tick] = useState(0);
      useEffect(() => {
        const a = read.watch(FIRST_STEP, () => tick((x) => x + 1)) as () => void;
        const b = read.watch(CARD, () => tick((x) => x + 1)) as () => void;
        const c = read.watch(ADD, () => tick((x) => x + 1)) as () => void;
        return () => (a(), b(), c());
      }, []);
      const first = read.fills(FIRST_STEP).length > 0;
      const cards = read.fills(CARD);
      const Slot = read.Slot;
      if (!added.length)
        return html`<${Page}>
          <${Head} title="Home"><p>Nothing here yet. A plugin gives a problem a view of its own: your books, a shop, a project. ${first ? "Connect your AI, then ask it to make one for what you work on." : "Ask your agent to make one for what you work on."}</p></${Head}>
          <${Slot} name=${FIRST_STEP} />
          ${read.fills(ADD).length > 0 && html`<div class="vw-cards"><${Slot} name=${ADD} /></div>`}
        </${Page}>`;
      const card = (v: View) => {
        const Summary = cardFor(v, cards)?.view as unknown as (() => unknown) | undefined;
        // A box's fill is the frame plugin's: its about is the frame's, not the box's own plugin's (10 Dec 2026, hosted).
        const about = Summary || v.from?.box ? undefined : aboutOf(v.center.slice(0, v.center.indexOf("/")));
        return html`<button class="vw-card" key=${v.id} onClick=${() => switchTo(v)}>
          <span class="vw-card-head"><b>${v.title}</b>${v.from && plainName(v.from.name) !== v.title ? html`<span class="vw-card-from">${plainName(v.from.name)}</span>` : null}</span>
          ${Summary ? html`<span class="vw-card-body"><${Summary} /></span>` : about ? html`<span class="vw-card-about">${about}</span>` : null}
        </button>`;
      };
      return html`<${Page}>
        <${Head} title="Home"><p>Your plugins' views, and where each stands. Open one to work in it.</p></${Head}>
        <${Slot} name=${FIRST_STEP} />
        <div class="vw-cards">${added.map(card)}<${Slot} name=${ADD} /></div>
      </${Page}>`;
    };

    /**
     * What a view's source says in a tooltip, and what more its box may do: run WebAssembly (spec/box.md, edition 25),
     * save files to the person's computer (edition 27), open web pages in a new tab (edition 30).
     */
    const said = (from: From, wasm = !!from.wasm, download = !!from.download, links = !!from.links) =>
      `Added by the plugin ${from.name}${from.repo ? `, from ${from.repo}` : ""}${wasm ? ". It runs WebAssembly" : ""}${download ? ". It can save files to your computer" : ""}${links ? ". It can open web pages in a new tab" : ""}`;
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      addEventListener("hashchange", fromHash);
      return () => {
        style.remove();
        removeEventListener("hashchange", fromHash);
      };
    });
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "top", name: "name", view: Name });
    fill.fill({ slot: "left", name: "list", title: "Views", view: Nav });
    fill.fill({ slot: "center", name: "home", title: "Home", view: Home });
    addUi(ctx);
    follow();
  },
};

export default views_;
