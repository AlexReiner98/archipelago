/**
 * The code plugin, page side: each script an agent ran with the code tool.
 *
 * The state and the list of scripts come from the action `code.scripts`
 * into the page key `code.scripts`, so a look or another view can read them
 * by name. The fill "Scripts" in center draws them from that key, and reads
 * the script that is open whole: its source, its calls on a time line, how
 * much of each limit it used, and its result or error. It also says when the
 * tool is off, or why it isn't available.
 *
 * It reads again when the exchange has news, and once a second while its
 * view is open. Its entry is off with the server's, and the switch on the
 * plugin's card turns them on together. It writes nothing.
 *
 * Injects action.invoke, action.list, exchange.watch, here.declare,
 * here.read, here.set and slot.fill.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke, ActionList } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { ExchangeWatch } from "../../spec/exchange.ts";
import { KEYS, type HereDeclare, type HereRead, type HereSet } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { READ, type Brief, type CodeState, type Script } from "./log.ts";
import { barOf, callOf, size, stateOf, took, usedOf } from "./words.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** The page key the state and the list are kept in. */
export const KEY = "code.scripts";
/** Events come in bursts: one read for those this close together, in ms. */
const TOGETHER = 250;

const STYLE = sheet(`
.cs { height:100%; display:flex; flex-direction:column; min-height:0; font-variant-numeric:tabular-nums; }
.cs-head { display:flex; flex-wrap:wrap; gap:var(--space-1) var(--space-4); align-items:baseline; padding:var(--space-2) var(--space-4); border-bottom:1px solid var(--line); }
.cs-head b { font-weight:var(--bold); }
.cs-dim { color:var(--dim); }
.cs-done { color:var(--held); } .cs-error, .cs-limit { color:var(--failed); } .cs-running { color:var(--fire); } .cs-stopped { color:var(--dim); }
.cs-body { flex:1; min-height:0; display:flex; flex-wrap:wrap; overflow:auto; align-content:flex-start; }
.cs-list { flex:1 1 220px; max-width:100%; margin:0; padding:var(--space-2) 0; list-style:none; }
.cs-list button { display:block; width:100%; text-align:left; background:none; border:0; padding:var(--space-1) var(--space-4); font:inherit; color:inherit; cursor:pointer; }
.cs-list button:hover { color:var(--pick); }
.cs-list button[aria-pressed="true"] { background:var(--lit); }
.cs-list span { display:block; font-size:var(--text-s); }
.cs-one { flex:999 1 420px; min-width:0; max-width:100%; box-sizing:border-box; padding:var(--space-3) var(--space-4) var(--space-5); border-left:1px solid var(--line); }
.cs-one h4 { margin:var(--space-4) 0 var(--space-1); font-weight:var(--bold); font-size:var(--text-s); color:var(--dim); }
.cs-one h4:first-child { margin-top:0; }
.cs-one pre { margin:0; padding:var(--space-2) var(--space-3); max-height:320px; overflow:auto; background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); font-family:var(--mono); font-size:var(--text-s); white-space:pre-wrap; overflow-wrap:anywhere; }
.cs-one pre.cs-error { color:var(--failed); }
.cs-call { display:grid; grid-template-columns:minmax(60px, 90px) minmax(60px, 1fr) minmax(90px, 130px); gap:var(--space-3); align-items:center; padding:2px 0; font-size:var(--text-s); }
.cs-call > :first-child { font-family:var(--mono); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cs-args { grid-column:2 / -1; color:var(--dim); font-family:var(--mono); font-size:var(--text-xs); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cs-args.cs-error { color:var(--failed); white-space:normal; overflow-wrap:anywhere; }
.cs-track { position:relative; height:10px; background:var(--panel); border-radius:var(--radius); }
.cs-bar { position:absolute; top:0; bottom:0; max-width:100%; border-radius:var(--radius); background:var(--held); }
.cs-bar.failed { background:var(--failed); } .cs-bar.running { background:var(--fire); } .cs-bar.waiting { background:var(--quiet); }
.cs-used { display:flex; flex-wrap:wrap; gap:var(--space-2) var(--space-5); font-size:var(--text-s); }
.cs-used .cs-track { height:4px; margin-top:2px; }
.cs-used .cs-bar { background:var(--pick); }
.cs-note { padding:var(--space-3) var(--space-4); max-width:64ch; line-height:var(--leading); }
.cs-link { background:none; border:0; padding:0; font:inherit; color:var(--pick); cursor:pointer; }
.cs-link:hover { text-decoration:underline; }
`);

/** The state on the page: what the server says, that the tool is off (nothing answers), or that the server can't be read. */
type Shown = CodeState | { state: "off" | "unread"; why: string };

const OFF: Shown = { state: "off", why: "The code tool is off on the server. Turn it off and on again with the switch on the code plugin's card, in Plugins." };

const view: Plugin = {
  id: "code",
  about: "Shows each script an agent ran with the code tool: its source, calls, limits, and result or error.",
  inject: ["action.invoke", "action.list", "exchange.watch", "here.declare", "here.read", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const actions = ctx.get<ActionList>("action.list");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    ctx.effect(() => ctx.get<HereDeclare>("here.declare").declare({ key: KEY, scope: "page", doc: "Whether the code tool can be used, its limits, and its latest scripts without their source (plugins/code). Not on the map." }));
    ctx.effect(() => () => set.set(KEY, undefined));

    /** The state now, with one script whole when its id is given. */
    const read = async (id?: string): Promise<Shown> => {
      if (!actions.list().some((a) => a.name === READ)) return OFF;
      const unread = (why: string): Shown => ({ state: "unread", why });
      return invoke.invoke<Json>({ action: READ, input: id ? { id } : {}, authority: { of: "human", basis: "looked at in the Scripts view" }, reason: "Show the code tool's scripts" }).then(
        (out) => (out.ok ? (out.output as unknown as Shown) : unread(out.refused.message)),
        () => unread("The scripts can't be read: the server didn't answer."),
      );
    };

    // Only the state and the list are shared: a script's source and result stay in the view that opened it.
    let asked = 0;
    const load = async (id?: string): Promise<Script | undefined> => {
      const mine = ++asked;
      const shown = await read(id);
      const { script, ...rest } = shown as CodeState;
      if (mine === asked && live) set.set(KEY, rest as unknown as Json);
      return script;
    };
    let live = true;
    ctx.effect(() => () => void (live = false));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void load();
      }, TOGETHER);
    };
    ctx.effect(() => () => clearTimeout(timer));
    ctx.effect(() => ctx.get<ExchangeWatch>("exchange.watch").watch({}, soon));
    ctx.effect(() => actions.watch(soon));
    void load();

    const One = ({ s }: { s: Script }) => {
      const over = s.state !== "running";
      const whole = s.ms ?? Math.max(0, ...s.calls.map((c) => c.at + (c.ms ?? 0)));
      return html`<div class="cs-one">
        <h4>Result</h4>
        ${s.result !== undefined && html`<pre>${s.result}</pre>`}
        ${s.error !== undefined && html`<pre class="cs-error">${s.error}</pre>`}
        ${!over && html`<div class="cs-running">Still running</div>`}
        <h4>Calls</h4>
        ${!s.calls.length && html`<div class="cs-dim">None</div>`}
        ${s.calls.map((c, i) => {
          const { left, wait, width } = barOf(c, whole);
          return html`<div class="cs-call" key=${i}>
            <span title=${c.tool}>${c.tool}</span>
            <span class="cs-track" title=${`Sent ${took(c.at)} into the script${c.waited ? `, then waited ${took(c.waited)} for its turn` : ""}`}>
              ${wait > 0 && html`<span class="cs-bar waiting" style=${{ left: `${left}%`, width: `${wait}%` }}></span>`}
              <span class=${`cs-bar ${c.state}`} style=${{ left: `${left + wait}%`, width: `${width}%` }}></span>
            </span>
            <span class=${c.state === "failed" ? "cs-error" : "cs-dim"}>${callOf(c, over)}</span>
            <span class="cs-args" title=${c.args}>${c.args}</span>
            ${c.error && html`<span class="cs-args cs-error">${c.error}</span>`}
          </div>`;
        })}
        ${s.said && html`<h4>What nodes said to the agent</h4><pre>${s.said}</pre>`}
        <h4>Script</h4>
        <pre>${s.source}</pre>
        <h4>Limits</h4>
        <div class="cs-used">
          ${usedOf(s).map((u) => html`<div key=${u.name}>${u.name} ${u.words}<div class="cs-track"><span class="cs-bar" style=${{ left: 0, width: `${Math.min(100, (u.used / u.limit) * 100)}%` }}></span></div></div>`)}
          <div class="cs-dim">time ${took(s.limits.time)} · heap ${s.limits.memory} MB · ${s.limits.together} call${s.limits.together === 1 ? "" : "s"} at once · ${size(s.limits.message)} a call</div>
        </div>
      </div>`;
    };

    const View = () => {
      const [shown, setShown] = useState<Shown | undefined>(here.get<Json>(KEY) as unknown as Shown | undefined);
      const [picked, setPicked] = useState<string | undefined>(undefined);
      const [script, setScript] = useState<Script | undefined>(undefined);
      useEffect(() => here.watch(KEY, (c) => setShown(c.value as unknown as Shown | undefined)) as () => void, []);
      const list: Brief[] = (shown as CodeState | undefined)?.scripts ?? [];
      const id = list.some((s) => s.id === picked) ? picked : list[0]?.id;
      useEffect(() => {
        let gone = false;
        // One read at a time, however slow the server is.
        let reading = false;
        const again = async () => {
          if (reading) return;
          reading = true;
          const got = await load(id);
          reading = false;
          if (!gone) setScript(got);
        };
        void again();
        const every = setInterval(() => void again(), 1000);
        return () => {
          gone = true;
          clearInterval(every);
        };
      }, [id]);

      if (!shown) return html`<div class="cs"><p class="cs-note cs-dim">Looking…</p></div>`;
      const state = shown as CodeState;
      const on = shown.state === "on";
      const word = { on: "on", unavailable: "not available", hosted: "not on hosted maps", off: "off", unread: "can't be read" }[shown.state];
      return html`<div class="cs">
        <div class="cs-head">
          <span><b>Code tool</b> <span class=${on ? "cs-done" : "cs-limit"}>${word}</span></span>
          ${on && html`<span title=${`It may call: ${state.allow.join(", ") || "nothing"}`}>can call <b>${state.tools.join(", ") || "nothing now"}</b></span>`}
          ${on && state.limits && html`<span class="cs-dim">${took(state.limits.time)} · ${state.limits.calls} calls · ${size(state.limits.output)} returned</span>`}
          ${on && html`<span class="cs-dim">${state.executor}</span>`}
          ${on && state.refused.last && html`<span class="cs-limit" title=${new Date(state.refused.last.time).toLocaleString()}>${state.refused.count} refused. Latest: ${state.refused.last.why}</span>`}
        </div>
        ${!on && html`<p class="cs-note">${shown.why}</p>`}
        ${on && !list.length && html`<p class="cs-note cs-dim">No scripts yet. Each one shows here as it runs.</p>`}
        ${list.length > 0 &&
        html`<div class="cs-body">
          <ul class="cs-list">
            ${list.map(
              (s) => html`<li key=${s.id}><button aria-pressed=${s.id === id} title=${s.time} onClick=${() => setPicked(s.id)}>
                ${new Date(s.time).toLocaleTimeString([], { hour12: false })} <b class=${`cs-${s.state}`}>${stateOf(s)}</b>
                <span class="cs-dim">${s.made} call${s.made === 1 ? "" : "s"}${s.ms === undefined ? "" : ` · ${took(s.ms)}`} · ${s.actor}</span>
              </button></li>`,
            )}
          </ul>
          ${script && script.id === id && html`<${One} key=${script.id} s=${script} />`}
        </div>`}
        ${on &&
        html`<p class="cs-note cs-dim">
          The latest ${state.keep} scripts are kept in memory only, so they go when the server restarts or the plugin reloads.
          ${script && script.id === id && html` <button class="cs-link" title=${script.run} onClick=${() => (set.set(KEYS.run, script.run), set.set(KEYS.view, "field/field"))}>Show this script's run on the Landscape</button>`}
        </p>`}
      </div>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "view", title: "Scripts", view: View });
  },
};

export default view;
