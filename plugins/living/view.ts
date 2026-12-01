/**
 * The living plugin, page side: loads the page half of each plugin whose
 * code is on the map, at the version the server runs, and follows the
 * server's switches (README, "A switch"). The fill "Living code" in center
 * shows each plugin, what runs of it and why the map's version doesn't.
 *
 * Opened with `?living=off`, the page loads none of that code and switches
 * don't wait for it: the way back in when a view hangs the page.
 *
 * A new version's views are drawn once out of sight before it is kept. One
 * that fails later says so in its place, and the server is told. What its
 * page keys held is kept through a switch.
 *
 * Injects living.pages, bridge.link, loader.entries, renderer.draws,
 * here.hold, action.invoke and slot.fill. It writes nothing itself: its buttons are actions.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import { UNDO } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { EntryPut, LoaderEntries, LoaderEntry } from "../../spec/loader.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { BridgeLink } from "../bridge/client.ts";
import { HOLD, type HereHold } from "../here/index.ts";
import { DRAWS, type Draws } from "../renderer/guard.ts";
import { PAGES, SERVED, type LivingPages, type PluginState, type Version } from "./state.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const STYLE = sheet(`
.lv { height:100%; overflow:auto; padding:var(--space-4); box-sizing:border-box; font-variant-numeric:tabular-nums; }
.lv-note { color:var(--dim); margin:0 0 var(--space-4); max-width:64ch; line-height:var(--leading); }
.lv-one { border:1px solid var(--line); border-radius:var(--radius); background:var(--panel); padding:var(--space-3) var(--space-4); margin-bottom:var(--space-3); max-width:720px; }
.lv-head { display:flex; flex-wrap:wrap; gap:var(--space-2) var(--space-4); align-items:baseline; }
.lv-head b { font-weight:var(--bold); }
.lv-head .sp { flex:1; }
.lv-dim { color:var(--dim); }
.lv-ok { color:var(--held); } .lv-bad { color:var(--failed); overflow-wrap:anywhere; } .lv-busy { color:var(--fire); }
.lv-rows { display:grid; grid-template-columns:auto 1fr; gap:var(--space-1) var(--space-4); margin:var(--space-3) 0 0; font-size:var(--text-s); }
.lv-rows dt { color:var(--dim); } .lv-rows dd { margin:0; min-width:0; overflow-wrap:anywhere; }
.lv-rows code { font-family:var(--mono); }
.lv button { font:inherit; background:none; border:1px solid var(--line); border-radius:var(--radius); color:var(--fg); padding:1px var(--space-3); cursor:pointer; }
.lv button:hover { border-color:var(--pick); color:var(--pick); }
`);

const textOf = (e: unknown) => String((e as Error)?.message ?? e);
const idsOf = (tree: LoaderEntry[]): string[] => tree.flatMap((e) => [e.id, ...idsOf(e.children ?? [])]);

/** Whether a page at this address runs living code. */
export const loadsAt = (search: string) => new URLSearchParams(search).get("living") !== "off";

/** Where a page loads a version's entries from. */
export const urlsOf = (name: string, v: Version): { id: string; url: string }[] => v.page.map((e) => ({ id: e.id, url: `${SERVED}${name}/${v.version}/${e.plugin}` }));

/** What the follower needs of the page. */
export interface FollowDeps {
  page: string;
  entries: LoaderEntries;
  served: Pick<LivingPages, "did">;
  /** Draws a plugin's views out of sight, given where its version's code is. Says why one can't. */
  draw(path: string): Promise<string | undefined>;
  /** Keeps what page keys hold until it is undone. */
  hold(): () => unknown;
  /** Once every key the server has said so far is here. */
  settled(): Promise<void>;
  import(url: string): Promise<unknown>;
  /** A module's address as the loader takes it. */
  resolve(path: string): string;
  changed(): void;
}

/**
 * Follows the server's states, one step at a time. It always takes the
 * newest: a page that was frozen skips the steps it missed, whose answers
 * the server no longer waits for.
 */
export function follower(d: FollowDeps) {
  const newest = new Map<string, PluginState>();
  /** The last step done of each plugin, so that a state told again does nothing. */
  const done = new Map<string, string>();
  /** What this page runs of each. */
  const runs = new Map<string, { version: string; ids: string[] }>();
  const problems = new Map<string, string>();
  /** Each plugin in a switch, and what lets go of what its page keys held. */
  const holds = new Map<string, () => unknown>();
  const letGo = (name: string) => {
    holds.get(name)?.();
    holds.delete(name);
  };
  let busy = false;
  let stopped = false;

  const clash = (name: string, v: Version): string | undefined => {
    const mine = new Set(runs.get(name)?.ids ?? []);
    const used = new Set(idsOf(d.entries.template()).filter((id) => !mine.has(id)));
    const bad = v.page.find((e) => used.has(e.id));
    return bad && `the page has an entry ${bad.id} already`;
  };

  /** Runs this version here, or none. Says why it couldn't; then none runs. */
  const load = async (name: string, v: Version | undefined): Promise<string | undefined> => {
    const now = runs.get(name);
    if (now?.version === v?.version) return undefined;
    const bad = v && clash(name, v);
    if (bad) return bad;
    const put: EntryPut[] = v ? urlsOf(name, v).map(({ id, url }) => ({ template: { id, plugin: d.resolve(url) }, now: { id, plugin: d.resolve(url) } })) : [];
    const ids = put.map((p) => p.now.id);
    const result = await d.entries.swap({ put, remove: (now?.ids ?? []).filter((id) => !ids.includes(id)) });
    if (!result.ok) return result.message;
    if (v) runs.set(name, { version: v.version, ids });
    else runs.delete(name);
    return undefined;
  };

  const one = async (s: PluginState): Promise<void> => {
    let error: string | undefined;
    try {
      if (s.phase === "checking") {
        error = clash(s.name, s.next!);
        if (!error) await Promise.all(urlsOf(s.name, s.next!).map((e) => d.import(d.resolve(e.url))));
      } else {
        // Its server half may serve keys that its page half waits for.
        await d.settled();
        const want = s.phase === "away" ? undefined : s.load;
        // Held until it is steady, so a version that is tried and put away changes nothing.
        if (want?.version !== runs.get(s.name)?.version && !holds.has(s.name)) holds.set(s.name, d.hold());
        const fresh = want && want.version !== runs.get(s.name)?.version;
        error = await load(s.name, want);
        // Two versions can't both run: what couldn't be replaced goes.
        if (error && want && runs.has(s.name)) error = (await load(s.name, undefined)) ?? (await load(s.name, want));
        if (!error && want && (s.phase === "trying" || (fresh && s.trial))) {
          error = await d.draw(`${SERVED}${s.name}/${want.version}/`);
          // The server goes back, and then so does this page. In its trial it stays until then: its views say what is wrong.
          if (error && s.phase === "trying") await load(s.name, undefined);
        }
        if (error) problems.set(s.name, error);
        else problems.delete(s.name);
        if (s.phase === "steady") letGo(s.name);
      }
    } catch (err) {
      error = textOf(err);
    }
    if (stopped) return;
    await Promise.resolve(d.served.did(d.page, s.name, s.n, s.phase, error ?? null)).catch(() => {});
    d.changed();
  };

  const work = async () => {
    if (busy) return;
    busy = true;
    try {
      for (let again = true; again && !stopped; ) {
        again = false;
        for (const [name, s] of newest) {
          const key = `${s.n} ${s.phase} ${s.load?.version ?? ""} ${s.next?.version ?? ""}`;
          if (done.get(name) === key) continue;
          done.set(name, key);
          again = true;
          await one(s);
        }
      }
    } finally {
      busy = false;
    }
  };

  return {
    heard(states: PluginState[]) {
      const here = new Set(states.map((s) => s.name));
      for (const s of states) newest.set(s.name, s);
      // One the server no longer names: nothing of it runs.
      for (const [name, s] of newest) if (!here.has(name)) newest.set(name, { name, n: s.n, phase: "steady", files: [] });
      return work();
    },
    version: (name: string) => runs.get(name)?.version,
    problem: (name: string) => problems.get(name),
    stop() {
      stopped = true;
      for (const name of [...holds.keys()]) letGo(name);
      const remove = [...runs.values()].flatMap((r) => r.ids);
      runs.clear();
      // Not waited for: this may be unloading in the loader's own turn.
      if (remove.length) void d.entries.swap({ remove }).catch(() => {});
    },
  };
}

/** What one plugin's line says: in words, and how it reads. */
export function statusOf(s: PluginState, here: string | undefined, problem: string | undefined, loads: boolean): { text: string; tone: "ok" | "bad" | "busy" } {
  if (s.phase === "checking") return { text: "checking the new version", tone: "busy" };
  if (s.phase === "away" || s.phase === "trying") return { text: "switching", tone: "busy" };
  if (!s.running) return { text: s.error ? "not running" : "off", tone: s.error ? "bad" : "busy" };
  if (!loads) return { text: "the server runs it; off in this page", tone: "busy" };
  if (s.load?.page.length && here !== s.running) return { text: problem ? "this page couldn't load it" : "this page is loading it", tone: problem ? "bad" : "busy" };
  if (s.error) return { text: "running an earlier version", tone: "bad" };
  if (s.view) return { text: "running, but a view can't draw", tone: "bad" };
  return { text: "running the map's version", tone: "ok" };
}

const living: Plugin = {
  id: "living",
  about: "Loads the page half of plugins whose code is on the map, and shows what runs of each.",
  effects: [{ does: "Runs saved code in this page, with the page's full rights.", starts: "When the server switches to a version, and when the page opens.", undo: "partly", note: "Undo brings the earlier code back. Anything the code did stays." }],
  inject: [PAGES, "bridge.link", "loader.entries", DRAWS, HOLD, "action.invoke", "slot.fill"],
  apply(ctx: Context) {
    const served = ctx.get<LivingPages>(PAGES);
    const link = ctx.get<BridgeLink>("bridge.link");
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const loads = loadsAt(location.search);
    const page = `p${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    let states: PluginState[] | undefined;
    const drawn = new Set<() => void>();
    const changed = () => drawn.forEach((on) => on());

    const draws = ctx.get<Draws>(DRAWS);
    const here = ctx.get<HereHold>(HOLD);
    const follow = follower({
      page,
      entries: ctx.get<LoaderEntries>("loader.entries"),
      served,
      draw: (path) => draws.draw(path),
      hold: () => here.hold(),
      settled: () => link.settled(),
      import: (url) => import(/* @vite-ignore */ url),
      resolve: (path) => new URL(path, location.origin).href,
      changed,
    });
    ctx.effect(() => () => follow.stop());
    draws.watch(({ code, fill, error }) => {
      if (!code.startsWith(SERVED)) return;
      const [name, version] = code.slice(SERVED.length).split("/");
      void Promise.resolve(served.failed(page, name!, version!, `${fill} couldn't draw: ${error}`)).catch(() => {});
    });
    served.watch(page, loads, (now) => {
      states = now;
      if (loads) void follow.heard(now).catch((err) => ctx.runtime.report(ctx.fiber, err));
      changed();
    });

    const One = ({ s }: { s: PluginState }) => {
      const [said, setSaid] = useState("");
      const run = (action: string, input: Json, reason: string, button: string) => {
        setSaid("…");
        void invoke.invoke({ action, input, reason, authority: { of: "human", basis: `clicked ${button} in Living code` } }).then(
          (out) => setSaid(out.ok ? "" : out.refused.message),
          (err) => setSaid(textOf(err)),
        );
      };
      const here = follow.version(s.name);
      const problem = follow.problem(s.name);
      const st = statusOf(s, here, problem, loads);
      const v = (x?: string) => (x ? html`<code title=${x}>${x.slice(0, 8)}</code>` : "none");
      return html`<section class="lv-one" data-living=${s.name}>
        <div class="lv-head">
          <b>${s.name}</b><span class=${`lv-${st.tone}`}>${st.text}</span><span class="sp"></span>
          ${s.elsewhere && s.map && html`<button title="It runs with full rights on this computer: read its code first" onClick=${() => run("living.allow", { plugin: s.name, version: s.map! }, `Let ${s.name} ${s.map!.slice(0, 8)} run on this computer`, "Allow here")}>Allow here</button>`}
          ${s.error && !s.elsewhere && s.map !== s.running && s.phase === "steady" && html`<button onClick=${() => run("living.retry", { plugin: s.name }, `Try ${s.name} again`, "Try again")}>Try again</button>`}
          ${s.undo && s.phase === "steady" && html`<button title=${`Take back ${s.undo}: its code, not what that code did`} onClick=${() => run(UNDO, { change: s.undo! }, `Undo the last save of ${s.name}`, "Undo last save")}>Undo last save</button>`}
        </div>
        <dl class="lv-rows">
          <dt>map</dt><dd>${v(s.map)}</dd>
          <dt>server</dt><dd>${v(s.running)}</dd>
          <dt>this page</dt><dd>${!loads ? "off (?living=off)" : s.load && !s.load.page.length ? "has no page half" : v(here)}</dd>
          <dt>files</dt><dd>${s.files.join(", ") || "none"}</dd>
          ${s.last && html`<dt>last switch</dt><dd>${s.last.ok ? "worked" : "went back"} in ${s.last.ms} ms · ${s.last.pages ? `${s.last.pages - s.last.late} of ${s.last.pages} open page${s.last.pages === 1 ? "" : "s"} started it` : "no page started it"}</dd>`}
          ${(s.error || s.view || problem) && html`<dt>problem</dt><dd class="lv-bad">${s.error ?? s.view ?? problem}</dd>`}
          ${said && html`<dt>asked</dt><dd>${said}</dd>`}
        </dl>
      </section>`;
    };

    const View = () => {
      const [, draw] = useState(0);
      useEffect(() => {
        const on = () => draw((n) => n + 1);
        drawn.add(on);
        return () => void drawn.delete(on);
      }, []);
      return html`<div class="lv">
        <p class="lv-note">Plugins whose code is on this map. A save switches the server and the open pages together, or neither.${!loads && " This page was opened with ?living=off, so none of their code runs in it."}</p>
        ${states?.map((s) => html`<${One} key=${s.name} s=${s} />`)}
        ${!states ? html`<p class="lv-dim">Reading…</p>` : !states.length && html`<p class="lv-dim">None yet. Save one with living.save, or node scripts/living.ts.</p>`}
      </div>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "view", title: "Living code", view: View });
  },
};

export default living;
