import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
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
import question from "../plugins/question/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import types from "../plugins/types/index.ts";
import work from "../plugins/work/index.ts";
import type { ActionInvoke } from "../spec/action.ts";
import { HOOKLESS } from "../plugins/claude-code/hookless.ts";
import { callOf, entryText, main, parse, render, split } from "../scripts/ask.ts";

test("arguments become the map's tool calls", () => {
  assert.deepEqual(callOf(parse(["q", "is:open", "type:work", "--limit", "5"])!), { tool: "query", args: { find: "is:open type:work", limit: 5 } });
  assert.deepEqual(callOf(parse(["q", "in:i_1", "--walk", "out", "--steps=2"])!), { tool: "query", args: { find: "in:i_1", walk: { dir: "out", steps: 2 } } });
  assert.deepEqual(callOf(parse(["get", "i_1,i_2", "i_3", "--no-links"])!), { tool: "get", args: { ids: ["i_1", "i_2", "i_3"], links: false } });
  assert.deepEqual(callOf(parse(["tell", "Tests", "need", "--about", "i_1,i_2"])!), { tool: "tell", args: { said: "Tests need", about: ["i_1", "i_2"] } });
  assert.deepEqual(callOf(parse(["act", "items.create", '{"type":"work"}', "--reason", "why"])!), {
    tool: "act",
    args: { action: "items.create", reason: "why", input: { type: "work" } },
  });
  assert.deepEqual(callOf(parse(["act", "items.create"])!), { tool: "act", args: { action: "items.create", reason: "From the shell." } }, "no input: what it takes");
  assert.match((callOf(parse(["act", "items.create", "{nope"])!) as { error: string }).error, /isn't JSON/);
  assert.match((callOf(parse(["get"])!) as { error: string }).error, /at least one id/);
  assert.equal(parse(["nope"]), undefined, "an unknown verb is help");
});

test("answers are short lines, and what the nodes said follows", () => {
  const q = render("q", JSON.stringify({ items: [{ id: "i_1", type: "work", status: "todo", title: "Fix  the\nbuild" }], links: [{ id: "r", type: "part_of", from: "i_1", to: "i_2" }], more: 3 }) + "\n\nA tip.");
  assert.equal(q, "i_1  work/todo  Fix the build\nlinks:\n  i_1 -part_of-> i_2\n+3 more (--limit, or narrow the terms)\n\nA tip.");
  assert.equal(render("q", JSON.stringify({ items: [], missing: ["zebra"] })), "Nothing found.\nno title holds: zebra");
  const got = render("get", JSON.stringify({ items: [{ id: "i_1", type: "record", base: "record", title: "T", status: "current", kind: "said", note: "a\nb", links: [{ id: "r", type: "about", to: { id: "i_2", type: "work", title: "W" } }] }] }));
  assert.equal(got, "i_1  record/current  T\n  kind: said\n  | a\n  | b\n  about -> i_2  work  W");
  assert.equal(render("act", JSON.stringify({ output: { id: "i_9" }, change: "c4" })), '{"id":"i_9"}\nchange c4');
  assert.deepEqual(split('{"a":"}"} then words'), { value: { a: "}" }, said: "then words" }, "a brace inside a string doesn't end it");
  assert.equal(entryText({ seq: 7, header: { actor: { id: "shell", kind: "agent" }, action: "items.create", reason: "a\nreason", time: "2026-12-02T10:11:12Z" }, facts: [["add", "i_1", "title", "x"], ["set", "i_1", "status", "y"]] }), "7  10:11  shell  items.create  a reason  [i_1]");
});

const BASE = "mem:/plugins/";
const modules: Record<string, Plugin> = { graph, action, types, work, question, record, actor, links, schema, history, items, exchange, agent, "claude-code": claudeCode, mcp };
const probe: Plugin = { id: "probe", inject: ["action.invoke"], apply() {} };

test("a shell agent reads and writes the map through its actions, as one run", async () => {
  const home = await mkdtemp(join(tmpdir(), "ask-"));
  const rt = new Runtime();
  let port = 0;
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: url.endsWith("probe.ts") ? probe : modules[url.slice(BASE.length, -3)] }) });
  const tree: Entry[] = [
    ...["graph", "action", "types", "work", "question", "record", "actor", "links", "schema", "history", "items", "exchange", "agent"].map((id) => ({ id, plugin: `${id}.ts` })),
    { id: "claude-code", plugin: "claude-code.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
    { id: "mcp", plugin: "mcp.ts" },
    { id: "probe", plugin: "probe.ts" },
  ];
  await loader.apply(tree);
  await rt.settle();
  try {
    // The registry says where the map is: its page one below the adapter.
    await mkdir(join(home, "servers"), { recursive: true });
    await writeFile(join(home, "servers", "t.json"), JSON.stringify({ map: "t", pid: process.pid, port: port - 1, checkout: "/home/me/a", data: "/home/me/d", started: "" }));
    const env = { ARCHIPELAGO_HOME: home, ARCHIPELAGO_MAP: "t", ARCHIPELAGO_AGENT: "bash-agent" };
    const sh = (...argv: string[]) => main(argv, env);

    const made = await sh("act", "items.create", JSON.stringify({ type: "work", title: "Fix the flaky test" }), "--reason", "found it");
    assert.equal(made.code, 0, made.out);
    const id = /"id":"([^"]+)"/.exec(made.out)![1]!;
    assert.match(made.out, /\nchange c\d+/);
    assert.ok(!made.out.includes(HOOKLESS.slice(0, 40)), "a shell isn't told how to get Claude Code's hooks");

    const found = await sh("q", "flaky");
    assert.equal(found.out.split("\n")[0], `${id}  work/todo  Fix the flaky test`);

    const told = await sh("tell", "The test waits on a port; give it 2s.", "--about", id);
    assert.equal(told.code, 0, told.out);
    const got = await sh("get", id);
    assert.match(got.out, /<- about i_\w+ {2}record\/current {2}The test waits on a port/);

    // Every command was one run: the session kept in <home>/cli.
    const kept = JSON.parse(await readFile(join(home, "cli", "t.default.json"), "utf8"));
    const own = `mcp-${kept.session}`;

    // since: first the latest, then only what others did after.
    const ctx = loader.fiber("probe")!.ctx.intercept({ actor: { id: "person:owner", kind: "person" } });
    const person = (reason: string, fields: object) =>
      ctx.get<ActionInvoke>("action.invoke").invoke({ action: "items.set", input: { id, fields } as never, authority: { of: "human", basis: "test" }, reason });
    await person("looked at it", { title: "Fix the flaky port test" });
    const first = await sh("since");
    assert.deepEqual(first.out.split("\n").map((l) => l.split("  ").slice(2, 5)), [["person:owner", "items.set", "looked at it"]], "the latest, less this run's own");
    await person("fixed it", { status: "done" });
    await sh("act", "items.create", JSON.stringify({ type: "work", title: "Mine" }));
    const next = await sh("since");
    assert.deepEqual(next.out.split("\n").map((l) => l.split("  ").slice(2, 5)), [["person:owner", "items.set", "fixed it"]], "then only what is new");
    assert.equal((await sh("since")).out, "Nothing new.");

    // Undo from the shell.
    const change = /change (c\d+)/.exec(made.out)![1];
    const undone = await sh("act", "history.undo", JSON.stringify({ change }));
    assert.equal(undone.code, 1, "the item has moved since: undo the later set first");
    assert.match(undone.out, /conflict/i);

    // The journal names the shell agent and its run.
    const list = await sh("act", "history.list", JSON.stringify({ limit: 50 }));
    const entries = JSON.parse(list.out).items as { header: { actor: { id: string }; run?: string; action: string } }[];
    const shells = entries.filter((e) => e.header.actor.id === "bash-agent");
    assert.ok(shells.length >= 3, "its writes are its own");
    assert.ok(shells.every((e) => e.header.run === own), "all in one run");

    // The map is down: said in a line.
    const down = await main(["q", "x"], { ...env, ARCHIPELAGO_MAP: "nope" });
    assert.deepEqual(down, { out: "The map nope isn't running.", code: 1 });
  } finally {
    await loader.apply([]);
    await rm(home, { recursive: true, force: true });
  }
});
