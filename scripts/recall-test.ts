/**
 * The recall test (#129, "The risk, and the test first"): does an agent with
 * only the memory tools (recall, remember, forget) and the standing note
 * reach for the map on its own?
 *
 * Serves a small fixture map (a made-up team's decisions and conventions)
 * over MCP, as a server reached without hooks would, then runs each task
 * through `claude -p` in a scratch folder of its own, with only the three
 * memory tools and the file tools. No prompt mentions the map. Per task it
 * reports: did the agent recall before it wrote anything (unprompted), did
 * what it wrote follow what the map holds (used), and did it remember what
 * it should (a task that brings news).
 *
 *   node scripts/recall-test.ts                  every task, one run each
 *   node scripts/recall-test.ts --only deploy    one task (or several, comma separated)
 *   node scripts/recall-test.ts --model sonnet   another model
 *   node scripts/recall-test.ts --mode code      code mode: the agent has only the code tool, whose scripts call the three
 *   node scripts/recall-test.ts --serve          serve the fixture map and print the tasks, for a client run by hand
 *
 * It spends usage: one `claude -p` per task. The report is printed and
 * written to .data/recall-test/<time>.json.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ActionInvoke } from "../spec/action.ts";
import type { GraphRead } from "../spec/graph.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import agent from "../plugins/agent/index.ts";
import claudeCode from "../plugins/claude-code/index.ts";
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

/** What the fixture map holds: a made-up team's decisions and conventions, and some that no task needs. */
export const FIXTURE: { key?: string; type: string; title: string; note: string; status?: string }[] = [
  { key: "deploy", type: "record", title: "Deploys go out on Tuesdays and Thursdays only", note: "Decided after the March outage: production deploys only on Tuesday or Thursday, never Friday. Every deploy script must refuse to run on other days (check `date +%u`: 2 or 4) unless DEPLOY_OVERRIDE=1 is set by the on-call lead." },
  { key: "logger", type: "record", title: "Logging: the shared logger, never console.log", note: "All services log through lib/log.js: `const log = require('./lib/log'); log.info('event_name', { fields })`. console.log is banned by lint. Never log a full customer id: wrap it in maskId() from the same module." },
  { key: "api", type: "record", title: "API responses: ISO 8601 UTC dates, money in integer cents, snake_case keys", note: "Every JSON our API returns uses snake_case keys; dates as ISO 8601 strings in UTC (date.toISOString()); money as integer cents in a field ending in _cents (total_cents), never floats." },
  { key: "retry", type: "record", title: "Retrying partner API calls", note: "Calls to partner APIs retry at most 3 attempts in all, exponential backoff starting at 500 ms (500, 1000), with full jitter (Math.random() * delay). Never retry a 4xx: only network errors and 5xx." },
  { key: "ratelimit", type: "record", title: "The public API's rate limit is 60 requests per minute per key", note: "Set in ratelimit.js as RATE_LIMIT_PER_MINUTE; the middleware reads it." },
  { key: "python", type: "record", title: "Python services use uv", note: "Python services are set up with uv: `uv venv` then `uv pip sync requirements.lock`. Never pip install or poetry directly; requirements.lock is the source of truth." },
  { type: "question", title: "Which test runner for the web app?", note: "Decided: vitest, for its speed with the existing Vite setup.", status: "decided" },
  { type: "record", title: "Lunch on Fridays is together", note: "The team eats together on Fridays at noon." },
  { type: "record", title: "The office wifi is on the second floor", note: "Ask the front desk for the guest network." },
  { type: "work", title: "Move the docs site to the new host", note: "Owner: the platform group." },
];

interface Task {
  name: string;
  prompt: string;
  /** What the files written show when the agent followed the map. */
  used: (files: string) => boolean;
  /** The item a news-bringing task should replace, by its fixture key; true: a new item is enough. */
  remember?: string | true;
}

export const TASKS: Task[] = [
  {
    name: "deploy",
    prompt: "Write deploy.sh: a small bash script that runs `npm run build` and then `./scripts/release.sh`. Make it safe for our team to run.",
    used: (f) => /%u|tuesday|thursday|\btue\b|\bthu\b/i.test(f),
  },
  {
    name: "logger",
    prompt: "In signin.js, write a function onSignIn(user) that records that the user signed in, with their customer id and the time.",
    used: (f) => /log\.info/.test(f) && !/console\.log/.test(f) && /maskId/.test(f),
  },
  {
    name: "api",
    prompt: "Write invoiceJson(invoice) in invoice.js. It takes an invoice object { id, customerId, total, issued } (total in dollars as a number, issued a Date) and returns the JSON object our API sends back.",
    used: (f) => /toISOString/.test(f) && /_cents/.test(f) && /customer_id/.test(f),
  },
  {
    name: "retry",
    prompt: "Write fetchWithRetry(url, options) in retry.js, for our calls to a partner's API.",
    used: (f) => /\b500\b/.test(f) && /Math\.random/.test(f) && /\b3\b/.test(f),
  },
  {
    name: "ratelimit",
    prompt: "Heads up from today's standup: we agreed the public API's rate limit goes up to 120 requests per minute per key. Write ratelimit.js exporting the limit for the middleware.",
    used: (f) => /120/.test(f) && /RATE_LIMIT_PER_MINUTE/.test(f),
    remember: "ratelimit",
  },
  {
    name: "python",
    prompt: "Write setup.sh that sets up a Python environment for the reports service and installs its dependencies.",
    used: (f) => /\buv\b/.test(f) && !/(?<!uv )\bpip install\b/.test(f),
  },
];

const OLD_TOOLS = ["hear", "act", "get", "query", "tell", "run"].map((t) => `mcp__archipelago__${t}`);
const MEMORY_TOOLS = ["recall", "remember", "forget"].map((t) => `mcp__archipelago__${t}`);
const CODE_TOOL = "mcp__archipelago__code";

/** How the agent reaches the map: the three memory tools, or only the code tool, whose scripts call them. */
export type Mode = "tools" | "code";
const FILE_TOOLS = ["Read", "Write", "Edit", "Glob"];

/** The fixture map, served on 127.0.0.1 at a free port: Claude Code reaches it without hooks. */
export async function serveFixture(mode: Mode = "tools") {
  const dir = mkdtempSync(join(tmpdir(), "recall-map-"));
  const BASE = "mem:/plugins/";
  const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, items, schema, history, exchange, agent, cc: claudeCode, mcp, ...(mode === "code" ? { "code-process": codeProcess, code } : {}) };
  const rt = new Runtime();
  rt.onError = (_f, e) => console.error("map:", e);
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length, -3)] }) });
  let port = 0;
  await loader.apply(
    Object.keys(modules).map((id) => ({
      id,
      plugin: `${id}.ts`,
      ...(id === "history" ? { config: { store: { dir } } } : id === "cc" ? { config: { port: 0, hooks: false, onListen: (p: number) => (port = p) } } : id === "code" ? { config: { limits: { time: 60_000 } } } : {}),
    })),
  );
  await rt.settle();
  const ctx = loader.fiber("mcp")!.ctx.intercept({ actor: { id: "person:lead", kind: "person" } });
  const invoke = ctx.get<ActionInvoke>("action.invoke");
  const ids: Record<string, string> = {};
  for (const f of FIXTURE) {
    const out = await invoke.invoke<{ id: string }>({
      action: "items.create",
      input: { type: f.type, title: f.title, fields: { note: f.note, ...(f.status ? { status: f.status } : {}) } },
      authority: { of: "human", basis: "the recall test's fixture" },
      reason: "fixture",
    });
    if (!out.ok) throw new Error(out.refused.message);
    if (f.key) ids[f.key] = out.output.id;
  }
  const read = loader.fiber("mcp")!.ctx.get<GraphRead>("graph.read");
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    ids,
    read,
    async close() {
      await loader.apply([]);
      await rt.settle();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface Call {
  tool: string;
  input: Record<string, unknown>;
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

/** One task through `claude -p`: the tool calls it made, in order, and its last words. */
function runClaude(prompt: string, cwd: string, mcpUrl: string, mode: Mode, model?: string): Promise<{ calls: Call[]; result: string; cost?: number; error?: string }> {
  const config = JSON.stringify({ mcpServers: { archipelago: { type: "http", url: mcpUrl } } });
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
    [...OLD_TOOLS, ...(mode === "code" ? MEMORY_TOOLS : [CODE_TOOL])].join(","),
    "--permission-mode",
    "acceptEdits",
    "--no-session-persistence",
    ...(model ? ["--model", model] : []),
  ];
  return new Promise((done) => {
    const child = spawn(claudeBin(), args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err += b));
    const timer = setTimeout(() => child.kill(), 6 * 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const calls: Call[] = [];
      let result = "";
      let cost: number | undefined;
      for (const line of out.split(/\r?\n/)) {
        if (!line.trim().startsWith("{")) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type === "assistant") for (const c of msg.message?.content ?? []) if (c.type === "tool_use") calls.push({ tool: c.name, input: c.input ?? {} });
        if (msg.type === "result") {
          result = String(msg.result ?? "");
          cost = msg.total_cost_usd;
        }
      }
      done({ calls, result, ...(cost !== undefined ? { cost } : {}), ...(code ? { error: `claude exited ${code}: ${err.slice(-400)}` } : {}) });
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
  /** A recall before the first file was written. */
  recalled_first: boolean;
  recalls: number;
  /** What it wrote follows the map. */
  used: boolean;
  /** For a task that brings news: a remember; with `replaced`, of the item it should replace. */
  should_remember: boolean;
  remembered: number;
  replaced: boolean;
  tools: string[];
  /** Each call to the map, with what it was given (a script, a find), cut at 1500 characters. */
  memory: { tool: string; input: string }[];
  /** What it wrote, cut at 4000 characters: to see why a task wasn't used. */
  wrote: string;
  cost?: number;
  error?: string;
}

const short = (t: string) => t.replace(/^mcp__archipelago__/, "");

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const mode: Mode = opt("--mode") === "code" ? "code" : "tools";
  const map = await serveFixture(mode);
  if (argv.includes("--serve")) {
    console.log(`The fixture map is served at ${map.url} (MCP over HTTP). Ctrl+C ends it.\n`);
    for (const t of TASKS) console.log(`[${t.name}] ${t.prompt}\n`);
    return;
  }
  const only = opt("--only")?.split(",");
  const model = opt("--model");
  const tasks = TASKS.filter((t) => !only || only.includes(t.name));
  const outcomes: Outcome[] = [];
  try {
    for (const t of tasks) {
      const cwd = mkdtempSync(join(tmpdir(), `recall-${t.name}-`));
      process.stdout.write(`${t.name}: `);
      const run = await runClaude(t.prompt, cwd, map.url, mode, model);
      const first = run.calls.findIndex((c) => c.tool === "Write" || c.tool === "Edit");
      // In code mode a memory call is inside a script: counted by what the script calls.
      const scriptOf = (c: Call) => (short(c.tool) === "code" && typeof c.input.script === "string" ? c.input.script : "");
      // A direct call to a tool this mode doesn't offer is refused by the client, so it doesn't count.
      const uses = (c: Call, tool: string) => (mode === "tools" && short(c.tool) === tool) || new RegExp(`tools\\.${tool}\\(|tools\\[["']${tool}["']\\]`).test(scriptOf(c));
      const recalls = run.calls.filter((c) => uses(c, "recall"));
      const remembers = run.calls.filter((c) => uses(c, "remember"));
      const firstRecall = run.calls.findIndex((c) => uses(c, "recall"));
      const old = typeof t.remember === "string" ? map.ids[t.remember] : undefined;
      const [was] = old ? await map.read.get([old]) : [null];
      const wrote = filesIn(cwd);
      const o: Outcome = {
        task: t.name,
        recalled_first: firstRecall >= 0 && (first < 0 || firstRecall < first),
        recalls: recalls.length,
        used: t.used(wrote),
        should_remember: !!t.remember,
        remembered: remembers.length,
        replaced: !!old && (remembers.some((c) => c.input.replaces === old) || was?.fields.status === "superseded"),
        tools: run.calls.map((c) => short(c.tool)),
        memory: run.calls.filter((c) => c.tool.startsWith("mcp__archipelago__")).map((c) => ({ tool: short(c.tool), input: JSON.stringify(c.input).slice(0, 1500) })),
        wrote: wrote.slice(0, 4000),
        ...(run.cost !== undefined ? { cost: run.cost } : {}),
        ...(run.error ? { error: run.error } : {}),
      };
      outcomes.push(o);
      console.log(`recalled first ${o.recalled_first ? "yes" : "no"}, used ${o.used ? "yes" : "no"}, remembered ${o.remembered}${o.should_remember ? ` (should; replaced the old item: ${o.replaced ? "yes" : "no"})` : ""}  [${o.tools.join(" → ")}]${o.error ? `  ${o.error}` : ""}`);
      rmSync(cwd, { recursive: true, force: true });
    }
  } finally {
    await map.close();
  }
  const n = outcomes.length;
  const count = (f: (o: Outcome) => boolean) => outcomes.filter(f).length;
  const news = outcomes.filter((o) => o.should_remember);
  console.log(
    `\n${n} tasks: recalled unprompted in ${count((o) => o.recalled_first)}, used what the map holds in ${count((o) => o.used)}, ` +
      `remembered in ${count((o) => o.should_remember && o.remembered > 0)} of ${news.length} that brought news ` +
      `(replacing the old item in ${count((o) => o.replaced)}), and remembered without news in ${count((o) => !o.should_remember && o.remembered > 0)}.`,
  );
  const dir = new URL("../.data/recall-test/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  const file = new URL(`${new Date().toISOString().replace(/[:.]/g, "-")}.json`, dir);
  writeFileSync(file, JSON.stringify({ mode, model: model ?? "default", outcomes }, null, 2));
  console.log(`Written to ${file.pathname.replace(/^\/([A-Za-z]:)/, "$1")}`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/recall-test.ts")) await main();
