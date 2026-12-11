import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionInvoke, ActionRegister } from "../spec/action.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry } from "../runtime/loader.ts";
import { unloadAfter } from "./unload.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import types from "../plugins/types/index.ts";
import connect, { CHECKOUT, MAKE_TOKEN, SETUP } from "../plugins/connect/index.ts";
import { readFileSync } from "node:fs";
import { DEFAULT_HOST, linkLine, LOCAL, NODE, NPX, SDK, sends, setup, TOKEN, withToken, type Setup } from "../plugins/connect/setup.ts";
import { HOST } from "../relay/accounts.ts";
import { PACKAGE_NAME } from "../scripts/sdk-package.ts";
import { runName } from "../plugins/connect/view.ts";

const BASE = "mem:/plugins/";

/** A plugin standing in for a host's token maker: `tokens.make`. */
const tokens: Plugin = {
  id: "tokens",
  inject: ["action.register"],
  apply(ctx) {
    ctx.get<ActionRegister>("action.register").register({ name: "tokens.make", title: "Make a token", input: { type: "object" }, run: async () => ({ token: "t0ken-secret" }) });
  },
};
const probe: Plugin = { id: "probe", inject: ["action.invoke"], apply() {} };

async function setupTree(config: Record<string, unknown>) {
  const rt = new Runtime();
  const modules: Record<string, Plugin> = { "graph.ts": graph, "action.ts": action, "types.ts": types, "tokens.ts": tokens, "connect.ts": connect, "probe.ts": probe };
  const loader = unloadAfter(new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) }));
  const tree: Entry[] = [
    { id: "graph", plugin: "graph.ts" },
    { id: "types", plugin: "types.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "tokens", plugin: "tokens.ts" },
    { id: "connect", plugin: "connect.ts", config },
    { id: "probe", plugin: "probe.ts" },
  ];
  await loader.apply(tree);
  await rt.settle();
  const as = (kind: "person" | "agent") => loader.fiber("probe")!.ctx.intercept({ actor: { id: `${kind}:1`, kind } }).get<ActionInvoke>("action.invoke");
  return { person: as("person"), agent: as("agent") };
}

const call = (invoke: ActionInvoke, name: string) => invoke.invoke({ action: name, input: {}, authority: { of: "human", basis: "test" }, reason: "test" });
/** What an action answered; it throws when it was refused. */
const out = async (invoke: ActionInvoke, name: string) => {
  const o = await call(invoke, name);
  if (!o.ok) throw new Error(o.refused.message);
  return o.output;
};

test("the setup is this server's MCP line, and on a checkout the line that connects every AI tool: never a hook", () => {
  const s = setup({ mcp: "http://127.0.0.1:5181/mcp", token: false, folder: "/home/me/archipelago" });
  assert.equal(s.mcp, "claude mcp add --scope user --transport http archipelago http://127.0.0.1:5181/mcp");
  assert.deepEqual(s.local, { line: LOCAL, folder: "/home/me/archipelago" });
  assert.ok(!s.mcp.includes(TOKEN));
  assert.doesNotMatch(JSON.stringify(s), /hook/i, "nothing of hooks is left in it (#129)");
  assert.equal(setup({ mcp: "https://map.example/mcp", token: true }).local, undefined, "a map elsewhere: no line for this computer");
});

test("before connecting, the page says what a tool sends, where: only its calls of the map's tools", () => {
  const local = sends("http://127.0.0.1:5181/mcp");
  assert.match(local, /on this computer/);
  const far = sends("https://map.example/mcp");
  assert.match(far, /at map\.example,/);
  assert.doesNotMatch(far, /this computer/);
  for (const s of [local, far]) assert.match(s, /only its calls of the map's tools.*never your files, prompts or its other work/);
});

test("where a token is taken, the texts hold its placeholder until the person's own goes in", () => {
  const s = setup({ mcp: "https://map.example/mcp", token: true });
  assert.ok(s.mcp.endsWith(`--header "Authorization: Bearer ${TOKEN}"`));
  const mcp = withToken(s.mcp, "abc");
  assert.ok(mcp.includes("Bearer abc") && !mcp.includes(TOKEN));
  assert.equal(withToken(s.mcp, undefined), s.mcp);
});

test("a guest map's setup says where to save it; any other says nothing", () => {
  const base = { mcp: "m", token: false };
  assert.equal(setup({ ...base, save: "/signup?save=1" }).save, "/signup?save=1");
  assert.ok(!("save" in setup(base)));
  assert.equal(setup({ ...base, signin: "/sign-in" }).signin, "/sign-in");
  assert.ok(!("signin" in setup(base)));
});

test("a map behind a host's sign-in says where the account page is; a local one says nothing", () => {
  const base = { mcp: "m", token: false };
  assert.equal(setup({ ...base, account: "/account" }).account, "/account");
  assert.ok(!("account" in setup(base)));
});

test("behind a host that links computers, the page leads with its connect line; a local map never does", async () => {
  const { person } = await setupTree({ mcp: "https://maps.example/mcp", token: "/account/token", remote: true, host: "https://maps.example/" });
  const s = (await out(person, SETUP)) as unknown as Setup;
  assert.equal(s.link, "npx archipelago-sdk connect --host https://maps.example");
  assert.equal(linkLine("https://app.archipelago.tools/"), "npx archipelago-sdk connect", "the default host needs no --host");
  assert.equal(SDK, PACKAGE_NAME);
  assert.equal(DEFAULT_HOST, HOST);
  assert.ok(s.mcp.includes(TOKEN), "the MCP line stays, as the way by hand");
  const here = (await out((await setupTree({ mcp: "http://127.0.0.1:5281/mcp", host: "https://maps.example" })).person, SETUP)) as unknown as Setup;
  assert.ok(!("link" in here) && here.local, "on this machine: the local line");
});

test("connect.setup answers what to copy, and with no token action there is no connect.token", async () => {
  const { person } = await setupTree({ mcp: "http://127.0.0.1:5281/mcp" });
  const s = (await out(person, SETUP)) as unknown as Setup;
  assert.equal(s.token, false);
  assert.ok(s.mcp.includes("http://127.0.0.1:5281/mcp"));
  assert.deepEqual(s.local, { line: LOCAL, folder: CHECKOUT }, "on this machine: the line, run in this checkout");
  assert.equal((await call(person, MAKE_TOKEN)).ok, false);
  const named = (await out((await setupTree({ mcp: "http://127.0.0.1:5281/mcp", folder: "/home/me/work" })).person, SETUP)) as unknown as Setup;
  assert.equal(named.local?.folder, "/home/me/work", "the checkout people work in, when the server runs from another");
  for (const config of [{ mcp: "http://127.0.0.1:5281/mcp", remote: true }, { mcp: "http://127.0.0.1:5281/mcp", token: "tokens.make" }, { mcp: "https://map.example/mcp" }]) {
    const o = (await out((await setupTree(config)).person, SETUP)) as unknown as Setup;
    assert.equal(o.local, undefined, `${JSON.stringify(config)}: no line for this computer`);
  }
  assert.ok(readFileSync(new URL("../README.md", import.meta.url), "utf8").includes(LOCAL), "the README says the line");
});

test("connect.token makes a token for a person, and refuses an agent", async () => {
  const { person, agent } = await setupTree({ mcp: "https://map.example/mcp", token: "tokens.make" });
  const s = (await call(person, SETUP)) as { ok: true; output: unknown };
  assert.equal((s.output as Setup).token, true);
  const made = await call(person, MAKE_TOKEN);
  assert.ok(made.ok);
  assert.deepEqual(made.output, { token: "t0ken-secret" });
  const refused = await call(agent, MAKE_TOKEN);
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.refused.code, "person_only");
});

test("a token path goes to the page, not to an action", async () => {
  const { person } = await setupTree({ mcp: "https://map.example/mcp", token: "/account/token" });
  const made = (await out(person, SETUP)) as unknown as Setup;
  assert.equal(made.token, true);
  assert.equal(made.tokenAt, "/account/token");
  assert.equal((await call(person, MAKE_TOKEN)).ok, false, "no connect.token when the host makes tokens");
});

test("a run is named by its title, else its folder, else its id", () => {
  assert.equal(runName({ run: "abcdef123456", title: "Fix the build" }), "Fix the build");
  assert.equal(runName({ run: "abcdef123456", cwd: "C:\\work\\demo-repo" }), "demo-repo");
  assert.equal(runName({ run: "abcdef123456", cwd: "/home/x/demo/" }), "demo");
  assert.equal(runName({ run: "abcdef123456" }), "abcdef12");
});

test("the one prompt: the AI tool connects itself, then makes a first plugin and puts it on the map", async () => {
  // On this computer: the relay's line, run in the checkout, and the plugin added to the map by name.
  const here = setup({ mcp: "http://127.0.0.1:5181/mcp", token: false, folder: "/home/me/archipelago", map: "work" }).prompt;
  assert.ok(here.includes(`Run: ${NPX} connect --local`), "the published SDK, from any folder");
  assert.ok(here.includes(`${NPX} new <name>`), "a plugin is made with the SDK");
  assert.ok(here.includes("plugins add <the plugin's folder> --map work"));
  assert.ok(!here.includes(TOKEN) && !here.includes("custom connector"), "no token, and no chat app reaches this computer");
  // Behind a host that links computers: the account link, waited for, and the plugin added in the map's Plugins view.
  const hosted = setup({ mcp: "https://maps.example/mcp", token: true, tokenAt: "/account/token", host: "https://maps.example/" }).prompt;
  assert.ok(hosted.includes(`Run: ${NPX} connect --host https://maps.example`));
  assert.ok(setup({ mcp: `${DEFAULT_HOST}/mcp`, token: true, host: DEFAULT_HOST }).prompt.includes(`Run: ${NPX} connect
`), "the default host needs no --host");
  assert.match(hosted, /10 minutes/, "the tool is told the link waits for the person");
  assert.match(hosted, /click "Add a plugin" on Home \(or Settings, then Plugins\), paste the repository's address/);
  assert.match(hosted, /do plugins\.add with \{ from: <the repository's address> \}/, "a connected agent may add it itself");
  assert.doesNotMatch(hosted, /\/box\b/, "no /box: it only goes to the Plugins view now");
  assert.match(hosted, /Ask me before you create a GitHub repository/);
  assert.ok(!hosted.includes(TOKEN), "the account link needs no token on the page");
  assert.ok(hosted.includes("custom connector with the address https://maps.example/mcp"), "a chat app is told the connector instead");
  // Elsewhere, by hand: the MCP entry with the person's token.
  const far = setup({ mcp: "https://map.example/mcp", token: true });
  assert.ok(far.prompt.includes(`Authorization: Bearer ${TOKEN}`));
  assert.ok(withToken(far.prompt, "s3cret").includes("Bearer s3cret"));
  for (const p of [here, hosted]) {
    assert.ok(p.includes(NODE), "Node is checked first, and installed by the tool itself");
    assert.ok(p.indexOf(NODE) < p.indexOf(NPX), "before any command that needs it");
  }
  assert.ok(hosted.indexOf("custom connector") < hosted.indexOf(NODE), "a chat app learns first that it can't run commands");
  for (const p of [here, hosted, far.prompt]) {
    assert.doesNotMatch(p, /hook/i, "nothing of hooks (#129)");
    assert.match(p, /start a new session/, "the tool says to start again, to see the map's tools");
  }
});

test("connect.setup's prompt names the map served by name", async () => {
  const s = (await out((await setupTree({ mcp: "http://127.0.0.1:5281/mcp", folder: "/home/me/work", map: "work" })).person, SETUP)) as unknown as Setup;
  assert.ok(s.prompt.includes("--map work"));
  assert.ok(s.prompt.includes("In /home/me/work, run: npm run map -- plugins add"));
});
