/**
 * `plugins try --firm <address>`: before a plugin is tried, its firm's
 * shared map is read the way a member may read it, through the host's
 * `/mcp` with the member's token (`Authorization: Bearer`, from the
 * account page). Only `initialize`, `tools/list` and, on a map that serves
 * `do`, `recall` of its actions (`type:action`, a page at a time) are sent:
 * nothing is written there, and the plugin itself still runs on a map of its own
 * (guide/shared-maps.md). A member's plugin can't run on the firm's map
 * from their computer: it runs there only from the firm's box.
 *
 * What it says:
 * - which map answered, and how many actions it declares: recalled, on a
 *   map that serves `do`; from `act`'s description, on a map from before
 *   #129; a map that serves only `recall`, `remember` and `forget` doesn't
 *   say them, so then it says that it can't;
 * - the name the box will give the plugin, from its repository's name
 *   (`nameFromRepo`), when that isn't the folder's: its types and actions
 *   must start with the box's name;
 * - actions named `<name>.…` that the firm's map declares already: another
 *   plugin of that name, or this one, running in the box now.
 *
 * Node only.
 */
import { spawnSync } from "node:child_process";

/** The environment variable the token is read from, unless `--token-env` names another. Never a flag: it would stay in the shell's history. */
export const TOKEN_ENV = "ARCHIPELAGO_TOKEN";

/** How long the firm's map has to answer, in ms. */
const WAIT_MS = 15_000;

/** Actions recalled a page at a time, and pages at most: a bound on what is read. */
const PAGE = 500;
const PAGES_MAX = 20;

/**
 * The name a firm's box gives the plugins of a repository: its name,
 * lowercased, anything but letters, digits and `-` made `-`, from its first
 * letter, at most 40. One that is still not a plugin name is prefixed
 * `plugin-`.
 */
export function nameFromRepo(repo: string): string {
  const s = repo.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "").replace(/-+$/, "").slice(0, 40);
  return /^[a-z][a-z0-9-]{1,39}$/.test(s) ? s : `plugin-${s}`.slice(0, 40).replace(/-+$/, "");
}

/** A repository's name from its address (`https://github.com/<owner>/<repo>.git`, `git@github.com:<owner>/<repo>.git`), or undefined. */
export function repoName(address: string): string | undefined {
  const m = /[/:]([^/:]+?)(?:\.git)?\/?$/.exec(address.trim());
  return m?.[1] || undefined;
}

/** The name of the repository a folder pushes to (`origin`), or undefined when it has none yet. */
export function repoOf(dir: string): string | undefined {
  return repoName(pushesTo(dir) ?? "");
}

/** Where a folder pushes to (`origin`), as git has it, or undefined when it has none yet. */
export function pushesTo(dir: string): string | undefined {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { cwd: dir, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : undefined;
}

/** A repository's address as a browser opens it, the one the map's Add line takes: `git@github.com:o/r.git` is `https://github.com/o/r`. */
export function webAddress(origin: string): string {
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(origin.trim());
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return origin.trim().replace(/\.git\/?$/, "").replace(/\/+$/, "");
}

/**
 * The next step once the plugin is pushed: where on the firm's map to add it, with the address to paste. Before a
 * push (no `origin`), it says to push first.
 */
export function nextStep(address: string, origin?: string): string {
  const map = address.replace(/\/+$/, "");
  if (!origin) return `next: push this folder to a GitHub repository, then open ${map}, click Add a plugin on Home (or Settings, then Plugins), paste the repository's address and press Add.`;
  return `next: once it is pushed, open ${map}, click Add a plugin on Home (or Settings, then Plugins), paste ${webAddress(origin)} and press Add. After each push, press Reload on its card.`;
}

/**
 * The actions a map declares, from its `act` tool's description ("Declared
 * now: a, b."), or undefined when it has no `act` tool: a map since #129
 * doesn't say them through `/mcp`.
 */
export function declaredOf(tools: { name: string; description?: string }[]): string[] | undefined {
  const act = tools.find((t) => t.name === "act");
  if (!act) return undefined;
  const m = /Declared now: ([^\n]*?)\.?$/m.exec(act.description ?? "");
  return m ? m[1]!.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

/** The actions a `recall` answer names (`actions[].action`), and its `next`; the JSON is the text's first line, before any words the map adds. */
export function recalledActions(text: string): { names: string[]; next?: string } {
  const line = text.slice(Math.max(0, text.indexOf("{"))).split("\n")[0] ?? "";
  const json = JSON.parse(line) as { actions?: { action?: unknown }[]; next?: unknown };
  const names = (json.actions ?? []).map((a) => a?.action).filter((a): a is string => typeof a === "string");
  return { names, ...(typeof json.next === "string" ? { next: json.next } : {}) };
}

export interface Firm {
  /** The map's own name and version, as its MCP server says them. */
  server?: { name?: string; version?: string };
  /** Every action it declares now; undefined when its `/mcp` doesn't say them. */
  declared?: string[];
}

/** One MCP message's answer: a JSON body, or the first `data:` of an event stream. */
async function answerOf(res: Response): Promise<any> {
  const text = await res.text();
  if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) return text ? JSON.parse(text) : undefined;
  const data = text.split("\n").find((l) => l.startsWith("data:"));
  return data ? JSON.parse(data.slice(5)) : undefined;
}

/**
 * Reads a firm's map through its `/mcp` with a member's token. Throws, in
 * words a member can act on, when it can't.
 */
export async function readFirm(address: string, token: string, fetchFn: typeof fetch = fetch): Promise<Firm> {
  const url = new URL("/mcp", address).href;
  let session: string | undefined;
  const post = async (msg: object) => {
    let res: Response;
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...(session ? { "mcp-session-id": session } : {}),
        },
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(WAIT_MS),
      });
    } catch (e) {
      throw new Error(`the firm's map at ${address} didn't answer (${(e as Error).message})`);
    }
    if (res.status === 401 || res.status === 403)
      throw new Error(`the firm's map at ${address} refused the token (${res.status}): make one on its account page, and set ${TOKEN_ENV} to it`);
    if (res.status === 503) throw new Error(`the firm's map at ${address} is busy (503): try again in a minute`);
    if (!res.ok && res.status !== 202) throw new Error(`the firm's map at ${address} answered ${res.status} at /mcp`);
    session = res.headers.get("mcp-session-id") ?? session;
    return res;
  };
  const init = await answerOf(
    await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "archipelago-try", version: "1" } } }),
  );
  if (init?.error) throw new Error(`the firm's map at ${address} refused to start a session: ${init.error.message ?? JSON.stringify(init.error)}`);
  await (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).text();
  const list = await answerOf(await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
  if (list?.error) throw new Error(`the firm's map at ${address} didn't list its tools: ${list.error.message ?? JSON.stringify(list.error)}`);
  const tools = (list?.result?.tools ?? []) as { name: string; description?: string }[];
  let declared = declaredOf(tools);
  // A map that serves do: its actions are recalled, a page at a time. Reading writes nothing.
  if (tools.some((t) => t.name === "do") && tools.some((t) => t.name === "recall")) {
    declared = [];
    let cursor: string | undefined;
    for (let page = 0, id = 3; page < PAGES_MAX; page++, id++) {
      const args = { find: "type:action", limit: PAGE, ...(cursor ? { cursor } : {}) };
      const got = await answerOf(await post({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "recall", arguments: args } }));
      const result = got?.result as { content?: { type: string; text?: string }[]; isError?: boolean } | undefined;
      const text = result?.content?.find((c) => c.type === "text")?.text ?? "";
      if (got?.error || result?.isError) throw new Error(`the firm's map at ${address} didn't recall its actions: ${got?.error?.message ?? text}`);
      const { names, next } = recalledActions(text);
      declared.push(...names);
      if (!next) break;
      cursor = next;
    }
  }
  return { server: init?.result?.serverInfo, ...(declared ? { declared } : {}) };
}

/** What to say of a firm's map, before the plugin named `name` is tried; `repo` is its repository's name, if it has one. */
export function firmLines(address: string, firm: Firm, name: string, repo?: string): string[] {
  const lines: string[] = [];
  const who = firm.server?.name ? ` (${firm.server.name}${firm.server.version ? ` ${firm.server.version}` : ""})` : "";
  lines.push(
    firm.declared
      ? `firm: reached the map at ${address}${who} as you: it declares ${firm.declared.length} actions. Nothing is written there.`
      : `firm: reached the map at ${address}${who} as you. It doesn't list its actions to a member, so whether one is named ${name}.… already can't be checked from here. Nothing is written there.`,
  );
  if (!repo) lines.push(`firm: no repository yet. Name it ${name} when you make it: the box names a plugin after its repository, and its types and actions must start with ${name}.`);
  else {
    const boxed = nameFromRepo(repo);
    if (boxed === name) lines.push(`firm: the box will name it ${name}, from the repository ${repo}, as the folder does.`);
    else
      lines.push(
        `firm: the box will name it ${boxed}, from the repository ${repo}, but this folder is ${name}: its types and actions start with ${name}., so the box would refuse them. Rename the repository ${name}, or the plugin ${boxed}.`,
      );
  }
  const taken = (firm.declared ?? []).filter((a) => a.startsWith(`${name}.`));
  if (taken.length)
    lines.push(
      `firm: the map declares ${taken.join(", ")} already: a plugin named ${name} runs there now. If it is this one, from your firm's box, a push and Reload on its card in the map's Plugins view (Settings, then Plugins) replace it; if not, pick another name.`,
    );
  return lines;
}
