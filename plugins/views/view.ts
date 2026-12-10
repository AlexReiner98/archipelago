/**
 * The views plugin, page side: the view picker, in place of tabs. It lists
 * the views (pick.ts) from the fills in center and the `view` items in the
 * page's copy of the map, shows one (apply.ts), and draws:
 *
 * - in `top`: the page's name and one picker, the view shown. No tabs: the
 *   bar stays the same however many views there are.
 * - in `left`: every view in a list down the side, the one shown marked, as
 *   most apps list their sections. It folds away like any side.
 *
 * The picker and Ctrl+K open one list: the command line's (the command
 * plugin, `command.open`). The views are offered there through `find.offer`:
 * every view while nothing is typed, the one shown marked, and with words,
 * the views and items that hold them. The picker needs the command plugin.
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
import type { SlotArrange, SlotFill, SlotRead } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { MARKS, TOP } from "../../sdk/ui.ts";
import type { FindIndex, FindOffer } from "../find/index.ts";
import { SHOWN, shower } from "./apply.ts";
import { faded, FADE_STYLE } from "./fade.ts";
import { byHash, byUrl, firstView, groups, hashStep, plainName, search, sections, sources, TYPE, views, type Config, type From, type View } from "./pick.ts";

/** The command line's open state (the command plugin's `command.open`), read by name: a key, not an import. */
const COMMAND_OPEN = "command.open";

// htm ships CommonJS types; in the page its module export is the function itself.
const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const STYLE = sheet(`
.vw-name { display:flex; align-items:center; gap:var(--space-4); color:var(--fg); }
.vw-name b { font-weight:var(--bold); letter-spacing:-0.01em; }
.vw-name::after { content:""; width:1px; height:18px; background:var(--line); }
.vw-pick { display:flex; align-items:center; gap:var(--space-2); padding:var(--space-2) var(--space-3); margin-left:calc(var(--space-1) * -1); background:none; border:1px solid transparent; border-radius:var(--radius-control); font:inherit; color:var(--fg); cursor:pointer; }
.vw-pick:hover, .vw-pick[aria-expanded="true"] { background:color-mix(in srgb, var(--line) 45%, transparent); }
.vw-pick:focus-visible { outline:2px solid var(--pick); outline-offset:2px; }
.vw-pick .c { color:var(--dim); display:flex; align-self:center; }
.vw-pick .c svg { width:12px; height:12px; transform:rotate(90deg); transition:transform .15s ease-out; }
.vw-pick[aria-expanded="true"] .c svg { transform:rotate(-90deg); }
.vw-pick:hover .c { color:var(--fg); }
.vw-nav { display:flex; flex-direction:column; gap:var(--space-4); padding:var(--space-3) var(--space-2); overflow:auto; }
.vw-group { display:flex; flex-direction:column; gap:1px; }
.vw-group-title { padding:var(--space-2) var(--space-3) var(--space-1); color:var(--dim); font-size:var(--text-s); }
.vw-item { text-align:left; background:none; border:0; border-radius:var(--radius-control); padding:var(--space-2) var(--space-3); font:inherit; color:var(--fg); cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.vw-item:hover { background:color-mix(in srgb, var(--line) 45%, transparent); }
.vw-item[aria-current="page"] { background:color-mix(in srgb, var(--pick) 14%, transparent); font-weight:var(--bold); }
.vw-item:focus-visible { outline:2px solid var(--pick); outline-offset:-2px; }
.vw-pick kbd { font:var(--text-xs)/1 var(--mono); color:var(--dim); border:1px solid var(--line); border-radius:var(--radius); padding:1px 3px; margin-left:var(--space-2); }
`);

const views_: Plugin<Config> = {
  id: "views",
  about: "Pick a view, and the whole page changes to it.",
  category: "views",
  inject: ["slot.fill", "slot.read", "slot.arrange", "here.declare", "here.read", "here.set", "find.index", "find.offer", "loader.tree"],
  apply(ctx: Context, config: Config = {}) {
    const read = ctx.get<SlotRead>("slot.read");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    const index = ctx.get<FindIndex>("find.index");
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
    /** A view a person (or an agent through the URL) picks: faded into from the one shown (fade.ts). */
    const switchTo = (v: View) => faded(() => pick(v), config);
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
      faded(() => pick(v, named), config);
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

    /** The one control in the bar: the view shown, opening the command line on every view. */
    const Picker = () => {
      useList();
      const [open, setOpen] = useState(!!here.get(COMMAND_OPEN));
      useEffect(() => here.watch(COMMAND_OPEN, (c) => setOpen(!!c.value)) as () => void, []);
      const now = show.shown();
      return html`<button class=${`${TOP.start} vw-pick`} aria-expanded=${open} onClick=${() => set.set(COMMAND_OPEN, open ? undefined : true)}
        title="Go to a view or an item (Ctrl+K)">
        <span>${now?.title ?? "Views"}</span><span class="c">${MARKS.fold()}</span>
      </button>`;
    };

    /** Every view down the left side, grouped by where it came from as in the command line, the one shown marked. */
    const Nav = () => {
      const all = useList();
      const now = show.shown();
      const gs = groups(all);
      return html`<nav class="vw-nav" aria-label="Views">
        ${gs.map(
          (g) => html`<div class="vw-group" key=${g.title}>
            ${gs.length > 1 && html`<div class="vw-group-title" title=${g.from ? said(g.from) : "Built in: these come with Archipelago"}>${g.title}</div>`}
            ${sections(g.views)
              .flatMap((s) => s.views)
              .map((v) => html`<button class="vw-item" key=${v.id} aria-current=${v.id === now?.id ? "page" : undefined} title=${v.from ? said(v.from) : undefined} onClick=${() => switchTo(v)}>${v.title}</button>`)}
          </div>`,
        )}
      </nav>`;
    };

    /**
     * What a view's source says in a tooltip, and what more its box may do: run WebAssembly (spec/box.md, edition 25),
     * save files to the person's computer (edition 27).
     */
    const said = (from: From, wasm = !!from.wasm, download = !!from.download) =>
      `Added by the plugin ${from.name}${from.repo ? `, from ${from.repo}` : ""}${wasm ? ". It runs WebAssembly" : ""}${download ? ". It can save files to your computer" : ""}`;
    // The views in the command line: every one, grouped by where it came from and by section, while nothing
    // is typed (built in, then a group for each plugin that added views); else those the words find, each
    // added one naming its plugin.
    ctx.get<FindOffer>("find.offer").offer({
      of: "view",
      list: (words, limit) => {
        const now = show.shown();
        const state = (v: View) => (v.id === now?.id ? "shown" : v.home ? "home" : v.pinned ? "pinned" : undefined);
        if (words.length)
          return search(list(), words.join(" "))
            .slice(0, limit)
            .map((v) => ({
              key: `view:${v.id}`,
              title: v.title,
              hint: state(v) ?? (v.from ? plainName(v.from.name) : v.section?.title),
              ...(v.from ? { detail: said(v.from) } : {}),
              run: () => switchTo(v),
            }));
        return groups(list()).flatMap((g) =>
          sections(g.views)
            .flatMap((s) => s.views)
            .map((v) => ({
              key: `view:${v.id}`,
              title: v.title,
              hint: state(v) ?? v.section?.title,
              ...(v.from ? { detail: said(v.from) } : {}),
              group: g.from ? { title: g.title, note: g.from.repo ? `Added from ${g.from.repo}` : "Added", detail: said(g.from, g.views.some((x) => x.from?.wasm), g.views.some((x) => x.from?.download)) } : { title: g.title, detail: "Built in: these come with Archipelago" },
              run: () => switchTo(v),
            })),
        );
      },
    });
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE + FADE_STYLE;
      document.head.append(style);
      addEventListener("hashchange", fromHash);
      return () => {
        style.remove();
        removeEventListener("hashchange", fromHash);
      };
    });
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "top", name: "name", view: Name });
    fill.fill({ slot: "top", name: "picker", view: Picker });
    fill.fill({ slot: "left", name: "list", title: "Views", view: Nav });
    follow();
  },
};

export default views_;
