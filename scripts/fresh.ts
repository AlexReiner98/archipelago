/**
 * A new person's first sessions, again and again: a map with nothing on it,
 * a sample repository, and Claude Code wired to that map only.
 *
 *   npm run fresh                  wipe, start an empty map, open it, start Claude Code
 *   npm run fresh -- --next        another session on the same map (no wipe)
 *   npm run fresh -- --step 3      wipe, then stand in for sessions 1 and 2, so the session is the third
 *   npm run fresh -- --hosted      as a hosted guest: the hosted server, this checkout as its public code
 *   npm run fresh -- --stop        stop the fresh server
 *
 * Options:
 *   --repo dir       copy this folder (a git clone when it is a repository) as the sample, not the shop
 *   --model name     Claude Code's model (default: Claude Code's own)
 *   --port n         the page's port (default 5690; hosted: the gateway's, default 5790, its maps from 5780)
 *   --no-browser     don't open the page
 *   --no-claude      don't start Claude Code (print how to)
 *   --now            start Claude Code at once; by default the first session waits
 *                    for Enter, so the Connect card can be seen before a run lands
 *   --dir dir        the fresh folder (default <tmp>/archipelago-fresh)
 *   -- …             anything after `--` goes to claude
 *
 * Hosted needs the hosted repository's folder in ARCHIPELAGO_HOSTED (or
 * --hosted-repo). The page opens as a guest; the script waits for that guest
 * and makes its token itself, so Claude Code can start at once (the page's
 * own "Make a token" still works, for looking at it).
 *
 * Wiping removes the fresh folder and Claude Code's own project folder for
 * the sample (~/.claude/projects/<it>: its transcripts and memory), so every
 * run starts cold. Nothing else of the person's is read or written: Claude
 * Code runs with only project and local settings and only this map's MCP
 * server (`--setting-sources project,local --strict-mcp-config`).
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { claudeArgs, claudeConfig, paths, projectDirName, SAMPLE, skipped, urls, type Where } from "./fresh-plan.ts";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dash = process.argv.indexOf("--");
const { values } = parseArgs({
  args: process.argv.slice(2, dash < 0 ? undefined : dash),
  allowNegative: true,
  options: {
    next: { type: "boolean", default: false },
    step: { type: "string" },
    hosted: { type: "boolean", default: false },
    "hosted-repo": { type: "string" },
    stop: { type: "boolean", default: false },
    repo: { type: "string" },
    model: { type: "string" },
    port: { type: "string" },
    browser: { type: "boolean", default: true },
    claude: { type: "boolean", default: true },
    now: { type: "boolean", default: false },
    dir: { type: "string" },
  },
});
const extra = dash < 0 ? [] : process.argv.slice(dash + 1);
const base = resolve(values.dir ?? join(tmpdir(), "archipelago-fresh"));
const p = paths(base);

interface State {
  hosted: boolean;
  port: number;
  pid?: number;
}
const readState = (): State | undefined => {
  try {
    return JSON.parse(readFileSync(p.state, "utf8")) as State;
  } catch {
    return undefined;
  }
};
const say = (s: string) => console.log(`fresh: ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const answers = async (url: string) => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
};

/** Stop the fresh server this script started, and wait until it stops answering. */
async function stop() {
  const s = readState();
  if (!s?.pid) return;
  if (alive(s.pid)) {
    // A hosted gateway has map processes under it: take the whole tree on Windows.
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(s.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-s.pid);
  }
  for (let i = 0; i < 40 && (await answers(urls({ base, port: s.port, hosted: s.hosted }).page)); i++) await sleep(250);
  writeFileSync(p.state, JSON.stringify({ ...s, pid: undefined }));
}

/** Everything of the last fresh run goes: its data, its sample, and Claude Code's folder for the sample. */
function wipe() {
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(base, { recursive: true, force: true });
      break;
    } catch {
      // A file still held for a moment by the server that just stopped.
      execFileSync(process.execPath, ["-e", "setTimeout(()=>{},300)"]);
    }
  }
  rmSync(join(homedir(), ".claude", "projects", projectDirName(p.repo)), { recursive: true, force: true });
}

function sample() {
  mkdirSync(dirname(p.repo), { recursive: true });
  if (values.repo) {
    const from = resolve(values.repo);
    if (existsSync(join(from, ".git"))) execFileSync("git", ["clone", "--quiet", "--no-hardlinks", from, p.repo]);
    else cpSync(from, p.repo, { recursive: true, filter: (s) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(s) });
    return;
  }
  mkdirSync(p.repo, { recursive: true });
  for (const [name, text] of Object.entries(SAMPLE)) writeFileSync(join(p.repo, name), text);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=fresh", "-c", "user.email=fresh@example.test", "-c", "core.autocrlf=false", ...a], { cwd: p.repo, stdio: "ignore" });
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "A tiny shop");
}

/** Start the server detached, its output in the fresh folder, and wait until the page answers. */
async function start(w: Where): Promise<number> {
  mkdirSync(base, { recursive: true });
  const log = join(base, "server.log");
  let args: string[];
  let env = { ...process.env };
  if (w.hosted) {
    const hostedRepo = resolve(values["hosted-repo"] ?? process.env.ARCHIPELAGO_HOSTED ?? "");
    if (!values["hosted-repo"] && !process.env.ARCHIPELAGO_HOSTED) throw new Error("--hosted needs the hosted repository's folder: set ARCHIPELAGO_HOSTED or pass --hosted-repo.");
    args = [join(hostedRepo, "server.ts"), "--port", String(w.port), "--inner", String(w.port - 10), "--data", p.hosted];
    env = { ...env, ARCHIPELAGO_PUBLIC: here, ARCHIPELAGO_ORIGIN: `http://127.0.0.1:${w.port}` };
  } else {
    args = [join(here, "app", "server.ts"), "--data", p.data, "--port", String(w.port), "--no-write"];
  }
  // Something else on the port (another session's server) would answer for this one: refuse, don't guess.
  const taken = await Promise.all((w.hosted ? [w.port, w.port - 10] : [w.port, w.port + 1, w.port + 2]).map(async (n) => ((await answers(`http://127.0.0.1:${n}/`)) ? n : 0)));
  if (taken.some(Boolean)) throw new Error(`port ${taken.filter(Boolean).join(", ")} is in use by something else: pass --port.`);
  const { openSync, closeSync } = await import("node:fs");
  const fd = openSync(log, "a");
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], { cwd: here, detached: true, windowsHide: true, stdio: ["ignore", fd, fd], env });
  closeSync(fd);
  child.unref();
  writeFileSync(p.state, JSON.stringify({ hosted: w.hosted, port: w.port, pid: child.pid } satisfies State));
  const page = urls(w).page;
  for (let i = 0; i < 80 && !(await answers(page)); i++) await sleep(250);
  if (!(await answers(page))) throw new Error(`the server doesn't answer at ${page}: see ${log}`);
  say(`map on ${page} (log ${log})`);
  return child.pid!;
}

function open(url: string) {
  if (!values.browser) return;
  if (process.platform === "win32") spawn("cmd", ["/c", "start", '""', url], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).unref();
}

/** Hosted: wait for the guest the page makes, then make its token with the hosted repository's script. */
async function guestToken(): Promise<string> {
  const hostedRepo = resolve(values["hosted-repo"] ?? process.env.ARCHIPELAGO_HOSTED!);
  const owner = join(p.hosted, "owner.json");
  say("waiting for the guest map the page makes (open the page if it didn't open)…");
  for (let i = 0; i < 240; i++) {
    try {
      const d = JSON.parse(readFileSync(owner, "utf8")) as { accounts: { id: string; guest?: boolean; created: number }[] };
      const guest = d.accounts.filter((a) => a.guest).sort((a, b) => b.created - a.created)[0];
      if (guest) {
        const out = join(base, "claude", "token");
        mkdirSync(dirname(out), { recursive: true });
        execFileSync(process.execPath, [join(hostedRepo, "scripts", "token.ts"), "new", "fresh", "--account", guest.id, "--out", out, "--data", p.hosted], { stdio: "ignore" });
        say(`guest ${guest.id}: token made`);
        return readFileSync(out, "utf8").trim();
      }
    } catch {
      // Not there yet.
    }
    await sleep(500);
  }
  throw new Error("no guest map was made: open the page in a browser with no session for this server.");
}

/** Hook events posted as Claude Code would, for the sessions --step stands in for. */
async function skip(w: Where, step: number, token?: string) {
  const events = skipped(step, p.repo, Date.now().toString(36));
  for (const e of events) {
    const r = await fetch(urls(w).hook, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(e) });
    if (!r.ok) throw new Error(`the hook answered ${r.status} to ${e.hook_event_name}`);
  }
  if (events.length) say(`stood in for ${step - 1} session${step > 2 ? "s" : ""}: this one is session ${step}`);
}

function claude() {
  const args = claudeArgs(p, { ...(values.model ? { model: values.model } : {}), extra });
  if (!values.claude) {
    say(`start Claude Code with:\n  cd "${p.repo}"\n  claude ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`);
    return;
  }
  say(`Claude Code in ${p.repo}, wired to this map only`);
  const r = spawnSync("claude", args, { cwd: p.repo, stdio: "inherit", shell: process.platform === "win32" });
  if (r.error) say(`couldn't start claude: ${r.error.message}`);
}

if (values.stop) {
  await stop();
  say("stopped");
} else if (values.next) {
  const s = readState();
  if (!s || !existsSync(p.repo)) throw new Error("no fresh map yet: run npm run fresh first.");
  const w = { base, port: s.port, hosted: s.hosted };
  if (!alive(s.pid) || !(await answers(urls(w).page))) await start(w);
  else say(`same map on ${urls(w).page}`);
  claude();
} else {
  const hosted = values.hosted;
  const step = Number(values.step ?? 1);
  if (!Number.isInteger(step) || step < 1 || step > 3) throw new Error("--step is 1, 2 or 3: the first moments' sessions.");
  const w: Where = { base, port: Number(values.port ?? (hosted ? 5790 : 5690)), hosted };
  await stop();
  wipe();
  sample();
  await start(w);
  open(urls(w).page);
  const token = hosted ? await guestToken() : undefined;
  const { settings, mcp } = claudeConfig(w, join(here, "packs", "claude-code", "hook.ts"), token);
  mkdirSync(dirname(p.settings), { recursive: true });
  writeFileSync(p.settings, JSON.stringify(settings, null, 2));
  writeFileSync(p.mcp, JSON.stringify(mcp, null, 2));
  await skip(w, step, token);
  // The connect card shows only until the first run: hold Claude Code back until the person has looked.
  if (step === 1 && values.claude && !values.now && process.stdin.isTTY) await pause();
  claude();
}

async function pause() {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question(`fresh: the map shows what a new person sees first (the Connect card goes once a run lands).\nfresh: press Enter to start Claude Code, as if they had connected it… `);
  rl.close();
}
