/**
 * The connect plugin, server side: how an AI client reaches this map, for
 * the page to show a person who has no run yet (view.ts). Nothing is
 * written into any folder (#129): a client reaches a map through MCP alone.
 *
 * - `connect.setup`: the prompt a person pastes into their AI tool, which
 *   connects itself to this map and then helps them make a first plugin;
 *   with it, the lines the prompt is built from (setup.ts). It writes
 *   nothing.
 * - `connect.token`, when config names a token action (`token`): makes a
 *   token for the person who asks, through that action, and hands it back
 *   once. Only a person may: an agent or a plugin is refused, so a token is
 *   only ever shown to whoever it is for. Nothing here keeps it.
 * - The `connection` type (here.ts), so the folders connected through hooks
 *   before #129 stay readable. Nothing makes one now.
 *
 * Config: `mcp`, the adapter's url as a client reaches it; `token`, the
 * action that makes a token (absent: the server takes none); `name`, the
 * MCP server's name; `save`, on a guest map, where the guest goes to keep
 * it (the page then shows a quiet "save"); `signin`, on a guest map, where
 * someone with an account goes to sign in instead; `account`, on a map
 * behind a host's sign-in, the person's account page (a quiet "account",
 * where they sign out). `token` may be a path instead of an action: the
 * page then posts `{name}` to it on its own origin, with its cookie, and
 * gets `{name, token}` (a host's gateway that keeps the tokens). `folder`,
 * the checkout people work in (default this one), and `remote`, a server
 * behind a host, where no checkout of the person's is; `host`, the address
 * of a host that links computers; `map`, the map's name when it is served
 * by one. From these, `connect.setup` builds the prompt the page offers.
 * Injects action.register and types.define.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import { Refused } from "../../spec/common.ts";
import type { TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { CONNECTION } from "./here.ts";
import { setup, type Setup } from "./setup.ts";

export interface ConnectConfig {
  mcp?: string;
  token?: string;
  name?: string;
  save?: string;
  signin?: string;
  account?: string;
  /**
   * The checkout people work in, where the page's line is run. Default the
   * checkout this server runs from; the live server runs from a worktree of
   * its own at a fixed commit, so `live:start` names the checkout it was set
   * up from.
   */
  folder?: string;
  /** Behind a host: no checkout of the person's is here, so the page shows the MCP line only. */
  remote?: boolean;
  /**
   * Behind a host that links computers to accounts (relay/accounts.ts): its address. The page then leads with
   * `npx archipelago-sdk connect [--host <host>]` (setup.ts `linkLine`), and the MCP line is the way by hand.
   */
  host?: string;
  /** On a server run from a checkout: the map's name, when it is served by one, for the prompt's `plugins add --map`. */
  map?: string;
}

export const SETUP = "connect.setup";
export const MAKE_TOKEN = "connect.token";

/** The checkout this server runs from. */
export const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const connect: Plugin = {
  id: "connect",
  about: "Shows how to connect an AI tool to this map.",
  category: "agents",
  // A token action is the host's, which says nothing here of what undo does.
  effects: [
    { does: "Has the host make an access token, and shows it once.", starts: "When a person asks for a token, on a map whose host makes one with an action.", actions: ["connect.token"], undo: "no" },
  ],
  inject: ["action.register", "types.define"],
  apply(ctx: Context, config: ConnectConfig = {}) {
    const register = ctx.get<ActionRegister>("action.register");
    const mcp = config.mcp ?? "http://127.0.0.1:5181/mcp";
    // A token is made by an action (an action name), or by the host in front (a path the page posts to).
    const tokenAt = config.token?.startsWith("/") ? config.token : undefined;
    // On this machine with no token: the checkout, where the line that connects every AI tool is run.
    const local = !config.token && !config.remote && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/mcp$/.test(mcp);
    const made: Setup = setup({ mcp, token: !!config.token, name: config.name, save: config.save, signin: config.signin, account: config.account, tokenAt, ...(config.host && !local ? { host: config.host } : {}), ...(local ? { folder: config.folder ?? CHECKOUT, ...(config.map ? { map: config.map } : {}) } : {}) });
    ctx.get<TypesDefine>("types.define").base(CONNECTION);

    register.register({
      name: SETUP,
      title: "How an AI tool reaches this map",
      doc: "The prompt to paste into an AI tool, which connects it to this map and helps make a first plugin; and the MCP line and the line that connects every AI tool here, which it is built from. Where the server takes a token, they hold <token>.",
      input: { type: "object" },
      async run() {
        return made as unknown as Record<string, string>;
      },
    });

    const tokenAction = config.token;
    if (!tokenAction || tokenAt) return;
    register.register({
      name: MAKE_TOKEN,
      title: "Make a token for an AI tool",
      doc: "A new token for the person asking, shown once. A person only.",
      input: { type: "object", properties: { name: { type: "string" } } },
      async run(input: { name?: string }, call: ActionContext) {
        if (call.caller.actor?.kind !== "person") throw new Refused({ code: "person_only", message: "Only a person makes a token, for themselves.", by: { plugin: "connect" } });
        return call.call(tokenAction, { name: input.name ?? "claude-code" });
      },
    });
  },
};

export default connect;
