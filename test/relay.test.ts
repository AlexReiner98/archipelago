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
import { folderKey, OFF, readConnections, remoteKey, repoOf, routeOf, routeWords, setRepo } from "../relay/routes.ts";
import { forget, record, sessions, sessionsDir } from "../relay/sessions.ts";
import { relay } from "../relay/relay.ts";

const home = mkdtempSync(join(tmpdir(), "archipelago-relay-"));
after(() => setTimeout(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }), 300).unref());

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
  assert.deepEqual(sessions(home, () => true), [{ pid: 4242, client: "claude-code", folder: "/home/me/relayed", repo: key, started: sessions(home, () => true)[0]!.started }]);
  assert.deepEqual((await tools(2)).result.tools, [{ name: "tool-of-first" }]);

  setRepo(key, "second", home);
  assert.deepEqual((await tools(3)).result.tools, [{ name: "tool-of-second" }]);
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
  assert.match(init.result.instructions, /The map asleep isn't running \(this folder reaches map asleep, the default\)/);
  r.close();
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
  assert.deepEqual(reachOf("pat-s-map", home), { map: "pat-s-map", mcp: `${HOSTED}/mcp/pat-s-map`, hook: `${HOSTED}/hook`, token: "tok-1", remote: true });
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
