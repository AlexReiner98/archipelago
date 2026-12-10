/**
 * The connect plugin, page side: the first moments of a new map.
 *
 * - While the map has no run, the next step: set up an AI tool. It fills
 *   Home's `views.first` and Your agents' `share-agents.empty` with one prompt
 *   from `connect.setup`, copied whole
 *   with one button, for the person to paste into their AI tool: it
 *   connects itself to this map (the relay's line on this computer, the
 *   account link behind a host, the MCP entry by hand elsewhere), then
 *   helps them make a first plugin and put it on the map. Where the prompt
 *   needs a token, "Make a token" asks for one (`connect.token`) first and
 *   puts it in what is copied; the page keeps it hidden. Nothing is written
 *   into any folder (issue 129).
 * - When the first run begins, a line in `over` says so, live, with the
 *   run's name: a click opens it in the harness view.
 * - On a guest map (the server's setup names `save`), a quiet "save" in
 *   `top` leads to where the guest signs up to keep it, and with `signin`
 *   a quiet "sign in" beside it, for someone who has an account.
 * - On a map behind a host's sign-in (the setup names `account`), a quiet
 *   "account" in `top` leads to the person's account page: signing out,
 *   tokens and connectors, their other maps.
 *
 * Injects *
 * While that step shows, the page key `connect.first` is set, so Home's own
 * button steps back and the prompt's Copy is the one main action
 * (guide/ui.md).
 *
 * Injects action.invoke, exchange.read, exchange.watch, here.declare,
 * here.set, slot.fill. It writes nothing to the map.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import { runName, type RunInfo } from "../../spec/agent.ts";
import type { ExchangeRead, ExchangeWatch } from "../../spec/exchange.ts";
import type { HereDeclare, HereSet } from "../../spec/here.ts";
import { KEYS } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, Button, Notice, Status, TOP } from "../../sdk/ui.ts";
import { sends, TOKEN, withToken, type Setup } from "./setup.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

const SETUP = "connect.setup";
/** The page key set while the first step shows: a map with no run, and a prompt to copy. */
export const FIRST = "connect.first";
const MAKE_TOKEN = "connect.token";
/** Where a run opens: the harness view. */
const HARNESS = "harness/view";

const STYLE = sheet(`
.cn { width:min(600px, 100%); margin:0 0 var(--space-5); display:flex; flex-direction:column; gap:var(--space-3); background:var(--panel); border:1px solid var(--line); border-radius:calc(var(--radius) + 4px); padding:var(--space-5); box-sizing:border-box; pointer-events:auto; text-align:left; }
.cn-head { display:flex; gap:var(--space-4); align-items:baseline; white-space:nowrap; color:var(--fg); }
.cn-head .t { font-weight:var(--bold); font-size:var(--text-l); flex:1; overflow:hidden; text-overflow:ellipsis; min-width:0; }
.cn-wait { display:flex; gap:var(--space-4); align-items:baseline; color:var(--dim); white-space:nowrap; padding-top:var(--space-3); }
.cn-wait .k { flex:none; }
.cn-prompt { margin:0; max-height:16em; overflow:auto; white-space:pre-wrap; font-family:var(--mono); font-size:var(--text-s); color:var(--dim); background:var(--bg); border:1px solid var(--line); border-radius:var(--radius); padding:var(--space-3) var(--space-4); user-select:text; }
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
  about: "Helps you connect an AI tool to a new map and see its first work.",
  category: "agents",
  effects: [
    { does: "Asks the host for an access token, and shows it once.", starts: "When you press Make a token, on a map whose host makes tokens for the page.", undo: "no" },
  ],
  inject: ["action.invoke", "exchange.read", "exchange.watch", "here.declare", "here.set", "slot.fill"],
  apply(ctx: Context) {
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    const exchange = ctx.get<ExchangeRead>("exchange.read");
    const live = ctx.get<ExchangeWatch>("exchange.watch");
    const set = ctx.get<HereSet>("here.set");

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
    ctx.get<HereDeclare>("here.declare").declare({ key: FIRST, scope: "page", doc: "Set while a map with no run shows how to connect an AI tool: the step Home leads with." });
    const tell = () => {
      set.set(FIRST, had === false && !!made ? true : undefined);
      subs.forEach((f) => f());
    };
    exchange.runs({ limit: 1 }).then(
      (p) => ((had = p.items.length > 0), tell()),
      () => ((had = false), tell()),
    );
    invoke.invoke({ action: SETUP, input: {}, authority: { of: "human", basis: "opened the map" }, reason: "Show how to connect an AI tool" }).then(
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

    /**
     * The next step on a map with no run: one prompt to paste into an AI tool, which connects it to this map and
     * then helps the person make a first plugin; what a connected tool sends; and the wait for the first run.
     */
    const Connect = () => {
      const { had, made: setup, failed } = useFirst();
      const [token, setToken] = useState<string | undefined>(undefined);
      const [tokenErr, setErr] = useState<string | undefined>(undefined);
      const [copied, setCopied] = useState(false);
      const err = tokenErr ?? failed;
      if (had !== false || !setup) return null;
      const make = async () => {
        if (setup.tokenAt) {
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
        const o = await invoke.invoke<{ token: string }>({ action: MAKE_TOKEN, input: { name: "claude-code" }, authority: { of: "human", basis: "asked for a token on the page" }, reason: "A token for an AI tool" });
        if (o.ok && typeof o.output?.token === "string") setToken(o.output.token);
        else setErr(o.ok ? "No token came back." : o.refused.message);
      };
      // Only the MCP entry by hand takes a token: the relay's line and the account link need none.
      const needs = setup.prompt.includes(TOKEN) && !token;
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(withToken(setup.prompt, token));
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // No clipboard here (not a secure page): the prompt is on the page, to select and copy by hand.
          setErr("This page can't copy. Select the prompt and copy it by hand.");
        }
      };
      return html`<div class="cn">
        <div class="cn-head">
          <span class="t" title=${sends(setup.mcpUrl)}>Paste this into your AI</span>
          ${needs
            ? html`<${Button} primary onClick=${make}>Make a token</${Button}>`
            : copied
              ? html`<${Status} tone="done">Copied</${Status}>`
              : html`<${Button} primary onClick=${copy}>Copy prompt</${Button}>`}
        </div>
        <pre class="cn-prompt" tabindex="0">${hidden(setup.prompt, token)}</pre>
        ${err && html`<${Notice} bad>${err}</${Notice}>`}
        <div class="cn-wait" title="Its first call to the map shows here as it begins."><span class="k cn-mark"></span><span>Waiting for your AI</span></div>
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

        addUi(ctx);
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    const fill = ctx.get<SlotFill>("slot.fill");
    fill.fill({ slot: "views.first", name: "connect", when: { [FIRST]: true }, view: Connect });
    fill.fill({ slot: "share-agents.empty", name: "connect", when: { [FIRST]: true }, view: Connect });
    fill.fill({ slot: "over", name: "landed", view: Landed });
    fill.fill({ slot: "top", name: "save", view: Save });
  },
};

export default connectView;
