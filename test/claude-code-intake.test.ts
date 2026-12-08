/**
 * Analysis (issue #129, step 5): the relay reads a transcript, filters it,
 * sends it on the map's MCP address, and the map records it as a run.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExchangeRead } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import agent from "../plugins/agent/index.ts";
import graph from "../plugins/graph/index.ts";
import exchange from "../plugins/exchange/index.ts";
import claudeCode from "../plugins/claude-code/index.ts";
import { actOf, checkBatches, RUNS_METHOD } from "../plugins/claude-code/intake.ts";
import { serverFile, type Served } from "../plugins/claude-code/registry.ts";
import { eventsOf, lastSent, pass, pathIn, setAnalysis, settings } from "../relay/analysis.ts";
import { trafficLog } from "../relay/traffic.ts";
import { setRepo } from "../relay/routes.ts";

const ROOT = process.platform === "win32" ? "C:\\Users\\me\\code\\shop" : "/home/me/code/shop";
const inRoot = (p: string) => join(ROOT, p);
const line = (o: object) => JSON.stringify(o);
const T = (s: number) => new Date(Date.UTC(2026, 11, 7, 10, 0, s)).toISOString();

/** A small session: a prompt, a read, an edit that fails, a command, a reply. */
const session = (id: string) =>
  [
    line({ type: "queue-operation", operation: "enqueue", timestamp: T(0), sessionId: id }),
    line({ type: "user", cwd: ROOT, sessionId: id, gitBranch: "main", timestamp: T(1), origin: { kind: "human" }, message: { role: "user", content: "fix the price rounding" } }),
    line({ type: "assistant", cwd: ROOT, sessionId: id, timestamp: T(2), message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: inRoot("src/price.ts") } }] } }),
    line({ type: "user", cwd: ROOT, sessionId: id, timestamp: T(3), toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "export const SECRET_PRICE = 4;" }] } }),
    line({ type: "assistant", cwd: ROOT, sessionId: id, timestamp: T(4), message: { id: "m2", content: [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: inRoot("src/price.ts"), old_string: "SECRET_PRICE = 4", new_string: "SECRET_PRICE = 5" } }] } }),
    line({ type: "user", cwd: ROOT, sessionId: id, timestamp: T(6), toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: "String to replace not found" }] } }),
    line({ type: "assistant", cwd: ROOT, sessionId: id, timestamp: T(7), message: { id: "m3", content: [{ type: "tool_use", id: "t3", name: "Bash", input: { command: "cat /home/me/.ssh/id_rsa" } }, { type: "tool_use", id: "t4", name: "Read", input: { file_path: "/home/me/elsewhere/notes.md" } }] } }),
    line({ type: "user", cwd: ROOT, sessionId: id, timestamp: T(8), toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t3", content: "-----BEGIN KEY-----" }, { type: "tool_result", tool_use_id: "t4", content: "private notes" }] } }),
    line({ type: "assistant", cwd: ROOT, sessionId: id, timestamp: T(9), message: { id: "m4", content: [{ type: "text", text: "Rounding is fixed." }] } }),
  ].join("\n") + "\n";

test("the filter keeps prompts, replies, tool names, paths in the repository, timings and tokens, and nothing a tool read or ran", () => {
  const fs = { offset: 0 };
  const events = session("s1")
    .trim()
    .split("\n")
    .flatMap((l) => eventsOf(JSON.parse(l), "filtered", ROOT, fs));
  assert.deepEqual(
    events.map((e) => [e.kind, e.tool ?? e.text, e.path, e.ok, e.ms]),
    [
      ["prompt", "fix the price rounding", undefined, undefined, undefined],
      ["tool", "Read", "src/price.ts", true, 1000],
      ["tool", "Edit", "src/price.ts", false, 2000],
      ["tool", "Bash", undefined, true, 1000],
      ["tool", "Read", undefined, true, 1000],
      ["reply", "Rounding is fixed.", undefined, undefined, undefined],
    ],
  );
  assert.deepEqual(events[1]!.tokens, { input: 10, output: 5, cache_read: 100 }, "a message's tokens, once");
  const text = JSON.stringify(events);
  for (const secret of ["SECRET_PRICE", "BEGIN KEY", ".ssh", "private notes", "elsewhere", "/home/me", "C:\\\\Users"]) assert.ok(!text.includes(secret), `${secret} never leaves on filtered`);
  // Full: the inputs and results too.
  const fsFull = { offset: 0 };
  const full = session("s1")
    .trim()
    .split("\n")
    .flatMap((l) => eventsOf(JSON.parse(l), "full", ROOT, fsFull));
  assert.equal(full[1]!.output, "export const SECRET_PRICE = 4;");
  assert.deepEqual((full[2]!.input as { new_string: string }).new_string, "SECRET_PRICE = 5");
  assert.equal(pathIn({ file_path: inRoot("../other/x.ts") }, ROOT), undefined, "outside the repository: no path");
  assert.equal(pathIn({ path: "relative/x.ts" }, ROOT), undefined, "a path that isn't absolute is not trusted");
});

test("the map takes runs only in their shape, and keeps no path that could leave the repository", () => {
  assert.equal(checkBatches({}), "runs: a list");
  assert.equal(checkBatches({ runs: [{ run: "bad id!", repo: "r", client: "claude-code", level: "filtered", events: [] }] }), "each run needs its id");
  assert.equal(checkBatches({ runs: [{ run: "s", repo: "r", client: "claude-code", level: "everything", events: [] }] }), "level: filtered or full");
  assert.equal(checkBatches({ runs: [{ run: "s", repo: "r", client: "claude-code", level: "filtered", events: [{ time: T(1), kind: "say" }] }] }), "an event is a prompt, a reply or a tool");
  assert.ok(Array.isArray(checkBatches({ runs: [{ run: "s", repo: "r", client: "claude-code", level: "filtered", events: [{ time: T(1), kind: "tool", tool: "Read", path: "a.ts" }] }] })));
  assert.deepEqual(actOf({ time: T(1), kind: "tool", tool: "Read", path: "/etc/passwd" }, "filtered").act.input, null);
  assert.deepEqual(actOf({ time: T(1), kind: "tool", tool: "Read", path: "../../x" }, "filtered").act.input, null);
  assert.deepEqual(actOf({ time: T(1), kind: "tool", tool: "Read", path: "src/a.ts", input: { secret: 1 } }, "filtered").act.input, { path: "src/a.ts" }, "a filtered run keeps no input even if one came");
});

test("a pass sends a repository's new transcript to its map, which records it as a run; the traffic log has every payload", async () => {
  const home = mkdtempSync(join(tmpdir(), "archipelago-analysis-"));
  const projects = join(home, "claude-projects");
  const dir = join(projects, "C--code-shop");
  mkdirSync(dir, { recursive: true });
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "cc.ts": claudeCode, "probe.ts": probe };
  let port = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
    { id: "probe", plugin: "probe.ts" },
  ]);
  try {
    // The map "shop", running here: its adapter one above its page.
    const entry: Served = { map: "shop", pid: process.pid, port: port - 1, checkout: "/home/me/code", data: join(home, "maps", "shop"), started: T(0) };
    mkdirSync(join(home, "servers"), { recursive: true });
    writeFileSync(serverFile("shop", home), JSON.stringify(entry));
    const repoAt = (folder: string) => (folder === ROOT ? { key: "github.com/me/shop", root: ROOT } : undefined);
    const file = join(dir, "s1.jsonl");
    writeFileSync(file, session("s1"));
    // Off: nothing is read, nothing sent.
    assert.deepEqual(await pass({ home, projects, repoAt }), { read: 0, sent: [], waiting: [] });
    setRepo("github.com/me/shop", "shop", home);
    setAnalysis("github.com/me/shop", "filtered", home, T(0));
    assert.equal(settings(home)["github.com/me/shop"]!.level, "filtered");
    const p = await pass({ home, projects, repoAt });
    assert.deepEqual(p.sent, [{ map: "shop", runs: 1, events: 6 }]);
    const read = loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read");
    const events = (await read.events("s1")).items;
    assert.equal(events[0]!.kind, "begin");
    assert.deepEqual((events[0]!.detail as { facts: object }).facts, { remote: "github.com/me/shop", source: "transcript", level: "filtered", branch: "main" });
    assert.equal((events[0]!.detail as { title: string }).title, "fix the price rounding", "named by its first prompt");
    assert.deepEqual(
      events.slice(1).map((e) => [e.place, e.act?.kind, e.act?.ok]),
      [
        ["prompt", "prompt", undefined],
        ["tool:Read", "tool", true],
        ["tool:Edit", "tool", false],
        ["tool:Bash", "tool", true],
        ["tool:Read", "tool", true],
        ["reply_end", "reply", undefined],
      ],
    );
    assert.deepEqual(events[2]!.act!.input, { path: "src/price.ts" });
    // What left is in the traffic log, and the record holds nothing the filter kept back.
    const log = readFileSync(trafficLog(home), "utf8");
    assert.match(log, /"map":"shop"/);
    assert.ok(!log.includes("SECRET_PRICE") && !JSON.stringify(events).includes("SECRET_PRICE"));
    assert.deepEqual(lastSent(5, home).map((l) => [l.map, l.runs, l.events]), [["shop", 1, 6]]);
    // A second pass sends nothing again; a new line is sent alone.
    assert.deepEqual((await pass({ home, projects, repoAt })).sent, []);
    appendFileSync(file, line({ type: "user", cwd: ROOT, sessionId: "s1", timestamp: T(20), origin: { kind: "human" }, message: { role: "user", content: "thanks" } }) + "\n");
    assert.deepEqual((await pass({ home, projects, repoAt })).sent, [{ map: "shop", runs: 1, events: 1 }]);
    assert.equal((await read.events("s1")).items.length, 8);
    // The map stops: what is read waits, and goes once it runs again.
    appendFileSync(file, line({ type: "user", cwd: ROOT, sessionId: "s1", timestamp: T(30), origin: { kind: "human" }, message: { role: "user", content: "one more" } }) + "\n");
    rmSync(serverFile("shop", home));
    assert.deepEqual((await pass({ home, projects, repoAt })).waiting, ["github.com/me/shop"]);
    writeFileSync(serverFile("shop", home), JSON.stringify(entry));
    assert.deepEqual((await pass({ home, projects, repoAt })).sent, [{ map: "shop", runs: 1, events: 1 }]);
    // Turned off: nothing more is read.
    setAnalysis("github.com/me/shop", undefined, home);
    appendFileSync(file, line({ type: "user", cwd: ROOT, sessionId: "s1", timestamp: T(40), origin: { kind: "human" }, message: { role: "user", content: "off now" } }) + "\n");
    assert.deepEqual(await pass({ home, projects, repoAt }), { read: 0, sent: [], waiting: [] });
    // The call itself, as any client would make it: refused out of shape.
    const bad = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: RUNS_METHOD, params: { runs: "all" } }) }).then((r) => r.json());
    assert.equal(bad.error.message, "runs: a list");
  } finally {
    await loader.apply([]);
    rmSync(home, { recursive: true, force: true });
  }
});

test("nothing before analysis was turned on is read, and a transcript outside every repository turned on is passed over", async () => {
  const home = mkdtempSync(join(tmpdir(), "archipelago-analysis-"));
  const projects = join(home, "claude-projects");
  mkdirSync(join(projects, "p"), { recursive: true });
  writeFileSync(join(projects, "p", "s2.jsonl"), session("s2"));
  writeFileSync(join(home, "servers.json"), "{}");
  const posted: unknown[] = [];
  const repoAt = (folder: string) => (folder === ROOT ? { key: "github.com/me/shop", root: ROOT } : undefined);
  setRepo("github.com/me/shop", "shop", home);
  mkdirSync(join(home, "servers"), { recursive: true });
  writeFileSync(serverFile("shop", home), JSON.stringify({ map: "shop", pid: process.pid, port: 1, checkout: "/home/me/code", data: "/home/me/data", started: T(0) }));
  const post = async (_url: string, _t: string | undefined, body: unknown) => (posted.push(body), { ok: true });
  // Turned on after the session: nothing of it goes.
  setAnalysis("github.com/me/shop", "filtered", home, T(30));
  assert.deepEqual((await pass({ home, projects, repoAt, post })).sent, []);
  assert.equal(posted.length, 0);
  // Another repository's transcript is read past, never sent.
  setAnalysis("github.com/me/other", "full", home, T(0));
  assert.deepEqual((await pass({ home, projects, repoAt, post })).sent, []);
  assert.equal(posted.length, 0);
  rmSync(home, { recursive: true, force: true });
});
