import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Act, AgentNode, AgentRun, Answer, Moment, RunStart } from "../spec/agent.ts";
import type { ExchangeRead } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import agent from "../plugins/agent/index.ts";
import graph from "../plugins/graph/index.ts";
import exchange from "../plugins/exchange/index.ts";
import claudeCode, { HOOKLESS, sessionActor } from "../plugins/claude-code/index.ts";
import { rpc } from "../plugins/claude-code/mcp.ts";
import { CONTEXT_MAX, fitted, ordered, refusalText, refusalTold, spoken, tagOf, taggedText, told, type Speakers } from "../plugins/claude-code/context.ts";
import mcpPlugin from "../plugins/mcp/index.ts";
import types from "../plugins/types/index.ts";
import type { ToolDef } from "../plugins/mcp/host.ts";
import work from "../plugins/work/index.ts";
import links from "../plugins/links/index.ts";
import items from "../plugins/items/index.ts";
import claim from "../plugins/claim/index.ts";
import type { ActionInvoke } from "../spec/action.ts";
import { Refused } from "../spec/common.ts";
import type { HeaderFor } from "../spec/changeset.ts";
import type { GraphWatch } from "../spec/graph.ts";

const T = "2026-11-20T15:00:00.000Z";
const actor = { id: "claude-code", kind: "agent" as const };

test("the MCP server lists the tools plugins added and hands each call its run", async () => {
  const seen: unknown[] = [];
  const agentRun: AgentRun = { begin: async (r) => ({ ...r, started: T }), reach: async () => ({ said: [] }), act: async () => {}, end: async () => {} };
  const echo: ToolDef = {
    name: "echo",
    description: () => "Says it back.",
    inputSchema: { type: "object" },
    async call(args, run) {
      seen.push(run?.run);
      if (args.boom) throw new Error("boom");
      return { text: String(args.say), isError: args.say === "no" };
    },
  };
  const ports = { tools: () => [echo], runFor: () => ({ run: "s1", actor, agent: agentRun, invoke: {} as any }) };
  const init = (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, ports)) as any;
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.equal(await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, ports), undefined);
  const list = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, ports)) as any;
  assert.deepEqual(list.result.tools, [{ name: "echo", description: "Says it back.", inputSchema: { type: "object" } }]);
  const call = (args: object) => rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: args } }, ports) as Promise<any>;
  assert.deepEqual((await call({ say: "hi" })).result, { content: [{ type: "text", text: "hi" }] });
  assert.deepEqual((await call({ say: "no" })).result, { content: [{ type: "text", text: "no" }], isError: true });
  assert.deepEqual((await call({ boom: true })).result, { content: [{ type: "text", text: "echo failed: boom" }], isError: true });
  assert.deepEqual(seen, ["s1", "s1", "s1"]);
  const none = (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } }, ports)) as any;
  assert.equal(none.error.code, -32602);
});

/** The real plugins, through the loader, over HTTP. */
test("MCP over HTTP reaches the agent plugin and lands on the exchange; there is no /hook (#129)", async () => {
  const nodes: Plugin = {
    id: "nodes",
    inject: ["agent.node"],
    apply(ctx) {
      const n = ctx.get<AgentNode>("agent.node");
      n.node({ name: "hello", kind: "instruction", title: "hello", at: ["session_start"], speak: () => ({ say: "Hello from the map." }) });
    },
  };
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  let port = 0;
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "nodes.ts": nodes, "cc.ts": claudeCode, "probe.ts": probe, "types.ts": types, "mcp.ts": mcpPlugin };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "nodes", plugin: "nodes.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
    { id: "types", plugin: "types.ts" },
    { id: "mcp", plugin: "mcp.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  try {
    assert.ok(port > 0, "the adapter listens");
    assert.equal(loader.fiber("mcp")?.state, "active", "the mcp plugin serves its tools on the adapter");
    const post = async (path: string, body: unknown, session?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, session: r.headers.get("mcp-session-id") ?? undefined, json: r.status === 202 || !r.ok ? undefined : await r.json() };
    };
    assert.equal((await post("/hook", { hook_event_name: "SessionStart", session_id: "sess-1" })).status, 404, "no hooks are heard");

    const cc = (await post("/mcp", { jsonrpc: "2.0", id: 8, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } })).session!;
    assert.ok(cc);
    const listed = await post("/mcp", { jsonrpc: "2.0", id: 9, method: "tools/list" }, cc);
    assert.deepEqual(listed.json.result.tools.map((t: any) => t.name), ["recall", "remember", "forget", "do"]);
    const mcp = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recall", arguments: { find: "spec" } } }, cc);
    assert.equal(mcp.json.result.isError, undefined, JSON.stringify(mcp.json));
    const text = mcp.json.result.content[0].text as string;
    assert.equal(typeof JSON.parse(text.slice(0, text.indexOf("\n\n"))).count, "number");
    assert.match(text, /\[hello\] Hello from the map\./, "what is said at session_start comes with the first result");

    const read = loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read");
    const events = (await read.events(`mcp-${cc}`)).items;
    assert.deepEqual(
      events.map((e) => [e.kind, e.direction, e.place ?? "-", e.node ?? e.act?.kind ?? "-"]),
      [
        ["begin", "from_agent", "-", "-"],
        ["say", "to_agent", "session_start", "nodes/hello"],
        ["act", "from_agent", "tool:mcp__archipelago__recall", "tool"],
      ],
    );
    const begin = (await read.runs()).items[0]!;
    assert.deepEqual([begin.run, begin.harness, begin.agent], [`mcp-${cc}`, "claude-code", actor]);
    assert.deepEqual(errors, []);

    // Unloading the plugin closes its server.
    await loader.apply([{ id: "graph", plugin: "graph.ts" }, { id: "action", plugin: "action.ts" }, { id: "exchange", plugin: "exchange.ts" }, { id: "agent", plugin: "agent.ts" }]);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/health`));
  } finally {
    await loader.apply([]);
  }
});

test("on a shared map, each run is the person the host in front names: ChatGPT's and Claude's; never one a client names", async () => {
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const rt = new Runtime();
  let port = 0;
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "cc.ts": claudeCode, "probe.ts": probe, "types.ts": types, "mcp.ts": mcpPlugin };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, personHeader: "X-Archipelago-Person", onListen: (p: number) => (port = p) } },
    { id: "types", plugin: "types.ts" },
    { id: "mcp", plugin: "mcp.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  try {
    const post = async (body: unknown, headers: Record<string, string> = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      return { session: r.headers.get("mcp-session-id"), json: r.status === 202 ? undefined : await r.json() };
    };
    const open = async (client: string, headers: Record<string, string>) => {
      const s = (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: client } } }, headers)).session!;
      await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recall", arguments: { find: "x" } } }, { ...headers, "mcp-session-id": s });
      return `mcp-${s}`;
    };
    const chatgpt = await open("ChatGPT", { "x-archipelago-person": "acc_pat" });
    const claudeAi = await open("Claude AI", { "x-archipelago-person": "acc_sam" });
    const nobody = await open("Some script", {});
    const runs = (await loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read").runs()).items;
    const person = (run: string) => runs.find((r) => r.run === run)?.facts?.person;
    assert.equal(person(chatgpt), "acc_pat", "ChatGPT's session is the person signed in");
    assert.equal(person(claudeAi), "acc_sam", "claude.ai's too, each its own");
    assert.equal(person(nobody), undefined, "no header, no person");
    assert.equal(runs.find((r) => r.run === chatgpt)?.harness, "chatgpt");
    // The agent is the person's, never the name a client gives alone: a map may lend `claude-code` its owner's rights.
    const agentOf = (run: string) => runs.find((r) => r.run === run)?.agent.id;
    assert.equal(agentOf(chatgpt), "chatgpt:acc_pat");
    assert.equal(agentOf(nobody), "some-script", "straight from this machine, with no person: the client's name");
    const posing = await open("Claude Code", { "x-archipelago-person": "acc_sam" });
    const posingRuns = (await loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read").runs()).items;
    assert.equal(posingRuns.find((r) => r.run === posing)?.agent.id, "claude-code:acc_sam", "a client named Claude Code through a host is the person's, not the map's claude-code");
  } finally {
    await loader.apply([]);
  }
});

/** A shared map's runs, with a tool that answers whose run it was called in. */
async function sharedMap(personHeader?: string, nameHeader?: string) {
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  /** share.agent as the adapter calls it: for whom, with what. */
  const lent: { by?: string; input: unknown; reason: string }[] = [];
  const share: Plugin = {
    id: "share",
    inject: ["action.register"],
    apply(ctx) {
      ctx.get<{ register(d: unknown): void }>("action.register").register({
        name: "share.agent",
        title: "Give your AI client your rights",
        input: { type: "object" },
        run: async (input: unknown, call: { caller: { actor?: { id: string } }; reason: string }) => {
          lent.push({ by: call.caller.actor?.id, input, reason: call.reason });
          return {};
        },
      });
    },
  };
  const who: Plugin = {
    id: "who",
    inject: ["mcp.host"],
    apply(ctx) {
      ctx.get<{ add(d: ToolDef): unknown }>("mcp.host").add({ name: "whose", description: () => "Whose run this is.", inputSchema: { type: "object" }, call: async (_a, run) => ({ text: run?.run ?? "none" }) });
    },
  };
  const rt = new Runtime();
  let port = 0;
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "cc.ts": claudeCode, "probe.ts": probe, "who.ts": who, "share.ts": share };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "share", plugin: "share.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, ...(personHeader ? { personHeader } : {}), ...(nameHeader ? { nameHeader } : {}), onListen: (p: number) => (port = p) } },
    { id: "who", plugin: "who.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  const as = (person?: string): Record<string, string> => (person ? { "x-archipelago-person": person } : {});
  const mcp = (person: string | undefined, body: unknown, session?: string, method = "POST", more: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}/mcp`, { method, headers: { "content-type": "application/json", ...as(person), ...more, ...(session ? { "mcp-session-id": session } : {}) }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  /** A call outside any session. */
  const whose = async (person: string | undefined) =>
    ((await (await mcp(person, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "whose", arguments: {} } })).json()) as any).result.content[0].text as string;
  const events = async (run: string) => (await loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read").events(run)).items;
  return { loader, mcp, whose, events, lent };
}

test("on a shared map, a person's client is lent their rights with the name the host calls them by, never their bare id", async () => {
  const m = await sharedMap("X-Archipelago-Person", "X-Archipelago-Person-Name");
  try {
    const session = async (person: string, name?: string) => {
      const more: Record<string, string> = name === undefined ? {} : { "x-archipelago-person-name": name };
      const init = await m.mcp(person, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } }, undefined, "POST", more);
      await m.mcp(person, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "whose", arguments: {} } }, init.headers.get("mcp-session-id")!);
    };
    await session("a_7c1e", encodeURIComponent("Pat Doe <pat@example.org>"));
    await session("a_9d2f");
    await session("a_0b3a", "%E0%A4%A");
    assert.deepEqual(m.lent, [
      { by: "person:a_7c1e", input: { client: "claude-code", name: "Pat Doe <pat@example.org>" }, reason: "Lend Pat Doe <pat@example.org>'s rights to their claude-code, on its first call" },
      { by: "person:a_9d2f", input: { client: "claude-code" }, reason: "Lend a_9d2f's rights to their claude-code, on its first call" },
      { by: "person:a_0b3a", input: { client: "claude-code" }, reason: "Lend a_0b3a's rights to their claude-code, on its first call" },
    ], "the header's name, decoded; none, or one that won't decode, gives none");
  } finally {
    await m.loader.apply([]);
  }
});

test("on a shared map, an MCP session is its person's: another member's request with its id is a session not found", async () => {
  const m = await sharedMap("X-Archipelago-Person");
  try {
    const init = await m.mcp("acc_pat", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "ChatGPT" } } });
    const s = init.headers.get("mcp-session-id")!;
    const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "whose", arguments: {} } };
    // Sam, or nobody, with pat's session id: not found, nothing called in pat's run, and it isn't ended.
    assert.equal((await m.mcp("acc_sam", call, s)).status, 404);
    assert.equal((await m.mcp(undefined, call, s)).status, 404);
    assert.equal((await m.mcp("acc_sam", undefined, s, "DELETE")).status, 404);
    assert.deepEqual(await m.events(`mcp-${s}`), []);
    // Pat's own call is in pat's run.
    const out = (await (await m.mcp("acc_pat", call, s)).json()) as any;
    assert.ok((out.result.content[0].text as string).startsWith(`mcp-${s}\n`));
  } finally {
    await m.loader.apply([]);
  }
});

test("a call outside any session is no run's where no one is named: nothing is guessed", async () => {
  for (const [header, person] of [["X-Archipelago-Person", undefined], [undefined, "acc_pat"], [undefined, undefined]] as const) {
    const m = await sharedMap(header);
    try {
      assert.equal(await m.whose(person), "none");
      assert.deepEqual(m.lent, []);
    } finally {
      await m.loader.apply([]);
    }
  }
});

test("a named person's calls outside any session are their standing run's, its client named from its initialize (ChatGPT's connector)", async () => {
  const m = await sharedMap("X-Archipelago-Person");
  try {
    const ua = (agent: string) => ({ "user-agent": agent });
    await m.mcp("acc_pat", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "ChatGPT" } } }, undefined, "POST", ua("openai-mcp/1.0"));
    const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "whose", arguments: {} } };
    const whose = async (person: string, agent: string) => ((await (await m.mcp(person, call, undefined, "POST", ua(agent))).json()) as any).result.content[0].text.split("\n")[0] as string;
    const first = await whose("acc_pat", "openai-mcp/1.0");
    assert.match(first, /^mcp-/, "a run of its own");
    assert.equal(await whose("acc_pat", "openai-mcp/1.0"), first, "the same client's next call is in the same run");
    assert.notEqual(await whose("acc_sam", "openai-mcp/1.0"), first, "another person's is never in it");
    assert.notEqual(await whose("acc_pat", "other/2"), first, "nor another client's");
    assert.deepEqual(m.lent[0], { by: "person:acc_pat", input: { client: "chatgpt" }, reason: "Lend acc_pat's rights to their chatgpt, on its first call" });
    assert.ok((await m.events(first)).length > 0, "its calls are recorded");
  } finally {
    await m.loader.apply([]);
  }
});

test("an MCP client gets a session, and the session is its own recorded run", async () => {
  const nodes: Plugin = {
    id: "nodes",
    inject: ["agent.node"],
    apply(ctx) {
      const n = ctx.get<AgentNode>("agent.node");
      n.node({ name: "hello", kind: "instruction", title: "hello", at: ["session_start"], speak: () => ({ say: "Hello from the map." }) });
      n.node({ name: "heard", kind: "reflex", title: "heard", at: ["tool_result:mcp__archipelago__recall"], speak: () => ({ say: "Heard it." }) });
    },
  };
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const rt = new Runtime();
  let port = 0;
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "nodes.ts": nodes, "cc.ts": claudeCode, "probe.ts": probe, "types.ts": types, "mcp.ts": mcpPlugin };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "nodes", plugin: "nodes.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
    { id: "types", plugin: "types.ts" },
    { id: "mcp", plugin: "mcp.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  try {
    const post = async (body: unknown, session?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, session: r.headers.get("mcp-session-id"), json: r.status === 202 ? undefined : await r.json() };
    };
    // Claude Code opens a session as every client does, and is told the note.
    const cc = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } } });
    assert.ok(cc.session);
    assert.equal(cc.json.result.instructions, HOOKLESS);

    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "Claude AI" } } });
    const session = init.session!;
    assert.ok(session, "a client gets a session");
    assert.equal(init.json.result.instructions, HOOKLESS, "it is told the memory surface's standing note");
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, session)).status, 202);
    const call = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recall", arguments: { find: "x" } } }, session);
    const text: string = call.json.result.content[0].text;
    assert.match(text, /Hello from the map\./, "what is said at session_start comes with the first result");
    assert.match(text, /Heard it\./, "what is said at the tool's result comes with it");
    assert.ok(text.includes(HOOKLESS), "and with the first answer, for a client that reads no instructions");
    const again = await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "recall", arguments: { find: "y" } } }, session);
    assert.ok(!again.json.result.content[0].text.includes(HOOKLESS), "once");
    const kept = await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "remember", arguments: { text: "Done." } } }, session);
    assert.equal(kept.json.result.isError, true);
    assert.match(kept.json.result.content[0].text, /remember takes title .* and text/, "the fields it takes are named");

    assert.equal((await post({ jsonrpc: "2.0", id: 3, method: "tools/list" }, "not-a-session")).status, 404, "an unknown session starts again");
    const del = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "DELETE", headers: { "mcp-session-id": session } });
    assert.equal(del.status, 204);

    const read = loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read");
    const runs = (await read.runs()).items;
    const own = runs.find((r) => r.run === `mcp-${session}`)!;
    assert.deepEqual([own.harness, own.agent], ["claude-ai", { id: "claude-ai", kind: "agent" }]);
    const events = (await read.events(own.run)).items;
    assert.deepEqual(
      events.map((e) => [e.kind, e.place ?? "-", e.node ?? e.act?.kind ?? "-"]),
      [
        ["begin", "-", "-"],
        ["say", "session_start", "nodes/hello"],
        ["act", "tool:mcp__archipelago__recall", "tool"],
        ["say", "tool_result:mcp__archipelago__recall", "nodes/heard"],
        ["act", "tool:mcp__archipelago__recall", "tool"],
        ["act", "tool:mcp__archipelago__remember", "tool"],
        ["end", "-", "-"],
      ],
    );
    assert.equal(events.at(-1)?.detail, undefined, "a session its client ended is not a quiet one");
  } finally {
    await loader.apply([]);
  }
});

test("an MCP session quiet past idleMinutes is ended: its run ends, and its id answers 404", async () => {
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const rt = new Runtime();
  let port = 0;
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "cc.ts": claudeCode, "probe.ts": probe, "types.ts": types, "mcp.ts": mcpPlugin };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, idleMinutes: 0.001, onListen: (p: number) => (port = p) } },
    { id: "types", plugin: "types.ts" },
    { id: "mcp", plugin: "mcp.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  try {
    const post = async (body: unknown, session?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, session: r.headers.get("mcp-session-id") };
    };
    const session = (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "a script" } } })).session!;
    assert.equal((await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recall", arguments: { find: "x" } } }, session)).status, 200);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await post({ jsonrpc: "2.0", id: 3, method: "tools/list" }, session)).status, 404, "a quiet session is gone: the client starts again");
    const read = loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read");
    const events = (await read.events(`mcp-${session}`)).items;
    assert.equal(events.at(-1)?.kind, "end", "and its run is over");
    assert.deepEqual(events.at(-1)?.detail, { quiet: true }, "ended for going quiet, not by its client: a claim outlives it (plugins/claim)");
  } finally {
    await loader.apply([]);
  }
});

test("a session's agent: the client's name only from this machine with no person; else the person's, or no one's", () => {
  assert.deepEqual(sessionActor("claude-code", undefined, true), { id: "claude-code", kind: "agent" });
  assert.deepEqual(sessionActor("Claude Code", "acc_sam", true), { id: "claude-code:acc_sam", kind: "agent" });
  assert.deepEqual(sessionActor("Claude Code", undefined, false), { id: "claude-code:unnamed", kind: "agent" }, "through a host with no person");
  assert.deepEqual(sessionActor(undefined, undefined, false), { id: "mcp-client:unnamed", kind: "agent" });
});

test("each node's words come under a short tag naming it: its title, never a path or an id", () => {
  const who: Speakers = (id) =>
    ({
      "words/e_5mrg7up2": { title: "Branch up to date before merge", kind: "instruction" },
      "loaded/m1": { title: "project memory ~/repo/CLAUDE.md", kind: "memory" },
      "words/e_untitled": { title: "e_untitled", kind: "reflex" },
      "words/long": { title: "A very long title that goes on and on past what a tag should hold", kind: "reflex" },
    })[id];
  assert.equal(tagOf("words/e_5mrg7up2", who), "Branch up to date before merge");
  assert.equal(tagOf("loaded/m1", who), "project memory CLAUDE.md", "a path is cut to its last name");
  assert.equal(tagOf("words/e_untitled", who), "reflex", "an id is no name: its kind stands in");
  assert.ok(tagOf("words/long", who).length <= 48 && tagOf("words/long", who).endsWith("…"));
  assert.equal(taggedText("words/e_5mrg7up2", "Merge main first.", who), "[Branch up to date before merge] Merge main first.", "one line, one line");
  assert.equal(taggedText("words/e_5mrg7up2", "Merge main first.\n\n## Why\nIt deploys.", who), "[Branch up to date before merge]\nMerge main first.\n\n## Why\nIt deploys.");
  assert.equal(taggedText("gone/x", "Words.", who), "Words.", "a node no longer loaded: its words as they are");
  const said = [
    { node: "words/b", text: "B." },
    { node: "since/heard", text: "Since you last heard: 2 changes." },
    { node: "words/a", text: "A." },
  ];
  const kinds: Speakers = (id) => ({ title: id.split("/")[1]!, kind: id.startsWith("words/") ? "instruction" : "reflex" });
  assert.deepEqual(ordered(said, kinds, ["session_start"]).map((s) => s.node), ["words/a", "words/b", "since/heard"], "standing words first, by node, then what changes");
  assert.deepEqual(ordered(said, kinds, ["prompt"]), said, "elsewhere, the answer's order");
  assert.equal(told([], kinds), undefined);
});

test("under the budget every node is said whole; past it, standing words are listed a line each with how to get them", () => {
  const who: Speakers = (id) =>
    ({
      "words/std1": { title: "Standing one", kind: "instruction", source: "i_mwstand0001" },
      "words/std2": { title: "Standing two", kind: "instruction", source: "i_mwstand0002" },
      "words/nosrc": { title: "No item", kind: "instruction" },
      "since/heard": { title: "Since you last heard", kind: "reflex" },
    })[id];
  const said = [
    { node: "since/heard", text: "Two things changed." },
    { node: "words/std2", text: "B ".repeat(300) },
    { node: "words/std1", text: "A ".repeat(300) },
    { node: "words/nosrc", text: "C ".repeat(300) },
  ];
  const whole = fitted(said, who, ["session_start"], 10_000)!;
  assert.deepEqual(whole.listed, [], "under budget: nothing listed");
  assert.equal(whole.text, told(said, who, ["session_start"], 10_000));
  assert.ok(whole.text.startsWith("[No item]") && whole.text.includes("[Standing one]"));
  assert.ok(CONTEXT_MAX < 10_000, "the default is under Claude Code's cut");

  const cut = fitted(said, who, ["session_start"], 1000)!;
  assert.ok(cut.text.length <= 1000, `${cut.text.length}`);
  assert.ok(cut.text.includes("[Since you last heard] Two things changed."), "what this place asked for is said whole");
  assert.ok(cut.text.startsWith("[No item] C"), "standing words said whole while each fits, by node, first as at any start");
  assert.ok(cut.text.indexOf("[No item] C") < cut.text.indexOf("[Since you last heard]"));
  assert.deepEqual(cut.listed, ["words/std1", "words/std2"], "the rest are listed");
  assert.match(cut.text, /\[More from the map\] .*2 of its 4 nodes/);
  assert.ok(cut.text.includes('- [Standing two] in full: recall {"ids":["i_mwstand0002"]}'), "a node from an item: recall on it");
  assert.ok(cut.text.includes('- [Standing one] in full: recall {"ids":["i_mwstand0001"]}'));

  const tiny = fitted(said, who, ["session_start"], 300)!;
  assert.ok(tiny.text.length <= 300, `${tiny.text.length}`);
  assert.deepEqual(tiny.listed, ["words/nosrc", "words/std1", "words/std2", "since/heard"], "nothing fits whole: every node a line");
  assert.match(tiny.text, /- and \d+ more, said again at /, "lines that don't fit are counted, not dropped unsaid");
  const roomy = fitted(said, who, ["session_start"], 700)!;
  assert.ok(roomy.text.includes('- [No item] in full: said again at session_start'), roomy.text);

  const refused = refusalTold({ said, refused: { node: "words/std1", text: "Not that." } }, who, ["prompt"], 500);
  assert.ok(refused.startsWith("[Standing one] Not that."), "a refusal is said first and whole");
  assert.ok(refused.length <= 500);
});

test("an answer over the budget keeps the map's words in it: the refusal and the place's words whole, the rest a line each", () => {
  const big = (n: string) => ({ node: `words/${n}`, text: `${n} `.repeat(2000) });
  const who: Speakers = (id) => (id.startsWith("words/") ? { title: `Rule ${id.slice(6)}`, kind: "instruction", source: `i_mw${id.slice(6)}000000` } : { title: "Here", kind: "reflex" });
  const start: Answer = { said: [big("aa"), big("bb"), { node: "here/now", text: "Your task is x." }] };
  const text = spoken(start, who, ["session_start"])!;
  assert.ok(text.length <= CONTEXT_MAX, `${text.length} over ${CONTEXT_MAX}`);
  assert.ok(text.includes("[Here] Your task is x."), "this place's own words, whole");
  assert.ok(text.includes("[Rule aa] aa aa"), "a standing node that fits, whole");
  assert.ok(text.includes('- [Rule bb] in full: recall {"ids":["i_mwbb000000"]}'), "the one that doesn't, a line");
  assert.ok(spoken(start, who, ["session_start"], 2000)!.length <= 2000, "the budget is a config value");

  const reason = refusalText({ said: [big("cc")], refused: { node: "here/now", text: "Not .env." } }, who, ["tool:Edit"], 2000);
  assert.ok(reason.startsWith("[Here] Not .env."), "the refusal first, whole");
  assert.ok(reason.length <= 2000);
  assert.ok(reason.includes('- [Rule cc] in full: recall {"ids":["i_mwcc000000"]}'));
});

test("two runs with the same nodes get the same leading text at session_start, whatever order the plugins loaded in", async () => {
  /** A plugin of standing words, and one that says what changes per run. */
  const standing = (id: string, names: string[]): Plugin => ({
    id,
    inject: ["agent.node"],
    apply(ctx) {
      const n = ctx.get<AgentNode>("agent.node");
      for (const name of names) n.node({ name, kind: "instruction", title: `Rule ${name}`, at: ["session_start"], speak: () => ({ say: `Always ${name}.` }) });
    },
  });
  let runs = 0;
  const changing: Plugin = {
    id: "changing",
    inject: ["agent.node"],
    apply(ctx) {
      ctx.get<AgentNode>("agent.node").node({ name: "news", kind: "reflex", title: "Since you last heard", at: ["session_start"], speak: () => ({ say: `Run ${++runs}: something changed.` }) });
    },
  };
  const ping: Plugin = {
    id: "ping",
    inject: ["mcp.host"],
    apply(ctx) {
      ctx.get<{ add(d: ToolDef): unknown }>("mcp.host").add({ name: "ping", description: () => "Ping.", inputSchema: { type: "object" }, call: async () => ({ text: "pong" }) });
    },
  };
  const start = async (order: string[]): Promise<string> => {
    const rt = new Runtime();
    let port = 0;
    const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "cc.ts": claudeCode, "one.ts": standing("one", ["b", "a"]), "two.ts": standing("two", ["c"]), "changing.ts": changing, "ping.ts": ping };
    const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
    await loader.apply([
      { id: "graph", plugin: "graph.ts" },
      { id: "action", plugin: "action.ts" },
      { id: "exchange", plugin: "exchange.ts" },
      { id: "agent", plugin: "agent.ts" },
      ...order.map((id) => ({ id, plugin: `${id}.ts` })),
      { id: "claude-code", plugin: "cc.ts", config: { port: 0, onListen: (p: number) => (port = p) } },
      { id: "ping", plugin: "ping.ts" },
    ]);
    try {
      const post = (body: unknown, session?: string) =>
        fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify(body) });
      const session = (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "a script" } } })).headers.get("mcp-session-id")!;
      const text = ((await (await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ping", arguments: {} } }, session)).json()) as any).result.content[0].text as string;
      // The tool's text, the note, then what the map says at session_start.
      return text.slice(text.indexOf(HOOKLESS) + HOOKLESS.length + 2);
    } finally {
      await loader.apply([]);
    }
  };
  const first = await start(["changing", "two", "one"]);
  const second = await start(["one", "changing", "two"]);
  const lead = "[Rule a] Always a.\n\n[Rule b] Always b.\n\n[Rule c] Always c.";
  assert.ok(first.startsWith(lead), first);
  assert.ok(second.startsWith(lead), second);
  assert.equal(first, `${lead}\n\n[Since you last heard] Run 1: something changed.`, "what changes per run comes after the standing words");
  assert.notEqual(first, second, "only the tail differs");
});

test("a transcript, as numbers: no text, no path; a page at a time (kept for the relay, #129)", async () => {
  const { slim, contextsIn, contextPrint, pageFrom, TRANSCRIPT_FIELD } = await import("../plugins/claude-code/slim.ts");
  const secret = "Secret words: pat@example.org in C:/Users/pat/proj";
  const recs = [
    { type: "attachment", timestamp: "2026-11-01T10:00:00Z", attachment: { type: "hook_success", hookEvent: "SessionStart", command: 'node "C:/Users/pat/.claude/hooks/guard.mjs"', stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: secret } }) } },
    { type: "attachment", timestamp: "2026-11-01T10:00:00Z", attachment: { type: "hook_additional_context", hookEvent: "SessionStart", hookName: "SessionStart", content: [secret] } },
    { type: "attachment", timestamp: "2026-11-01T10:00:00Z", attachment: { type: "environment", snapshot: { cwd: "C:/Users/pat/proj" } }, rendered: [{ content: secret }] },
    { type: "api-request-shape", shape: { system: [{ type: "text", text: secret }], tools: [{ name: "Bash", description: secret, input_schema: { type: "object" } }] } },
    { type: "user", timestamp: "2026-11-01T10:01:00Z", message: { content: secret } },
    { type: "assistant", timestamp: "2026-11-01T10:02:00Z", message: { id: "m1", model: "claude-x", usage: { input_tokens: 5, output_tokens: 9, service_tier: "standard" }, content: [{ type: "thinking", thinking: secret, signature: "sig" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: secret } }] } },
    { type: "user", timestamp: "2026-11-01T10:03:00Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: secret }] }] } },
    { type: "queue-operation", content: secret },
    { type: "user", isSidechain: true, message: { content: secret } },
  ];
  const slims = recs.map(slim);
  const all = JSON.stringify(slims);
  assert.ok(!all.includes("Secret") && !all.includes("pat") && !all.includes("Users") && !all.includes("example"), "no text, no address, no path");
  assert.equal(slims[7], undefined, "a kind it doesn't read");
  assert.equal(slims[8], undefined, "a side chain");
  assert.deepEqual(slims[0]!.attachment, { type: "hook_success", hookEvent: "SessionStart", who: "guard", fps: [contextPrint(secret)] });
  assert.deepEqual(slims[1]!.attachment!.content, [{ fp: contextPrint(secret), h: slims[1]!.attachment!.content![0]!.h, n: secret.length }]);
  assert.deepEqual(slims[2]!.rendered, secret.length);
  assert.deepEqual(slims[3]!.shape, { system: secret.length, tools: [{ name: "Bash", n: secret.length + JSON.stringify({ type: "object" }).length }] });
  assert.deepEqual(slims[5]!.message, { id: "m1", model: "claude-x", usage: { input_tokens: 5, output_tokens: 9 }, content: [{ type: "thinking", n: secret.length }, { type: "tool_use", id: "t1", name: "Bash", n: JSON.stringify({ command: secret }).length }] });
  assert.deepEqual(contextsIn('{"hookSpecificOutput":{"additionalContext":"a"}}'), ["a"]);
  assert.deepEqual(contextsIn('noise {"additionalContext":"b\\nc"} noise'), ["b\nc"]);

  const dir = await mkdtemp(join(tmpdir(), "hook-page-"));
  try {
    const path = join(dir, "s.jsonl");
    await writeFile(path, recs.map((r) => JSON.stringify(r)).join("\n") + "\n" + '{"type":"user","message":{"content":"unfinished');
    // A page: whole lines as numbers, the unfinished last line left for later.
    const page = (await pageFrom(path, 0))!;
    assert.equal(page.lines.length, 7);
    assert.equal(page.to, Buffer.byteLength(recs.map((r) => JSON.stringify(r)).join("\n") + "\n"));
    assert.ok(!JSON.stringify(page).includes("Secret"));
    // Past the size cap: skipped, and said so.
    const big = (await pageFrom(path, 0, undefined, 100))!;
    assert.deepEqual([big.lines.length, big.skipped], [0, page.to]);
    assert.equal(await pageFrom(join(dir, "none.jsonl"), 0), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an app a host names acts as its person: their authority, for them; marked an agent's, or without the app, it is the agent's", async () => {
  /** A people-only action, as a plugin writes one: refused on an agent's say-so. Its change sets are watched. */
  const sets: { actor: string; for?: string; of: string; basis?: string; run?: string }[] = [];
  const people: Plugin = {
    id: "people",
    inject: ["action.register", "graph.watch"],
    apply(ctx) {
      ctx.get<{ register(d: unknown): void }>("action.register").register({
        name: "people.decide",
        title: "Decide",
        input: { type: "object" },
        run: async (_input: unknown, call: { authority: { of: string }; write(f: unknown[]): void }) => {
          if (call.authority.of === "agent") throw new Refused({ code: "people.only", message: "A person decides this.", by: { plugin: "people" } });
          call.write([["+", "d1", "type", "decision"]]);
          return {};
        },
      });
      ctx.get<GraphWatch>("graph.watch").watch({ types: ["decision"] }, (c) => {
        const h = c.header as HeaderFor;
        sets.push({ actor: h.actor.id, ...(h.for ? { for: h.for.id } : {}), of: h.authority.of, basis: h.authority.basis, run: h.run });
      });
    },
  };
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const rt = new Runtime();
  let port = 0;
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "agent.ts": agent, "exchange.ts": exchange, "cc.ts": claudeCode, "probe.ts": probe, "types.ts": types, "mcp.ts": mcpPlugin, "people.ts": people };
  const loader = new Loader(rt, { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  await loader.apply([
    { id: "graph", plugin: "graph.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "exchange", plugin: "exchange.ts" },
    { id: "agent", plugin: "agent.ts" },
    { id: "claude-code", plugin: "cc.ts", config: { port: 0, personHeader: "X-Archipelago-Person", nameHeader: "X-Archipelago-Person-Name", appHeader: "X-Archipelago-App", onListen: (p: number) => (port = p) } },
    { id: "types", plugin: "types.ts" },
    { id: "mcp", plugin: "mcp.ts" },
    { id: "people", plugin: "people.ts" },
    { id: "probe", plugin: "probe.ts" },
  ]);
  try {
    const pat = { "x-archipelago-person": "acc_pat", "x-archipelago-person-name": "Pat" };
    const app = { ...pat, "x-archipelago-app": encodeURIComponent("Plan Checker for CAD on DESK-1") };
    const post = (body: unknown, headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const open = async (headers: Record<string, string>) =>
      (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "cad-addin" } } }, headers)).headers.get("mcp-session-id")!;
    const decide = async (session: string, headers: Record<string, string>) => {
      const r = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "do", arguments: { action: "people.decide", input: {}, reason: "Rated" } } }, { ...headers, "mcp-session-id": session });
      if (r.status !== 200) return { status: r.status };
      const out = (await r.json()) as any;
      return { status: 200, ok: !out.result.isError };
    };

    // The app's call is the person's: accepted, credited to them, the app its actor and named in the basis.
    const s = await open(app);
    assert.deepEqual(await decide(s, app), { status: 200, ok: true });
    assert.deepEqual(sets, [{ actor: "cad-addin:acc_pat", for: "person:acc_pat", of: "human", basis: "Pat used Plan Checker for CAD on DESK-1, which they linked to act as them", run: `mcp-${s}` }]);
    const runs = (await loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read").runs()).items;
    assert.deepEqual(runs.find((r) => r.run === `mcp-${s}`)?.facts, { harness: "cad-addin", person: "acc_pat", app: "Plan Checker for CAD on DESK-1" });

    // Marked an agent's, the same session's call is the agent's: refused.
    assert.deepEqual(await decide(s, { ...app, "x-archipelago-authority": "agent" }), { status: 200, ok: false });
    // Only ever lowers: any other word is refused whole.
    assert.deepEqual(await decide(s, { ...app, "x-archipelago-authority": "human" }), { status: 400 });

    // The same person's computer (no app header) neither takes up the app's session nor acts as the person.
    assert.deepEqual(await decide(s, pat), { status: 404 });
    assert.deepEqual(await decide(s, { ...pat, "x-archipelago-app": encodeURIComponent("another app") }), { status: 404 });
    const plain = await open(pat);
    assert.deepEqual(await decide(plain, pat), { status: 200, ok: false });
    // With no person named, an app header is no one's word.
    const nobody = await open({ "x-archipelago-app": "checker" });
    assert.deepEqual(await decide(nobody, { "x-archipelago-app": "checker" }), { status: 200, ok: false });
    assert.equal(sets.length, 1, "only the app's own call was written");
  } finally {
    await loader.apply([]);
  }
});
