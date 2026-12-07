/**
 * Maps by name, from one command line (issue #24): a checkout's code serves
 * a map, on any free port, and nothing clashes. `npm run map -- <verb>`.
 *
 *   serve [--map name] [--from map|dir | --empty] [--port n] [--no-write] [--no-watch]
 *        this checkout's code serving the map, in this terminal. --empty
 *        starts a new map with nothing on it, instead of a copy of live: it
 *        is refused for live, with --from, and for a map that has data
 *   up    [--map name] [same options]   the same, detached: it outlives the terminal or preview that started it
 *   down  <map>                         stops the map's server
 *   ls                                  every server: map, port, commit, checkout, the folders that report to it;
 *                                       remote maps; and which map is current (*)
 *   use   [name]                        the switch: the default map, which every session connected to `current`,
 *                                       and every relay session without a route of its own, reaches from its
 *                                       next call (<home>/current). No name: says which it is.
 *   use   <name|off|default> --here     this repository's own route, for the relay (relay/routes.ts): a map,
 *                                       off, or back to the default. No name: says where it goes.
 *   connect [--host url | --local] [--no-open] [--no-tools]
 *        gives every AI tool found here (Claude Code, Codex, Cursor, Gemini CLI) one user-level MCP entry, the
 *        relay (relay/README.md), and unless --local links this computer to an account on the host (default
 *        app.archipelago.tools) by a code approved in the browser. --no-tools links the account only.
 *        Writes into no repository.
 *   connections [--port n] [--no-open]  the Connections page (relay/page.ts), on this computer only: maps,
 *                                       repositories, the sessions connected now and the AI tools; a change
 *                                       there is the same as the command that makes it
 *   analysis [on|full|off] --here       analysis for this repository (relay/analysis.ts): its transcripts read on this
 *                                       computer, filtered (full: with each call's input and result), and sent to its
 *                                       map; every payload written to <home>/sent.log first. No word: how it stands.
 *   analysis --now                      one pass now, and what it sent
 *   disconnect [--forget]               takes out what connect wrote; --forget also drops the account link here
 *   status                              where this folder's sessions go, the relay sessions connected now,
 *                                       and every repository with a route of its own
 *   remote [ls | add <name> <url> [--token-env VAR] | rm <name>]
 *        maps served elsewhere, reached at their address (their /mcp and
 *        /hook), with the token read from VAR at each call: never written.
 *   sync  <map|url> [--map name] [--dry] [--keep theirs] [--token t]
 *        syncs the map (default live) with another, both ways: what each
 *        changed since they last synced, the later change winning field by
 *        field (plugins/sync). The other is a map served here by name, or a
 *        server's bridge by url (its token in --token or ARCHIPELAGO_SYNC_TOKEN).
 *        The first run joins the two (the map's own fields kept where a pair
 *        differs; --keep theirs keeps the other's). --dry says what would
 *        go, and writes nothing. With no map named, it says what it sends
 *        and what undo leaves.
 *   plugins [ls | add <dir> | rm <dir|name>] [--map name]
 *        the plugin folders the map loads on every start (its plugins.json,
 *        runtime/folders.ts): add reads the folder first and refuses one
 *        that won't load. --plugins and ARCHIPELAGO_PLUGINS still win for a
 *        start that gives them. Takes effect at the next start.
 *   plugins new|check|test|try <dir> [--shared]    (sdk/README.md)
 *        new: a plugin of your own from the template, named after its folder.
 *        check: its imports, then its types. test: its tests. try: an empty
 *        map of its own (try-<name>) that loads only that folder and writes
 *        no skill or settings file, on free ports (or --port), in this terminal.
 *        new --run <command>: what the folder's package.json scripts run
 *        instead of `archipelago plugins` (the SDK package, sdk/package).
 *        --shared: written for, and tried as, a map a team shares runs a
 *        member's plugin: at a distance (guide/shared-maps.md)
 *        try --firm <address> [--token-env VAR]: first reads the firm's shared
 *        map through its /mcp with your token (ARCHIPELAGO_TOKEN), and says
 *        what the box will name the plugin and what it already declares
 *        (sdk/firm.ts). Writes nothing there. Implies --shared.
 *   go    [--folder dir] [--no-connect] [--no-open]
 *        jump in: map live set up and running (live:setup, live:start, each
 *        only when needed), the folder you are in connected to it, its page
 *        open. Safe to run any time: run again, it only opens the page.
 *        `archipelago` with nothing after it (bin/archipelago.mjs) is `go`.
 *
 * With no --map, the map is named after the checkout's branch (`claude/x` is
 * `claude-x`), and when it has no data yet and a map `live` exists, it starts
 * as a copy of live. --from copies from another map by name, or a data
 * folder (an older live's: ../archipelago-live/app/.data). A map's data is
 * <home>/maps/<name> (ARCHIPELAGO_HOME, default ~/.archipelago), outside any
 * checkout; its server is in <home>/servers/<name>.json while it runs, and a
 * second server for it is refused (app/server.ts --map, scripts/maps.ts).
 *
 * `live:*` serve map `live` through this command (scripts/live.ts).
 * `npm run serve`, `dev` and `dev:*` stay on their fixed ports, and say in
 * one line when those are taken.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { httpEnd, syncMaps, type Report } from "../plugins/sync/run.ts";
import { forget, FROM_WORDS, readFolder, remember, remembered } from "../runtime/folders.ts";
import { checkFolder } from "../sdk/check.ts";
import { firmLines, readFirm, repoOf, TOKEN_ENV } from "../sdk/firm.ts";
import { EXTENDS, newFolder, notEmpty, testsOf, tryData, writeLocal } from "../sdk/folder.ts";
import { OFF, readConnections, repoOf as repoAt, routeOf, routeWords, setRepo } from "../relay/routes.ts";
import { sessions } from "../relay/sessions.ts";
import { forgetAccount, HOST, originOf, refreshMaps, saveAccount, startLink, waitLink } from "../relay/accounts.ts";
import { install, uninstall, type Outcome } from "../relay/tools.ts";
import { servePage } from "../relay/page.ts";
import { lastSent, pass, sentLog, setAnalysis, settings } from "../relay/analysis.ts";
import { accountMapOf, accounts, currentFile } from "../plugins/claude-code/registry.ts";
import { addRemote, currentOf, defaultMap, hasMap, homeOf, MAP_NAME, mapDir, remoteOf, remotes, removeRemote, reporting, servedOf, serverFile, servers, useMap, alive, type Served } from "./maps.ts";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const home = homeOf();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    map: { type: "string" },
    from: { type: "string" },
    empty: { type: "boolean", default: false },
    shared: { type: "boolean", default: false },
    firm: { type: "string" },
    run: { type: "string" },
    port: { type: "string" },
    watch: { type: "boolean", default: true },
    write: { type: "boolean", default: true },
    open: { type: "boolean", default: true },
    connect: { type: "boolean", default: true },
    folder: { type: "string" },
    dry: { type: "boolean", default: false },
    token: { type: "string" },
    keep: { type: "string" },
    "token-env": { type: "string" },
    here: { type: "boolean", default: false },
    host: { type: "string" },
    local: { type: "boolean", default: false },
    forget: { type: "boolean", default: false },
    tools: { type: "boolean", default: true },
    now: { type: "boolean", default: false },
  },
});
const verb = positionals[0] ?? "ls";

/** How an AI tool runs the relay: this Node, this checkout's relay. */
function relayCommand(): { command: string; args: string[] } {
  return { command: process.execPath, args: ["--disable-warning=ExperimentalWarning", join(here, "relay", "relay.ts")] };
}

/** Why a name is not a map here or remote, or nothing when it is one. */
function useMapCheck(name: string): string | undefined {
  if (!MAP_NAME.test(name) || name === "current") return `"${name}" is not a map name`;
  if (remoteOf(name, home) || accountMapOf(name, home) || hasMap(mapDir(name, home))) return undefined;
  return `no map ${name} here: archipelago ls lists them`;
}

/** The map a verb is for, and where it copies from on its first start. */
function target(): { map: string; from?: string } {
  const map = values.map ?? positionals[1] ?? defaultMap(here);
  if (!MAP_NAME.test(map)) {
    console.log(`refused: "${map}" is not a map name (letters, digits, ".", "_" and "-")`);
    process.exit(1);
  }
  if (values.empty) {
    const why = notEmpty(map, mapDir(map, home), values.from);
    if (why) {
      console.log(`refused: ${why}`);
      process.exit(1);
    }
    return { map };
  }
  const from = values.from ?? (!hasMap(mapDir(map, home)) && map !== "live" && hasMap(mapDir("live", home)) ? "live" : undefined);
  return { map, ...(from ? { from } : {}) };
}

/** app/server.ts's arguments for a map. */
function serverArgs(map: string, from?: string): string[] {
  return [
    "--disable-warning=ExperimentalWarning",
    join(here, "app", "server.ts"),
    "--map",
    map,
    ...(from ? ["--from", from] : []),
    ...(values.port ? ["--port", values.port] : []),
    ...(values.watch ? [] : ["--no-watch"]),
    ...(values.write ? [] : ["--no-write"]),
  ];
}

const page = (port: number) => `http://127.0.0.1:${port}/app/`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Refused when another process already serves the map. */
function notServed(map: string): void {
  const s = servedOf(map, home);
  if (s) {
    console.log(`map ${map} is already served by pid ${s.pid} on ${page(s.port!)}, from ${s.checkout}${s.commit ? ` at ${s.commit}` : ""}`);
    process.exit(verb === "up" && s.checkout === here ? 0 : 1);
  }
}

/** Whether a folder is the given checkout or inside it (the live worktree is never connected: it serves the map). */
function insideOf(folder: string, checkout: string): boolean {
  const fold = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  const r = relative(fold(checkout), fold(folder));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

/** Connects a folder to map live through its bridge (`connect.here`), as the person at the machine; what to tell them. */
async function connectHere(bridge: number, folder: string): Promise<string> {
  const call = async (action: string) => {
    const r = await fetch(`http://127.0.0.1:${bridge}/call`, {
      method: "POST",
      body: JSON.stringify({ key: "action.invoke", method: "invoke", args: [{ action, input: { folder }, authority: { of: "human", basis: "ran archipelago in this folder" }, reason: "archipelago: connect the folder it was run in" }] }),
      signal: AbortSignal.timeout(10_000),
    });
    return ((await r.json()) as { value?: { ok: boolean; output?: { connected?: boolean; reports_to?: string }; refused?: { message: string } }; error?: string });
  };
  try {
    const state = (await call("connect.folder")).value;
    if (state?.ok && state.output?.connected) return `${folder} reports to map live.`;
    const r = await call("connect.here");
    if (r.value?.ok) return `connected ${folder}: start a new Claude Code session there (terminal or desktop app) and it reports to map live.`;
    return `not connected: ${r.value?.refused?.message ?? r.error ?? "no answer"}`;
  } catch (e) {
    return `not connected: map live's bridge didn't answer (${(e as Error).message})`;
  }
}

/** Runs a server in this terminal until it stops, or Ctrl+C does. */
function inTerminal(args: string[], env = process.env): void {
  const child = spawn(process.execPath, args, { cwd: here, stdio: "inherit", env });
  const pass = (sig: NodeJS.Signals) => child.kill(sig);
  process.on("SIGINT", pass);
  process.on("SIGTERM", pass);
  child.on("exit", (code) => process.exit(code ?? 0));
}

/** `plugins new|check|test|try <dir>`: what the SDK does with a plugin folder (sdk/README.md). Throws when it is refused. */
async function plugin(sub: string, dir: string): Promise<void> {
  const node = (...args: string[]) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], { cwd: dir, stdio: "inherit" }).status ?? 1;
  if (sub === "new") {
    const made = newFolder(dir, here, { shared: values.shared, ...(values.run ? { run: values.run } : {}) });
    console.log(`made plugin ${made.name} in ${made.dir}: ${made.files.join(", ")}`);
    if (values.shared) console.log(`next, in ${made.dir}: npm run try, then npm run check and npm test`);
    else console.log(`next: plugins try, then plugins check and plugins test, each with ${made.dir}`);
  } else if (sub === "check") {
    const problems = await checkFolder(dir, here);
    for (const p of problems) console.log(p);
    let said: { extends?: unknown } = {};
    try {
      said = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8")) as typeof said;
    } catch {}
    if (said?.extends !== EXTENDS) throw new Error(`the types aren't checked: ${join(dir, "tsconfig.json")} must say "extends": "${EXTENDS}", as one from plugins new does`);
    writeLocal(dir, here);
    const types = node(join(here, "node_modules", "typescript", "bin", "tsc"), "-p", dir, "--noEmit");
    if (problems.length || types) process.exitCode = 1;
    else console.log("its imports and types are fine");
  } else if (sub === "test") {
    readFolder(dir);
    const tests = testsOf(dir);
    if (!tests.length) throw new Error(`no tests: there is no *.test.ts in ${join(dir, "test")}`);
    process.exitCode = node("--import", pathToFileURL(join(here, "sdk", "resolve.ts")).href, "--test", "--test-timeout=20000", ...tests);
  } else {
    const name = readFolder(dir).name;
    if (values.firm) {
      // The firm's map, read as the member reads it (sdk/firm.ts): never written, and the plugin still runs on its own map.
      const env = values["token-env"] ?? TOKEN_ENV;
      const token = process.env[env];
      if (!token) throw new Error(`--firm reads the firm's map with your token: make one on its account page, and set ${env} to it`);
      for (const line of firmLines(values.firm, await readFirm(values.firm, token), name, repoOf(dir))) console.log(line);
      values.shared = true;
    }
    const map = `try-${name}`;
    if (!MAP_NAME.test(map)) throw new Error(`the folder's name is too long for a map's: ${map}`);
    notServed(map);
    const data = mapDir(map, home);
    tryData(data, dir);
    console.log(`map ${map}: its own, not a copy of any other. Its data stays in ${data}`);
    // Nothing set in this shell sends it elsewhere or adds to it.
    const { ARCHIPELAGO_PORT: _port, ARCHIPELAGO_PLUGINS: _plugins, ...env } = process.env;
    const port = values.port ? ["--port", values.port] : [];
    const args = ["--disable-warning=ExperimentalWarning", join(here, "app", "server.ts"), "--map", map, "--plugins", dir, "--no-write", "--no-watch", ...port];
    if (values.shared) atDistance([...args, "--shared"], env, dir);
    else inTerminal(args, env);
  }
}

/**
 * `plugins try --shared`: the map, its bridge open to plugins at a
 * distance, and the folder's server side beside it in a process of its own
 * (sdk/shared.ts), as a team's map runs a member's plugin. That process
 * starts once the bridge listens, and again whenever the map's stream
 * closes; both stop together.
 */
function atDistance(args: string[], env: NodeJS.ProcessEnv, dir: string): void {
  const server = spawn(process.execPath, args, { cwd: here, stdio: ["inherit", "pipe", "pipe"], env });
  let plugin: ReturnType<typeof spawn> | undefined;
  let stopping = false;
  const start = (url: string) => {
    if (stopping) return;
    plugin = spawn(process.execPath, ["--experimental-eventsource", "--disable-warning=ExperimentalWarning", join(here, "sdk", "shared.ts"), resolve(dir), url], { cwd: here, stdio: "inherit", env });
    plugin.on("exit", (code) => {
      if (!stopping && code === 3) setTimeout(() => start(url), 1000);
    });
  };
  const watchFor = (out: NodeJS.WritableStream) => (b: Buffer) => {
    out.write(b);
    const bridge = /bridge on (http:\/\/\S+)/.exec(b.toString("utf8"))?.[1];
    if (bridge && !plugin) start(bridge.replace(/\/?$/, "/"));
  };
  server.stdout!.on("data", watchFor(process.stdout));
  server.stderr!.on("data", watchFor(process.stderr));
  const pass = (sig: NodeJS.Signals) => {
    stopping = true;
    plugin?.kill(sig);
    server.kill(sig);
  };
  process.on("SIGINT", pass);
  process.on("SIGTERM", pass);
  server.on("exit", (code) => {
    stopping = true;
    plugin?.kill();
    process.exit(code ?? 0);
  });
}

/** What a running server says of its plugin folders, a line each (its registry entry). */
function pluginLines(p: Served["plugins"]): string[] {
  if (!p) return [];
  return [
    ...p.loaded.map((f) => `plugin folder ${f.name} from ${f.dir}${p.from ? ` (${FROM_WORDS[p.from]})` : ""}`),
    ...p.missing.map((m) => `plugin folder ${m.dir} not loaded: ${m.why}`),
  ];
}

/** Opens a page in the default browser; quietly does nothing where it can't. */
function openPage(url: string): void {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => undefined).unref();
  } catch {}
}

switch (verb) {
  case "serve": {
    const { map, from } = target();
    notServed(map);
    if (from) console.log(`map ${map}: starting as a copy of ${from}`);
    inTerminal(serverArgs(map, from));
    break;
  }
  case "up": {
    const { map, from } = target();
    notServed(map);
    const data = mapDir(map, home);
    mkdirSync(data, { recursive: true });
    const logFile = join(data, "server.log");
    const log = openSync(logFile, "a");
    const child = spawn(process.execPath, serverArgs(map, from), { cwd: here, detached: true, windowsHide: true, stdio: ["ignore", log, log] });
    closeSync(log);
    child.unref();
    // Up to 60 s: a new map makes its Postgres database first, slow on a busy machine.
    for (let i = 0; i < 240; i++) {
      const s = servedOf(map, home);
      if (s && s.pid === child.pid) {
        try {
          await fetch(page(s.port!), { signal: AbortSignal.timeout(1000) });
          console.log(`map ${map} up (pid ${s.pid}), ${page(s.port!)}\ncode ${here}${s.commit ? ` at ${s.commit}` : ""}\ndata ${data}\nlog ${logFile}`);
          process.exit(0);
        } catch {}
      }
      if (child.exitCode !== null || (child.pid && !alive(child.pid))) break;
      await wait(250);
    }
    console.log(`map ${map} didn't come up: see ${logFile}`);
    process.exit(1);
    break;
  }
  case "down": {
    const map = positionals[1] ?? values.map;
    if (!map || !MAP_NAME.test(map)) {
      console.log("npm run map -- down <map>");
      process.exit(1);
    }
    const s = servers(home).find((e) => e.map === map);
    if (!s?.running) {
      if (s) rmSync(serverFile(map, home), { force: true });
      console.log(`map ${map} isn't running`);
      break;
    }
    process.kill(s.pid);
    const pid = s.pid;
    for (let i = 0; i < 40 && alive(pid); i++) await wait(250);
    // A hard stop (Windows) runs no exit handler: the entry goes here.
    if (!alive(pid)) rmSync(serverFile(map, home), { force: true });
    console.log(alive(pid) ? `map ${map}: pid ${pid} still runs` : `map ${map} down (pid ${pid})`);
    if (alive(pid)) process.exitCode = 1;
    break;
  }
  case "ls": {
    const all = servers(home).sort((a, b) => a.map.localeCompare(b.map));
    const far = remotes(home);
    const current = currentOf(home);
    const mark = (map: string) => (map === current ? "* " : "  ");
    if (!all.length && !far.length) console.log(`no server runs a map (${join(home, "servers")})`);
    for (const s of all) {
      const where = s.running ? (s.port ? page(s.port) : "starting") : "stopped (stale entry)";
      const folders = reporting(s.data);
      console.log(`${mark(s.map)}${s.map}\t${where}\t${s.commit ?? ""}\t${s.checkout}${folders.length ? `\n\treported to by ${folders.join(", ")}` : ""}`);
      if (s.running) for (const line of pluginLines(s.plugins)) console.log(`\t${line}`);
    }
    for (const r of far) console.log(`${mark(r.map)}${r.map}\tremote ${r.url}${r.token_env ? `\ttoken from ${r.token_env}${process.env[r.token_env] ? "" : " (not set here)"}` : ""}`);
    console.log(current ? `current: ${current} (* above): every session connected to "current" reaches it` : "no map is current: npm run map -- use <name> sets one");
    break;
  }
  case "use": {
    const name = positionals[1];
    if (values.here) {
      // This repository only (relay/routes.ts): a map, off, or back to the default.
      const folder = resolve(values.folder ?? process.env.INIT_CWD ?? process.cwd());
      const repo = repoAt(folder);
      if (!repo) {
        console.log(`refused: ${folder} is not in a git repository; use without --here sets the default for every folder`);
        process.exit(1);
      }
      if (!name) {
        console.log(routeWords(routeOf(repo.key, home), repo.key));
        break;
      }
      if (name !== OFF && name !== "default") {
        const r = useMapCheck(name);
        if (r) {
          console.log(`refused: ${r}`);
          process.exit(1);
        }
      }
      setRepo(repo.key, name === "default" ? undefined : name, home);
      console.log(`${routeWords(routeOf(repo.key, home), repo.key)}. Sessions there follow from their next call.`);
      break;
    }
    if (!name) {
      const c = currentOf(home);
      console.log(c ? `current: ${c}` : "no map is current: npm run map -- use <name>");
      break;
    }
    const r = useMap(name, home);
    if (!r.ok) {
      console.log(`refused: ${r.why}`);
      process.exit(1);
    }
    const running = r.remote || servedOf(name, home);
    console.log(`current: ${name}${r.was && r.was !== name ? ` (was ${r.was})` : ""}. Every session connected to "current" reaches it from its next call${running ? "" : `; it isn't running: npm run map -- up --map ${name}`}.`);
    break;
  }
  case "connections": {
    // The Connections page, on this computer only, until Ctrl+C.
    const page = await servePage({ ...(values.port ? { port: Number(values.port) } : {}), tools: { cmd: relayCommand() } });
    console.log(`Connections: ${page.url}
On this computer only; the address carries its own key. Ctrl+C stops it.`);
    if (values.open) openPage(page.url);
    process.on("SIGINT", () => void page.close().then(() => process.exit(0)));
    break;
  }
  case "connect": {
    // One entry per AI tool, at user level, and (unless --local) this computer linked to an account by device code.
    const relayCmd = relayCommand();
    let maps: string[] = [];
    if (!values.local) {
      const origin = originOf(values.host ?? HOST);
      if (typeof origin !== "string") {
        console.log(`refused: ${origin.why}`);
        process.exit(1);
      }
      const had = accounts(home).find((a) => a.url === origin);
      const fresh = had ? await refreshMaps(had, home) : undefined;
      if (fresh && !("why" in fresh)) {
        console.log(`already linked to ${fresh.account || "an account"} on ${origin}`);
        maps = fresh.maps.map((m) => m.name);
      } else {
        if (fresh) console.log(fresh.why);
        const started = await startLink(origin);
        if ("why" in started) {
          console.log(`refused: ${started.why}`);
          process.exit(1);
        }
        const go = started.verification_uri_complete ?? started.verification_uri;
        console.log(`Open ${started.verification_uri} and enter ${started.user_code} to link this computer${values.open ? " (opening it now)" : ""}.`);
        if (values.open) openPage(go);
        const got = await waitLink(origin, started);
        if ("why" in got) {
          console.log(`not linked: ${got.why}`);
          process.exit(1);
        }
        saveAccount(got, home);
        console.log(`linked to ${got.account || "your account"} on ${origin}`);
        maps = got.maps.map((m) => m.name);
      }
    }
    // --no-tools: the account link only, no AI tool touched.
    const done = values.tools ? install(relayCmd) : [];
    const said = (o: Outcome) => `  ${o.label}: ${{ added: "connected", kept: "connected already", skipped: `left as it is: ${o.why}`, absent: "not found", failed: `not connected: ${o.why}`, removed: "removed" }[o.state]}${o.where && o.state !== "absent" ? ` (${o.where})` : ""}`;
    for (const o of done) console.log(said(o));
    if (!currentOf(home) && maps[0]) {
      mkdirSync(home, { recursive: true });
      writeFileSync(currentFile(home), `${maps[0]}
`);
      console.log(`default map: ${maps[0]}${maps.length > 1 ? ` (also: ${maps.slice(1).join(", ")}; archipelago use <map> changes it)` : ""}`);
    }
    const on = done.filter((o) => o.state === "added" || o.state === "kept").map((o) => o.label);
    const d = currentOf(home);
    console.log(
      on.length
        ? `Connected: ${on.join(" and ")} ${d ? `reach map ${d} from every folder` : "reach no map yet (archipelago use <map>)"}. Nothing was written into any repository. archipelago status shows where each folder goes; archipelago disconnect takes it all out.`
        : values.tools
          ? "No AI tool was connected: none of Claude Code, Codex, Cursor or Gemini CLI was found."
          : `Linked; no AI tool was touched (--no-tools).${d ? ` The default map is ${d}.` : ""} archipelago connect without it gives them the relay.`,
    );
    break;
  }
  case "disconnect": {
    const done = uninstall();
    for (const o of done) console.log(`  ${o.label}: ${o.state === "removed" ? "disconnected" : "nothing of ours there"}${o.where ? ` (${o.where})` : ""}`);
    if (!done.length) console.log("no AI tool was connected by archipelago connect");
    if (values.forget) {
      for (const a of accounts(home)) {
        forgetAccount(a.url, home);
        console.log(`forgot the link to ${a.url}: revoke this computer on its account page to end the token there too`);
      }
    }
    break;
  }
  case "analysis": {
    // Optional, per repository: transcripts read here, filtered, sent to the repository's map (relay/analysis.ts).
    const word = positionals[1];
    if (values.now) {
      const p = await pass({ home });
      console.log(p.sent.length ? p.sent.map((s) => `sent ${s.events} events of ${s.runs} runs to map ${s.map}`).join("\n") : "nothing new to send");
      if (p.waiting.length) console.log(`waiting for a map that isn't running: ${[...new Set(p.waiting)].join(", ")}`);
      break;
    }
    if (word) {
      if (!values.here) {
        console.log("refused: analysis is turned on per repository: add --here");
        process.exit(1);
      }
      const folder = resolve(values.folder ?? process.env.INIT_CWD ?? process.cwd());
      const repo = repoAt(folder);
      if (!repo) {
        console.log(`refused: ${folder} is not in a git repository; a folder outside git is never read`);
        process.exit(1);
      }
      if (word !== "on" && word !== "full" && word !== "off") {
        console.log("refused: on, full or off");
        process.exit(1);
      }
      setAnalysis(repo.key, word === "off" ? undefined : word === "full" ? "full" : "filtered", home);
      const r = routeOf(repo.key, home);
      console.log(word === "off" ? `${repo.key}: analysis off; nothing more is read` : `${repo.key}: analysis ${word === "full" ? "on, with each call's input and result" : "on, filtered"}, to ${r.map ? `map ${r.map}` : "no map yet (archipelago use <map>)"}, from now on. What is sent is written to ${sentLog(home)} first.`);
      break;
    }
    const on = Object.entries(settings(home));
    if (!on.length) console.log("analysis is off for every repository (archipelago analysis on --here turns it on for one)");
    for (const [k, s] of on.sort()) console.log(`  ${k}	${s.level}	since ${s.since}	to ${routeOf(k, home).map ?? "no map"}`);
    const last = lastSent(5, home);
    if (last.length) console.log(`last sent (${sentLog(home)}):`);
    for (const l of last) console.log(`  ${l.at}	map ${l.map}	${l.runs} runs, ${l.events} events`);
    break;
  }
  case "status": {
    // Where this folder's sessions go, the sessions connected now, and every repository's own route.
    const folder = resolve(values.folder ?? process.env.INIT_CWD ?? process.cwd());
    const repo = repoAt(folder);
    console.log(`here: ${routeWords(routeOf(repo?.key, home), repo?.key)}`);
    const d = currentOf(home);
    console.log(d ? `default map: ${d}${servedOf(d, home) || remoteOf(d, home) || accountMapOf(d, home) ? "" : " (not running)"}` : "default map: none (archipelago use <map>)");
    for (const a of accounts(home)) console.log(`account ${a.account || "?"} on ${a.url}: ${a.maps.map((m) => m.name).join(", ") || "no maps"}`);
    const now = sessions(home);
    console.log(now.length ? `sessions connected now (${now.length}):` : "no session is connected now");
    for (const s of now) {
      const r = routeOf(s.repo, home);
      console.log(`  ${s.client ?? "starting"}	pid ${s.pid}	${s.folder}	${r.map ? `map ${r.map}` : r.why === "off" ? "off" : "no map"}`);
    }
    const own = Object.entries(readConnections(home).repos);
    if (own.length) console.log("repositories with their own route:");
    for (const [k, m] of own.sort()) console.log(`  ${k}	${m}`);
    break;
  }
  case "remote": {
    const sub = positionals[1] ?? "ls";
    const name = positionals[2];
    const url = positionals[3];
    const tokenEnv = values["token-env"];
    if (sub === "add" && name && url) {
      const r = addRemote(name, url, tokenEnv, home);
      console.log(r.ok ? `remote map ${name}: ${url}${tokenEnv ? `, token from ${tokenEnv}` : ", no token"}. npm run map -- use ${name} makes it current.` : `refused: ${r.why}`);
      if (!r.ok) process.exitCode = 1;
    } else if (sub === "rm" && name) {
      const was = currentOf(home) === name;
      const gone = removeRemote(name, home);
      console.log(gone ? `remote map ${name} forgotten${was ? ": no map is current now" : ""}` : `no remote map ${name}`);
      if (!gone) process.exitCode = 1;
    } else if (sub === "ls") {
      const far = remotes(home);
      if (!far.length) console.log("no remote map (npm run map -- remote add <name> <url> [--token-env VAR])");
      for (const r of far) console.log(`${r.map}\t${r.url}${r.token_env ? `\ttoken from ${r.token_env}` : ""}`);
    } else {
      console.log("npm run map -- remote [ls | add <name> <url> [--token-env VAR] | rm <name>]");
      process.exitCode = 1;
    }
    break;
  }
  case "plugins": {
    const sub = positionals[1] ?? "ls";
    const map = values.map ?? defaultMap(here);
    if (!MAP_NAME.test(map)) {
      console.log(`refused: "${map}" is not a map name (letters, digits, ".", "_" and "-")`);
      process.exit(1);
    }
    const data = mapDir(map, home);
    const arg = positionals[2];
    try {
      if (["new", "check", "test", "try"].includes(sub) && arg) {
        await plugin(sub, resolve(process.env.INIT_CWD ?? process.cwd(), arg));
      } else if (sub === "add" && arg) {
        const f = remember(data, resolve(process.env.INIT_CWD ?? process.cwd(), arg));
        console.log(`map ${map} loads plugin folder ${f.name} from ${f.dir} on every start${servedOf(map, home) ? `: restart it to load it now (npm run map -- down ${map})` : ""}`);
      } else if (sub === "rm" && arg) {
        const gone = forget(data, resolve(process.env.INIT_CWD ?? process.cwd(), arg)) ?? forget(data, arg);
        console.log(gone ? `map ${map} no longer loads ${gone}${servedOf(map, home) ? ": restart it to leave it out now" : ""}` : `map ${map} doesn't load ${arg}`);
        if (!gone) process.exitCode = 1;
      } else if (sub === "ls") {
        const dirs = remembered(data);
        if (!dirs.length) console.log(`map ${map} remembers no plugin folder (npm run map -- plugins add <dir>)`);
        for (const d of dirs) {
          try {
            console.log(`${readFolder(d).name}\t${d}`);
          } catch (e) {
            console.log(`(won't load)\t${d}: ${(e as Error).message}`);
          }
        }
        if (process.env.ARCHIPELAGO_PLUGINS) console.log(`ARCHIPELAGO_PLUGINS is set here: a start from this shell loads those instead`);
        for (const line of pluginLines(servedOf(map, home)?.plugins)) console.log(`running: ${line}`);
      } else {
        console.log("npm run map -- plugins [ls | add <dir> | rm <dir|name>] [--map name] | plugins new|check|test|try <dir> [--shared] [--firm address]");
        process.exitCode = 1;
      }
    } catch (e) {
      console.log(`refused: ${(e as Error).message}`);
      process.exitCode = 1;
    }
    break;
  }
  case "go": {
    // The folder the person is in: npm run keeps it in INIT_CWD, the bin runs there.
    const folder = resolve(values.folder ?? process.env.INIT_CWD ?? process.cwd());
    const node = (script: string, ...args: string[]) =>
      spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(here, "scripts", script), ...args], { cwd: here, stdio: "inherit" }).status === 0;
    if (!servedOf("live", home)) {
      // Each step only when it is needed: setup makes nothing twice, start moves an older live in.
      if (!node("live.ts", "setup") || !node("live.ts", "start")) process.exit(1);
    }
    const s = servedOf("live", home);
    if (!s?.port) {
      console.log("map live didn't come up: npm run live:status says why");
      process.exit(1);
    }
    const url = page(s.port);
    if (values.connect && !insideOf(folder, s.checkout)) {
      const said = await connectHere(s.port + 2, folder);
      console.log(said);
    }
    if (values.open) openPage(url);
    console.log(`map live: ${url}`);
    break;
  }
  case "sync": {
    const mine = values.map ?? "live";
    const other = positionals[1];
    if (!other) {
      console.log("npm run map -- sync <map|url> [--map name] [--dry] [--keep theirs] [--token t]");
      console.log("  Sends each map the changes the other made since they last synced, or on the first sync, what it doesn't have yet. --dry only says what would go.");
      console.log("  Undo takes back the changes a sync made on a map. It can't take back what the other server has read, or sync's own record of what was synced.");
      process.exit(1);
    }
    /** A map served here, by its bridge (two above its page). */
    const bridgeOf = (map: string): string => {
      const s = servedOf(map, home);
      if (!s?.port) {
        console.log(`map ${map} isn't running: npm run map -- up --map ${map}`);
        process.exit(1);
      }
      return `http://127.0.0.1:${s.port + 2}`;
    };
    const far = /^https?:\/\//.test(other) ? httpEnd(other, values.token ?? process.env.ARCHIPELAGO_SYNC_TOKEN) : httpEnd(bridgeOf(other), undefined, other);
    let r: Report;
    try {
      r = await syncMaps(httpEnd(bridgeOf(mine), undefined, mine), far, { dry: values.dry, keep: values.keep === "theirs" ? "b" : "a" });
    } catch (e) {
      console.log(`not synced: ${(e as Error).message}`);
      process.exitCode = 1;
      break;
    }
    const said = (v: { value?: unknown; gone?: true }) => (v.gone ? "taken away" : v.value === undefined ? "unset" : JSON.stringify(v.value).slice(0, 60));
    console.log(`${r.dry ? "would sync" : "synced"} ${r.a.name} and ${r.b.name}`);
    console.log(`  ${r.a.name}: ${r.a.read} change sets since the last sync, ${r.dry ? "" : `${r.a.sent} sent (${r.a.facts} facts)`}`);
    console.log(`  ${r.b.name}: ${r.b.read} change sets since the last sync, ${r.dry ? "" : `${r.b.sent} sent (${r.b.facts} facts)`}`);
    if (r.joined) {
      const j = r.joined;
      console.log(`  first sync, joined: ${j.same} items on both (${j.differed} differed, ${j.kept === "a" ? r.a.name : r.b.name}'s kept), ${j.copied.toB} copied to ${r.b.name}, ${j.copied.toA} to ${r.a.name}${j.ambiguous ? `, ${j.ambiguous} names on more than one item left unpaired` : ""}`);
    }
    if (r.plugins) console.log(`  made by a map's own plugins: ${r.plugins.paired} paired with the other's, ${r.plugins.copied} copied`);
    if (r.conflicts.length) {
      console.log(`  ${r.conflicts.length} changed on both, the later kept:`);
      for (const c of r.conflicts) {
        const won = c.won === "a" ? r.a.name : r.b.name;
        console.log(`    ${c.title ?? c.id}${c.field ? ` · ${c.field}` : ""}: ${won}'s (${r.a.name}: ${said(c.a)}, ${r.b.name}: ${said(c.b)})`);
      }
    }
    for (const f of r.refused) console.log(`  refused on ${f.to === "a" ? r.a.name : r.b.name}: ${f.item ? `item ${f.item} of ` : ""}set ${f.set}, ${f.code}: ${f.message}`);
    if (!r.dry) console.log("  each copy is a change set by agent:sync/<the other map>: history.undo takes it back, but not what the other server has read, or sync's own record");
    break;
  }
  default:
    console.log("npm run map -- serve|up [--map name] [--from map|dir | --empty] [--port n] [--no-write] [--no-watch] | down <map> | ls | use [name] | remote [ls | add <name> <url> [--token-env VAR] | rm <name>] | plugins [ls | add <dir> | rm <dir|name>] [--map name] | plugins new|check|test|try <dir> [--shared] [--firm address] | sync <map|url> [--map name] [--dry] [--keep theirs] [--token t] | go [--folder dir] [--no-connect] [--no-open]");
    process.exitCode = 1;
}
