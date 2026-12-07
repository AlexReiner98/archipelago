/**
 * The connect plugin, page side: the first moments of a new map.
 *
 * - While the map has no run, on a server that takes a token or serves its
 *   hook script (a hosted map), the next step: connect Claude Code. It fills
 *   Field's `field.empty` with the MCP line and the hooks for this server
 *   (`connect.setup`), each one line and copied whole with a click. A local
 *   map shows one line instead: "Connect Claude Code in <folder>", which
 *   connects the server's own checkout (`connect.here`, folders.ts), then "Connected" with a quiet "disconnect" (`connect.away`);
 *   where the server writes no files, the terminal command that writes
 *   nothing, when the checkout's mcp.json reaches this server. Where the
 *   server takes a token, "Make a token" asks for one (`connect.token`) and
 *   puts it in what is copied; the line on the page keeps it hidden.
 * - Whom a connected folder's runs act for, in words: "acts for you" (or
 *   the person who connected it), from `connect.folder`. Behind a host
 *   (`remote` in the setup), the card has a folder field: the person names a
 *   folder on their own computer and connects it, so its runs act for them.
 * - When the first run begins, a line in `over` says so, live, with the
 *   run's name: a click opens it in the harness view.
 * - On a guest map (the server's setup names `save`), a quiet "save" in
 *   `top` leads to where the guest signs up to keep it, and with `signin`
 *   a quiet "sign in" beside it, for someone who has an account.
 * - On a map behind a host's sign-in (the setup names `account`), a quiet
 *   "account" in `top` leads to the person's account page: signing out,
 *   tokens and connectors, their other maps.
 *
 * - On a connection's page (`item.more`), whom its sessions act for: its
 *   agent's lending, as `share.who` gives it to the person looking.
 *
 * Injects action.invoke, exchange.read, exchange.watch, here.read, here.set,
 * slot.fill. What it writes to the map is through actions: connecting and
 * disconnecting the folder, on the person's word.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import { runName, type RunInfo } from "../../spec/agent.ts";
import type { ExchangeRead, ExchangeWatch } from "../../spec/exchange.ts";
import type { HereRead, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Field, Notice, Status, TOP } from "../../sdk/ui.ts";
import { sends, TOKEN, withToken, type Setup } from "./setup.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const SETUP = "connect.setup";
const MAKE_TOKEN = "connect.token";
/** The folder actions (folders.ts; named here, the page imports no server code). */
const HERE = "connect.here";
const AWAY = "connect.away";
const FOLDER_STATE = "connect.folder";
/** Where a run opens: the harness view. */
const HARNESS = "harness/view";

const STYLE = sheet(`
.cn { width:min(600px, calc(100vw - 2 * var(--space-5))); display:flex; flex-direction:column; gap:var(--space-3); background:var(--panel); border:1px solid var(--line); border-radius:calc(var(--radius) + 4px); padding:var(--space-5); box-sizing:border-box; pointer-events:auto; text-align:left; }
.cn-head { display:flex; gap:var(--space-4); align-items:baseline; white-space:nowrap; color:var(--fg); }
.cn-head .t { font-weight:var(--bold); font-size:var(--text-l); flex:1; overflow:hidden; text-overflow:ellipsis; min-width:0; }
.cn-row { display:flex; gap:var(--space-4); align-items:baseline; white-space:nowrap; min-width:0; }
.cn-row .k { flex:none; width:3.5em; color:var(--dim); }
.cn-row .v { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; font-family:var(--mono); font-size:var(--text-m); color:var(--fg); }
.cn-row .v.off { color:var(--dim); }
.cn-copy { flex:none; font:inherit; font-size:var(--text-s); background:none; border:0; padding:0; color:var(--pick); cursor:pointer; }
.cn-copy:disabled { color:var(--dim); cursor:default; }
.cn-copy.done { color:var(--held); }
.cn-btn { flex:none; font:inherit; font-size:var(--text-s); background:var(--control); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:0 var(--space-3); cursor:pointer; }
.cn-wait { display:flex; gap:var(--space-4); align-items:baseline; color:var(--dim); white-space:nowrap; padding-top:var(--space-3); }
.cn-wait .k { width:3.5em; flex:none; }
.cn-here { max-width:calc(100vw - 2 * var(--space-5)); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-family:var(--mono); font-size:var(--text-s); color:var(--dim); user-select:all; pointer-events:auto; }
.cn-here-row { display:flex; gap:var(--space-4); align-items:baseline; white-space:nowrap; max-width:calc(100vw - 2 * var(--space-5)); pointer-events:auto; }
.cn-here-row > * { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.cn-local { display:flex; flex-direction:column; align-items:center; gap:var(--space-3); pointer-events:auto; }
.cn-sends { max-width:min(560px, calc(100vw - 2 * var(--space-5))); white-space:normal; color:var(--dim); font-size:var(--text-s); }
.cn-on { color:var(--dim); display:inline-flex; gap:var(--space-3); align-items:center; }
.cn-acts { padding:0 var(--space-4) var(--space-2); font-size:var(--text-s); color:var(--fg); }
.cn-remote { display:flex; flex-direction:column; gap:var(--space-3); padding-top:var(--space-3); }
.cn-mark::before { content:var(--glyph-circle-fresh); color:var(--mark-fresh); }
.cn-err { color:var(--failed); font-size:var(--text-s); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.cn-landed { position:fixed; left:50%; bottom:calc(var(--space-5) * 3); transform:translateX(-50%); max-width:calc(100vw - 2 * var(--space-5)); display:flex; gap:var(--space-4); align-items:baseline; white-space:nowrap;
  background:var(--panel); border:1px solid var(--line); border-radius:calc(var(--radius) + 2px); padding:var(--space-4) var(--space-5); align-items:center; }
.cn-landed .x { overflow:hidden; text-overflow:ellipsis; min-width:0; font-weight:var(--bold); }
.cn-save.ui-top-item.todo { color:var(--pick-fg); background:var(--pick); }
.cn-landed .f { flex:none; color:var(--dim); }
.cn-landed .m::before { content:var(--glyph-circle-moving); color:var(--mark-moving); }
.cn-landed .go { flex:none; color:var(--pick); cursor:pointer; }
.cn-landed .no { flex:none; color:var(--dim); cursor:pointer; }
`);

/** A run's name: its title, else its folder, else the start of its id. */
export { runName };

/** A text with the token hidden, for the line on the page. */
const hidden = (text: string, token: string | undefined) => text.replaceAll(TOKEN, token ? "••••••" : TOKEN);

const connectView: Plugin = {
  id: "connect",
  about: "Helps you connect Claude Code to a new map and see its first work.",
  category: "agents",
  effects: [
    { does: "Asks the host for an access token, and shows it once.", starts: "When you press Make a token, on a map whose host makes tokens for the page.", undo: "no" },
  ],
  inject: ["action.invoke", "exchange.read", "exchange.watch", "here.read", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const exchange = ctx.get<ExchangeRead>("exchange.read");
    const live = ctx.get<ExchangeWatch>("exchange.watch");
    const set = ctx.get<HereSet>("here.set");
    const here = ctx.get<HereRead>("here.read");

    /**
     * Whether the map has a run (undefined while reading), and the first run
     * that began while this page looked at a map with none: shared by both fills.
     */
    let had: boolean | undefined;
    let landed: RunInfo | undefined;
    /** What this server says to copy, and where a guest saves the map: read once. */
    let made: Setup | undefined;
    let failed: string | undefined;
    const subs = new Set<() => void>();
    const tell = () => subs.forEach((f) => f());
    exchange.runs({ limit: 1 }).then(
      (p) => ((had = p.items.length > 0), tell()),
      () => ((had = false), tell()),
    );
    invoke.invoke({ action: SETUP, input: {}, authority: { of: "human", basis: "opened the map" }, reason: "Show how to connect Claude Code" }).then(
      (o) => (o.ok ? (made = o.output as unknown as Setup) : (failed = o.refused.message), tell()),
      (e) => ((failed = String(e?.message ?? e)), tell()),
    );
    ctx.effect(() =>
      live.watch({ kinds: ["begin"] }, async (e) => {
        if (had) return;
        had = true;
        const p = await exchange.runs({ limit: 5 }).catch(() => undefined);
        landed = p?.items.find((r) => r.run === e.run) ?? { run: e.run, started: e.time } as RunInfo;
        tell();
      }),
    );
    const useFirst = () => {
      const [, tick] = useState(0);
      useEffect(() => {
        const f = () => tick((x) => x + 1);
        subs.add(f);
        return () => void subs.delete(f);
      }, []);
      return { had, landed, made, failed };
    };

    const Copy = ({ text, off }: { text: string; off?: boolean }) => {
      const [done, setDone] = useState(false);
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          // No clipboard here (not a secure page): the whole text is in the line's tooltip.
        }
      };
      return done ? html`<${Status} tone="done">Copied</${Status}>` : html`<${Button} link disabled=${off} onClick=${copy}>Copy</${Button}>`;
    };

    type Folder = { connected: boolean; writes: boolean; acts_for_name?: string; acts_for_you?: boolean };
    /** Whom a connected folder's runs act for, in words. */
    const forWhom = (f: Folder | null | undefined) => (f?.connected && f.acts_for_name ? (f.acts_for_you ? "you" : f.acts_for_name) : undefined);
    const readFolder = (folder?: string) =>
      invoke.invoke<Folder>({ action: FOLDER_STATE, input: folder ? { folder } : {}, authority: { of: "human", basis: "opened the map" }, reason: "Whether this folder is connected" }).then(
        (o) => (o.ok ? o.output : null),
        () => null,
      );

    /**
     * A local map's one line: "connect this folder" (connect.here, an action: history shows it, undo takes it
     * back), "connected" once it is, or, where the server writes no files, the terminal command that writes nothing.
     */
    const Here = ({ setup }: { setup: Setup }) => {
      const [state, setState] = useState<Folder | null | undefined>(undefined);
      const [err, setErr] = useState<string | undefined>(undefined);
      const name = setup.folder!.split(/[\\/]/).filter(Boolean).pop();
      useEffect(() => void readFolder().then(setState), []);
      const act = async (action: string, basis: string) => {
        const o = await invoke.invoke({ action, input: {}, authority: { of: "human", basis }, reason: action === HERE ? `Connect Claude Code in ${name}` : `Disconnect Claude Code in ${name}` });
        if (o.ok) setState(await readFolder()), setErr(undefined);
        else setErr(o.refused.message);
      };
      const who = forWhom(state);
      if (state === undefined) return null;
      if (state?.writes) {
        return html`<div class="cn-local"><div class="cn-here-row">
          ${state.connected
            ? html`<span class="cn-on" title=${`New Claude Code sessions in ${setup.folder} report here, from a terminal or the desktop app. Its settings stay out of git.${who ? ` They act for ${who}: they see and do what ${who === "you" ? "you" : "they"} may, no more.` : ""}`}><${Status} tone="done">Connected</${Status}> Start a new Claude Code session in ${name}${who ? ` · acts for ${who}` : ""}</span>
                <${Button} link onClick=${() => act(AWAY, "clicked disconnect on the page")}>Disconnect</${Button}>`
            : html`<${Button} primary onClick=${() => act(HERE, "clicked connect on the page")}>Connect Claude Code in ${name}</${Button}>`}
        </div>${err && html`<${Notice} bad>${err}</${Notice}>`}${!state.connected && html`<div class="cn-sends">${sends(setup.hookUrl)}</div>`}</div>`;
      }
      // The server writes no files (npm run dev): the one session that writes nothing.
      return setup.session
        ? html`<div class="cn-local">
            <div class="cn-here" title=${`Run this in ${setup.folder}. It starts a Claude Code session that reports here, and leaves your own settings alone.`}>${setup.session}</div>
            <div class="cn-sends">${sends(setup.hookUrl)}</div>
          </div>`
        : null;
    };

    /**
     * Behind a host: a folder on the person's own computer, named and connected (connect.here, an action: history
     * shows it, undo takes it back). Its runs then act for them; a run in a folder they didn't connect acts for no one.
     */
    const Remote = () => {
      const [folder, setFolder] = useState("");
      const [done, setDone] = useState<Folder | null>(null);
      const [err, setErr] = useState<string | undefined>(undefined);
      const name = (f: string) => f.split(/[\\/]/).filter(Boolean).pop() ?? f;
      const go = async () => {
        const o = await invoke.invoke({ action: HERE, input: { folder: folder.trim() }, authority: { of: "human", basis: "named a folder on the page" }, reason: `Connect Claude Code in ${name(folder.trim())}` });
        if (!o.ok) return setErr(o.refused.message);
        setErr(undefined);
        setDone(await readFolder(folder.trim()));
      };
      const who = forWhom(done);
      return html`<div class="cn-remote">
        ${who
          ? html`<span class="cn-on" title="Sessions started in this folder, with the lines above, report here. They see and do what you may, no more."><${Status} tone="done">Connected</${Status}> ${name(folder)} · acts for ${who}</span>`
          : html`<${Field} label="Your folder" hint="A folder on your computer. Its Claude Code sessions act for you; sessions elsewhere act for no one.">
              ${(id: string) => html`<input id=${id} value=${folder} placeholder="C:\\Users\\me\\project" onInput=${(e: Event) => setFolder((e.target as HTMLInputElement).value)} />`}
            </${Field}>
            <div><${Button} primary disabled=${!folder.trim()} onClick=${go}>Connect this folder</${Button}></div>`}
        ${err && html`<${Notice} bad>${err}</${Notice}>`}
      </div>`;
    };

    /** The next step on a map with no run: the MCP line, the hooks, and the wait for the first run. */
    const Connect = () => {
      const { had, made: setup, failed } = useFirst();
      const [token, setToken] = useState<string | undefined>(undefined);
      const [tokenErr, setErr] = useState<string | undefined>(undefined);
      const err = tokenErr ?? failed;
      if (had !== false || !setup) return null;
      // A local map: this checkout's own folder, connected from here (connect.here), or the terminal command.
      if (!(setup.token || setup.install)) return setup.folder ? html`<${Here} setup=${setup} />` : null;
      const make = async () => {
        if (setup?.tokenAt) {
          // The host keeps tokens: ask it, on this origin, with this page's cookie.
          try {
            const r = await fetch(setup.tokenAt, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "claude-code" }) });
            const out = (await r.json().catch(() => ({}))) as { token?: unknown; error?: unknown };
            if (r.ok && typeof out.token === "string") setToken(out.token);
            else setErr(typeof out.error === "string" ? out.error : `No token came back (${r.status}).`);
          } catch (e) {
            setErr(String((e as Error)?.message ?? e));
          }
          return;
        }
        const o = await invoke.invoke<{ token: string }>({ action: MAKE_TOKEN, input: { name: "claude-code" }, authority: { of: "human", basis: "asked for a token on the page" }, reason: "A token for Claude Code" });
        if (o.ok && typeof o.output?.token === "string") setToken(o.output.token);
        else setErr(o.ok ? "No token came back." : o.refused.message);
      };
      const needs = !!setup?.token && !token;
      const mcp = setup ? withToken(setup.mcp, token) : "";
      const hooks = setup ? withToken(setup.install ?? setup.hooks, token) : "";
      return html`<div class="cn">
        <div class="cn-head">
          <span class="t" title="Then each Claude Code session reports here, and can read and change the map.">Connect Claude Code</span>
          ${needs && html`<${Button} primary onClick=${make}>Make a token</${Button}>`}
        </div>
        ${setup && html`
          <div class="cn-row" title=${`Run this in a terminal. It lets Claude Code read and change the map:\n${hidden(setup.mcp, token)}`}>
            <span class="k">Map tools</span><span class=${`v${needs ? " off" : ""}`}>${hidden(setup.mcp, token)}</span><${Copy} text=${mcp} off=${needs} />
          </div>
          ${setup.install
            ? html`<div class="cn-row" title=${`Run this in a terminal. It adds to ~/.claude/settings.json, and keeps what is there, so each session reports to\n${setup.hookUrl}`}>
                <span class="k">Reporting</span><span class=${`v${needs ? " off" : ""}`}>node -e … · adds to ~/.claude/settings.json</span><${Copy} text=${hooks} off=${needs} />
              </div>`
            : html`<div class="cn-row" title=${`Add this to ~/.claude/settings.json, so each session reports to\n${setup.hookUrl}`}>
                <span class="k">Reporting</span><span class=${`v${needs ? " off" : ""}`}>for ~/.claude/settings.json</span><${Copy} text=${hooks} off=${needs} />
              </div>`}`}
        ${setup.remote && html`<${Remote} />`}
        ${setup && html`<div class="cn-sends">${sends(setup.hookUrl)}</div>`}
        ${err && html`<${Notice} bad>${err}</${Notice}>`}
        <div class="cn-wait" title="Start Claude Code in any folder. Its first run shows here as it begins."><span class="k cn-mark"></span><span>Waiting for the first run</span></div>
      </div>`;
    };

    /** The first run, as it lands: a click opens it. */
    const Landed = () => {
      const { landed } = useFirst();
      const [gone, setGone] = useState(false);
      if (!landed || gone) return null;
      const open = () => {
        set.set(KEYS.view, HARNESS);
        set.set(KEYS.run, landed.run);
        setGone(true);
      };
      return html`<div class="cn-landed">
        <span class="m"></span><span class="f">First run</span><span class="x" title=${`The first run on this map: ${runName(landed)}`}>${runName(landed)}</span>
        <${Button} link onClick=${open}>Open it</${Button}>
        <${Button} link onClick=${() => setGone(true)}>Close</${Button}>
      </div>`;
    };

    /**
     * On a guest map (the server names `save` or `signin`): a quiet way to keep it (sign-up), and one to sign in
     * instead. Behind a host's sign-in (`account`): a quiet way to the account page, where the person signs out.
     */
    const Save = () => {
      const { made } = useFirst();
      if (!made?.save && !made?.signin && !made?.account) return null;
      return html`${made.signin && html`<a class=${`cn-save ${TOP.end} ui-top-item`} href=${made.signin} title="Have an account? Sign in to it">Sign in</a>`}${made.save && html`<a class=${`cn-save ${TOP.end} ui-top-item todo`} href=${made.save} title="This map is a guest's: sign up to keep it">Save this map</a>`}${made.account && html`<a class=${`cn-save ${TOP.end} ui-top-item`} href=${made.account} title="Your account: sign out, tokens and connectors, your other maps">Account</a>`}`;
    };

    /**
     * On a connection's page: whom its sessions act for, from its agent's lending (`agent:<connection>`, as share.who
     * gives it to the person looking). Nothing on any other item, or where nothing says.
     */
    const ActsFor = () => {
      const [id, setId] = useState<string | undefined>(here.get<string>(KEYS.item));
      const [lent, setLent] = useState<{ name: string; mine: boolean }[] | undefined>(undefined);
      useEffect(() => here.watch(KEYS.item, (c) => setId(c.value as string | undefined)) as () => void, []);
      useEffect(() => {
        setLent(undefined);
        if (!id || !/^c_/.test(id)) return;
        invoke
          .invoke<{ kind?: string; lent?: { name: string; mine: boolean }[] }>({ action: "share.who", input: { item: `agent:${id}` }, authority: { of: "human", basis: "opened a connection" }, reason: "Whom this folder's sessions act for" })
          .then((o) => o.ok && o.output?.kind === "agent" && setLent(o.output.lent ?? []), () => undefined);
      }, [id]);
      if (!lent) return null;
      const who = lent.map((l) => (l.mine ? "you" : l.name));
      return html`<div class="ip-label">Sessions here</div>
        <div class="cn-acts" title="Claude Code sessions in this folder act as its agent, with the rights lent to it.">${who.length
          ? `Act for ${who.join(" and ")}: they see and do what ${who.length === 1 && who[0] === "you" ? "you" : who.length === 1 ? "they" : "those people"} may, no more.`
          : "Act for no one: connect the folder again to lend them your rights."}</div>`;
    };

    addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "field.empty", name: "connect", view: Connect });
    fill.fill({ slot: "over", name: "landed", view: Landed });
    fill.fill({ slot: "top", name: "save", view: Save });
    fill.fill({ slot: "item.more", name: "connect", title: "Sessions here", view: ActsFor });
  },
};

export default connectView;
