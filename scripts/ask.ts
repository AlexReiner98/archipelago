/**
 * The map from a shell: an agent with one bash tool reads and writes the
 * map with five commands, and nothing else changes in its harness.
 *
 *   archipelago q [words and terms] [--limit n] [--walk in|out|both] [--over type] [--steps n]
 *   archipelago get <id> [id ...] [--no-links]
 *   archipelago tell "<what you concluded>" [--about id,id] [--replaces id]
 *   archipelago act <action> ['{json input}'] [--reason "why"]
 *   archipelago since [--after seq] [--limit n]
 *
 * Each is one call to the map's own MCP tools (`query`, `get`, `tell`, `act`,
 * and `act history.since` / `history.list`), so a write goes through a
 * declared action, is journalled with this client as its actor, and
 * `history.undo` takes it back. Nothing here touches the map's files.
 *
 * Which map: `--map <name>`, else ARCHIPELAGO_MAP, else the one the switch
 * names (`current`). A remote map is reached at its address with its token,
 * as the MCP proxy does (plugins/claude-code/registry.ts).
 *
 * One agent, one run: the MCP session the adapter opens for a client
 * without hooks is a run of its own (`mcp-<id>`). Its id is kept in
 * `<home>/cli/<map>.<key>.json`, key ARCHIPELAGO_SESSION (default
 * `default`), so every command an agent runs is the same run; after the
 * adapter's idle end (10 minutes) or a restart, a new one is opened. The
 * actor is ARCHIPELAGO_AGENT (default `shell`). `since` keeps its cursor
 * there too, so each call tells only what is new, and leaves out what this
 * run did itself.
 *
 * Output is short plain lines, not JSON: every token an agent reads costs.
 * The adapter's advice to a hookless client on getting Claude Code's hooks
 * (HOOKLESS) is left out: a shell has none to get.
 *
 * Plain Node; it imports only registry.ts and hookless.ts, so a call starts fast.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOOKLESS } from "../plugins/claude-code/hookless.ts";
import { CURRENT, homeOf, MAP_NAME, reachOf, type Reach } from "../plugins/claude-code/registry.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };

export const VERBS = ["q", "get", "tell", "act", "since"] as const;
export type Verb = (typeof VERBS)[number];

export const HELP = `The map, from the shell (each command is one change set or one bounded read):
  archipelago q [words] [is:open type:<t> in:<id> near:<id>] [--limit n] [--walk in|out|both --steps n]
  archipelago get <id> [id ...]          items whole, with their links
  archipelago tell "<conclusion>" [--about id,id] [--replaces id]   keep what you learned
  archipelago act <action> ['{json}'] [--reason "why"]              any declared action; no input: what it takes
  archipelago since                     what others changed since you last asked
Undo a change: archipelago act history.undo '{"change":"<id>"}'`;

// ---------------------------------------------------------------- arguments

export interface Parsed {
  verb: Verb;
  args: string[];
  opts: { [key: string]: string | true };
}

/** `--name value`, `--name=value` and `--flag`; everything else in order. */
export function parse(argv: string[]): Parsed | undefined {
  const [verb, ...rest] = argv;
  if (verb === undefined || !(VERBS as readonly string[]).includes(verb)) return undefined;
  const flags = new Set(["no-links"]);
  const args: string[] = [];
  const opts: Parsed["opts"] = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--") || a === "--") {
      args.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (eq > 0) opts[name] = a.slice(eq + 1);
    else if (flags.has(name) || i + 1 >= rest.length) opts[name] = true;
    else opts[name] = rest[++i]!;
  }
  return { verb: verb as Verb, args, opts };
}

const num = (v: string | true | undefined) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);
const str = (v: string | true | undefined) => (typeof v === "string" ? v : undefined);
const ids = (v: string | true | undefined) => (typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : []);

/** The MCP tool call a command makes (`since` makes its own: see below). */
export function callOf(p: Parsed): { tool: string; args: Obj } | { error: string } {
  const { args, opts } = p;
  switch (p.verb) {
    case "q": {
      const out: Obj = { find: args.join(" ") };
      const limit = num(opts.limit);
      if (limit) out.limit = limit;
      if (opts.walk !== undefined || opts.over !== undefined || opts.steps !== undefined) {
        const walk: Obj = {};
        const dir = str(opts.walk);
        if (dir === "in" || dir === "out" || dir === "both") walk.dir = dir;
        if (str(opts.over)) walk.over = str(opts.over)!;
        if (num(opts.steps)) walk.steps = num(opts.steps)!;
        out.walk = walk;
      }
      return { tool: "query", args: out };
    }
    case "get": {
      const list = args.flatMap((a) => ids(a));
      if (!list.length) return { error: "get needs at least one id." };
      return { tool: "get", args: { ids: list, ...(opts["no-links"] ? { links: false } : {}) } };
    }
    case "tell": {
      const said = args.join(" ").trim();
      if (!said) return { error: 'tell needs what you concluded, in quotes: archipelago tell "..."' };
      const about = ids(opts.about);
      return { tool: "tell", args: { said, ...(about.length ? { about } : {}), ...(str(opts.replaces) ? { replaces: str(opts.replaces)! } : {}) } };
    }
    case "act": {
      const [action, input] = args;
      if (!action) return { error: "act needs an action, such as items.create. Without input it says what the action takes." };
      const out: Obj = { action, reason: str(opts.reason) ?? "From the shell." };
      if (input !== undefined) {
        try {
          const v = JSON.parse(input) as Json;
          if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "act's input is one JSON object, in single quotes." };
          out.input = v;
        } catch (e) {
          return { error: `act's input isn't JSON: ${(e as Error).message}` };
        }
      }
      return { tool: "act", args: out };
    }
    case "since":
      return { error: "since makes its own calls." };
  }
}

// ---------------------------------------------------------------- answers

/** A tool's text: its JSON first, then what the map's nodes said, if anything. */
export function split(text: string): { value?: Json; said: string } {
  const t = text.trimStart();
  if (!t.startsWith("{") && !t.startsWith("[")) return { said: text.trim() };
  let depth = 0;
  let inString = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        try {
          return { value: JSON.parse(t.slice(0, i + 1)) as Json, said: t.slice(i + 1).trim() };
        } catch {
          return { said: text.trim() };
        }
      }
    }
  }
  return { said: text.trim() };
}

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const one = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const head = (i: Obj) => [i.id, [i.type, i.status].filter(Boolean).join("/"), one(i.title)].filter((x) => x !== "").join("  ");

const SHOWN = new Set(["id", "type", "base", "title", "status", "note", "links"]);

/** An item from `get`: its line, its other fields, its note, its links. */
export function itemText(i: Obj): string {
  const lines = [head(i)];
  for (const [k, v] of Object.entries(i)) {
    if (SHOWN.has(k) || v === null || v === "") continue;
    lines.push(`  ${k}: ${typeof v === "string" ? one(v) : JSON.stringify(v)}`);
  }
  if (typeof i.note === "string" && i.note.trim()) lines.push(...i.note.trim().split("\n").map((l) => `  | ${l}`));
  if (Array.isArray(i.links))
    for (const l of i.links) {
      if (!isObj(l)) continue;
      const end = isObj(l.to) ? l.to : isObj(l.from) ? l.from : undefined;
      const arrow = isObj(l.to) ? `${l.type} ->` : `<- ${l.type}`;
      if (end) lines.push(`  ${arrow} ${head(end)}`);
    }
  return lines.join("\n");
}

/** `query`'s answer: one line an item, the links among them, and why there is less. */
export function queryText(v: Obj): string {
  const items = Array.isArray(v.items) ? v.items.filter(isObj) : [];
  const lines = items.map(head);
  if (!items.length) lines.push("Nothing found.");
  const links = Array.isArray(v.links) ? v.links.filter(isObj) : [];
  if (links.length) lines.push("links:", ...links.map((l) => `  ${l.from} -${l.type}-> ${l.to}`));
  if (typeof v.more === "number" && v.more) lines.push(`+${v.more} more (--limit, or narrow the terms)`);
  if (v.missing) lines.push(`no title holds: ${Array.isArray(v.missing) ? v.missing.join(" ") : one(v.missing)}`);
  if (v.empty_by) lines.push(`nothing left after: ${one(v.empty_by)}`);
  return lines.join("\n");
}

type Fact = [string, string, string?, Json?];

/** A journal entry as one line: seq, time, who, what, why, the items it touched. */
export function entryText(e: Obj): string {
  const h = isObj(e.header) ? e.header : {};
  const actor = isObj(h.actor) ? `${h.actor.id}` : "?";
  const time = typeof h.time === "string" ? h.time.slice(11, 16) : "";
  const facts = Array.isArray(e.facts) ? (e.facts as unknown as Fact[]) : [];
  const touched = [...new Set(facts.map((f) => f[1]).filter((x) => typeof x === "string"))];
  const shown = touched.slice(0, 5).join(",") + (touched.length > 5 ? ` +${touched.length - 5}` : "");
  return [e.seq, time, actor, h.action, one(h.reason), shown ? `[${shown}]` : ""].filter((x) => x !== "" && x !== undefined).join("  ");
}

/** Any answer, as short lines; `quiet` leaves out what the map's nodes said with it (ARCHIPELAGO_QUIET). */
export function render(verb: Verb, text: string, quiet = false): string {
  const { value, said } = split(text);
  let body: string;
  if (value === undefined) body = "";
  else if (verb === "q" && isObj(value)) body = queryText(value);
  else if (verb === "get" && isObj(value) && Array.isArray(value.items)) {
    const shown = value.items.filter(isObj).map(itemText);
    const missing = Array.isArray(value.missing) && value.missing.length ? [`missing: ${value.missing.join(" ")}`] : [];
    body = [...shown, ...missing].join("\n\n");
  } else if ((verb === "act" || verb === "tell") && isObj(value)) {
    const change = typeof value.change === "string" ? value.change : undefined;
    const out = value.output !== undefined ? value.output : (({ change: _c, ...rest }) => rest)(value);
    body = [JSON.stringify(out), change ? `change ${change}` : ""].filter(Boolean).join("\n");
  } else body = JSON.stringify(value);
  return [body, quiet ? "" : said].filter(Boolean).join("\n\n");
}

// ---------------------------------------------------------------- the session

interface Kept {
  session?: string;
  /** The last journal seq `since` told. */
  cursor?: number;
}

export interface Client {
  call(tool: string, args: Obj): Promise<{ text: string; isError: boolean }>;
  /** The run this client's calls are recorded in, once known. */
  run(): string | undefined;
  kept(): Kept;
  keep(k: Kept): void;
}

export interface ClientOptions {
  reach: Reach;
  home: string;
  key: string;
  agent: string;
  fetch?: typeof fetch;
}

const PROTOCOL = "2025-06-18";

export function client({ reach, home, key, agent, fetch: f = fetch }: ClientOptions): Client {
  const file = join(home, "cli", `${reach.map}.${key.replace(/[^a-z0-9._-]+/gi, "-")}.json`);
  const read = (): Kept => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Kept;
    } catch {
      return {};
    }
  };
  const write = (k: Kept) => {
    mkdirSync(join(home, "cli"), { recursive: true });
    writeFileSync(file, JSON.stringify(k));
  };
  let kept = read();
  let id = 1;
  const post = (body: object, session?: string) =>
    f(reach.mcp, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
        ...(reach.token ? { authorization: `Bearer ${reach.token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const open = async () => {
    const res = await post({ jsonrpc: "2.0", id: id++, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: agent, version: "1" } } });
    await res.text();
    const session = res.headers.get("mcp-session-id") ?? undefined;
    if (!res.ok || !session) throw new Error(`The map ${reach.map} didn't open a session (${res.status}).`);
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, session).then((r) => r.text()).catch(() => undefined);
    kept = { ...kept, session };
    write(kept);
    return session;
  };
  const call = async (tool: string, args: Obj, again = true): Promise<{ text: string; isError: boolean }> => {
    const session = kept.session ?? (await open());
    const res = await post({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: tool, arguments: args } }, session);
    // The adapter ended the session (idle, or it restarted): open another and send it again.
    if (res.status === 404 && again) {
      await res.text();
      kept = { ...kept, session: undefined };
      return call(tool, args, false);
    }
    const raw = await res.text();
    if (!res.ok) throw new Error(`The map answered ${res.status}: ${raw.slice(0, 200)}`);
    const msg = JSON.parse(raw) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
    if (msg.error) return { text: msg.error.message ?? "failed", isError: true };
    const text = (msg.result?.content ?? []).map((c) => c.text ?? "").join("\n").replace(HOOKLESS, "").trim();
    return { text, isError: !!msg.result?.isError };
  };
  return {
    call,
    run: () => (kept.session ? `mcp-${kept.session}` : undefined),
    kept: () => kept,
    keep: (k) => {
      kept = { ...kept, ...k };
      write(kept);
    },
  };
}

// ---------------------------------------------------------------- since

/**
 * What others changed since this client last asked: the journal after the
 * kept cursor (`history.since`), less this run's own sets. The first time,
 * the last `limit` (`history.list`, newest first), so a new agent isn't
 * handed the whole log.
 */
export async function since(c: Client, opts: Parsed["opts"]): Promise<{ text: string; isError: boolean }> {
  const limit = Math.min(num(opts.limit) ?? 20, 200);
  const after = num(opts.after) ?? c.kept().cursor;
  const first = after === undefined;
  const answer = first
    ? await c.call("act", { action: "history.list", input: { limit }, reason: "since: the latest" })
    : await c.call("act", { action: "history.since", input: { after: String(after), limit }, reason: "since: what is new" });
  if (answer.isError) return answer;
  const { value } = split(answer.text);
  const page = isObj(value) && isObj(value.output) ? value.output : isObj(value) ? value : {};
  let entries = (Array.isArray(page.items) ? page.items.filter(isObj) : []) as Obj[];
  if (first) entries = entries.reverse();
  const last = entries.reduce((m, e) => Math.max(m, typeof e.seq === "number" ? e.seq : 0), after ?? 0);
  const mine = c.run();
  const others = entries.filter((e) => !(isObj(e.header) && mine && e.header.run === mine));
  c.keep({ cursor: last });
  const lines = others.map(entryText);
  if (!lines.length) lines.push("Nothing new.");
  if (!first && typeof page.next === "string") lines.push("more: run archipelago since again");
  return { text: lines.join("\n"), isError: false };
}

// ---------------------------------------------------------------- main

export async function main(argv: string[], env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): Promise<{ out: string; code: number }> {
  if (!argv.length || argv[0] === "help" || argv[0] === "--help") return { out: HELP, code: 0 };
  const p = parse(argv);
  if (!p) return { out: HELP, code: 2 };
  const home = homeOf(env);
  const name = str(p.opts.map) ?? env.ARCHIPELAGO_MAP ?? CURRENT;
  if (name !== CURRENT && !MAP_NAME.test(name)) return { out: `No map named ${name}.`, code: 2 };
  const reach = reachOf(name, home, env);
  if (!reach) return { out: name === CURRENT ? "No map is current, or it isn't running: npm run map -- use <name>." : `The map ${name} isn't running.`, code: 1 };
  const c = client({ reach, home, key: env.ARCHIPELAGO_SESSION || "default", agent: env.ARCHIPELAGO_AGENT || "shell", fetch: f });
  try {
    if (p.verb === "since") {
      const r = await since(c, p.opts);
      return { out: r.text, code: r.isError ? 1 : 0 };
    }
    const made = callOf(p);
    if ("error" in made) return { out: made.error, code: 2 };
    const r = await c.call(made.tool, made.args);
    return { out: r.isError ? r.text : render(p.verb, r.text, !!env.ARCHIPELAGO_QUIET), code: r.isError ? 1 : 0 };
  } catch (e) {
    return { out: (e as Error).message, code: 1 };
  }
}

if (import.meta.main) {
  const { out, code } = await main(process.argv.slice(2));
  if (out) (code ? process.stderr : process.stdout).write(out + "\n");
  process.exitCode = code;
}
