/**
 * Maps by name (issue #24): servers for different maps side by side on any
 * free port, one server per map, sessions that follow their map by name and
 * do nothing while it is down, and maps kept outside the checkout.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { addRemote, claim, defaultMap, freePort, holdPort, letPortGo, nameFrom, release, remotes, removeRemote, reporting, servers, snapshot, useMap } from "../scripts/maps.ts";
import { remember, remembered } from "../runtime/folders.ts";
import { saveLedger } from "../plugins/project-files/write.ts";
import { adapterOf, currentFile, currentOf, entryOf, reachOf, serverFile, type Served } from "../plugins/claude-code/registry.ts";
import { proxy } from "../plugins/claude-code/proxy.ts";
import { wanted } from "../plugins/connect/here.ts";
import { foldersOf, hotOf, lineOf } from "../plugins/serving/view.ts";
// @ts-expect-error: plain JavaScript, read before any TypeScript runs; no types of its own.
import { newEnough } from "../bin/node-min.mjs";
// The servers these start keep their maps encrypted (plugins/vault): off Windows, whose root key sits in the test's own home, the
// system's key store is the person's own, so they get a root key of the test's instead.
if (process.platform !== "win32") process.env.ARCHIPELAGO_ROOT_KEY ??= (await import("node:crypto")).randomBytes(32).toString("hex");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = mkdtempSync(join(tmpdir(), "archipelago-maps-"));
const started: { kill(): void }[] = [];
after(() => {
  for (const c of started) c.kill();
  // Windows lets a folder go a moment after the processes that held it.
  setTimeout(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }), 500).unref();
});

const entry = (map: string, port: number, pid = process.pid): Served => ({ map, pid, port, checkout: "/home/me/code", data: join(home, "maps", map), started: new Date().toISOString() });
const put = (e: Served) => {
  mkdirSync(join(home, "servers"), { recursive: true });
  writeFileSync(serverFile(e.map, home), JSON.stringify(e));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake adapter: answers /hook and /mcp, and records what it was sent. */
async function adapter(sessionId = "s1") {
  const seen: { path: string; body: any; session?: string; auth?: string }[] = [];
  const known = new Set<string>();
  const read = (req: IncomingMessage) => new Promise<string>((ok) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => ok(b));
  });
  const server: Server = createServer(async (req, res) => {
    const body = JSON.parse((await read(req)) || "{}");
    const session = req.headers["mcp-session-id"] as string | undefined;
    const auth = req.headers.authorization;
    seen.push({ path: req.url!, body, ...(session ? { session } : {}), ...(auth ? { auth } : {}) });
    if (req.url === "/hook") return res.end(JSON.stringify({ heard: sessionId }));
    if (session && !known.has(session)) {
      res.statusCode = 404;
      return res.end("{}");
    }
    if (body.method === "initialize") {
      known.add(sessionId);
      res.setHeader("mcp-session-id", sessionId);
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "archipelago", version: "0" } } }));
    }
    if (body.id === undefined) {
      res.statusCode = 202;
      return res.end();
    }
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: `tool-of-${sessionId}` }] } }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  return { seen, port, page: port - 1, close: () => new Promise<void>((ok) => {
    server.close(() => ok());
    server.closeAllConnections();
  }) };
}

/** Runs the hook script for a map, as a connected folder's hook would. */
function hook(map: string, input: object, env: Record<string, string> = {}): Promise<{ out: string; code: number | null }> {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [join(root, "plugins", "claude-code", "hook.ts"), "--map", map], {
      env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_TRANSCRIPT: "off", ARCHIPELAGO_TOKEN: "", ...env },
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("exit", (code) => ok({ out, code }));
    child.stdin.end(JSON.stringify(input));
  });
}

/** Starts app/server.ts for a map; resolves with its registry entry once its page answers, or its exit and output. */
function serveMap(map: string): Promise<{ served?: Served; code?: number | null; out: string }> {
  return new Promise((ok) => {
    let out = "";
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "app", "server.ts"), "--map", map, "--no-watch", "--no-write"], {
      env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_PORT: "", ARCHIPELAGO_PLUGINS: "" },
      windowsHide: true,
    });
    started.push(child);
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("exit", (code) => ok({ code, out }));
    // Up to 90 seconds for a slow machine; then it settles with what the server said, so a server that never
    // answers fails the test with its output instead of leaving it waiting until the file's time runs out.
    const poll = async () => {
      for (let i = 0; i < 360 && child.exitCode === null; i++) {
        const e = entryOf(map, home);
        if (e && e.pid === child.pid && e.port) {
          try {
            await fetch(`http://127.0.0.1:${e.port}/app/`, { signal: AbortSignal.timeout(1000) });
            return ok({ served: e, out });
          } catch {}
        }
        await wait(250);
      }
      if (child.exitCode === null) ok({ out: `${out}\n(no answer from ${map} after 90 seconds)` });
    };
    void poll();
  });
}

test("a map's name comes from anything, a branch included", () => {
  assert.equal(nameFrom("claude/maps-not-ports"), "claude-maps-not-ports");
  assert.equal(nameFrom("live"), "live");
  assert.equal(nameFrom("///"), undefined);
  assert.match(defaultMap(root), /^[a-z0-9][a-z0-9._-]*$/i);
});

test("two servers for different maps run at once, on free ports nobody gave them, with their maps outside the checkout", async () => {
  const [a, b] = await Promise.all([serveMap("alpha"), serveMap("beta")]);
  assert.ok(a.served, a.out);
  assert.ok(b.served, b.out);
  const pa = a.served.port!;
  const pb = b.served.port!;
  assert.ok(Math.abs(pa - pb) >= 3, `ports ${pa} and ${pb} overlap`);
  assert.notEqual(pa, 5180);
  assert.notEqual(pa, 5280);
  // Each map's data is in the home: deleting the checkout takes no map with it.
  for (const s of [a.served, b.served]) {
    assert.equal(s.data, join(home, "maps", s.map));
    // The page answers before the plugins have all loaded: on a slow machine the database is made a moment later.
    const db = join(s.data, "postgres", "PG_VERSION");
    for (let i = 0; i < 240 && !existsSync(db); i++) await wait(250);
    assert.ok(existsSync(db), "the map's database is in its data folder");
    const r = relative(root, s.data);
    assert.ok(r.startsWith("..") || isAbsolute(r), `${s.data} is inside the checkout`);
    assert.equal(s.checkout, root);
  }
  assert.deepEqual(servers(home).filter((s) => s.running).map((s) => s.map).sort(), ["alpha", "beta"]);

  // A second server for the same map is refused, naming the one that runs.
  const again = await serveMap("alpha");
  assert.equal(again.code, 1);
  assert.match(again.out, new RegExp(`refused: map alpha is already served by pid ${a.served.pid} on http://127.0.0.1:${pa}/app/`));
  assert.equal(entryOf("alpha", home)?.pid, a.served.pid);
});

/** Listens on a port, or says it is in use. */
const listenOn = (port: number) =>
  new Promise<Server | undefined>((ok) => {
    const s = createServer();
    s.once("error", () => ok(undefined));
    s.listen(port, "127.0.0.1", () => ok(s));
  });

/**
 * Three free ports in a row, the middle one held: below the ephemeral range
 * other tests' `listen(0)` draws from, and away from the fixed (5180, 5280)
 * and free (5300-6000) ones, so nothing else takes the two beside it.
 */
async function middleHeld(): Promise<{ holder: Server; taken: number }> {
  for (let p = 7101; p < 7900; p += 3) {
    const sides = await Promise.all([listenOn(p - 1), listenOn(p + 1)]);
    const holder = sides.every(Boolean) ? await listenOn(p) : undefined;
    await Promise.all(sides.map((s) => s && new Promise((ok) => s.close(ok))));
    if (holder) return { holder, taken: p };
  }
  throw new Error("no three free ports in a row between 7100 and 7900");
}

test("a server on fixed ports that are taken says so in one line, and writes nothing", async () => {
  // Something else holds the adapter's port, and only that one.
  const { holder, taken } = await middleHeld();
  const data = join(home, "fixed-data");
  try {
    const { code, out } = await new Promise<{ code: number | null; out: string }>((ok) => {
      let out = "";
      const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "app", "server.ts"), "--port", String(taken - 1), "--data", data, "--no-watch", "--no-write"], {
        env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_MAP: "" },
        windowsHide: true,
      });
      started.push(child);
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      child.on("exit", (code) => ok({ code, out }));
    });
    assert.equal(code, 1, out);
    assert.match(out, new RegExp(`^refused: port ${taken} is already taken .*npm run map -- serve`, "m"));
    assert.doesNotMatch(out, /EADDRINUSE|at .*\.ts:\d+/, "no stack trace");
    assert.equal(existsSync(data), false, "no data folder made");
  } finally {
    holder.close();
  }
});

test("ls names the folders that report to a map, read from the ledger its writer keeps", async () => {
  const data = join(home, "maps", "reported");
  const proj = join(home, "reporting-proj");
  mkdirSync(join(proj, ".claude"), { recursive: true });
  // The ledger as the connect writer saves it.
  await saveLedger(join(data, "connect.json"), {
    [join(proj, ".claude", "settings.local.json")]: { entries: [] },
    [join(proj, ".mcp.json")]: { entries: [] },
  });
  assert.deepEqual(reporting(data), [proj]);
  assert.deepEqual(reporting(join(home, "maps", "none")), [], "no ledger: none");
});

test("sync with no map named says what it sends and what undo leaves, and sends nothing", async () => {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "scripts", "archipelago.ts"), "sync"], { cwd: root, env: { ...process.env, ARCHIPELAGO_HOME: home } });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  const code = await new Promise((ok) => child.on("close", ok));
  assert.equal(code, 1);
  assert.match(out, /Sends each map the changes/);
  assert.match(out, /can't take back what the other server has read/);
});

test("the archipelago command says which Node it needs", () => {
  assert.equal(newEnough("22.18.0"), true);
  assert.equal(newEnough("24.1.0"), true);
  assert.equal(newEnough("22.17.9"), false);
  assert.equal(newEnough("20.19.0"), false);
});

test("go with map live running sets nothing up again: it connects the folder it is run in and says where live is", async () => {
  const live = await serveMap("live");
  assert.ok(live.served, live.out);
  const proj = join(home, "proj");
  mkdirSync(proj, { recursive: true });
  const go = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((ok) => {
      let out = "";
      const child = spawn(process.execPath, [join(root, "bin", "archipelago.mjs"), "go", "--no-open", ...args], { cwd: proj, env: { ...process.env, ARCHIPELAGO_HOME: home, INIT_CWD: "" }, windowsHide: true });
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      // A go that hangs ends at a minute, and fails the test with what it said.
      const limit = setTimeout(() => {
        out += "\n(go was still running after 60 seconds)";
        child.kill();
      }, 60_000);
      child.on("exit", (code) => {
        clearTimeout(limit);
        ok({ code, out });
      });
    });
  const page = `map live: http://127.0.0.1:${live.served.port}/app/`;
  // A server that writes no files can't connect a folder: said in one line, and go still says where live is.
  const r = await go();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /not connected: This server writes no files/);
  assert.ok(r.out.includes(page), r.out);
  assert.doesNotMatch(r.out, /live worktree|testing|npm ci/, "nothing set up again");
  // Run inside the checkout that serves live: never connected.
  const own = await go("--folder", root);
  assert.equal(own.code, 0, own.out);
  assert.doesNotMatch(own.out, /connected|not connected/);
  assert.ok(own.out.includes(page));
});

test("the registry refuses a second claim on a running map and takes over one whose process is gone", () => {
  const map = "claimed";
  const mine = { ...entry(map, 0), pid: process.pid };
  assert.deepEqual(claim(mine, home), { ok: true });
  const other = claim({ ...mine, pid: process.pid + 100000 }, home);
  assert.equal(other.ok, false);
  release(map, process.pid, home);
  put({ ...mine, pid: 999999 });
  assert.deepEqual(claim(mine, home), { ok: true });
  release(map, process.pid, home);
});

test("a free port is held, so servers starting at once never take the same one", async () => {
  const [a, b] = await Promise.all([freePort(home, 5400, process.pid), freePort(home, 5400, process.ppid)]);
  assert.notEqual(a, b);
  letPortGo(a, process.pid, home);
  letPortGo(b, process.ppid, home);
  // A hold whose process is gone is taken over.
  mkdirSync(join(home, "ports"), { recursive: true });
  writeFileSync(join(home, "ports", "5400"), "999999");
  assert.equal(await freePort(home, 5400), 5400);
  letPortGo(5400, process.pid, home);
});

test("a hold let go between a failed create and its read is free, and taken; one still being written is held", () => {
  const file = join(home, "ports", "5500");
  mkdirSync(join(home, "ports"), { recursive: true });
  // Another server holds 5500, and lets it go just after this create fails.
  writeFileSync(file, String(process.ppid));
  const goneOnRead = (f: string) => {
    rmSync(f);
    return readFileSync(f, "utf8");
  };
  assert.equal(holdPort(5500, process.pid, home, goneOnRead), true);
  assert.equal(readFileSync(file, "utf8"), String(process.pid));
  letPortGo(5500, process.pid, home);
  // Made, its pid not yet written: held, never taken over.
  writeFileSync(file, "");
  assert.equal(holdPort(5500, process.pid, home), false);
  assert.equal(readFileSync(file, "utf8"), "");
  rmSync(file);
});

test("two servers taking over the same abandoned hold at once: only one gets it", () => {
  const file = join(home, "ports", "5600");
  mkdirSync(join(home, "ports"), { recursive: true });
  writeFileSync(file, "999999");
  // This server reads the abandoned hold; before it acts, another server takes it over.
  let other: boolean | undefined;
  const otherFirst = (f: string) => {
    const text = readFileSync(f, "utf8");
    if (other === undefined) other = holdPort(5600, process.ppid, home);
    return text;
  };
  assert.equal(holdPort(5600, process.pid, home, otherFirst), false);
  assert.equal(other, true);
  assert.equal(readFileSync(file, "utf8"), String(process.ppid), "the other server still holds it");
  assert.equal(existsSync(`${file}.999999`), false, "no takeover left behind");
  letPortGo(5600, process.ppid, home);
});

test("a connected session's hook follows its map to a new port, and says nothing while it is down", async () => {
  const map = "moving";
  assert.deepEqual((await hook(map, { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home })), { out: "", code: 0 });
  // But a session starting while it is down hears one line, with the command that starts it.
  const start = await hook(map, { hook_event_name: "SessionStart", source: "startup", session_id: "x", cwd: home });
  assert.equal(start.code, 0);
  const said = JSON.parse(start.out);
  assert.match(said.systemMessage, /^Map moving isn't running.*archipelago/);
  assert.equal(said.hookSpecificOutput.hookEventName, "SessionStart");
  assert.deepEqual(await hook(map, { hook_event_name: "SessionStart", source: "resume", session_id: "x", cwd: home }), { out: "", code: 0 }, "a resumed session: nothing");
  const one = await adapter("one");
  put(entry(map, one.page));
  assert.match((await hook(map, { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home })).out, /"one"/);
  const two = await adapter("two");
  put(entry(map, two.page));
  assert.match((await hook(map, { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home })).out, /"two"/);
  assert.equal(one.seen.length, 1);
  assert.equal(two.seen.length, 1);
  // Its process gone: nothing, exit 0.
  put(entry(map, two.page, 999999));
  assert.deepEqual((await hook(map, { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home })), { out: "", code: 0 });
  await one.close();
  await two.close();
});

test("the MCP proxy follows its map to a new port, opening a new session there with the client's initialize", async () => {
  const map = "proxied";
  const one = await adapter("one");
  put(entry(map, one.page));
  const p = proxy({ map, home, send() {} });
  const init = await p.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
  assert.deepEqual((init as any).result.capabilities.tools, { listChanged: true });
  await p.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual(((await p.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any).result.tools, [{ name: "tool-of-one" }]);
  assert.equal(one.seen.at(-1)?.session, "one");

  const two = await adapter("two");
  put(entry(map, two.page));
  assert.deepEqual(((await p.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" })) as any).result.tools, [{ name: "tool-of-two" }]);
  assert.deepEqual(two.seen.map((s) => s.body.method), ["initialize", "notifications/initialized", "tools/list"]);
  assert.equal(two.seen[0]!.body.params.clientInfo.name, "claude-code");
  p.close();
  await one.close();
  await two.close();
});

test("the MCP proxy answers with no tools while its map is down, and says its tools changed when it starts", async () => {
  const map = "sleeping";
  const sent: any[] = [];
  const p = proxy({ map, home, poll: 20, send: (m) => sent.push(m) });
  const init = (await p.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as any;
  assert.match(init.result.instructions, /isn't running/);
  assert.deepEqual(((await p.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any).result.tools, []);
  assert.match(((await p.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "x" } })) as any).error.message, /isn't running/);
  assert.equal(adapterOf(map, home), undefined);
  const up = await adapter("up");
  put(entry(map, up.page));
  for (let i = 0; i < 50 && !sent.length; i++) await wait(20);
  assert.deepEqual(sent, [{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }]);
  assert.deepEqual(((await p.handle({ jsonrpc: "2.0", id: 4, method: "tools/list" })) as any).result.tools, [{ name: "tool-of-up" }]);
  p.close();
  await up.close();
});

/** A map's data as useMap sees it: a folder with its graph. */
const kept = (map: string) => {
  mkdirSync(join(home, "maps", map), { recursive: true });
  writeFileSync(join(home, "maps", map, "graph.sqlite"), "");
};

test("the switch names one map: kept here or remote, refused otherwise, and never the word current", () => {
  rmSync(currentFile(home), { force: true });
  assert.equal(currentOf(home), undefined);
  assert.equal(reachOf("current", home), undefined, "no map is current: nothing is reached");
  assert.match((useMap("nowhere", home) as { why: string }).why, /no map nowhere here/);
  assert.equal(useMap("current", home).ok, false);
  kept("first");
  assert.deepEqual(useMap("first", home), { ok: true, remote: false });
  assert.equal(currentOf(home), "first");
  kept("second");
  assert.deepEqual(useMap("second", home), { ok: true, was: "first", remote: false });
  // A remote map: its address and the variable its token is in, never the token.
  assert.match((addRemote("second", "https://maps.example.org", undefined, home) as { why: string }).why, /kept here already/);
  assert.match((addRemote("far", "https://maps.example.org", "sk-not-a-name!", home) as { why: string }).why, /not a variable's name/);
  assert.deepEqual(addRemote("far", "https://maps.example.org/", "FAR_TOKEN", home), { ok: true });
  const file = readFileSync(join(home, "remotes", "far.json"), "utf8");
  assert.deepEqual(JSON.parse(file), { url: "https://maps.example.org", token_env: "FAR_TOKEN" });
  assert.deepEqual(useMap("far", home), { ok: true, was: "second", remote: true });
  assert.deepEqual(reachOf("current", home, { FAR_TOKEN: "t0ken" }), { map: "far", mcp: "https://maps.example.org/mcp", hook: "https://maps.example.org/hook", token: "t0ken", remote: true });
  assert.deepEqual(reachOf("far", home, {}), { map: "far", mcp: "https://maps.example.org/mcp", hook: "https://maps.example.org/hook", remote: true }, "its variable unset: no token");
  assert.deepEqual(remotes(home).map((r) => r.map), ["far"]);
  // Forgetting the current remote leaves no map current, rather than a name that leads nowhere.
  assert.equal(removeRemote("far", home), true);
  assert.equal(currentOf(home), undefined);
  assert.equal(removeRemote("far", home), false);
});

test("a hook connected to current follows the switch from one map to the next, and says when none is current", async () => {
  rmSync(currentFile(home), { force: true });
  const start = await hook("current", { hook_event_name: "SessionStart", source: "startup", session_id: "x", cwd: home });
  assert.match(JSON.parse(start.out).systemMessage, /^No map is current.*npm run map -- use/);
  const a = await adapter("a");
  const b = await adapter("b");
  kept("hook-a");
  kept("hook-b");
  put(entry("hook-a", a.page));
  put(entry("hook-b", b.page));
  useMap("hook-a", home);
  assert.match((await hook("current", { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home })).out, /"a"/);
  useMap("hook-b", home);
  assert.match((await hook("current", { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home })).out, /"b"/);
  assert.deepEqual([a.seen.length, b.seen.length], [1, 1]);
  // The current map stopped: the line names it.
  put(entry("hook-b", b.page, 999999));
  assert.match(JSON.parse((await hook("current", { hook_event_name: "SessionStart", source: "startup", session_id: "x", cwd: home })).out).systemMessage, /^Map hook-b isn't running/);
  // A remote one: its /hook, with the token from its variable.
  const far = await adapter("far");
  addRemote("hook-far", `http://127.0.0.1:${far.port}`, "HOOK_FAR_TOKEN", home);
  useMap("hook-far", home);
  assert.match((await hook("current", { hook_event_name: "UserPromptSubmit", session_id: "x", cwd: home }, { HOOK_FAR_TOKEN: "t0ken" })).out, /"far"/);
  assert.equal(far.seen[0]!.auth, "Bearer t0ken");
  removeRemote("hook-far", home);
  await a.close();
  await b.close();
  await far.close();
});

test("the MCP proxy connected to current opens a session on the map the switch moves to, a remote one with its token", async () => {
  const one = await adapter("one");
  kept("px-one");
  put(entry("px-one", one.page));
  useMap("px-one", home);
  const p = proxy({ map: "current", home, send() {} });
  await p.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
  await p.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual(((await p.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any).result.tools, [{ name: "tool-of-one" }]);
  const far = await adapter("far");
  process.env.PX_FAR_TOKEN = "t0ken";
  addRemote("px-far", `http://127.0.0.1:${far.port}`, "PX_FAR_TOKEN", home);
  useMap("px-far", home);
  assert.deepEqual(((await p.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" })) as any).result.tools, [{ name: "tool-of-far" }]);
  assert.deepEqual(far.seen.map((s) => s.body.method), ["initialize", "notifications/initialized", "tools/list"]);
  assert.ok(far.seen.every((s) => s.auth === "Bearer t0ken"), "every call to the remote map carries its token");
  assert.ok(one.seen.every((s) => !s.auth), "the local map is sent no token");
  // None current: the proxy says so, and how to name one.
  removeRemote("px-far", home);
  assert.match(((await p.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "x" } })) as any).error.message, /^No map is current/);
  delete process.env.PX_FAR_TOKEN;
  p.close();
  await one.close();
  await far.close();
});

test("the header says whether its map is the current one", () => {
  const a = { map: "live", commit: "abc1234", checkout: "/home/me/code/archipelago", port: 5300 };
  assert.deepEqual(lineOf({ ...a, switch: { current: "live" } }), {
    text: "live · current",
    title: "Map live on port 5300\nThe current map: connected sessions report here\nCommit abc1234\nCode from /home/me/code/archipelago",
    current: true,
  });
  const other = lineOf({ ...a, map: "try", switch: { current: "live" } })!;
  assert.equal(other.text, "try · not current");
  assert.equal(other.current, false);
  assert.match(other.title, /Not the current map\. Connected sessions report to live\. To move them here, run: npm run map -- use try/);
  assert.match(lineOf({ ...a, switch: {} })!.title, /No map is current/);
  assert.equal(lineOf(a)!.current, undefined, "a server that doesn't say the switch: nothing about it");
});

test("a folder connected to a map by name holds the map's name, never a port", () => {
  const repo = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "x" }] }], PreToolUse: [{ matcher: "*", hooks: [{ type: "http", url: "x" }] }] } };
  const w = wanted(repo, { hook: "http://127.0.0.1:5301/hook", mcp: "http://127.0.0.1:5301/mcp", command: 'node "/home/me/code/plugins/claude-code/hook.ts" --map live', byMap: { map: "live", proxy: "/home/me/code/plugins/claude-code/proxy.ts" } });
  const text = JSON.stringify(w);
  assert.doesNotMatch(text, /5301/);
  assert.ok(w.settings.filter((e) => "at" in e && e.at[0] === "hooks").every((e) => JSON.stringify(e).includes('"type":"command"')));
  assert.deepEqual(w.mcp[0], { at: ["mcpServers"], key: "archipelago", value: { type: "stdio", command: "node", args: ["/home/me/code/plugins/claude-code/proxy.ts", "live"] } });
  // Without a map, as before: the adapter's address.
  assert.match(JSON.stringify(wanted(repo, { hook: "http://127.0.0.1:5181/hook", mcp: "http://127.0.0.1:5181/mcp", command: "c" }).mcp), /5181/);
});

test("the header says the map in words, commit and checkout on hover", () => {
  assert.deepEqual(lineOf({ map: "live", commit: "abc1234", checkout: "/home/me/code/archipelago", port: 5300 }), {
    text: "live",
    title: "Map live on port 5300\nCommit abc1234\nCode from /home/me/code/archipelago",
  });
  assert.equal(lineOf({ commit: "abc1234+", port: 5180 })?.text, ":5180");
  assert.match(lineOf({ commit: "abc1234+", port: 5180 })!.title, /changes not committed/);
  assert.equal(lineOf({ map: "dev", checkout: "C:\\Users\\me\\code\\archipelago\\" })?.text, "dev");
  assert.equal(lineOf({}), undefined);
});

test("a map restarted with no variable set loads the plugin folders it remembers, and says the one that is gone", async () => {
  const dir = join(home, "loop-folder");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "archipelago.json"), JSON.stringify({ name: "loop", server: [{ id: "tiny", plugin: "tiny.ts" }] }));
  writeFileSync(join(dir, "tiny.ts"), 'export default { id: "tiny", apply() {} };\n');
  const gone = join(home, "gone-folder");
  remember(join(home, "maps", "gamma"), dir);
  // The gone one, as a map that remembered a folder since moved would have it.
  writeFileSync(join(home, "maps", "gamma", "plugins.json"), JSON.stringify({ folders: [dir, gone] }));
  const s = await serveMap("gamma");
  assert.ok(s.served, s.out);
  assert.deepEqual(s.served.plugins, { from: "map", loaded: [{ name: "loop", dir }], missing: [{ dir: gone, why: "the folder isn't there" }] });
  assert.match(s.out, /plugin folder loop: 1 server, 0 page entries, from .*loop-folder \(remembered by the map\)/);
  assert.match(s.out, /plugin folder .*gone-folder \(remembered by the map\) is not loaded: the folder isn't there/);
  // A copy of the map loads the same folders.
  snapshot(join(home, "maps", "gamma"), join(home, "maps", "gamma-copy"));
  assert.deepEqual(remembered(join(home, "maps", "gamma-copy")), [dir, gone]);
});

test("the Plugins view says which folders loaded, from where, and which didn't", () => {
  assert.equal(foldersOf({}), undefined);
  assert.equal(foldersOf({ folders: { loaded: [], missing: [] } }), undefined);
  const f = foldersOf({ folders: { from: "map", loaded: [{ name: "loop", dir: "/home/me/archipelago-loop" }], missing: [{ dir: "/home/me/apps", why: "the folder isn't there" }] } });
  assert.equal(f?.said, "1 loaded, remembered by the map (npm run map -- plugins); 1 not loaded");
  assert.deepEqual(f?.rows, [{ name: "loop", dir: "/home/me/archipelago-loop" }, { dir: "/home/me/apps", why: "the folder isn't there" }]);
});

test("the Plugins view says whether each folder is watched, what reloaded on each side, and what is wrong", () => {
  const about = (server: object = {}, page: object = {}, on = true) => ({ on, folders: { shop: { server: { problems: [], ...server }, page } } });
  assert.equal(hotOf(undefined, "shop"), undefined);
  assert.equal(hotOf(about(), "other"), undefined);
  assert.deepEqual(hotOf(about(), "shop"), { watch: "watched: reloads as you edit", on: true, lines: [] });
  // Off: it claims nothing, whatever is kept.
  const off = hotOf(about({ unwatched: "hot reload is off" }, { unwatched: "hot reload is off" }, false), "shop")!;
  assert.deepEqual([off.on, off.lines], [false, []]);
  assert.match(off.watch, /^not watched: restart the server after an edit/);
  // Each side's own: one may be watched when the other isn't.
  assert.deepEqual([hotOf(about({ unwatched: "EMFILE" }), "shop")!.watch, hotOf(about({}, { unwatched: "EMFILE" }), "shop")!.watch], [
    "not watched on the server side: EMFILE; restart to watch it",
    "not watched on the page side: EMFILE; restart to watch it",
  ]);
  assert.equal(hotOf(about({ unwatched: "gone" }, { unwatched: "gone" }), "shop")!.watch, "not watched: gone; restart to watch it");
  assert.equal(hotOf(about({ unwatched: "a" }, { unwatched: "b" }), "shop")!.watch, "not watched: server: a; page: b; restart to watch it");
  const { lines } = hotOf(about({ reloaded: { time: "2026-01-02T03:04:05.000Z", entries: ["shop", "stock"] }, problems: ["stock didn't start (no)"] }), "shop", { problems: ["kept the old version"] })!;
  assert.match(lines[0]!.text, /^Server: reloaded shop, stock at /);
  assert.deepEqual(lines.slice(1), [
    { text: "Server: stock didn't start (no)", bad: true },
    { text: "This page: kept the old version", bad: true },
  ]);
});
