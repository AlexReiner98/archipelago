/**
 * The relay (issue #129): one MCP server per AI tool, the same in every
 * folder, sending each session to the map its repository reaches now
 * (`<home>/connections.json`, else the default map), and listing the
 * sessions connected.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { accountMapOf, accounts, reachOf, serverFile, type Served } from "../plugins/claude-code/registry.ts";
import { accountFile, forgetAccount, originOf, refreshMaps, saveAccount, startLink, waitLink } from "../relay/accounts.ts";
import { BEGIN, install, ledger, uninstall, type Env } from "../relay/tools.ts";
import { folderKey, OFF, reachable, readConnections, remoteKey, repoOf, routeOf, routeWords, setRepo } from "../relay/routes.ts";
import { forget, markSeen, record, seen, sessions, sessionsDir, setSessionMap } from "../relay/sessions.ts";
import { change, html, servePage, stateOf, trafficOf } from "../relay/page.ts";
import { append, exchangesOf, tail, trafficLog, trafficSessions, type Line } from "../relay/traffic.ts";
import { MAP_ARG, MAPS_TOOL, relay } from "../relay/relay.ts";

const home = mkdtempSync(join(tmpdir(), "archipelago-relay-"));
after(() => setTimeout(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }), 300).unref());

/** A map's tools as the relay lists them: each given `map`, and the relay's own `maps` after them. */
const listed = (map: string) => [{ name: `tool-of-${map}`, inputSchema: { type: "object", properties: { map: MAP_ARG } } }, MAPS_TOOL];

const setDefault = (map: string | undefined) => (map ? writeFileSync(join(home, "current"), `${map}\n`) : rmSync(join(home, "current"), { force: true }));

/** A map's adapter that answers MCP with one tool named after it. */
async function adapter(name: string) {
  const known = new Set<string>();
  const read = (req: IncomingMessage) => new Promise<string>((ok) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => ok(b));
  });
  const server: Server = createServer(async (req, res) => {
    const body = JSON.parse((await read(req)) || "{}");
    const session = req.headers["mcp-session-id"] as string | undefined;
    if (session && !known.has(session)) {
      res.statusCode = 404;
      return res.end("{}");
    }
    if (body.method === "initialize") {
      known.add(name);
      res.setHeader("mcp-session-id", name);
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "archipelago", version: "0" } } }));
    }
    if (body.id === undefined) {
      res.statusCode = 202;
      return res.end();
    }
    // A tool call says which map answered and the arguments it got.
    if (body.method === "tools/call") return res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ map: name, args: body.params?.arguments ?? null }) }] } }));
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: `tool-of-${name}` }] } }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  const entry: Served = { map: name, pid: process.pid, port: port - 1, checkout: "/home/me/code", data: join(home, "maps", name), started: new Date().toISOString() };
  mkdirSync(join(home, "servers"), { recursive: true });
  writeFileSync(serverFile(name, home), JSON.stringify(entry));
  return { close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); }) };
}

test("a remote's address is one key, however git spells it", () => {
  for (const url of ["git@github.com:Owner/Repo.git", "https://github.com/owner/repo", "https://me@github.com/owner/repo.git/", "ssh://git@github.com:22/owner/repo.git"]) {
    assert.equal(remoteKey(url), "github.com/owner/repo", url);
  }
  assert.equal(folderKey("C:\\Users\\me\\Code\\Thing", "win32"), "dir:c:/users/me/code/thing");
  assert.equal(folderKey("/home/me/Code", "linux"), "dir:/home/me/Code");
});

test("a folder's repository: its remote, else its common git folder, else none outside git", () => {
  const fake = (answers: Record<string, string>) => (_: string, args: string[]) => answers[args.join(" ")];
  assert.deepEqual(repoOf("/home/me/x", fake({ "rev-parse --show-toplevel": "/home/me/x", remote: "upstream\norigin", "remote get-url origin": "git@github.com:me/x.git" })), { key: "github.com/me/x", root: "/home/me/x" });
  assert.deepEqual(repoOf("/home/me/wt", fake({ "rev-parse --show-toplevel": "/home/me/wt", remote: "", "rev-parse --path-format=absolute --git-common-dir": "/home/me/main/.git" })), { key: folderKey("/home/me/main"), root: "/home/me/wt" });
  assert.equal(repoOf("/home/me", fake({})), undefined);
});

test("a clone and its worktree are one repository, with real git", (t) => {
  if (spawnSync("git", ["--version"]).status !== 0) return t.skip("no git here");
  const main = join(home, "repo-main");
  const g = (...args: string[]) => assert.equal(spawnSync("git", ["-C", main, ...args], { encoding: "utf8" }).status, 0, args.join(" "));
  mkdirSync(main);
  g("init", "-q");
  g("-c", "user.name=me", "-c", "user.email=pat@example.org", "commit", "-q", "--allow-empty", "-m", "first");
  const local = repoOf(main)!;
  assert.match(local.key, /^dir:/);
  g("worktree", "add", "-q", join(home, "repo-wt"));
  assert.equal(repoOf(join(home, "repo-wt"))!.key, local.key, "a worktree without a remote counts as its repository");
  g("remote", "add", "origin", "https://github.com/me/thing.git");
  assert.equal(repoOf(main)!.key, "github.com/me/thing");
  assert.equal(repoOf(join(home, "repo-wt"))!.key, "github.com/me/thing");
});

test("the route: the repository's own map or off, else the default, else none", () => {
  setDefault(undefined);
  const key = "github.com/me/routed";
  assert.deepEqual(routeOf(key, home), { why: "none" });
  assert.match(routeWords(routeOf(key, home), key), /reaches no map/);
  setDefault("shared");
  assert.deepEqual(routeOf(key, home), { map: "shared", why: "default" });
  assert.deepEqual(routeOf(undefined, home), { map: "shared", why: "default" }, "a folder outside git takes the default");
  setRepo(key, "mine", home);
  assert.deepEqual(routeOf(key, home), { map: "mine", why: "repo" });
  setRepo(key, OFF, home);
  assert.deepEqual(routeOf(key, home), { why: "off" });
  setRepo(key, undefined, home);
  assert.deepEqual(readConnections(home).repos, {});
  assert.deepEqual(routeOf(key, home), { map: "shared", why: "default" });
  writeFileSync(join(home, "connections.json"), JSON.stringify({ repos: { [key]: "../not a name" } }));
  assert.deepEqual(readConnections(home).repos, {}, "an entry that isn't a map's name is ignored");
});

test("sessions are listed while their process runs; a stale file goes when the list is read", () => {
  record({ pid: 101, folder: "/home/me/a", started: "2026-12-07T10:00:00Z" }, home);
  record({ pid: 102, folder: "/home/me/b", repo: "github.com/me/b", started: "2026-12-07T09:00:00Z" }, home);
  assert.deepEqual(sessions(home, (pid) => pid === 102).map((s) => s.pid), [102]);
  assert.equal(existsSync(join(sessionsDir(home), "101.json")), false);
  forget(102, home);
  assert.deepEqual(sessions(home, () => true), []);
});

test("the relay sends a session to its repository's map, follows a change from the next call, and says why when there is none", async () => {
  const a = await adapter("first");
  const b = await adapter("second");
  setDefault("first");
  const key = "github.com/me/relayed";
  const sent: object[] = [];
  const r = relay({ send: (m) => sent.push(m), folder: "/home/me/relayed", repo: { key, root: "/home/me/relayed" }, home, pid: 4242 });
  const tools = async (id: number) => ((await r.handle({ jsonrpc: "2.0", id, method: "tools/list" })) as any);
  await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
  await r.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual(sessions(home, () => true), [{ pid: 4242, client: "claude-code", folder: "/home/me/relayed", repo: key, started: sessions(home, () => true)[0]!.started, mcp: { map: "first", id: "first" } }]);
  assert.deepEqual((await tools(2)).result.tools, listed("first"));

  setRepo(key, "second", home);
  assert.deepEqual((await tools(3)).result.tools, listed("second"));
  assert.deepEqual(sessions(home, () => true)[0]!.mcp, { map: "second", id: "second" }, "the session listed is the map's it reaches now");
  assert.deepEqual(sent, [{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }], "the client is told its tools changed");

  setRepo(key, OFF, home);
  const call = (await r.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "x" } })) as any;
  assert.match(call.error.message, /github\.com\/me\/relayed is off/);
  assert.equal(sent.length, 2, "going off tells the client too");

  r.close();
  assert.deepEqual(sessions(home, () => true), [], "a closed relay takes its session out");
  setRepo(key, undefined, home);
  await a.close();
  await b.close();
});

test("a relay whose map isn't running says which map, and why it was chosen", async () => {
  setDefault("asleep");
  const r = relay({ send() {}, folder: "/home/me/x", repo: null, home, pid: 4343 });
  const init = (await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as any;
  assert.match(init.result.instructions, /The map asleep isn't running \(this folder reaches map asleep, the default\)\. Start it with `npm run map -- serve --map asleep` in its checkout\./);
  r.close();
});

test("a relay whose map is live says how it starts; one served elsewhere gives no local command", async () => {
  setDefault("live");
  const r = relay({ send() {}, folder: "/home/me/x", repo: null, home, pid: 4344 });
  const init = (await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as any;
  assert.match(init.result.instructions, /The map live isn't running \(.*\)\. Start it with `archipelago`, or `npm run live:start` in the clone\./);
  r.close();

  mkdirSync(join(home, "remotes"), { recursive: true });
  writeFileSync(join(home, "remotes", "faraway.json"), JSON.stringify({ url: "http://127.0.0.1:9" }));
  setDefault("faraway");
  const f = relay({ send() {}, folder: "/home/me/x", repo: null, home, pid: 4345 });
  await f.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  const call = (await f.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recall", arguments: {} } })) as any;
  assert.match(call.error.message, /^The map faraway, served elsewhere, isn't answering \(.*\)\.$/);
  assert.doesNotMatch(call.error.message, /npm|archipelago`/);
  f.close();
  rmSync(join(home, "remotes", "faraway.json"));
});

// ── One call to another map: a tool's `map` argument ──

test("a call that names another map goes to that map alone; the session's route stays, and the log says where it went", async (t) => {
  const work = await adapter("work-map");
  const biz = await adapter("biz-map");
  const key = "github.com/me/two-maps";
  setRepo(key, "work-map", home);
  const sent: object[] = [];
  const r = relay({ send: (m) => sent.push(m), folder: "/home/me/two-maps", repo: { key, root: "/home/me/two-maps" }, home, pid: 7171 });
  t.after(async () => {
    r.close();
    setRepo(key, undefined, home);
    await work.close();
    await biz.close();
  });
  const init = (await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } })) as any;
  assert.match(init.result.instructions ?? "", /any tool takes `map`/);
  await r.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual(((await r.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any).result.tools, listed("work-map"));
  const call = async (id: number, args: object) => {
    const out = (await r.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "remember", arguments: args } })) as any;
    return out.error ? out.error.message : JSON.parse(out.result.content[0].text);
  };

  // Named: that map, without the argument; the next call without it goes to the route again.
  assert.deepEqual(await call(3, { title: "a report", map: "biz-map" }), { map: "biz-map", args: { title: "a report" } });
  assert.deepEqual(await call(4, { title: "a fix" }), { map: "work-map", args: { title: "a fix" } }, "naming no map: the session's own, as before");
  assert.deepEqual(await call(5, { title: "same", map: "work-map" }), { map: "work-map", args: { title: "same" } }, "its own map, named, is the route's");
  assert.deepEqual(await call(6, { title: "again", map: "biz-map" }), { map: "biz-map", args: { title: "again" } }, "a second call reuses the map's session");
  assert.deepEqual(sent, [], "the client's tools didn't change");
  assert.deepEqual(routeOf(key, home), { map: "work-map", why: "repo" });

  // The log: each call with the map it went to, and whether the call named it.
  const calls = tail(home).filter((l): l is Extract<Line, { kind: "mcp" }> => l.kind === "mcp" && l.pid === 7171 && l.method === "tools/call" && l.dir === "out");
  assert.deepEqual(calls.map((l) => [l.map, l.named ?? false, (l.msg as any).params.arguments.map ?? null]), [["biz-map", true, null], ["work-map", false, null], ["work-map", false, null], ["biz-map", true, null]]);
});

test("a call to a map that isn't running, or isn't a name, says so in words and sends nothing; the maps tool lists what can be named", async (t) => {
  const work = await adapter("work-two");
  mkdirSync(join(home, "maps", "kept-asleep"), { recursive: true });
  const key = "github.com/me/named-wrong";
  setRepo(key, "work-two", home);
  const r = relay({ send: () => {}, folder: "/home/me/nw", repo: { key, root: "/home/me/nw" }, home, pid: 7272 });
  t.after(async () => {
    r.close();
    setRepo(key, undefined, home);
    rmSync(join(home, "maps", "kept-asleep"), { recursive: true, force: true });
    await work.close();
  });
  await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
  const call = async (id: number, args: object) => ((await r.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "recall", arguments: args } })) as any).error?.message;
  const before = tail(home).filter((l) => l.kind === "mcp" && l.pid === 7272).length;
  assert.match(await call(2, { find: "x", map: "kept-asleep" }), /The map kept-asleep isn't running, or this computer can't reach it: the maps tool lists those it can\. Nothing was sent\./);
  assert.match(await call(3, { find: "x", map: "no-such-map" }), /The map no-such-map isn't running/);
  assert.match(await call(4, { find: "x", map: "../elsewhere" }), /isn't a map's name/);
  assert.match(await call(5, { find: "x", map: 7 }), /isn't a map's name/);
  assert.equal(tail(home).filter((l) => l.kind === "mcp" && l.pid === 7272).length, before, "nothing left the computer");

  const rows = reachable(home);
  assert.deepEqual(rows.find((m) => m.name === "work-two"), { name: "work-two", where: "here", running: true });
  assert.deepEqual(rows.find((m) => m.name === "kept-asleep"), { name: "kept-asleep", where: "here", running: false });
  const words = ((await r.handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "maps", arguments: {} } })) as any).result.content[0].text;
  assert.match(words, /This session: github\.com\/me\/named-wrong reaches map work-two\./);
  assert.match(words, /- work-two: on this computer, this session's/);
  assert.match(words, /Kept here, not running \(a call to one says so\): .*kept-asleep/);

  // Off is off: no other map either, and no maps tool.
  setRepo(key, OFF, home);
  assert.match(await call(7, { find: "x", map: "work-two" }), /is off: its sessions reach no map.*names no other map either/);
  assert.deepEqual(((await r.handle({ jsonrpc: "2.0", id: 8, method: "tools/list" })) as any).result.tools, []);
});

// ── Linking an account by device code, and the tools' entries (#129 step 3) ──


const HOSTED = "https://maps.example.org";

/** A host that answers the link routes from a script of answers, and says what it was asked. */
function host(answers: { status: number; body: object }[], maps: object[] = []) {
  const asked: { url: string; body?: any; auth?: string | null }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    asked.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/link/start")) return Response.json({ device_code: "dev-1", user_code: "WXYZ-KMNP", verification_uri: `${HOSTED}/link`, verification_uri_complete: `${HOSTED}/link?code=WXYZ-KMNP`, interval: 1, expires_in: 60 });
    if (url.endsWith("/me/maps")) return new Headers(init?.headers).get("authorization") === "Bearer tok-1" ? Response.json({ maps }) : new Response("{}", { status: 401 });
    const a = answers.shift()!;
    return Response.json(a.body, { status: a.status });
  }) as typeof fetch;
  return { f, asked };
}
const quick = { sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1000); })() };

test("a host's address: https, or http on this computer only", () => {
  assert.equal(originOf("https://maps.example.org/some/path"), HOSTED);
  assert.equal(originOf("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.match((originOf("http://maps.example.org") as { why: string }).why, /https/);
});

test("a computer is linked once the person approves: pending and slow down are waited out, and the token and maps are kept", async () => {
  const maps = [{ name: "pat-s-map", title: "Pat's map", mcp: `${HOSTED}/mcp/pat-s-map` }];
  const h = host([
    { status: 400, body: { error: "authorization_pending" } },
    { status: 400, body: { error: "slow_down" } },
    { status: 200, body: { token: "tok-1", account: { name: "pat" }, maps } },
  ]);
  const s = await startLink(HOSTED, "pat-laptop", h.f);
  assert.ok(!("why" in s));
  assert.equal(s.user_code, "WXYZ-KMNP");
  assert.deepEqual(h.asked[0]!.body, { client: "pat-laptop" });
  const slept: number[] = [];
  const got = await waitLink(HOSTED, s, { f: h.f, sleep: async (ms) => void slept.push(ms), now: quick.now });
  assert.ok(!("why" in got));
  assert.deepEqual(slept, [1000, 1000, 6000], "slow_down adds five seconds");
  assert.equal(got.token, "tok-1");
  assert.deepEqual(got.maps, maps);
  const file = saveAccount(got, home);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600, "readable by its owner only");
  assert.equal(accounts(home).length, 1);

  // The map is reached by name, with the account's token, from any relay.
  assert.deepEqual(reachOf("pat-s-map", home), { map: "pat-s-map", mcp: `${HOSTED}/mcp/pat-s-map`, token: "tok-1", remote: true });
  assert.equal(accountMapOf("someone-elses", home), undefined);

  // A refresh keeps the host's list; a revoked token says so.
  const more = [...maps, { name: "team", mcp: `${HOSTED}/mcp/team` }];
  const again = await refreshMaps(got, home, host([], more).f);
  assert.deepEqual(!("why" in again) && again.maps.map((m) => m.name), ["pat-s-map", "team"]);
  assert.match(((await refreshMaps({ ...got, token: "revoked" }, home, host([]).f)) as { why: string }).why, /no longer takes/);
  assert.equal(forgetAccount(HOSTED, home), true);
  assert.equal(accounts(home).length, 0);
  assert.equal(accountFile(HOSTED, home).endsWith("maps.example.org.json"), true);
});

test("a link that is denied, or not approved in time, says so", async () => {
  const s = (await startLink(HOSTED, "x", host([]).f)) as Exclude<Awaited<ReturnType<typeof startLink>>, { why: string }>;
  assert.match(((await waitLink(HOSTED, s, { f: host([{ status: 400, body: { error: "access_denied" } }]).f, ...quick })) as { why: string }).why, /denied/);
  assert.match(((await waitLink(HOSTED, s, { f: host([{ status: 400, body: { error: "expired_token" } }]).f, ...quick })) as { why: string }).why, /expired/);
  const never = host(Array.from({ length: 100 }, () => ({ status: 400, body: { error: "authorization_pending" } })));
  let t = 0;
  assert.match(((await waitLink(HOSTED, { ...s, expires_in: 3 }, { f: never.f, sleep: async () => {}, now: () => (t += 1000) })) as { why: string }).why, /expired/);
});

test("connect gives each AI tool found one entry, keeps it once, leaves another's alone, and disconnect takes out only its own", () => {
  const user = join(home, "user");
  const toolsHome = join(home, "tools-home");
  mkdirSync(join(user, ".codex"), { recursive: true });
  mkdirSync(join(user, ".cursor"), { recursive: true });
  writeFileSync(join(user, ".codex", "config.toml"), 'model = "x"\n\n[mcp_servers.other]\ncommand = "other"\n');
  // Gemini CLI has an "archipelago" server of its own.
  mkdirSync(join(user, ".gemini"), { recursive: true });
  writeFileSync(join(user, ".gemini", "settings.json"), JSON.stringify({ theme: "dark", mcpServers: { archipelago: { command: "theirs" } } }));
  const calls: string[][] = [];
  let claudeHas = false;
  const env: Env = {
    user,
    home: toolsHome,
    claude(args) {
      calls.push(args);
      if (args[1] === "get") return { status: claudeHas ? 0 : 1, out: claudeHas ? "node /home/me/relay/relay.ts" : "not found" };
      if (args[1] === "add") claudeHas = true;
      if (args[1] === "remove") claudeHas = false;
      return { status: 0, out: "" };
    },
  };
  const cmd = { command: "/usr/bin/node", args: ["/home/me/relay/relay.ts"] };
  const states = (o: { tool: string; state: string }[]) => Object.fromEntries(o.map((x) => [x.tool, x.state]));

  assert.deepEqual(states(install(cmd, env)), { "claude-code": "added", codex: "added", cursor: "added", gemini: "skipped" });
  assert.deepEqual(calls.find((c) => c[1] === "add"), ["mcp", "add", "--scope", "user", "archipelago", "--", "/usr/bin/node", "/home/me/relay/relay.ts"]);
  const toml = readFileSync(join(user, ".codex", "config.toml"), "utf8");
  assert.ok(toml.startsWith('model = "x"\n\n[mcp_servers.other]'), "what was there stays");
  assert.ok(toml.includes(`${BEGIN}\n[mcp_servers.archipelago]\ncommand = "/usr/bin/node"\nargs = ["/home/me/relay/relay.ts"]`));
  assert.deepEqual(JSON.parse(readFileSync(join(user, ".cursor", "mcp.json"), "utf8")), { mcpServers: { archipelago: { command: "/usr/bin/node", args: ["/home/me/relay/relay.ts"] } } });
  assert.deepEqual(Object.keys(ledger(toolsHome).tools).sort(), ["claude-code", "codex", "cursor"]);

  assert.deepEqual(states(install(cmd, env)), { "claude-code": "kept", codex: "kept", cursor: "kept", gemini: "skipped" }, "run again, it changes nothing");

  assert.deepEqual(states(uninstall(env)), { "claude-code": "removed", codex: "removed", cursor: "removed" });
  assert.equal(readFileSync(join(user, ".codex", "config.toml"), "utf8"), 'model = "x"\n\n[mcp_servers.other]\ncommand = "other"\n');
  assert.deepEqual(JSON.parse(readFileSync(join(user, ".cursor", "mcp.json"), "utf8")), { mcpServers: {} });
  assert.deepEqual(JSON.parse(readFileSync(join(user, ".gemini", "settings.json"), "utf8")).mcpServers, { archipelago: { command: "theirs" } }, "another's entry is never touched");
  assert.deepEqual(ledger(toolsHome).tools, {});
});

// ── The Connections page (#129 step 2) ──

test("a session's own map comes before its repository's, and the relay follows it from the next call", async () => {
  const a = await adapter("own-first");
  const b = await adapter("own-second");
  setDefault("own-first");
  const key = "github.com/me/chosen";
  const sent: object[] = [];
  const r = relay({ send: (m) => sent.push(m), folder: "/home/me/chosen", repo: { key, root: "/home/me/chosen" }, home, pid: 5151 });
  const tools = async (id: number) => ((await r.handle({ jsonrpc: "2.0", id, method: "tools/list" })) as any).result.tools;
  await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "codex" } } });
  assert.deepEqual(await tools(2), listed("own-first"));
  assert.ok(seen(home)[key], "the repository is noted as seen");
  assert.equal(setSessionMap(5151, "own-second", home), true);
  assert.deepEqual(await tools(3), listed("own-second"));
  assert.deepEqual(routeOf(key, home, "own-second"), { map: "own-second", why: "session" });
  assert.deepEqual(routeOf(key, home, "off"), { why: "off" });
  assert.equal(setSessionMap(5151, undefined, home), true);
  assert.deepEqual(await tools(4), listed("own-first"));
  assert.equal(sent.length, 2);
  r.close();
  assert.equal(setSessionMap(5151, "own-first", home), false, "a session that ended can't be changed");
  await a.close();
  await b.close();
});

test("the page's state lists maps, repositories seen, sessions and their routes; its changes are the commands'", async () => {
  const h = mkdtempSync(join(tmpdir(), "archipelago-page-"));
  mkdirSync(join(h, "maps", "kept"), { recursive: true });
  writeFileSync(join(h, "maps", "kept", "graph.sqlite"), "");
  saveAccount({ url: HOSTED, account: "pat", token: "t", maps: [{ name: "team", title: "Team", mcp: `${HOSTED}/mcp/team` }], linked: "2026-12-07T00:00:00Z" }, h);
  markSeen("github.com/me/one", h, "2026-12-07T10:00:00Z");
  record({ pid: process.pid, client: "claude-code", folder: "/home/me/two", repo: "github.com/me/two", started: "2026-12-07T11:00:00Z" }, h);

  let st = stateOf(h);
  assert.deepEqual(st.maps.map((m) => [m.name, m.where]), [["team", "account"], ["kept", "here"]]);
  assert.equal(st.default, undefined);
  assert.deepEqual(st.repos.map((r) => r.key).sort(), ["github.com/me/one", "github.com/me/two"]);
  assert.equal(st.sessions[0]!.route.why, "none");

  assert.deepEqual(change("default", { map: "team" }, h), { ok: true, said: "the default map is team" });
  assert.deepEqual(change("repo", { key: "github.com/me/one", map: "kept" }, h).ok, true);
  assert.deepEqual(change("session", { pid: process.pid, map: "off" }, h), { ok: true, said: "the session reaches no map" });
  st = stateOf(h);
  assert.equal(st.default, "team");
  assert.deepEqual(st.repos.find((r) => r.key === "github.com/me/one")!.route, { map: "kept", why: "repo" });
  assert.deepEqual(st.sessions[0]!.route, { why: "off" });
  assert.deepEqual(change("repo", { key: "github.com/me/one", map: "default" }, h).ok, true);
  assert.equal(readConnections(h).repos["github.com/me/one"], undefined, "back to the default: its entry goes");

  assert.match(change("repo", { key: "github.com/me/one", map: "nowhere" }, h).why!, /no map nowhere can be reached/);
  assert.match(change("repo", { key: "x", map: "../bad" }, h).why!, /not a map's name/);
  assert.match(change("session", { pid: 999999, map: "kept" }, h).why!, /ended/);
  assert.match(change("tools", {}, h).why!, /can't connect/);
  assert.match(change("nothing", {}, h).why!, /no change called nothing/);
  // Analysis, per repository: off, filtered or full, and the repository shows with it.
  assert.equal(change("analysis", { key: "github.com/me/x", level: "everything" }, h).why, "analysis is off, filtered or full");
  assert.equal(change("analysis", { key: "not a key", level: "filtered" }, h).why, "which repository?");
  assert.ok(change("analysis", { key: "github.com/me/x", level: "filtered" }, h).ok);
  assert.equal(stateOf(h).repos.find((r) => r.key === "github.com/me/x")?.analysis, "filtered");
  assert.ok(change("analysis", { key: "github.com/me/x", level: "off" }, h).ok);
  assert.equal(stateOf(h).repos.find((r) => r.key === "github.com/me/x")?.analysis, undefined);
  forget(process.pid, h);
  rmSync(h, { recursive: true, force: true });
});

test("the page's script parses", () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(html())![1]!;
  assert.doesNotThrow(() => new Function(script));
});

test("the page answers only at its own address, and takes changes only from itself", async () => {
  const h = mkdtempSync(join(tmpdir(), "archipelago-page-"));
  const page = await servePage({ home: h, token: "k3y" });
  const origin = new URL(page.url).origin;
  assert.equal(page.url, `${origin}/k3y/`);
  assert.equal((await fetch(page.url)).status, 200);
  assert.match(await (await fetch(page.url)).text(), /<title>Connections · Archipelago<\/title>/);
  assert.equal((await fetch(`${origin}/`)).status, 404, "no token, nothing");
  assert.equal((await fetch(`${origin}/wrong/state`)).status, 404);
  const face = await fetch(`${origin}/plugins/style/fonts/ibm-plex-sans-latin-400-normal.woff2`);
  assert.equal(face.status, 200, "the typeface needs no token");
  assert.equal(face.headers.get("content-type"), "font/woff2");
  assert.equal((await fetch(`${origin}/plugins/style/fonts/..%2F..%2F..%2Fpackage.json`)).status, 404, "only the faces the style names");
  assert.deepEqual(Object.keys(await (await fetch(`${page.url}state`)).json()).sort(), ["accounts", "log", "maps", "repos", "sessions", "tools"]);
  const post = (headers: Record<string, string>) => fetch(`${page.url}change/repo`, { method: "POST", headers, body: JSON.stringify({ key: "github.com/me/x", map: "off" }) });
  assert.equal((await post({ "content-type": "application/json" })).status, 403, "no origin: refused");
  assert.equal((await post({ "content-type": "application/json", origin: "https://elsewhere.example.org" })).status, 403, "another site: refused");
  assert.equal((await post({ "content-type": "text/plain", origin })).status, 403, "a form's content type: refused");
  assert.equal((await post({ "content-type": "application/json", origin })).status, 200);
  assert.equal(readConnections(h).repos["github.com/me/x"], "off");
  await page.close();
  rmSync(h, { recursive: true, force: true });
});

test("the relay writes every message to the map and its answer, whole, with the session, tool and map; one it answers itself never left", async () => {
  const a = await adapter("logged");
  const key = "github.com/me/logged";
  setRepo(key, "logged", home);
  const r = relay({ send: () => {}, folder: "/home/me/logged", repo: { key, root: "/home/me/logged" }, home, pid: 6161, now: () => "2026-12-07T10:00:00.000Z" });
  await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
  await r.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  const answer = (await r.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tool-of-logged", arguments: { q: "pat@example.org" } } })) as any;
  const mine = () => tail(home).filter((l): l is Extract<Line, { kind: "mcp" }> => l.kind === "mcp" && l.pid === 6161);
  assert.deepEqual(mine().map((l) => [l.dir, l.method, l.tool ?? null, l.map, l.client ?? null]), [
    ["out", "initialize", null, "logged", "claude-code"],
    ["in", "initialize", null, "logged", "claude-code"],
    ["out", "notifications/initialized", null, "logged", "claude-code"],
    ["in", "notifications/initialized", null, "logged", "claude-code"],
    ["out", "tools/call", "tool-of-logged", "logged", "claude-code"],
    ["in", "tools/call", "tool-of-logged", "logged", "claude-code"],
  ]);
  const [out, back] = mine().slice(-2);
  assert.deepEqual(out!.msg, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tool-of-logged", arguments: { q: "pat@example.org" } } }, "what left, whole");
  assert.deepEqual(back!.msg, answer, "what came back is what the agent got, whole");
  assert.equal(back!.status, 200);
  assert.equal(out!.repo, key);
  assert.match(out!.to!, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.ok(!readFileSync(trafficLog(home), "utf8").toLowerCase().includes("bearer"), "no token is written");

  // Answered here, with no map reached: nothing left, so nothing is written.
  const before = mine().length;
  setRepo(key, OFF, home);
  await r.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  assert.equal(mine().length, before);

  // Each message out with its answer, newest first; the notification's is the map's 202.
  const x = exchangesOf(tail(home), "6161");
  assert.deepEqual(x.map((e) => [e.method, e.tool ?? null, e.answered, e.status]), [["tools/call", "tool-of-logged", true, 200], ["notifications/initialized", null, true, 202], ["initialize", null, true, 200]]);
  assert.deepEqual(x[0]!.back, answer);
  r.close();
  setRepo(key, undefined, home);
  await a.close();
});

test("a relay told not to log writes nothing", async () => {
  const h = mkdtempSync(join(tmpdir(), "archipelago-nolog-"));
  const a = await adapter("quiet");
  writeFileSync(join(h, "current"), "quiet\n");
  mkdirSync(join(h, "servers"), { recursive: true });
  writeFileSync(serverFile("quiet", h), readFileSync(serverFile("quiet", home)));
  const r = relay({ send: () => {}, folder: "/home/me/q", repo: null, home: h, pid: 5252, log: false });
  await r.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "codex" } } });
  assert.equal(((await r.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any).result.tools[0].name, "tool-of-quiet");
  assert.equal(existsSync(trafficLog(h)), false);
  r.close();
  await a.close();
  rmSync(h, { recursive: true, force: true });
});

test("the traffic log is its owner's, rotates past its size, and is read back across both files", () => {
  const h = mkdtempSync(join(tmpdir(), "archipelago-traffic-"));
  const line = (i: number): Line => ({ at: `2026-12-07T10:00:${String(i).padStart(2, "0")}.000Z`, kind: "mcp", dir: "out", pid: 7, method: "tools/call", tool: "search", id: i, msg: { id: i, pad: "x".repeat(200) } });
  for (let i = 0; i < 12; i++) append(line(i), h, 1000);
  assert.ok(existsSync(`${trafficLog(h)}.1`), "rotated");
  assert.ok(statSync(trafficLog(h)).size <= 1000 && statSync(`${trafficLog(h)}.1`).size <= 1000, "each file bounded");
  if (process.platform !== "win32") assert.equal(statSync(trafficLog(h)).mode & 0o777, 0o600);
  const ids = tail(h).map((l) => (l as { id?: number }).id);
  assert.deepEqual(ids, [...ids].sort((p, q) => p! - q!), "oldest first, the rotated file before the current one");
  assert.equal(ids.at(-1), 11);
  assert.ok(ids.length >= 4 && ids.length < 12, "only what the two files keep");
  assert.equal(tail(h, 500).length, 1, "a read is bounded, from the first whole line");
  rmSync(h, { recursive: true, force: true });
});

test("exchanges pair each message with its answer, newest first; analysis's payloads are their own list", () => {
  const at = (s: number) => `2026-12-07T10:00:${String(s).padStart(2, "0")}.000Z`;
  const lines: Line[] = [
    { at: at(1), kind: "mcp", dir: "out", pid: 9, client: "claude-code", map: "shop", method: "tools/call", tool: "a", id: 1, msg: { id: 1 } },
    { at: at(2), kind: "mcp", dir: "out", pid: 9, client: "claude-code", map: "shop", method: "tools/call", tool: "b", id: 2, msg: { id: 2 } },
    { at: at(3), kind: "mcp", dir: "in", pid: 9, map: "shop", method: "tools/call", tool: "b", id: 2, status: 200, ms: 4, msg: { id: 2, result: "B" } },
    { at: at(4), kind: "mcp", dir: "in", pid: 9, map: "shop", method: "tools/call", tool: "a", id: 1, error: "fetch failed", ms: 9 },
    { at: at(5), kind: "mcp", dir: "out", pid: 8, map: "books", method: "tools/list", id: 1, msg: { id: 1 } },
    { at: at(6), kind: "analysis", map: "shop", to: "http://127.0.0.1:1/mcp", payload: { runs: [] } },
  ];
  assert.deepEqual(trafficSessions(lines).map((s) => [s.session, s.out, s.in, s.maps.join()]), [["analysis", 1, 0, "shop"], ["8", 1, 0, "books"], ["9", 2, 2, "shop"]]);
  const x = exchangesOf(lines, "9");
  assert.deepEqual(x.map((e) => [e.tool, e.answered, e.back ?? e.error]), [["b", true, { id: 2, result: "B" }], ["a", true, "fetch failed"]]);
  assert.equal(exchangesOf(lines, "9", 1).length, 1, "at most the limit");
  assert.deepEqual(exchangesOf(lines, "8").map((e) => e.answered), [false]);
  assert.deepEqual(exchangesOf(lines, "analysis").map((e) => [e.method, e.map, e.sent]), [["analysis", "shop", { runs: [] }]]);
});

test("the page serves a session's traffic, the one heard from last by default, and refuses a session that isn't one", async () => {
  const h = mkdtempSync(join(tmpdir(), "archipelago-page-traffic-"));
  append({ at: "2026-12-07T10:00:00.000Z", kind: "mcp", dir: "out", pid: 11, client: "codex", map: "shop", method: "tools/list", id: 1, msg: { id: 1 } }, h);
  append({ at: "2026-12-07T10:00:01.000Z", kind: "mcp", dir: "out", pid: 12, client: "claude-code", map: "shop", method: "tools/call", tool: "search", id: 1, msg: { id: 1 } }, h);
  append({ at: "2026-12-07T10:00:02.000Z", kind: "mcp", dir: "in", pid: 12, map: "shop", method: "tools/call", tool: "search", id: 1, status: 200, msg: { id: 1, result: { content: [] } } }, h);
  assert.equal(trafficOf(h).session, "12");
  assert.equal(trafficOf(h, "11").exchanges[0]!.method, "tools/list");
  assert.equal(trafficOf(h, "99").session, "12", "a session not in the log: the latest");
  assert.equal(trafficOf(h, undefined, 10_000).limit, 200, "a page has a limit");
  const page = await servePage({ home: h, token: "t" });
  const t = (await (await fetch(`${page.url}traffic?session=12&limit=5`)).json()) as any;
  assert.deepEqual([t.session, t.exchanges.length, t.exchanges[0].tool, t.exchanges[0].back], ["12", 1, "search", { id: 1, result: { content: [] } }]);
  assert.equal(t.log, trafficLog(h));
  assert.equal((await fetch(`${page.url}traffic?session=..%2Fx`)).status, 400);
  await page.close();
  rmSync(h, { recursive: true, force: true });
});
