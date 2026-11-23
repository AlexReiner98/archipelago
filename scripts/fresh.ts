/**
 * A new person's first sessions, again and again: a map with nothing on it,
 * a sample repository, and a machine of their own to connect Claude Code on.
 *
 *   npm run fresh                  wipe, an empty map, open it, and a new person's shell in the sample
 *   npm run fresh -- --hosted      the stranger's path: the landing first (built for this app, one port above it), then a guest map
 *   npm run fresh -- --next        that shell again, on the same map: the next session
 *   npm run fresh -- --wired       skip connecting: Claude Code starts already wired to the map
 *   npm run fresh -- --step 3      wired, sessions 1 and 2 stood in for: this one is the third
 *   npm run fresh -- --stop        stop the fresh server
 *
 * The new person's shell is a sandbox: its home (`~`) and Claude Code's
 * config dir are inside the fresh folder, so the Connect card's lines (the
 * MCP server at user scope, the hooks into ~/.claude/settings.json, the hook
 * script in ~/.archipelago) are run there, as a stranger runs them, and
 * nothing of yours is touched. Claude Code asks for /login there the first
 * time; a reset keeps that login and drops the rest (its MCP servers,
 * settings, hook script, trusted folders and transcripts).
 *
 * Options:
 *   --repo dir       copy this folder (a git clone when it is a repository) as the sample, not the shop
 *   --model name     Claude Code's model, when this script starts it (--wired, --step)
 *   --port n         the page's port (default 5690; hosted: the gateway's, default 5790, its maps from 5780)
 *   --no-browser     don't open the page
 *   --no-shell       don't open the shell or Claude Code (print how to)
 *   --dir dir        the fresh folder (default <tmp>/archipelago-fresh); the sandbox home is <dir>-home
 *   -- …             anything after `--` goes to claude (--wired, --step)
 *
 * Hosted needs the hosted repository's folder in ARCHIPELAGO_HOSTED (or
 * --hosted-repo). --wired and --step on hosted wait for the guest the page
 * makes and make its token with the hosted repository's script.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { claudeArgs, claudeConfig, paths, projectDirName, resetClaudeJson, SAMPLE, SANDBOX_KEEP, sandboxEnv, skipped, urls, type Where } from "./fresh-plan.ts";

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
    shell: { type: "boolean", default: true },
    wired: { type: "boolean", default: false },
    dir: { type: "string" },
  },
});
const extra = dash < 0 ? [] : process.argv.slice(dash + 1);
const base = resolve(values.dir ?? join(tmpdir(), "archipelago-fresh"));
const p = paths(base);
const home = `${base}-home`;
const sandbox = sandboxEnv(home, process.env, process.env.GIT_CONFIG_GLOBAL ?? join(homedir(), ".gitconfig"));

interface State {
  hosted: boolean;
  wired?: boolean;
  port: number;
  pid?: number;
  /** Hosted: the landing's server, one port above the gateway. */
  sitePid?: number;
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
  for (const pid of [s.pid, s.sitePid]) {
    if (!alive(pid)) continue;
    // A hosted gateway has map processes under it: take the whole tree on Windows.
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-pid!);
  }
  for (let i = 0; i < 40 && (await answers(urls({ base, port: s.port, hosted: s.hosted }).page)); i++) await sleep(250);
  writeFileSync(p.state, JSON.stringify({ ...s, pid: undefined, sitePid: undefined }));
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
  // The sandbox: everything but the login goes.
  mkdirSync(join(home, ".claude"), { recursive: true });
  for (const name of readdirSync(home)) if (name !== ".claude") rmSync(join(home, name), { recursive: true, force: true });
  for (const name of readdirSync(join(home, ".claude"))) if (!SANDBOX_KEEP.includes(name)) rmSync(join(home, ".claude", name), { recursive: true, force: true });
  const cj = join(home, ".claude", ".claude.json");
  if (existsSync(cj)) {
    try {
      writeFileSync(cj, JSON.stringify(resetClaudeJson(JSON.parse(readFileSync(cj, "utf8")) as Record<string, unknown>), null, 2));
    } catch {
      rmSync(cj, { force: true });
    }
  }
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
  const taken = await Promise.all((w.hosted ? [w.port, w.port + 1, w.port - 10] : [w.port, w.port + 1, w.port + 2]).map(async (n) => ((await answers(`http://127.0.0.1:${n}/`)) ? n : 0)));
  if (taken.some(Boolean)) throw new Error(`port ${taken.filter(Boolean).join(", ")} is in use by something else: pass --port.`);
  const { openSync, closeSync } = await import("node:fs");
  const fd = openSync(log, "a");
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], { cwd: here, detached: true, windowsHide: true, stdio: ["ignore", fd, fd], env });
  closeSync(fd);
  child.unref();
  writeFileSync(p.state, JSON.stringify({ hosted: w.hosted, wired: values.wired || !!values.step, port: w.port, pid: child.pid } satisfies State));
  const page = urls(w).page;
  for (let i = 0; i < 80 && !(await answers(page)); i++) await sleep(250);
  if (!(await answers(page))) throw new Error(`the server doesn't answer at ${page}: see ${log}`);
  say(`map on ${page} (log ${log})`);
  if (w.hosted) await landing(w, child.pid!);
  return child.pid!;
}

/** Hosted: the landing, built for this app's address and served one port above it, as archipelago.tools is. */
async function landing(w: Where, pid: number) {
  const hostedRepo = resolve(values["hosted-repo"] ?? process.env.ARCHIPELAGO_HOSTED ?? "");
  const out = join(base, "site");
  execFileSync(process.execPath, [join(hostedRepo, "site", "build.mjs"), "--out", out, "--app", `http://127.0.0.1:${w.port}`], { cwd: hostedRepo, stdio: "ignore" });
  const { openSync, closeSync } = await import("node:fs");
  const fd = openSync(join(base, "site.log"), "a");
  const site = spawn(process.execPath, [join(hostedRepo, "site", "serve.mjs"), "--dir", out, "--port", String(w.port + 1)], { cwd: hostedRepo, detached: true, windowsHide: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  site.unref();
  writeFileSync(p.state, JSON.stringify({ ...readState(), sitePid: site.pid, pid } satisfies Partial<State>));
  for (let i = 0; i < 40 && !(await answers(landingUrl(w))); i++) await sleep(250);
  say(`landing on ${landingUrl(w)}`);
}
const landingUrl = (w: Where) => `http://127.0.0.1:${w.port + 1}/`;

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

/** Wired: Claude Code with only this map's hooks and MCP server, none of the person's own. */
function claude() {
  const args = claudeArgs(p, { ...(values.model ? { model: values.model } : {}), extra });
  if (!values.shell) {
    say(`start Claude Code with:\n  cd "${p.repo}"\n  claude ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`);
    return;
  }
  say(`Claude Code in ${p.repo}, wired to this map only`);
  const r = spawnSync("claude", args, { cwd: p.repo, stdio: "inherit", shell: process.platform === "win32" });
  if (r.error) say(`couldn't start claude: ${r.error.message}`);
}

/** The new person's shell: their own home and Claude Code config, in the sample. */
function personShell(first: boolean) {
  const lines = first
    ? [
        "this shell is a new person's machine: its ~ is a sandbox, nothing of yours is touched.",
        "connect Claude Code as the page says: copy the MCP line and the Hooks line, run them here, then run claude.",
        "(the first time, claude asks you to /login in the sandbox; a reset keeps it.)",
      ]
    : ["the same person's machine and map: run claude for the next session."];
  for (const l of lines) say(l);
  if (!values.shell) {
    say(`open it with: HOME, USERPROFILE = ${home}; CLAUDE_CONFIG_DIR = ${join(home, ".claude")}; in ${p.repo}`);
    return;
  }
  const shell = process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "bash";
  const r = spawnSync(shell, process.platform === "win32" ? ["-NoLogo"] : [], { cwd: p.repo, stdio: "inherit", env: sandbox });
  if (r.error) say(`couldn't open a shell: ${r.error.message}`);
  say("left the new person's shell. npm run fresh -- --next opens it again; npm run fresh starts over.");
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
  if (s.wired) claude();
  else personShell(false);
} else {
  const hosted = values.hosted;
  const step = Number(values.step ?? 1);
  if (!Number.isInteger(step) || step < 1 || step > 3) throw new Error("--step is 1, 2 or 3: the first moments' sessions.");
  const wired = values.wired || step > 1;
  const w: Where = { base, port: Number(values.port ?? (hosted ? 5790 : 5690)), hosted };
  await stop();
  wipe();
  sample();
  await start(w);
  // A stranger starts at the landing; on a local map, at the app.
  open(hosted ? landingUrl(w) : urls(w).page);
  if (!wired) personShell(true);
  else {
    const token = hosted ? await guestToken() : undefined;
    const { settings, mcp } = claudeConfig(w, join(here, "packs", "claude-code", "hook.ts"), token);
    mkdirSync(dirname(p.settings), { recursive: true });
    writeFileSync(p.settings, JSON.stringify(settings, null, 2));
    writeFileSync(p.mcp, JSON.stringify(mcp, null, 2));
    await skip(w, step, token);
    claude();
  }
}
