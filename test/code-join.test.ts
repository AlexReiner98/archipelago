/**
 * The code tool on Claude Code's real adapter, over HTTP, with the real
 * executor: a script's calls are checked, recorded and handed on as a direct
 * call's are. Only the tools it calls are this file's own.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { AgentNode } from "../spec/agent.ts";
import type { Json } from "../spec/common.ts";
import type { ExchangeRead } from "../spec/exchange.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import agent from "../plugins/agent/index.ts";
import claudeCode from "../plugins/claude-code/index.ts";
import code from "../plugins/code/index.ts";
import proc from "../plugins/code/process.ts";
import exchange from "../plugins/exchange/index.ts";
import graph from "../plugins/graph/index.ts";
import { HOST, type McpHost, type ToolRun } from "../plugins/mcp/host.ts";

type Args = { [key: string]: Json };
const P = "mcp__archipelago__";

async function serve(t: TestContext) {
  const got: { tool: string; args: Args; run: ToolRun | undefined }[] = [];
  const nodes: Plugin = {
    id: "nodes",
    inject: ["agent.node"],
    apply(ctx) {
      const n = ctx.get<AgentNode>("agent.node");
      n.node({ name: "hint", kind: "reflex", title: "hint", at: [`tool:${P}query`], speak: () => ({ say: "Ask for less." }) });
      n.node({ name: "no", kind: "rule", title: "no", at: [`tool:${P}get`], speak: (m) => (JSON.stringify(m.input).includes("secret") ? { refuse: "Not that one.", code: "test.no" } : null) });
    },
  };
  const tools: Plugin = {
    id: "tools",
    inject: [HOST],
    apply(ctx) {
      const host = ctx.get<McpHost>(HOST);
      const add = (name: string, answer: (args: Args) => Json) =>
        host.add({ name, description: () => name, inputSchema: { type: "object" }, call: async (args, run) => (got.push({ tool: name, args, run }), { text: JSON.stringify(answer(args)) }) });
      add("query", () => ({ items: [{ id: "i_1" }, { id: "i_2" }] }));
      add("get", (args) => ({ items: [{ id: args.id ?? null, title: `Title of ${String(args.id)}` }] }));
      add("act", () => ({ wrote: true }));
    },
  };
  const probe: Plugin = { id: "probe", inject: ["exchange.read"], apply() {} };
  const modules: Record<string, Plugin> = { graph, action, exchange, agent, nodes, "claude-code": claudeCode, tools, "code-process": proc, code, probe };
  let port = 0;
  const loader = new Loader(new Runtime(), { base: "mem:/", import: async (url) => ({ default: modules[url.slice(5)]! }) });
  t.after(() => loader.apply([]));
  await loader.apply(
    Object.keys(modules).map((id) => ({
      id,
      plugin: id,
      ...(id === "claude-code" ? { config: { port: 0, onListen: (p: number) => (port = p) } } : {}),
      // The most time there is: what is tested doesn't depend on the machine's speed.
      ...(id === "code" ? { config: { allow: ["query", "get"], limits: { time: 60_000 } } } : {}),
    })),
  );
  const read = loader.fiber("probe")!.ctx.get<ExchangeRead>("exchange.read");
  const post = async (path: string, body: unknown, session?: string) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify(body),
    });
    return { session: r.headers.get("mcp-session-id") ?? "", json: (await r.json()) as any };
  };
  const hook = (event: string, more: object) => post("/hook", { hook_event_name: event, session_id: "sess-1", cwd: "/home/me/repo", ...more });
  const call = async (script: string, from: { id?: string; session?: string } = {}) => {
    const params = { name: "code", arguments: { script }, ...(from.id ? { _meta: { "claudecode/toolUseId": from.id } } : {}) };
    const { json } = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params }, from.session);
    const text = json.result.content[0].text as string;
    const at = text.indexOf("\n\n");
    const head = at < 0 ? text : text.slice(0, at);
    return { text, isError: json.result.isError === true, said: at < 0 ? "" : text.slice(at + 2), body: head.startsWith("{") ? (JSON.parse(head) as any) : undefined };
  };
  let n = 0;
  return {
    got,
    call,
    /** A script as Claude Code sends it: its hook sees the call first. */
    async script(source: string) {
      const id = `toolu_${++n}`;
      const seen = { tool_name: `${P}code`, tool_input: { script: source }, tool_use_id: id };
      await hook("PreToolUse", seen);
      const out = await call(source, { id });
      await hook("PostToolUse", { ...seen, tool_response: out.text });
      return { ...out, id };
    },
    list: async () => (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json.result.tools as { name: string; description: string }[],
    open: async () => (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "Claude AI" } } })).session,
    acts: async () => (await read.events("sess-1", { limit: 500 })).items.filter((e) => e.kind === "act").map((e) => [(e.place ?? "").replace(`tool:${P}`, ""), e.act!.ok]),
  };
}

test("a script uses one call's result in the next, and each call is the run's own, recorded", async (t) => {
  const h = await serve(t);
  const out = await h.script("const { items } = await tools.query({ find: 'x' }); const all = await Promise.all(items.map((i) => tools.get({ id: i.id }))); return all.map((a) => a.items[0].title);");
  assert.equal(out.isError, false, out.text);
  assert.deepEqual(out.body.value, ["Title of i_1", "Title of i_2"]);
  assert.deepEqual(out.body.calls.map((c: any) => [c.tool, c.ok]), [["query", true], ["get", true], ["get", true]]);
  assert.match(out.said, /Ask for less\./, "what a node said reaches the agent");
  assert.deepEqual(h.got.map((g) => [g.tool, g.run?.run, g.run?.hooked, g.run?.call]), ["query", "get", "get"].map((name) => [name, "sess-1", undefined, undefined]));
  assert.deepEqual(await h.acts(), [["query", true], ["get", true], ["get", true], ["code", true]]);
});

test("a node's refusal stops a script's call: the script can catch it, and the words go to the agent", async (t) => {
  const h = await serve(t);
  const out = await h.script("try { return await tools.get({ id: 'secret' }); } catch (e) { return e.message; }");
  assert.equal(out.isError, false, out.text);
  assert.match(out.body.value, /^A node on the map refused get\./);
  assert.ok(!out.body.value.includes("Not that one."));
  assert.match(out.said, /Not that one\./);
  assert.deepEqual(h.got, [], "the tool didn't run");
  assert.deepEqual(await h.acts(), [["get", false], ["code", true]]);
});

test("a script has no act, and the description lists only what it can call", async (t) => {
  const h = await serve(t);
  const out = await h.script("return [Object.keys(tools).sort(), typeof tools.act];");
  assert.deepEqual(out.body.value, [["get", "query"], "undefined"]);
  // A call written straight to the process's output is checked by name too.
  const forged = await h.script(`process.stdout.write(JSON.stringify({ id: 1, tool: "act", args: {} }) + "\\n"); await tools.query({}).catch(() => {}); return 1;`);
  assert.equal(h.got.some((g) => g.tool === "act"), false, forged.text);
  const said = (await h.list()).find((x) => x.name === "code")!.description;
  assert.match(said, /\bquery\(args/);
  assert.match(said, /\bget\(args/);
  assert.doesNotMatch(said, /\bact\(args/);
});

test("a call the hook saw runs a script, once, and so does a client's MCP session; a guessed run never does", async (t) => {
  const h = await serve(t);
  const first = await h.script("return 1");
  assert.equal(first.body?.value, 1, first.text);
  const refused = { "a used id": { id: first.id }, "an unknown id": { id: "toolu_unknown" }, "no id": {} };
  for (const [who, from] of Object.entries(refused)) {
    const out = await h.call("return 1", from);
    assert.equal(out.isError, true, who);
    assert.match(out.text, /can't make a script's calls as yours/, who);
  }
  const session = await h.call("return 2", { session: await h.open() });
  assert.equal(session.isError, false, session.text);
  assert.match(session.text, /^\{"value":2/);
});
