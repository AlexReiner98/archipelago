/**
 * How an AI client reaches this map, built from where this server is. Plain
 * data, no I/O: the server plugin hands it to the page, and the tests check
 * it. Nothing is written into any folder (#129): a client reaches a map
 * through MCP alone, by the relay on the person's computer
 * (relay/README.md) or, for a map elsewhere, its MCP address and a token.
 *
 * A token is never in it. Where the server wants one, the texts hold
 * `TOKEN`, and the page puts the person's own in when they make one.
 */

/** Stands for the person's token in the texts until they make one. */
export const TOKEN = "<token>";

/** The one line that gives every AI tool on this computer the relay, reaching maps served here (scripts/archipelago.ts `connect`). */
export const LOCAL = "npm run map -- connect --local";

/** The SDK package on npm (scripts/sdk-package.ts `PACKAGE_NAME`): it runs connect with no clone. */
export const SDK = "archipelago-sdk";

/** The host connect links to when given none (relay/accounts.ts `HOST`). */
export const DEFAULT_HOST = "https://app.archipelago.tools";

/**
 * The one line that gives every AI tool on a computer the relay and links it to an account on a host
 * (relay/README.md), from npm, with no clone: `--host` only for a host other than the default.
 */
export const linkLine = (host: string) => {
  const h = host.replace(/\/+$/, "");
  return `npx ${SDK} connect${h === DEFAULT_HOST ? "" : ` --host ${h}`}`;
};

export interface Where {
  /** The adapter's `/mcp`. */
  mcp: string;
  /** Whether the server wants a token: the texts then hold `TOKEN`. */
  token: boolean;
  /** The name the MCP server is added under. */
  name?: string;
  /** On a guest map: where the guest goes to keep it (sign-up). */
  save?: string;
  /** On a guest map: where someone with an account signs in instead. */
  signin?: string;
  /** On a map behind sign-in: the signed-in person's account page (sign out, tokens, other maps). */
  account?: string;
  /** Where the page asks for a token (a path, POST `{name}` → `{name, token}`), instead of `connect.token`. */
  tokenAt?: string;
  /** On a server run from a checkout on this machine: the checkout, where `LOCAL` is run. */
  folder?: string;
  /** Behind a host that links computers to accounts: its address, for `npx archipelago-sdk connect --host` (`linkLine`). */
  host?: string;
}

export interface Setup {
  /** One line for a terminal: Claude Code's MCP entry for this map, with its token where it takes one. */
  mcp: string;
  /** Whether the texts hold `TOKEN`. */
  token: boolean;
  mcpUrl: string;
  /** On a server run from a checkout: the line that connects every AI tool here (`LOCAL`), and where to run it. */
  local?: { line: string; folder: string };
  /** Behind a host that links computers: the line that links one and gives every AI tool on it the relay. The MCP line is then the way by hand. */
  link?: string;
  /** On a guest map: where the guest goes to keep it. */
  save?: string;
  /** On a guest map: where someone with an account signs in instead. */
  signin?: string;
  /** On a map behind sign-in: the signed-in person's account page. */
  account?: string;
  /** Where the page asks for a token, when not through `connect.token`. */
  tokenAt?: string;
}

/**
 * What a client sends this map, for a person to read before they connect:
 * only its calls of the map's tools, and what the agent put in them.
 */
export function sends(mcpUrl: string): string {
  const u = new URL(mcpUrl);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  return (
    `A connected AI tool sends this map, ${local ? "on this computer" : `at ${u.host}`}, only its calls of the map's tools (recall, remember, forget, do) and what it put in them: ` +
    "never your files, prompts or its other work. Undo takes back what it remembered, not what it was told."
  );
}

const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replaceAll('"', '\\"')}"` : s);

/** The MCP line, and on a local server the line that connects every AI tool, for where this server is. */
export function setup(w: Where): Setup {
  const name = w.name ?? "archipelago";
  const header = w.token ? ` --header ${quote(`Authorization: Bearer ${TOKEN}`)}` : "";
  return {
    mcp: `claude mcp add --scope user --transport http ${name} ${w.mcp}${header}`,
    token: w.token,
    mcpUrl: w.mcp,
    ...(w.folder ? { local: { line: LOCAL, folder: w.folder } } : {}),
    ...(w.host ? { link: linkLine(w.host) } : {}),
    ...(w.save ? { save: w.save } : {}),
    ...(w.signin ? { signin: w.signin } : {}),
    ...(w.account ? { account: w.account } : {}),
    ...(w.tokenAt ? { tokenAt: w.tokenAt } : {}),
  };
}

/** A text with the person's token put in. */
export const withToken = (text: string, token: string | undefined) => (token ? text.replaceAll(TOKEN, token) : text);
