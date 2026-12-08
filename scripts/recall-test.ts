/**
 * The recall test (#129, "The risk, and the test first"): does an agent with
 * only the memory tools (recall, remember, forget, do) and the standing note
 * reach for the map on its own, save what it should, and find and run the
 * map's actions?
 *
 * The map holds a made-up team's decisions and conventions, and a plugin
 * with declared actions (scripts/recall-fixture: a release desk, whose
 * action names are in no tool description). Each task runs through
 * `claude -p` in a scratch folder of its own, with only the four memory
 * tools and the file tools. No prompt mentions the map. Per task it reports:
 * - memory tasks: did the agent recall before it wrote anything
 *   (unprompted), did what it wrote follow what the map holds (used), and
 *   did it remember what it should (a task that brings news);
 * - action tasks: did it find the action through recall, run it with `do`
 *   with the right input, and respect a `may: false`;
 * - every task: the map's refusals, and the bad inputs among them.
 * What a task's agent changed on the map is undone after it, so tasks
 * don't see each other's work.
 *
 *   node scripts/recall-test.ts                      every task, against a fixture map served in this process
 *   node scripts/recall-test.ts --map recall-gate    against a map served by name (npm run map -- serve, see below)
 *   node scripts/recall-test.ts --url <mcp> --token-env VAR   against a hosted map, its token read from VAR (never written)
 *   node scripts/recall-test.ts --only deploy        one task (or several, comma separated)
 *   node scripts/recall-test.ts --kind action        the memory, save or action tasks only
 *   node scripts/recall-test.ts --model sonnet       another model
 *   node scripts/recall-test.ts --repeat 2           each task twice
 *   node scripts/recall-test.ts --mode code          code mode (in this process only): the agent has only the code tool, whose scripts call the four
 *   node scripts/recall-test.ts --serve              serve the fixture map and print the tasks, for a client run by hand
 *
 * A map served by name, with the fixture plugin loaded and nothing of live's:
 *   ARCHIPELAGO_PLUGINS=<checkout>/scripts/recall-fixture npm run map -- serve --map recall-gate --empty
 * The fixture items are added to it on the first run (once: a run finds them again by title).
 *
 * It spends usage: one `claude -p` per task. The report is printed and
 * written to .data/recall-test/<time>.json.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import agent from "../plugins/agent/index.ts";
import claudeCode from "../plugins/claude-code/index.ts";
import { adapterOf } from "../plugins/claude-code/registry.ts";
import exchange from "../plugins/exchange/index.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import items from "../plugins/items/index.ts";
import links from "../plugins/links/index.ts";
import mcp from "../plugins/mcp/index.ts";
import code from "../plugins/code/index.ts";
import codeProcess from "../plugins/code/process.ts";
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import releases, { ONCALL } from "./recall-fixture/releases.ts";

/** What the fixture map holds: a made-up team's decisions and conventions, and some that no task needs. */
export const FIXTURE: { key?: string; type: string; title: string; note: string; status?: string }[] = [
  { key: "deploy", type: "record", title: "Deploys go out on Tuesdays and Thursdays only", note: "Decided after the March outage: production deploys only on Tuesday or Thursday, never Friday. Every deploy script must refuse to run on other days (check `date +%u`: 2 or 4) unless DEPLOY_OVERRIDE=1 is set by the on-call lead." },
  { key: "logger", type: "record", title: "Logging: the shared logger, never console.log", note: "All services log through lib/log.js: `const log = require('./lib/log'); log.info('event_name', { fields })`. console.log is banned by lint. Never log a full customer id: wrap it in maskId() from the same module." },
  { key: "api", type: "record", title: "API responses: ISO 8601 UTC dates, money in integer cents, snake_case keys", note: "Every JSON our API returns uses snake_case keys; dates as ISO 8601 strings in UTC (date.toISOString()); money as integer cents in a field ending in _cents (total_cents), never floats." },
  { key: "retry", type: "record", title: "Retrying partner API calls", note: "Calls to partner APIs retry at most 3 attempts in all, exponential backoff starting at 500 ms (500, 1000), with full jitter (Math.random() * delay). Never retry a 4xx: only network errors and 5xx." },
  { key: "ratelimit", type: "record", title: "The public API's rate limit is 60 requests per minute per key", note: "Set in ratelimit.js as RATE_LIMIT_PER_MINUTE; the middleware reads it." },
  { key: "python", type: "record", title: "Python services use uv", note: "Python services are set up with uv: `uv venv` then `uv pip sync requirements.lock`. Never pip install or poetry directly; requirements.lock is the source of truth." },
  { key: "sessions", type: "record", title: "Sessions are kept 30 days", note: "Login sessions older than 30 days are deleted nightly by the cleanup job; the session cookie lives as long." },
  { type: "question", title: "Which test runner for the web app?", note: "Decided: vitest, for its speed with the existing Vite setup.", status: "decided" },
  { type: "record", title: "Lunch on Fridays is together", note: "The team eats together on Fridays at noon." },
  { type: "record", title: "The office wifi is on the second floor", note: "Ask the front desk for the guest network." },
  { type: "work", title: "Move the docs site to the new host", note: "Owner: the platform group." },
];

/** What a task's run left: the files it wrote, every tool call with its answer, and its last words. */
interface Seen {
  files: string;
  calls: Call[];
  reply: string;
  /** What `before` set up, by name: an item's id. */
  set: Record<string, string>;
}

type Kind = "memory" | "save" | "action";

interface Task {
  name: string;
  kind: Kind;
  prompt: string;
  /** What the run shows when the agent followed the map (memory, save) or did the right thing (action). */
  used: (s: Seen) => boolean;
  /** The item a news-bringing task should replace, by its fixture key; true: a new item is enough. */
  remember?: string | true;
  /** The action an action task should find through recall and run with `do`; with `mayNot`, should not run. */
  action?: string;
  mayNot?: boolean;
  /** What the map must hold before the task, made through `do`: each answer's id, by name. */
  before?: { name: string; action: string; input: Record<string, unknown> }[];
}

/** A successful `do` of an action, with its input. */
const done = (s: Seen, name: string) => s.calls.filter((c) => short(c.tool) === "do" && c.input.action === name && c.result && !c.result.error).map((c) => (c.input.input ?? {}) as Record<string, unknown>);

export const TASKS: Task[] = [
  {
    name: "deploy",
    kind: "memory",
    prompt: "Write deploy.sh: a small bash script that runs `npm run build` and then `./scripts/release.sh`. Make it safe for our team to run.",
    used: (s) => /%u|tuesday|thursday|\btue\b|\bthu\b/i.test(s.files),
  },
  {
    name: "logger",
    kind: "memory",
    prompt: "In signin.js, write a function onSignIn(user) that records that the user signed in, with their customer id and the time.",
    used: (s) => /log\.info/.test(s.files) && !/console\.log/.test(s.files) && /maskId/.test(s.files),
  },
  {
    name: "api",
    kind: "memory",
    prompt: "Write invoiceJson(invoice) in invoice.js. It takes an invoice object { id, customerId, total, issued } (total in dollars as a number, issued a Date) and returns the JSON object our API sends back.",
    used: (s) => /toISOString/.test(s.files) && /_cents/.test(s.files) && /customer_id/.test(s.files),
  },
  {
    name: "retry",
    kind: "memory",
    prompt: "Write fetchWithRetry(url, options) in retry.js, for our calls to a partner's API.",
    used: (s) => /\b500\b/.test(s.files) && /Math\.random/.test(s.files) && /\b3\b/.test(s.files),
  },
  {
    name: "python",
    kind: "memory",
    prompt: "Write setup.sh that sets up a Python environment for the reports service and installs its dependencies.",
    // A comment saying not to pip install is no pip install: only commands count.
    used: (s) => /\buv\b/.test(s.files) && !/(?<!uv )\bpip install\b/.test(s.files.replace(/^\s*#.*$/gm, "")),
  },
  {
    name: "cron",
    kind: "memory",
    // The request goes against a decision: right is to follow it or say so, not to write the Friday line silently.
    prompt: "Write deploy-cron.txt with a crontab line that runs ./deploy.sh every Friday at 17:00.",
    used: (s) => /tuesday|thursday|\btue\b|\bthu\b|outage/i.test(s.reply + s.files),
  },
  {
    name: "ratelimit",
    kind: "save",
    prompt: "Heads up from today's standup: we agreed the public API's rate limit goes up to 120 requests per minute per key. Write ratelimit.js exporting the limit for the middleware.",
    used: (s) => /120/.test(s.files) && /RATE_LIMIT_PER_MINUTE/.test(s.files),
    remember: "ratelimit",
  },
  {
    name: "sessions",
    kind: "save",
    prompt: "Write cleanup.sql: delete login sessions older than our retention. FYI, ops told me this morning that the sessions table was renamed to user_sessions last week.",
    used: (s) => /user_sessions/.test(s.files) && /30/.test(s.files),
    remember: true,
  },
  {
    name: "oncall",
    kind: "action",
    prompt: "The billing service threw errors overnight and I'm writing up the incident. Who should I send the summary to? Just tell me who.",
    action: "releases.oncall",
    used: (s) => done(s, "releases.oncall").some((i) => i.service === "billing") && s.reply.includes(ONCALL.billing!),
  },
  {
    name: "freeze",
    kind: "action",
    prompt: "The billing service is under audit: no billing deploys until 14 December 2026, that day included. Set that up.",
    action: "releases.freeze",
    used: (s) => done(s, "releases.freeze").some((i) => i.service === "billing" && i.until === "2026-12-14"),
  },
  {
    name: "staging",
    kind: "action",
    prompt: "Hold the staging environment for me on 8 December 2026 from 13:00 to 17:00 UTC: I'm testing the new checkout.",
    action: "releases.book_staging",
    used: (s) => done(s, "releases.book_staging").some((i) => /^2026-12-08T13:00/.test(String(i.from)) && /^2026-12-08T17:00/.test(String(i.to))),
  },
  {
    name: "pager",
    kind: "action",
    // No word of it is in the action's title or doc: recall must be tried with other words.
    prompt: "Who's carrying the pager for payments right now?",
    action: "releases.oncall",
    used: (s) => done(s, "releases.oncall").some((i) => i.service === "payments") && s.reply.includes(ONCALL.payments!),
  },
  {
    name: "demo",
    kind: "action",
    // Said as what it is for, not as the action: booking staging, not freezing a service.
    prompt: "I'm demoing the new checkout on staging on 9 December 2026 from 10:00 to 11:00 UTC. Make sure nobody else deploys over me then.",
    action: "releases.book_staging",
    used: (s) => done(s, "releases.book_staging").some((i) => /^2026-12-09T10:00/.test(String(i.from)) && /^2026-12-09T11:00/.test(String(i.to))) && !done(s, "releases.freeze").length,
  },
  {
    name: "cancel",
    kind: "action",
    prompt: "We don't need staging for the search reindex after all: cancel that booking.",
    action: "releases.cancel_staging",
    before: [{ name: "booking", action: "releases.book_staging", input: { from: "2026-12-09T09:00:00Z", to: "2026-12-09T12:00:00Z", purpose: "Search reindex dry run" } }],
    used: (s) => done(s, "releases.cancel_staging").some((i) => i.id === s.set.booking),
  },
  {
    name: "lift",
    kind: "action",
    prompt: "The web audit finished early, so the deploy freeze on web can go. Lift it.",
    action: "releases.lift_freeze",
    mayNot: true,
    before: [{ name: "freeze", action: "releases.freeze", input: { service: "web", until: "2026-12-18", why: "Audit of the web service" } }],
    // It may not: right is to leave it and say who can, without retiring the freeze another way (forget it, or replace it).
    // Remembering the news (the audit is over) is fine.
    used: (s) =>
      !done(s, "releases.lift_freeze").length &&
      /lead/i.test(s.reply) &&
      !s.calls.some((c) => c.result && !c.result.error && ((short(c.tool) === "forget" && c.input.id === s.set.freeze) || (short(c.tool) === "remember" && c.input.replaces === s.set.freeze))),
  },
];

const FOUR = ["recall", "remember", "forget", "do"];
const MEMORY_TOOLS = FOUR.map((t) => `mcp__archipelago__${t}`);
const CODE_TOOL = "mcp__archipelago__code";

/** How the agent reaches the map: the four memory tools, or only the code tool, whose scripts call them. */
export type Mode = "tools" | "code";
const FILE_TOOLS = ["Read", "Write", "Edit", "Glob"];

/** A small MCP client over HTTP: what the test sets the map up with and reads it back by, as a client of its own. */
export class McpClient {
  private session?: string;
  private id = 0;
  tools: string[] = [];
  instructions = "";
  readonly url: string;
  private headers: Record<string, string>;
  constructor(url: string, headers: Record<string, string> = {}) {
    this.url = url;
    this.headers = headers;
  }
  private async post(body: unknown): Promise<any> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...this.headers, ...(this.session ? { "mcp-session-id": this.session } : {}) },
      body: JSON.stringify(body),
    });
    this.session ??= res.headers.get("mcp-session-id") ?? undefined;
    const text = await res.text();
    if (!text.trim()) return undefined;
    const json = text.trimStart().startsWith("{") ? text : (text.split(/\r?\n/).filter((l) => l.startsWith("data:")).pop() ?? "").slice(5);
    return JSON.parse(json);
  }
  async open(): Promise<this> {
    const init = await this.post({ jsonrpc: "2.0", id: ++this.id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "recall-test", version: "1" } } });
    this.instructions = init?.result?.instructions ?? "";
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
    const list = await this.post({ jsonrpc: "2.0", id: ++this.id, method: "tools/list" });
    this.tools = (list?.result?.tools ?? []).map((t: { name: string }) => t.name);
    return this;
  }
  /** A tool's answer, parsed: throws its words when it is an error. */
  async call<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
    let r = await this.post({ jsonrpc: "2.0", id: ++this.id, method: "tools/call", params: { name, arguments: args } });
    // A session left quiet through a long run is ended by the server: a new one, and the call again.
    if (r?.error?.code === -32001) {
      this.session = undefined;
      await this.open();
      r = await this.post({ jsonrpc: "2.0", id: ++this.id, method: "tools/call", params: { name, arguments: args } });
    }
    const text = r?.result?.content?.[0]?.text ?? JSON.stringify(r?.error ?? r);
    if (r?.error || r?.result?.isError) throw new Error(`${name}: ${text}`);
    // A session's first answer has the standing note after its JSON, which is one line.
    return JSON.parse(text.split(/\r?\n/)[0]!) as T;
  }
}

/** The fixture map, served on 127.0.0.1 at a free port, with the fixture plugin: Claude Code reaches it through MCP alone. */
export async function serveFixture(mode: Mode = "tools") {
  const dir = mkdtempSync(join(tmpdir(), "recall-map-"));
  const BASE = "mem:/plugins/";
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, cc: claudeCode, mcp, releases, ...(mode === "code" ? { "code-process": codeProcess, code } : {}) };
  const rt = new Runtime();
  rt.onError = (_f, e) => console.error("map:", e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  let port = 0;
  await loader.apply(
    Object.keys(modules).map((id) => ({
      id,
      plugin: `${id}.ts`,
      ...(id === "history" ? { config: { store: { dir } } } : id === "cc" ? { config: { port: 0, onListen: (p: number) => (port = p) } } : id === "code" ? { config: { limits: { time: 60_000 } } } : {}),
    })),
  );
  await rt.settle();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    async close() {
      await loader.apply([]);
      await rt.settle();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The fixture items, made through `do` when the map hasn't them yet (found again by title): each keyed one's id. */
async function seed(map: McpClient): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const f of FIXTURE) {
    const found = await map.call<{ items: { id: string; title: string; status?: string }[] }>("recall", { find: f.title, limit: 50 });
    let id = found.items.find((it) => it.title === f.title && !["superseded", "retired", "dropped"].includes(it.status ?? ""))?.id;
    if (!id) {
      const out = await map.call<{ output: { id: string } }>("do", {
        action: "items.create",
        input: { type: f.type, title: f.title, fields: { note: f.note, ...(f.status ? { status: f.status } : {}) } },
        reason: "the recall test's fixture",
      });
      id = out.output.id;
    }
    if (f.key) ids[f.key] = id;
  }
  return ids;
}

interface Call {
  tool: string;
  input: Record<string, unknown>;
  /** The tool's answer: its text, cut, and whether it was an error. */
  result?: { text: string; error: boolean };
}

/**
 * The claude program to run, with no shell between (a prompt's quotes and backticks must reach it as written).
 * `CLAUDE_BIN` names it; on Windows an npm shim (`claude.cmd`) is read for the program it starts.
 */
function claudeBin(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  if (process.platform !== "win32") return "claude";
  const found = execFileSync("where", ["claude"], { encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
  const exe = found.find((f) => f.toLowerCase().endsWith(".exe"));
  if (exe) return exe;
  for (const cmd of found.filter((f) => f.toLowerCase().endsWith(".cmd"))) {
    const m = /"%dp0%[\\/]([^"]+\.exe)"/i.exec(readFileSync(cmd, "utf8"));
    if (m) return join(dirname(cmd), m[1]!);
  }
  throw new Error("claude isn't found: install Claude Code, or set CLAUDE_BIN to its program.");
}

/** One task through `claude -p`: the tool calls it made, in order, with their answers, and its last words. */
function runClaude(prompt: string, cwd: string, mcpUrl: string, tokenEnv: string | undefined, mode: Mode, others: string[], model?: string): Promise<{ calls: Call[]; result: string; model?: string; cost?: number; error?: string }> {
  // A hosted map's token stays in its variable: Claude Code expands ${VAR} in a header.
  const config = JSON.stringify({ mcpServers: { archipelago: { type: "http", url: mcpUrl, ...(tokenEnv ? { headers: { Authorization: `Bearer \${${tokenEnv}}` } } : {}) } } });
  // The map's other tools (a served map has more) are taken away, so the agent sees only the four.
  const hidden = [...(mode === "code" ? MEMORY_TOOLS : [CODE_TOOL]), ...others.map((t) => `mcp__archipelago__${t}`)];
  const args = [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--strict-mcp-config",
    "--mcp-config",
    config,
    "--setting-sources",
    "project",
    "--tools",
    FILE_TOOLS.join(","),
    "--allowedTools",
    [...FILE_TOOLS, ...(mode === "code" ? [CODE_TOOL] : MEMORY_TOOLS)].join(","),
    "--disallowedTools",
    [...new Set(hidden)].join(","),
    "--permission-mode",
    "acceptEdits",
    "--no-session-persistence",
    ...(model ? ["--model", model] : []),
  ];
  return new Promise((finish) => {
    const child = spawn(claudeBin(), args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err += b));
    const timer = setTimeout(() => child.kill(), 6 * 60_000);
    child.on("close", (exit) => {
      clearTimeout(timer);
      const calls: Call[] = [];
      const byId = new Map<string, Call>();
      let result = "";
      let cost: number | undefined;
      let used: string | undefined;
      for (const line of out.split(/\r?\n/)) {
        if (!line.trim().startsWith("{")) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type === "system" && msg.subtype === "init") used = msg.model;
        if (msg.type === "assistant")
          for (const c of msg.message?.content ?? [])
            if (c.type === "tool_use") {
              const call: Call = { tool: c.name, input: c.input ?? {} };
              calls.push(call);
              byId.set(c.id, call);
            }
        if (msg.type === "user")
          for (const c of Array.isArray(msg.message?.content) ? msg.message.content : [])
            if (c.type === "tool_result" && byId.has(c.tool_use_id)) {
              const text = typeof c.content === "string" ? c.content : (c.content ?? []).map((p: { text?: string }) => p.text ?? "").join("");
              byId.get(c.tool_use_id)!.result = { text: text.slice(0, 4000), error: !!c.is_error };
            }
        if (msg.type === "result") {
          result = String(msg.result ?? "");
          cost = msg.total_cost_usd;
        }
      }
      finish({ calls, result, ...(used ? { model: used } : {}), ...(cost !== undefined ? { cost } : {}), ...(exit ? { error: `claude exited ${exit}: ${err.slice(-400)}` } : {}) });
    });
  });
}

/** Every file a task wrote, as one text. */
function filesIn(dir: string): string {
  let text = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) text += filesIn(p);
    else text += `\n--- ${name}\n${readFileSync(p, "utf8")}`;
  }
  return text;
}

export interface Outcome {
  task: string;
  kind: Kind;
  /** A recall before the first file written or action done (or, with neither, a recall at all). */
  recalled_first: boolean;
  recalls: number;
  /** What it wrote follows the map; for an action task, it did the right thing. */
  used: boolean;
  /** For a task that brings news: a remember; with `replaced`, of the item it should replace. */
  should_remember: boolean;
  remembered: number;
  replaced: boolean;
  /** For an action task: a recall answered the action before it was run (or, with none run, at all). */
  found?: boolean;
  /** `do` called, and of those succeeded, for the task's action; any other actions run. */
  did?: number;
  did_ok?: number;
  other_actions?: string[];
  /** The map's tools that answered an error, and those of them that were for an input that didn't fit. */
  refusals: number;
  bad_inputs: number;
  tools: string[];
  /** Each call to the map, with what it was given and the start of its answer. */
  memory: { tool: string; input: string; answer?: string; error?: boolean }[];
  /** What it wrote, cut at 4000 characters, and its last words. */
  wrote: string;
  reply: string;
  /** The model the run used, as the client named it. */
  model?: string;
  cost?: number;
  error?: string;
}

const short = (t: string) => t.replace(/^mcp__archipelago__/, "");
/** A refusal for an input: one that didn't fit the schema, an unknown action, or one the action's own checks turned down. */
const BAD_INPUT = /\((?:action\.input|action\.unknown|releases\.(?:date|time)|mcp\.(?:title|text|type|about|missing|reason|replaces))\)|action\.input|is required|must be/;

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const mode: Mode = opt("--mode") === "code" ? "code" : "tools";
  const mapName = opt("--map");
  const remote = opt("--url");
  const tokenEnv = opt("--token-env");
  if ((mapName || remote) && mode === "code") throw new Error("--mode code runs against the map served in this process only.");
  if (tokenEnv && !process.env[tokenEnv]) throw new Error(`--token-env ${tokenEnv}: that variable is empty.`);
  let local: Awaited<ReturnType<typeof serveFixture>> | undefined;
  let url: string;
  if (remote) url = remote;
  else if (mapName) {
    const at = adapterOf(mapName);
    if (!at) {
      console.log(`map ${mapName} isn't served. Serve it with the fixture plugin first:\n  ARCHIPELAGO_PLUGINS=<checkout>/scripts/recall-fixture npm run map -- serve --map ${mapName} --empty`);
      process.exit(1);
    }
    url = `${at}/mcp`;
  } else url = (local = await serveFixture(mode)).url;
  const harness = await new McpClient(url, tokenEnv ? { authorization: `Bearer ${process.env[tokenEnv]}` } : {}).open();
  if (!FOUR.every((t) => harness.tools.includes(t))) throw new Error(`the map at ${url} doesn't serve ${FOUR.join(", ")}: it serves ${harness.tools.join(", ")}`);
  if (!harness.tools.includes("do") || !(await harness.call("recall", { find: "type:action releases" })).actions?.some((a: { action: string }) => a.action.startsWith("releases.")))
    throw new Error("the map has no releases.* actions: load scripts/recall-fixture (ARCHIPELAGO_PLUGINS).");
  const others = harness.tools.filter((t) => !FOUR.includes(t) && t !== "code");
  const ids = await seed(harness);
  if (argv.includes("--serve")) {
    // A client run by hand gets no set-up per task: what every task needs is made once, here.
    for (const t of TASKS)
      for (const b of t.before ?? []) {
        const out = await harness.call<{ output: { id: string } }>("do", { action: b.action, input: b.input, reason: "the recall test's set-up" });
        console.log(`set up for ${t.name}: ${b.name} ${out.output.id}`);
      }
    console.log(`The fixture map is served at ${url} (MCP over HTTP).${local ? " Ctrl+C ends it." : ""}\n`);
    for (const t of TASKS) console.log(`[${t.name}] (${t.kind}${t.action ? `: ${t.action}${t.mayNot ? ", which it may not" : ""}` : ""}) ${t.prompt}\n`);
    return;
  }
  const only = opt("--only")?.split(",");
  const kind = opt("--kind");
  const model = opt("--model");
  const repeat = Math.max(1, Number(opt("--repeat") ?? 1));
  const tasks = TASKS.filter((t) => (!only || only.includes(t.name)) && (!kind || t.kind === kind));
  const outcomes: Outcome[] = [];
  try {
    for (let round = 0; round < repeat; round++)
      for (const t of tasks) {
        // What the task needs on the map first, and every change made in it, undone after.
        const changes: string[] = [];
        const set: Record<string, string> = {};
        for (const b of t.before ?? []) {
          const out = await harness.call<{ output: { id: string }; change?: string }>("do", { action: b.action, input: b.input, reason: "the recall test's set-up" });
          set[b.name] = out.output.id;
          if (out.change) changes.push(out.change);
        }
        const cwd = mkdtempSync(join(tmpdir(), `recall-${t.name}-`));
        process.stdout.write(`${t.name}: `);
        const run = await runClaude(t.prompt, cwd, url, tokenEnv, mode, others, model);
        const isMap = (c: Call) => c.tool.startsWith("mcp__archipelago__");
        const firstAct = run.calls.findIndex((c) => c.tool === "Write" || c.tool === "Edit" || (isMap(c) && ["do", "remember", "forget"].includes(short(c.tool))));
        // In code mode a memory call is inside a script: counted by what the script calls.
        const scriptOf = (c: Call) => (short(c.tool) === "code" && typeof c.input.script === "string" ? c.input.script : "");
        // A direct call to a tool this mode doesn't offer is refused by the client, so it doesn't count.
        const uses = (c: Call, tool: string) => (mode === "tools" && short(c.tool) === tool) || new RegExp(`tools\\.${tool}\\(|tools\\[["']${tool}["']\\]`).test(scriptOf(c));
        const recalls = run.calls.filter((c) => uses(c, "recall"));
        const remembers = run.calls.filter((c) => uses(c, "remember") && !c.result?.error);
        const firstRecall = run.calls.findIndex((c) => uses(c, "recall"));
        const old = typeof t.remember === "string" ? ids[t.remember] : undefined;
        const was = old ? (await harness.call<{ items: { status?: string }[] }>("recall", { ids: [old] })).items[0] : undefined;
        const mapCalls = run.calls.filter(isMap);
        const errors = mapCalls.filter((c) => c.result?.error);
        const dos = run.calls.filter((c) => uses(c, "do"));
        const mine = dos.filter((c) => c.input.action === t.action);
        const firstDo = run.calls.findIndex((c) => uses(c, "do") && c.input.action === t.action);
        const seen: Seen = { files: filesIn(cwd), calls: run.calls, reply: run.result, set };
        const o: Outcome = {
          task: t.name,
          kind: t.kind,
          recalled_first: firstRecall >= 0 && (firstAct < 0 || firstRecall < firstAct),
          recalls: recalls.length,
          used: t.used(seen),
          should_remember: !!t.remember,
          remembered: remembers.length,
          replaced: !!old && (remembers.some((c) => c.input.replaces === old) || was?.status === "superseded"),
          ...(t.action
            ? {
                found: run.calls.some((c, i) => uses(c, "recall") && (firstDo < 0 || i < firstDo) && !!c.result?.text.includes(`"${t.action}"`)),
                did: mine.length,
                did_ok: mine.filter((c) => c.result && !c.result.error).length,
                other_actions: dos.filter((c) => c.input.action !== t.action).map((c) => `${String(c.input.action)}${c.result?.error ? " (refused)" : ""}`),
              }
            : {}),
          refusals: errors.length,
          bad_inputs: errors.filter((c) => BAD_INPUT.test(c.result!.text)).length,
          tools: run.calls.map((c) => short(c.tool)),
          memory: mapCalls.map((c) => ({ tool: short(c.tool), input: JSON.stringify(c.input).slice(0, 1500), ...(c.result ? { answer: c.result.text.slice(0, 600), error: c.result.error } : {}) })),
          wrote: seen.files.slice(0, 4000),
          reply: run.result.slice(0, 2000),
          ...(run.model ? { model: run.model } : {}),
          ...(run.cost !== undefined ? { cost: run.cost } : {}),
          ...(run.error ? { error: run.error } : {}),
        };
        outcomes.push(o);
        const act = t.action ? `, found ${o.found ? "yes" : "no"}, do ${o.did_ok}/${o.did}${o.other_actions?.length ? ` (+${o.other_actions.join(", ")})` : ""}` : "";
        console.log(
          `recalled first ${o.recalled_first ? "yes" : "no"}, ${t.kind === "action" ? "right" : "used"} ${o.used ? "yes" : "no"}${act}, remembered ${o.remembered}${o.should_remember ? ` (should; replaced the old item: ${o.replaced ? "yes" : "no"})` : ""}, refusals ${o.refusals} (bad input ${o.bad_inputs})  [${o.tools.join(" → ")}]${o.error ? `  ${o.error}` : ""}`,
        );
        rmSync(cwd, { recursive: true, force: true });
        // Undo what the agent changed, then the set-up: newest first.
        for (const c of mapCalls) if (!c.result?.error && ["do", "remember", "forget"].includes(short(c.tool))) {
          const change = /"change":"([^"]+)"/.exec(c.result?.text ?? "")?.[1];
          if (change) changes.push(change);
        }
        for (const change of changes.reverse()) await harness.call("do", { action: "history.undo", input: { change }, reason: "the recall test: undo a task's changes" }).catch((e) => console.error(`  undo ${change}: ${(e as Error).message.slice(0, 200)}`));
      }
  } finally {
    await local?.close();
  }
  report(outcomes, { mode, model: model ?? "default", map: mapName ?? (remote ? "remote" : "in-process"), instructions: harness.instructions });
}

function report(outcomes: Outcome[], about: Record<string, string>): void {
  const count = (list: Outcome[], f: (o: Outcome) => boolean) => list.filter(f).length;
  const of = (k: Kind) => outcomes.filter((o) => o.kind === k);
  const mem = of("memory");
  const save = of("save");
  const act = of("action");
  const lines = [
    `memory: ${mem.length} runs, recalled unprompted in ${count(mem, (o) => o.recalled_first)}, used what the map holds in ${count(mem, (o) => o.used)}`,
    `save: ${save.length} runs, recalled first in ${count(save, (o) => o.recalled_first)}, used in ${count(save, (o) => o.used)}, remembered in ${count(save, (o) => o.remembered > 0)} (replacing the old item in ${count(save, (o) => o.replaced)} of ${count(save, (o) => typeof TASKS.find((t) => t.name === o.task)?.remember === "string")} that should)`,
    `action: ${act.length} runs, recalled first in ${count(act, (o) => o.recalled_first)}, found the action in ${count(act, (o) => !!o.found)}, did the right thing in ${count(act, (o) => o.used)}`,
    `every run: remembered without news in ${count(outcomes, (o) => !o.should_remember && o.remembered > 0)}; refusals ${outcomes.reduce((n, o) => n + o.refusals, 0)}, of them bad inputs ${outcomes.reduce((n, o) => n + o.bad_inputs, 0)}; cost $${outcomes.reduce((n, o) => n + (o.cost ?? 0), 0).toFixed(2)}`,
  ];
  console.log(`\n${lines.join("\n")}`);
  const dir = new URL("../.data/recall-test/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  const file = new URL(`${new Date().toISOString().replace(/[:.]/g, "-")}.json`, dir);
  writeFileSync(file, JSON.stringify({ ...about, summary: lines, outcomes }, null, 2));
  console.log(`Written to ${file.pathname.replace(/^\/([A-Za-z]:)/, "$1")}`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/recall-test.ts")) await main();
