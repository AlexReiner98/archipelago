/**
 * The plugins plugin, page side: giving the map a plugin from the Plugins
 * view (spec/plugins.md). A fill of the docs plugin's `docs.top`, before the
 * cards: one line to give a repository's address or a folder, and each
 * plugin given with how it is going ("Installing", "Running", "Failed: …"),
 * and Reload and Remove; one taken off, Add again. What was said of it (its
 * detail) shows until it runs. One that waits on a person (a `go`) says so
 * calmly, "Waiting on you", with the way on as the card's one button
 * (`goWords`), opened beside the map; coming back to the map's tab reads
 * again at once, so the card moves on by itself.
 *
 * Every change is an action (`plugins.add`, `plugins.reload`,
 * `plugins.remove`), and the foot says what happened, with Undo
 * (`history.undo`). It reads `plugins.list` when it opens and every few
 * seconds while it shows, and when the tab is shown again, as what runs the map says how each is going. A
 * map that takes none (no `kinds`, or no plugins plugin on the server)
 * shows nothing.
 *
 * When a plugin's source has a newer version than the one that runs (what
 * runs the map checks now and then and says so, `newest`), its row says it
 * plainly, "A newer version is available: 2222222, 3 h ago", is listed
 * first, and its Reload is the view's primary button; the top bar says
 * "Update for compliance" (or "2 plugin updates") on every view, one click
 * to here. The view only reads the map: what runs it checks the source.
 *
 * A plugin from a repository follows it by default: what runs the map
 * reloads it to each newer version by itself, so its row says "Updating to
 * 2222222" for the few seconds that takes, and only a plugin kept on its
 * version (or one an undo went back from) waits on the person. The row says
 * which it is under its version ("Updates by itself" or "Kept on this
 * version"), and one link button switches it (`plugins.follow`).
 *
 * Where the map takes plugins, Home ends with an "Add a plugin" tile (the
 * views plugin's `views.add`), so the way in is one click from where a
 * person starts, not only under Settings (Alex, 11 Dec 2026: "needs to be
 * super obvious"). It opens the Plugins view with the address field ready.
 */
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke, Outcome } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import { ACTIONS, shortVersion, type Given, type GivenPage, type Kind } from "../../spec/plugins.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Row, Status, Toast, TopItem, type Tone } from "../../sdk/ui.ts";
import { ago } from "../docs/cards.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** The docs plugin's slot before the cards (plugins/docs/view.ts TOP). */
const TOP = "docs.top";
/** Home's slot for the way to add a plugin (plugins/views/view.ts ADD). */
const HOME_ADD = "views.add";
/** The Plugins view, as `here.view` names it: the docs plugin's center fill. */
export const PLUGINS_VIEW = "docs/view";
/** How often it reads again while it shows, ms. */
export const EVERY_MS = 3000;
/** How often the top bar reads whether an update waits, ms: the map's own items, never the source. */
export const TOP_EVERY_MS = 60_000;

/** What a plugin with a newer version at its source says of it, in a line; nothing when there is none. */
export function newerWords(g: Given, now: number = Date.now()): string | undefined {
  if (!g.on || !g.newer || !g.newest) return undefined;
  if (g.update) return `Updating to ${shortVersion(g.newest.id)}${g.newest.at ? `, from ${ago(g.newest.at, now)}` : ""}`;
  return `A newer version is available: ${shortVersion(g.newest.id)}${g.newest.at ? `, ${ago(g.newest.at, now)}` : ""}`;
}

/** The version that runs, in a line: "Version 1111111, 3 days ago". */
export function runsWords(g: Given, now: number = Date.now()): string | undefined {
  return g.on && g.runs ? `Version ${shortVersion(g.runs.id)}${g.runs.at ? `, ${ago(g.runs.at, now)}` : ""}` : undefined;
}

/** A workspace's line: its files are on the map, and each write loads at once. Nothing for other plugins. */
export function workspaceWords(g: Given): string | undefined {
  if (!g.on || g.kind !== "workspace") return undefined;
  return "Files on this map · each write loads at once · undo takes one back";
}

/** Whether it follows its repository, in a few words: nothing for a plugin from a folder. */
export function followWords(g: Given): string | undefined {
  if (!g.on || g.follow === undefined) return undefined;
  return g.follow ? "Updates by itself" : "Kept on this version";
}

/** A newer version that waits on a person: one kept on its version, or one an undo went back from. */
const waits = (g: Given) => g.on && !!g.newer && !g.update;

/** What the top bar says when updates wait: "Update for compliance", "2 plugin updates"; nothing when none. */
export function updatesWords(given: readonly Given[]): string | undefined {
  const waiting = given.filter(waits);
  if (!waiting.length) return undefined;
  return waiting.length === 1 ? `Update for ${waiting[0]!.name}` : `${waiting.length} plugin updates`;
}

/** A plugin given, in a word and a tone, as the row's status says it. */
export function stateOf(g: Given): { tone: Tone; words: string } {
  if (!g.on) return { tone: "off", words: "Taken off" };
  if (g.state === "running" && g.update) return { tone: "todo", words: "Updating" };
  if (g.state === "running" && g.newer) return { tone: "todo", words: "Update available" };
  if (g.state === "running") return { tone: "done", words: "Running" };
  if (g.state === "failed" && g.go) return { tone: "todo", words: "Waiting on you" };
  if (g.state === "failed") return { tone: "bad", words: "Failed" };
  if (g.state === "stopped") return { tone: "off", words: "Stopped" };
  return { tone: "todo", words: g.state === "installing" ? "Installing" : "Waiting" };
}

/** What the button of a plugin that waits on a person says. */
export function goWordsOf(g: Given): string {
  return g.goWords?.trim() || "Let it go on";
}

/** What Home's Add a plugin tile says under its title, by the kinds the map takes. */
export function addFrom(kinds: readonly Kind[]): string {
  const repo = kinds.includes("repository");
  const folder = kinds.includes("folder");
  const from = repo && folder ? "From a GitHub repository or a folder" : repo ? "From a GitHub repository" : folder ? "From a folder on this computer" : "";
  if (!kinds.includes("workspace")) return from;
  return from ? `${from}, or a workspace on this map` : "A workspace on this map";
}

/** What the Add line asks for, by the kinds the map takes. */
export function askFor(kinds: readonly Kind[]): string {
  const repo = kinds.includes("repository");
  const folder = kinds.includes("folder");
  const ask = repo && folder ? "A repository's address, or a folder's whole path" : repo ? "A repository's address, https://github.com/owner/name" : folder ? "A folder's whole path" : "";
  if (!kinds.includes("workspace")) return ask;
  return ask ? `${ask}, or workspace:<name>` : "workspace:<name>";
}

const SHEET = sheet(`
.pg { margin:0 0 var(--space-5); }
.pg > h3 { margin:0 0 var(--space-3); font-size:var(--text); font-weight:var(--bold); }
.pg > h3 span { color:var(--dim); font-weight:normal; margin-left:var(--space-3); font-size:var(--text-m); }
.pg-add { display:flex; flex-wrap:wrap; gap:var(--space-3); align-items:center; margin:0 0 var(--space-3); }
.pg-add input { font:inherit; padding:var(--space-3) var(--space-4); border:1px solid var(--control-line); border-radius:var(--radius-control); background:var(--control); color:var(--control-fg); flex:1 1 22rem; min-width:0; box-sizing:border-box; }
.pg-add input::placeholder { color:var(--dim); }
.pg-from { font-family:var(--mono); font-size:var(--text-s); color:var(--dim); overflow-wrap:anywhere; }
.pg-version { font-size:var(--text-s); color:var(--dim); }
.pg-newer { font-size:var(--text-s); font-weight:var(--bold); }
.pg-newer span { font-weight:normal; color:var(--dim); }
a.pg-top { color:inherit; text-decoration:none; }
.pg-detail { white-space:pre-wrap; overflow-wrap:anywhere; font-size:var(--text-s); color:var(--dim); max-height:10em; overflow:auto; }
.pg-detail.bad { color:var(--failed); }
.pg-acts { display:inline-flex; flex-wrap:wrap; gap:var(--space-2); align-items:center; }
@media (max-width: 40rem) {
  .pg .ui-row.wide > .ui-row-head { grid-template-columns:7.5rem minmax(0, 1fr) 1rem; }
  .pg .ui-row-head > .ui-row-aside { grid-area:3 / 1 / 4 / -1; text-align:left; }
  .pg .ui-row-fold { grid-column:3; grid-row:1; }
}
.pg a { color:var(--pick); }
.pg a.pg-go { display:inline-block; color:var(--pick); background:none; border:1px solid var(--pick); border-radius:var(--radius-control); padding:var(--space-2) var(--space-4); text-decoration:none; white-space:nowrap; font-weight:var(--bold); }
.pg a.pg-go:hover { background:color-mix(in srgb, var(--pick) 10%, var(--bg)); }
`);

export interface PluginsViewConfig {
  /** How often to read again while it shows, ms. Default 3000. */
  every?: number;
}

const view: Plugin<PluginsViewConfig> = {
  id: "plugins",
  about: "Gives the map a plugin from the Plugins view, and shows how each one given is going.",
  category: "system",
  inject: ["action.invoke", "slot.fill", "here.set"],
  apply(ctx: Context, config: PluginsViewConfig = {}) {
    addUi(ctx);
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const call = (action: string, input: Json, reason: string): Promise<Outcome> =>
      invoke.invoke({ action, input, authority: { of: "human", basis: "the Plugins view" }, reason });
    const every = config.every ?? EVERY_MS;
    const set = ctx.get<HereSet>("here.set");
    /** Set by Home's tile: the Plugins view puts the cursor in the address field when it opens. */
    let focusAdd = false;
    /** The top bar's reads: run again after a change made here, so its mark goes with the update it named. */
    const reads = new Set<() => void>();

    const Given = () => {
      const [page, setPage] = useState<GivenPage | undefined>();
      const [from, setFrom] = useState("");
      const [busy, setBusy] = useState(false);
      const [said, setSaid] = useState<{ text: string; undo?: string; bad?: boolean } | undefined>();
      const [n, again] = useState(0);
      const field = useRef<HTMLInputElement>(null);
      const ready = !!page?.kinds.length;
      useEffect(() => {
        if (ready && focusAdd) (focusAdd = false), field.current?.focus();
      }, [ready]);
      useEffect(() => {
        let gone = false;
        const read = () =>
          call(ACTIONS.list, {}, "Show the plugins given to the map")
            .then((out) => !gone && setPage(out.ok ? (out.output as unknown as GivenPage) : undefined))
            .catch(() => {});
        void read();
        const timer = setInterval(() => document.visibilityState === "visible" && void read(), every);
        // Back from where a card's button led (another tab): read at once, not at the next tick.
        const back = () => document.visibilityState === "visible" && void read();
        document.addEventListener("visibilitychange", back);
        window.addEventListener("focus", back);
        return () => {
          gone = true;
          clearInterval(timer);
          document.removeEventListener("visibilitychange", back);
          window.removeEventListener("focus", back);
        };
      }, [n]);
      if (!page?.kinds.length) return null;

      const done = (out: Outcome, text: string) => {
        setBusy(false);
        if (!out.ok) return setSaid({ text: out.refused.message, bad: true });
        setSaid({ text, ...(out.committed ? { undo: out.committed.id } : {}) });
        again((x) => x + 1);
        for (const r of reads) r();
      };
      const add = async (source = from.trim()) => {
        if (!source) return setSaid({ text: `${askFor(page.kinds)}, then Add.`, bad: true });
        setBusy(true);
        const out = await call(ACTIONS.add, { from: source }, `Give the map the plugin at ${source}`);
        if (out.ok) setFrom("");
        done(out, out.ok ? `Added ${(out.output as unknown as Given).name}. It installs, then runs.` : "");
      };
      const act = async (g: Given, action: string, verb: string, text: string) => {
        setBusy(true);
        done(await call(action, { name: g.name }, `${verb} ${g.name} in the Plugins view`), text);
      };
      /** Reload, said as what it did: to which version, from which. */
      const reload = async (g: Given) => {
        setBusy(true);
        const out = await call(ACTIONS.reload, { name: g.name }, `Reload ${g.name} in the Plugins view${g.newer && g.newest ? `, to ${shortVersion(g.newest.id)}` : ""}`);
        const o = out.ok ? (out.output as unknown as { from?: string; to?: string }) : {};
        done(out, o.to && o.to !== o.from ? `Updating ${g.name}${o.from ? ` from ${o.from}` : ""} to ${o.to}.` : `Reloading ${g.name}.`);
      };
      /** Follow its repository, or keep the version that runs. */
      const follow = async (g: Given, on: boolean) => {
        setBusy(true);
        const out = await call(ACTIONS.follow, { name: g.name, follow: on }, on ? `Have ${g.name} update by itself in the Plugins view` : `Keep ${g.name} on the version that runs, in the Plugins view`);
        done(out, on ? `${g.name} updates by itself from now on.` : `${g.name} stays on this version until you reload it.`);
      };
      const undo = async (change: string) => {
        const out = await call("history.undo", { change }, "Take back the change just made in the Plugins view");
        setSaid(out.ok ? { text: "Taken back." } : { text: out.refused.message, bad: true });
        again((x) => x + 1);
        for (const r of reads) r();
      };

      /** The one row whose Reload is the screen's primary button: the first with a newer version. */
      const first = page.items.find(waits)?.id;
      const row = (g: Given) => {
        const st = stateOf(g);
        const newer = newerWords(g);
        const runs = runsWords(g);
        const follows = followWords(g) ?? workspaceWords(g);
        const waits = g.on && g.state === "failed" && !!g.go;
        const failed = g.on && g.state === "failed" && !waits;
        return html`<div key=${g.id} data-given=${g.name}><${Row}
          wide
          status=${html`<${Status} tone=${st.tone}>${st.words}</${Status}>`}
          title=${g.name}
          detail=${html`<span class="pg-from">${g.from}</span>${newer ? html`<div class="pg-newer">${newer}${g.newest?.words ? html`<span> · ${g.newest.words}</span>` : null}</div>` : null}${(runs && !newer) || follows ? html`<div class="pg-version">${[runs && !newer ? runs : "", follows ?? ""].filter(Boolean).join(" · ")}</div>` : null}${g.on && g.detail && g.state !== "running" ? html`<div class=${`pg-detail${failed ? " bad" : ""}`}>${g.detail}</div>` : null}`}
          aside=${html`<span class="pg-acts">
            ${g.on && g.go ? html`<a class="pg-go" href=${g.go} target="_blank" rel="noopener">${goWordsOf(g)}<span aria-hidden="true"> ↗</span></a>` : null}
            ${g.on
              ? html`<${Button} primary=${g.id === first} link=${g.id !== first} disabled=${busy} onClick=${() => reload(g)}>Reload</${Button}>
                  ${g.follow !== undefined ? html`<${Button} link disabled=${busy} onClick=${() => follow(g, !g.follow)}>${g.follow ? "Keep this version" : "Update by itself"}</${Button}>` : null}
                  <${Button} link disabled=${busy} onClick=${() => act(g, ACTIONS.remove, "Take off", `Took ${g.name} off. What it added goes with it.`)}>Remove</${Button}>`
              : html`<${Button} link disabled=${busy} onClick=${() => add(g.from)}>Add again</${Button}>`}
          </span>`}
        /></div>`;
      };
      // What needs the person first: those with a newer version waiting.
      const on = [...page.items.filter(waits), ...page.items.filter((g) => g.on && !waits(g))];
      const off = page.items.filter((g) => !g.on);
      return html`<section class="pg">
        <h3>Added to this map<span>${on.length ? `${on.length} running or on the way` : addFrom(page.kinds)}</span></h3>
        <div class="pg-add">
          <input ref=${field} aria-label="Add a plugin" placeholder=${askFor(page.kinds)} value=${from} onInput=${(e: any) => setFrom(e.currentTarget.value)} onKeyDown=${(e: KeyboardEvent) => e.key === "Enter" && void add()} />
          <${Button} primary=${!first} disabled=${busy} onClick=${() => add()}>Add</${Button}>
          ${page.help ? html`<a href=${page.help}>How to make one</a>` : null}
        </div>
        ${page.items.length > 0 && html`<div class="ui-list">${[...on, ...off].map(row)}</div>`}
        ${said && html`<${Toast} bad=${said.bad} onClose=${() => setSaid(undefined)}><span>${said.text}</span>${said.undo ? html`<${Button} link onClick=${() => undo(said.undo!)}>Undo</${Button}>` : null}</${Toast}>`}
      </section>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = SHEET;
      document.head.append(style);
      return () => style.remove();
    });
    /** Home's last tile, where the map takes plugins: one click to the Add line. */
    const AddTile = () => {
      const [kinds, setKinds] = useState<readonly Kind[]>([]);
      useEffect(() => {
        let gone = false;
        call(ACTIONS.list, { limit: 1 }, "See whether the map takes plugins")
          .then((out) => !gone && out.ok && setKinds((out.output as unknown as GivenPage).kinds))
          .catch(() => {});
        return () => void (gone = true);
      }, []);
      if (!kinds.length) return null;
      const open = () => ((focusAdd = true), set.set(KEYS.view, PLUGINS_VIEW));
      return html`<button class="vw-card vw-card-add" data-add-plugin onClick=${open}>
        <span class="vw-card-head"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" /></svg><b>Add a plugin</b></span>
        <span class="vw-card-about">${addFrom(kinds)}</span>
      </button>`;
    };

    /** The top bar, on every view: a mark when a plugin's source has a newer version, one click to the Plugins view. */
    const Updates = () => {
      const [words, setWords] = useState<string | undefined>();
      useEffect(() => {
        let gone = false;
        const read = () =>
          call(ACTIONS.list, {}, "See whether a plugin has a newer version")
            .then((out) => !gone && setWords(out.ok ? updatesWords((out.output as unknown as GivenPage).items) : undefined))
            .catch(() => {});
        void read();
        const timer = setInterval(() => document.visibilityState === "visible" && void read(), TOP_EVERY_MS);
        reads.add(read);
        return () => {
          gone = true;
          clearInterval(timer);
          reads.delete(read);
        };
      }, []);
      if (!words) return null;
      const open = (e: Event) => (e.preventDefault(), set.set(KEYS.view, PLUGINS_VIEW));
      return html`<a class="pg-top" href="#plugins" data-plugin-updates onClick=${open}><${TopItem} tone="todo" title="A newer version is ready: open Plugins to reload">${words}</${TopItem}></a>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: TOP, name: "given", view: Given as any });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "top", name: "updates", view: Updates as any });
    ctx.get<SlotFill>("slot.fill").fill({ slot: HOME_ADD, name: "add", view: AddTile as any });
  },
};

export default view;
