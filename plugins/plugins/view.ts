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
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke, Outcome } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import { ACTIONS, type Given, type GivenPage, type Kind } from "../../spec/plugins.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Row, Status, Toast, type Tone } from "../../sdk/ui.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** The docs plugin's slot before the cards (plugins/docs/view.ts TOP). */
const TOP = "docs.top";
/** How often it reads again while it shows, ms. */
export const EVERY_MS = 3000;

/** A plugin given, in a word and a tone, as the row's status says it. */
export function stateOf(g: Given): { tone: Tone; words: string } {
  if (!g.on) return { tone: "off", words: "Taken off" };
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

/** What the Add line asks for, by the kinds the map takes. */
export function askFor(kinds: readonly Kind[]): string {
  const repo = kinds.includes("repository");
  const folder = kinds.includes("folder");
  return repo && folder ? "A repository's address, or a folder's whole path" : repo ? "A repository's address, https://github.com/owner/name" : "A folder's whole path";
}

const SHEET = sheet(`
.pg { margin:0 0 var(--space-5); }
.pg > h3 { margin:0 0 var(--space-3); font-size:var(--text); font-weight:var(--bold); }
.pg > h3 span { color:var(--dim); font-weight:normal; margin-left:var(--space-3); font-size:var(--text-m); }
.pg-add { display:flex; flex-wrap:wrap; gap:var(--space-3); align-items:center; margin:0 0 var(--space-3); }
.pg-add input { font:inherit; padding:var(--space-3) var(--space-4); border:1px solid var(--control-line); border-radius:var(--radius-control); background:var(--control); color:var(--control-fg); flex:1 1 22rem; min-width:0; box-sizing:border-box; }
.pg-add input::placeholder { color:var(--dim); }
.pg-from { font-family:var(--mono); font-size:var(--text-s); color:var(--dim); overflow-wrap:anywhere; }
.pg-detail { white-space:pre-wrap; overflow-wrap:anywhere; font-size:var(--text-s); color:var(--dim); max-height:10em; overflow:auto; }
.pg-detail.bad { color:var(--failed); }
.pg-acts { display:inline-flex; flex-wrap:wrap; gap:var(--space-2); align-items:center; }
@media (max-width: 40rem) {
  .pg .ui-row.wide > .ui-row-head { grid-template-columns:7.5rem minmax(0, 1fr) 1rem; }
  .pg .ui-row-aside { grid-column:1 / -1; grid-row:2; text-align:left; }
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
  inject: ["action.invoke", "slot.fill"],
  apply(ctx: Context, config: PluginsViewConfig = {}) {
    addUi(ctx);
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const call = (action: string, input: Json, reason: string): Promise<Outcome> =>
      invoke.invoke({ action, input, authority: { of: "human", basis: "the Plugins view" }, reason });
    const every = config.every ?? EVERY_MS;

    const Given = () => {
      const [page, setPage] = useState<GivenPage | undefined>();
      const [from, setFrom] = useState("");
      const [busy, setBusy] = useState(false);
      const [said, setSaid] = useState<{ text: string; undo?: string; bad?: boolean } | undefined>();
      const [n, again] = useState(0);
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
      const undo = async (change: string) => {
        const out = await call("history.undo", { change }, "Take back the change just made in the Plugins view");
        setSaid(out.ok ? { text: "Taken back." } : { text: out.refused.message, bad: true });
        again((x) => x + 1);
      };

      const row = (g: Given) => {
        const st = stateOf(g);
        const waits = g.on && g.state === "failed" && !!g.go;
        const failed = g.on && g.state === "failed" && !waits;
        return html`<div key=${g.id} data-given=${g.name}><${Row}
          wide
          status=${html`<${Status} tone=${st.tone}>${st.words}</${Status}>`}
          title=${g.name}
          detail=${html`<span class="pg-from">${g.from}</span>${g.on && g.detail && g.state !== "running" ? html`<div class=${`pg-detail${failed ? " bad" : ""}`}>${g.detail}</div>` : null}`}
          aside=${html`<span class="pg-acts">
            ${g.on && g.go ? html`<a class="pg-go" href=${g.go} target="_blank" rel="noopener">${goWordsOf(g)}<span aria-hidden="true"> ↗</span></a>` : null}
            ${g.on
              ? html`<${Button} link disabled=${busy} onClick=${() => act(g, ACTIONS.reload, "Reload", `Reloading ${g.name}.`)}>Reload</${Button}>
                  <${Button} link disabled=${busy} onClick=${() => act(g, ACTIONS.remove, "Take off", `Took ${g.name} off. What it added goes with it.`)}>Remove</${Button}>`
              : html`<${Button} link disabled=${busy} onClick=${() => add(g.from)}>Add again</${Button}>`}
          </span>`}
        /></div>`;
      };
      const on = page.items.filter((g) => g.on);
      const off = page.items.filter((g) => !g.on);
      return html`<section class="pg">
        <h3>Added to this map<span>${on.length ? `${on.length} running or on the way` : "From a repository or a folder"}</span></h3>
        <div class="pg-add">
          <input aria-label="Add a plugin" placeholder=${askFor(page.kinds)} value=${from} onInput=${(e: any) => setFrom(e.currentTarget.value)} onKeyDown=${(e: KeyboardEvent) => e.key === "Enter" && void add()} />
          <${Button} primary disabled=${busy} onClick=${() => add()}>Add</${Button}>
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
    ctx.get<SlotFill>("slot.fill").fill({ slot: TOP, name: "given", view: Given as any });
  },
};

export default view;
