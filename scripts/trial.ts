/**
 * Does the map help a minimal agent, or only cost it? A trial replays a
 * repository's commits as tasks, one after another, to a Freehand-like
 * Claude Code (headless, Bash its only tool, a short prompt of its own, no
 * hooks, no MCP, no skills), on the person's subscription. Each commit's
 * own tests, hidden from the agent, grade it.
 *
 *   node scripts/trial.ts <trial.json> --arm a|b [--map <scratch>] [--repeat n] [--only i,j] [--out file] [--keep]
 *
 * Arm `a`: the agent alone. Arm `b`: the same, and one more paragraph: its
 * long-term memory is a map it reaches from bash (scripts/ask.ts, as
 * `archipelago`). The map is a scratch map that starts empty for the
 * sequence and that the agent fills as it goes; tasks run in commit order,
 * so a later task can use what an earlier one kept. Never `live`.
 *
 * trial.json:
 *   repo     a git repository (path or URL); each task works in its own fresh clone
 *   commits  the commits, oldest first (each changes at least one test file)
 *   tests    a regex for test files: the commit's own are the grader, put back after the agent is done
 *   or, tasks written for the trial:
 *   base     the commit every task starts from
 *   tasks    [{ prompt, tests: { "<path in the repo>": "<local file>" } }]: the hidden tests, put in after the agent is done
 *   run      the test command, `{files}` standing for the task's test files
 *   setup?   a command run in each clone before the agent starts (e.g. npm ci)
 *   link?    { "node_modules": "<abs path>" }: links made in each clone (a junction on Windows), taken away before the clone is
 *   model?   default "opus"
 *   budget?  --max-budget-usd for each run (default 2)
 *
 * Each task appends one JSON line to the output (default
 * `trial-<arm>-<time>.jsonl` in the temp folder): commit, pass, cost_usd,
 * turns, duration, tokens, bash calls and how many were `archipelago`.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const PROMPT = `You are a coding agent working in the git repository in your current folder. Tool: Bash.
Make the change the task below asks for, as the repository's author would. Hidden tests will check it.
When you are done, reply without calling a tool: say what you changed.`;

export const MEMORY = `You have a long-term memory, shared by every task in this repository: a map you reach from bash with the \`archipelago\` command (\`archipelago help\` says how). Read it when it may save you work, and before you finish, keep there what a later task here would want to know (\`archipelago tell\`).`;

/** A task written for the trial: what the agent is asked, at `base`, and the hidden test files that grade it. */
export interface WrittenTask {
  prompt: string;
  /** Path in the repository to a local file: put there after the agent is done, then `run`'s `{files}`. */
  tests: { [path: string]: string };
}

export interface Trial {
  repo: string;
  /** Commits replayed as tasks, oldest first; or, with `base`, `tasks` written for the trial. */
  commits?: string[];
  base?: string;
  tasks?: WrittenTask[];
  /** For commits: a regex for test files. */
  tests?: string;
  run: string;
  setup?: string;
  link?: { [path: string]: string };
  model?: string;
  budget?: number;
}

export interface Outcome {
  task: number;
  commit: string;
  arm: "a" | "b";
  repeat: number;
  map?: string;
  session: string;
  pass: boolean;
  test_tail?: string;
  cost_usd?: number;
  turns?: number;
  duration_ms?: number;
  tokens?: { input: number; output: number; cache_read: number; cache_write: number };
  bash: number;
  map_calls: number;
  error?: string;
}

/** The system prompt: the short prompt, and on arm b the memory paragraph. The commit's message goes on stdin. */
export const systemOf = (arm: "a" | "b") => [PROMPT, ...(arm === "b" ? [MEMORY] : [])].join("\n\n");

/** Claude Code's own executable: on Windows the .exe npm's claude.cmd starts, so no shell rewrites the arguments. */
export function findClaude(): string {
  if (process.platform !== "win32") return "claude";
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    if (existsSync(join(dir, "claude.exe"))) return join(dir, "claude.exe");
    const npm = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    if (existsSync(npm)) return npm;
  }
  throw new Error("No claude.exe on the PATH.");
}

/** Claude Code's arguments: headless, Bash only, nothing of the person's loaded. */
export function claudeArgs(o: { model: string; session: string; budget: number; system: string }): string[] {
  return [
    "-p",
    "--model", o.model,
    "--session-id", o.session,
    "--output-format", "json",
    "--system-prompt", o.system,
    "--tools", "Bash",
    "--allowedTools", "Bash",
    // Only the clone's own local settings (it has none): no user or project hooks, so nothing reports to the person's maps.
    "--setting-sources", "local",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--max-budget-usd", String(o.budget),
  ];
}

export interface Counted {
  bash: number;
  map_calls: number;
  /** Model turns: assistant messages, each counted once (a message is written over several lines). */
  turns: number;
  /** The whole session's, from its last `cost-state` line: Claude Code's own answer covers only what followed the last background task. */
  cost_usd?: number;
  duration_ms?: number;
  tokens?: { input: number; output: number; cache_read: number; cache_write: number };
}

/** What a run did, read from its transcript: bash calls (each once) and how many reached the map, turns, cost, time, tokens. */
export function readTranscript(jsonl: string): Counted {
  const calls = new Map<string, string>();
  const turns = new Set<string>();
  let cost: { totalCostUSD?: number; totalDuration?: number; modelUsage?: Record<string, Record<string, number>> } | undefined;
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line) as { type?: string; message?: { id?: string; content?: { type?: string; id?: string; name?: string; input?: { command?: string } }[] } } & typeof cost;
      if (m.type === "cost-state") cost = m;
      if (m.type !== "assistant") continue;
      if (m.message?.id) turns.add(m.message.id);
      for (const c of m.message?.content ?? []) if (c.type === "tool_use" && c.name === "Bash") calls.set(c.id ?? `${calls.size}`, c.input?.command ?? "");
    } catch {
      // a line cut short: skip it
    }
  }
  const commands = [...calls.values()];
  const out: Counted = { bash: commands.length, map_calls: commands.filter((c) => /(^|[\s;&|(])archipelago\s/.test(c)).length, turns: turns.size };
  if (cost) {
    if (typeof cost.totalCostUSD === "number") out.cost_usd = cost.totalCostUSD;
    if (typeof cost.totalDuration === "number") out.duration_ms = cost.totalDuration;
    const t = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
    for (const u of Object.values(cost.modelUsage ?? {})) {
      t.input += u.inputTokens ?? 0;
      t.output += u.outputTokens ?? 0;
      t.cache_read += u.cacheReadInputTokens ?? 0;
      t.cache_write += u.cacheCreationInputTokens ?? 0;
    }
    out.tokens = t;
  }
  return out;
}

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.trim()}`);
  return r.stdout;
};

const sh = (cwd: string, command: string, env: NodeJS.ProcessEnv, timeout = 10 * 60_000) =>
  spawnSync(command, { cwd, env, shell: true, encoding: "utf8", timeout, maxBuffer: 64 << 20 });

/** Links are taken away first: removing a folder must never reach through one. */
function cleanup(dir: string, links: string[]) {
  for (const l of links) {
    const p = join(dir, l);
    try {
      if (lstatSync(p).isSymbolicLink()) unlinkSync(p);
    } catch {
      // not there
    }
  }
  rmSync(dir, { recursive: true, force: true });
}

function transcriptOf(session: string): string | undefined {
  const root = join(homedir(), ".claude", "projects");
  if (!existsSync(root)) return undefined;
  for (const d of readdirSync(root)) {
    const f = join(root, d, `${session}.jsonl`);
    if (existsSync(f)) return readFileSync(f, "utf8");
  }
  return undefined;
}

/** A shim folder holding `archipelago`, for arm b's PATH. */
function shim(dir: string): string {
  const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const ask = join(here, "scripts", "ask.ts").replace(/\\/g, "/");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "archipelago"), `#!/bin/sh\nexec node --disable-warning=ExperimentalWarning "${ask}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(dir, "archipelago.cmd"), `@node --disable-warning=ExperimentalWarning "${ask}" %*\r\n`);
  return dir;
}

export async function runTask(t: Trial, i: number, o: { arm: "a" | "b"; repeat: number; map?: string; root: string; keep: boolean }): Promise<Outcome> {
  const written = t.tasks?.[i];
  const commit = written ? t.base! : t.commits![i]!;
  const session = randomUUID();
  const dir = join(o.root, `${String(i).padStart(2, "0")}-${o.arm}${o.repeat}-${commit.slice(0, 8)}`);
  const links = Object.keys(t.link ?? {});
  const base: Outcome = { task: i, commit, arm: o.arm, repeat: o.repeat, ...(o.map ? { map: o.map } : {}), session, pass: false, bash: 0, map_calls: 0 };
  try {
    git(o.root, "clone", "--quiet", "--no-checkout", t.repo, dir);
    let tests: string[];
    let message: string;
    if (written) {
      git(dir, "checkout", "--quiet", commit);
      tests = Object.keys(written.tests);
      message = written.prompt;
    } else {
      git(dir, "checkout", "--quiet", `${commit}^`);
      const changed = git(dir, "diff", "--name-only", `${commit}^`, commit).split("\n").filter(Boolean);
      const testRe = new RegExp(t.tests ?? "test");
      tests = changed.filter((f) => testRe.test(f));
      if (!tests.length) return { ...base, error: "the commit changes no test file" };
      message = git(dir, "log", "-1", "--format=%B", commit);
    }
    for (const [p, target] of Object.entries(t.link ?? {})) symlinkSync(target, join(dir, p), "junction");
    // pip installs only into a virtual environment (one the agent makes in its clone goes with it): an agent once
    // installed a repository and its dependencies into the person's own Python.
    const env: NodeJS.ProcessEnv = { ...process.env, PIP_REQUIRE_VIRTUALENV: "true" };
    // Arm a reaches no map, even with `archipelago` on the PATH: an empty home has none.
    if (o.arm === "a") Object.assign(env, { ARCHIPELAGO_HOME: join(o.root, "no-home"), ARCHIPELAGO_MAP: "none" });
    else Object.assign(env, { ARCHIPELAGO_MAP: o.map, ARCHIPELAGO_SESSION: session, ARCHIPELAGO_QUIET: "1", ARCHIPELAGO_AGENT: "trial", PATH: `${shim(join(o.root, "shim"))}${delimiter}${process.env.PATH}` });
    if (t.setup) {
      const s = sh(dir, t.setup, env);
      if (s.status !== 0) return { ...base, error: `setup failed: ${(s.stderr || s.stdout).slice(-400)}` };
    }

    const started = Date.now();
    const r = spawnSync(findClaude(), claudeArgs({ model: t.model ?? "opus", session, budget: t.budget ?? 2, system: systemOf(o.arm) }), {
      cwd: dir,
      env,
      input: `Task:\n${message.trim()}`,
      encoding: "utf8",
      timeout: 30 * 60_000,
      maxBuffer: 64 << 20,
    });
    const out = (() => {
      try {
        return JSON.parse(r.stdout) as { total_cost_usd?: number; is_error?: boolean; result?: string };
      } catch {
        return undefined;
      }
    })();
    const counted = readTranscript(transcriptOf(session) ?? "");

    // Grade: the hidden tests (the task's files, or the commit's own) over the agent's, then the test command.
    if (written) for (const [p, from] of Object.entries(written.tests)) writeFileSync(join(dir, p), readFileSync(from));
    else git(dir, "checkout", "--quiet", commit, "--", ...tests);
    const graded = sh(dir, t.run.replace("{files}", tests.map((f) => JSON.stringify(f)).join(" ")), env);
    return {
      ...base,
      pass: graded.status === 0,
      ...(graded.status === 0 ? {} : { test_tail: `${graded.stdout}\n${graded.stderr}`.trim().slice(-600) }),
      ...(out?.total_cost_usd !== undefined ? { cost_usd: out.total_cost_usd } : {}),
      duration_ms: Date.now() - started,
      ...counted,
      ...(!out ? { error: `claude: ${(r.stderr || r.stdout || String(r.error ?? "")).slice(-400)}` } : out.is_error ? { error: String(out.result ?? "is_error").slice(0, 400) } : {}),
    };
  } catch (e) {
    return { ...base, error: (e as Error).message.slice(0, 400) };
  } finally {
    if (!o.keep) cleanup(dir, links);
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { arm: { type: "string" }, map: { type: "string" }, repeat: { type: "string", default: "1" }, only: { type: "string" }, out: { type: "string" }, keep: { type: "boolean", default: false } },
  });
  const file = positionals[0];
  const arm = values.arm;
  if (!file || (arm !== "a" && arm !== "b")) {
    console.log("node scripts/trial.ts <trial.json> --arm a|b [--map <scratch>] [--repeat n] [--only i,j] [--out file] [--keep]");
    process.exit(2);
  }
  if (arm === "b" && (!values.map || values.map === "live")) {
    console.log("Arm b needs a scratch map that starts empty: --map <name> (npm run map -- up --map <name> --empty). Never live.");
    process.exit(2);
  }
  const t = JSON.parse(readFileSync(file, "utf8")) as Trial;
  const repeat = Number(values.repeat);
  const only = values.only ? new Set(values.only.split(",").map(Number)) : undefined;
  const root = join(tmpdir(), "archipelago-trial", `${arm}${repeat}-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  const out = values.out ?? join(tmpdir(), "archipelago-trial", `trial-${arm}${repeat}-${Date.now()}.jsonl`);
  const count = t.tasks ? t.tasks.length : (t.commits?.length ?? 0);
  if (t.tasks && !t.base) {
    console.log("Written tasks need base: the commit they start from.");
    process.exit(2);
  }
  console.log(`arm ${arm}, repeat ${repeat}${values.map ? `, map ${values.map}` : ""}: ${count} tasks, results in ${out}`);
  for (let i = 0; i < count; i++) {
    if (only && !only.has(i)) continue;
    const r = await runTask(t, i, { arm, repeat, ...(values.map ? { map: values.map } : {}), root, keep: values.keep });
    appendFileSync(out, JSON.stringify(r) + "\n");
    console.log(`${i} ${r.commit.slice(0, 8)} ${r.pass ? "pass" : "FAIL"} $${(r.cost_usd ?? 0).toFixed(2)} ${r.turns ?? "?"} turns ${Math.round((r.duration_ms ?? 0) / 1000)}s bash ${r.bash} map ${r.map_calls}${r.error ? ` (${r.error.split("\n")[0]})` : ""}`);
  }
  if (!values.keep) rmSync(root, { recursive: true, force: true });
}
