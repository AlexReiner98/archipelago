/**
 * `plugins try --firm` (sdk/firm.ts): a firm's map read as a member reads
 * it, through `/mcp` with a token, before the plugin is tried on a map of
 * its own. A stand-in answers as a host's `/mcp` does; it records every
 * message, so the test sees nothing but `initialize`, `tools/list` and,
 * on a map that serves `do`, `recall` of its actions is sent.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { declaredOf, firmLines, nameFromRepo, nextStep, readFirm, recalledActions, repoName, webAddress } from "../sdk/firm.ts";
import { home, run, tmp } from "./sdk-run.ts";

const TOKEN = "t-member-1";
/** A member of a map that serves do: its actions are recalled. */
const TOKEN_DO = "t-member-do";
const FIRM_ACTIONS = ["ferns.plant", "ferns.water", "items.create", "reviews.raise", "reviews.close"];
const seen: { auth?: string; method?: string; session?: string; args?: unknown }[] = [];
let server: Server;
let address = "";

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const msg = body ? JSON.parse(body) : {};
      seen.push({ auth: req.headers.authorization, method: msg.method, session: req.headers["mcp-session-id"] as string | undefined, args: msg.params?.arguments });
      if (req.url !== "/mcp") return void res.writeHead(404).end();
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${TOKEN}` && auth !== `Bearer ${TOKEN_DO}`) return void res.writeHead(401, { "content-type": "application/json" }).end('{"error":"sign in"}');
      if (msg.method === "notifications/initialized") return void res.writeHead(202).end();
      const recalled = () => {
        // Two a page, as recall pages type:action; the map's standing note follows the first answer.
        const from = Number(msg.params.arguments.cursor ?? 0);
        const page = FIRM_ACTIONS.slice(from, from + 2).map((action) => ({ action, title: action, input: { type: "object" }, may: { may: true } }));
        const next = from + 2 < FIRM_ACTIONS.length ? { next: String(from + 2) } : {};
        const text = JSON.stringify({ count: page.length, items: [], actions: page, ...next }) + (from ? "" : "\n\nThis server is a shared memory...");
        return { content: [{ type: "text", text }] };
      };
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "archipelago", version: "0.2.0" } }
          : msg.method === "tools/call"
            ? recalled()
            : auth === `Bearer ${TOKEN_DO}`
              ? { tools: ["recall", "remember", "forget", "do"].map((name) => ({ name, description: "A memory tool." })) }
              : { tools: [{ name: "get", description: "Items by id." }, { name: "act", description: "Change the map. Declared now: items.create, ferns.water, ferns.plant, reviews.raise." }] };
      // The tool list comes as an event stream, as a host may send it.
      if (msg.method === "tools/list") return void res.writeHead(200, { "content-type": "text/event-stream" }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => new Promise<void>((ok) => server.close(() => ok())));

test("the name a box gives a repository's plugins, and a repository's name from its address", () => {
  assert.equal(nameFromRepo("ferns"), "ferns");
  assert.equal(nameFromRepo("Fern_Tracker"), "fern-tracker");
  assert.equal(nameFromRepo("2024-ferns"), "ferns");
  assert.equal(nameFromRepo("x"), "plugin-x");
  assert.equal(repoName("https://github.com/someone/ferns.git\n"), "ferns");
  assert.equal(repoName("git@github.com:someone/fern-box.git"), "fern-box");
  assert.equal(repoName("https://github.com/someone/ferns"), "ferns");
  assert.deepEqual(declaredOf([{ name: "act", description: "Act. Declared now: a.b, c.d." }]), ["a.b", "c.d"]);
  assert.deepEqual(declaredOf([{ name: "act" }]), []);
  // A map since #129 serves recall, remember and forget, and doesn't say its actions.
  assert.equal(declaredOf([{ name: "recall" }, { name: "remember" }, { name: "forget" }]), undefined);
});

test("a firm's map is read with the member's token, and nothing but initialize and tools/list is sent", async () => {
  seen.length = 0;
  const firm = await readFirm(address, TOKEN);
  assert.deepEqual(firm.server, { name: "archipelago", version: "0.2.0" });
  assert.deepEqual(firm.declared, ["items.create", "ferns.water", "ferns.plant", "reviews.raise"]);
  assert.deepEqual(seen.map((s) => s.method), ["initialize", "notifications/initialized", "tools/list"]);
  assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN}`));
  assert.deepEqual(seen.map((s) => s.session), [undefined, "s-1", "s-1"]);
});

test("a map that serves do: its actions are recalled with the member's token, a page at a time, and nothing is written", async () => {
  seen.length = 0;
  const firm = await readFirm(address, TOKEN_DO);
  assert.deepEqual(firm.declared, FIRM_ACTIONS);
  assert.deepEqual(seen.map((s) => s.method), ["initialize", "notifications/initialized", "tools/list", "tools/call", "tools/call", "tools/call"]);
  assert.deepEqual(seen.slice(3).map((s) => s.args), [
    { find: "type:action", limit: 500 },
    { find: "type:action", limit: 500, cursor: "2" },
    { find: "type:action", limit: 500, cursor: "4" },
  ], "only recall, only of actions");
  assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN_DO}`));
  assert.deepEqual(recalledActions('{"count":1,"items":[],"actions":[{"action":"a.b"}]}\n\nwords'), { names: ["a.b"] });
  const [said, , taken] = firmLines(address, firm, "ferns", "ferns");
  assert.match(said!, /declares 5 actions/);
  assert.match(taken!, /declares ferns\.plant, ferns\.water already/);
});

test("what it says: the box's name for the plugin, from its repository, and actions of that name the map has already", () => {
  const firm = { server: { name: "archipelago" }, declared: ["items.create", "ferns.water"] };
  const fine = firmLines(address, { ...firm, declared: ["items.create"] }, "ferns", "ferns");
  assert.equal(fine.length, 2);
  assert.match(fine[0]!, /declares 1 actions\. Nothing is written there\./);
  assert.match(fine[1]!, /the box will name it ferns, from the repository ferns, as the folder does/);

  const [, renamed, taken] = firmLines(address, firm, "ferns", "Fern_Tracker");
  assert.match(renamed!, /name it fern-tracker, from the repository Fern_Tracker, but this folder is ferns/);
  assert.match(taken!, /declares ferns\.water already/);

  const unsaid = firmLines(address, { server: { name: "archipelago" } }, "ferns", "ferns");
  assert.match(unsaid[0]!, /doesn't list its actions to a member, so whether one is named ferns\.… already can't be checked from here\. Nothing is written there\./);
  assert.equal(unsaid.length, 2);

  const none = firmLines(address, firm, "roses");
  assert.match(none[1]!, /no repository yet\. Name it roses/);
  assert.equal(none.length, 2);
});

test("a token the map refuses, or none, is said in words a member can act on, and nothing is tried", async () => {
  await assert.rejects(readFirm(address, "wrong"), /refused the token \(401\): make one on its account page, and set ARCHIPELAGO_TOKEN/);
  await assert.rejects(readFirm("http://127.0.0.1:9", TOKEN), /didn't answer/);

  const ferns = join(tmp, "firm-ferns");
  assert.equal((await run("plugins", "new", ferns, "--shared")).code, 0);
  const env = process.env.ARCHIPELAGO_TOKEN;
  delete process.env.ARCHIPELAGO_TOKEN;
  try {
    const noToken = await run("plugins", "try", ferns, "--firm", address);
    assert.notEqual(noToken.code, 0);
    assert.match(noToken.out, /--firm reads the firm's map with your token: make one on its account page, and set ARCHIPELAGO_TOKEN/);
  } finally {
    if (env !== undefined) process.env.ARCHIPELAGO_TOKEN = env;
  }
  assert.ok(!existsSync(join(home, "maps", "try-firm-ferns")), "no map was made");
});

test("the next step: where on the firm's map to add the plugin, with the address to paste", () => {
  assert.equal(webAddress("git@github.com:acme/ferns.git"), "https://github.com/acme/ferns");
  assert.equal(webAddress("https://github.com/acme/ferns.git\n"), "https://github.com/acme/ferns");
  assert.equal(webAddress("ssh://git@github.com/acme/ferns"), "https://github.com/acme/ferns");
  const said = nextStep("https://app.example/", "git@github.com:acme/ferns.git");
  assert.match(said, /open https:\/\/app\.example, click Add a plugin on Home \(or Settings, then Plugins\), paste https:\/\/github\.com\/acme\/ferns and press Add/);
  assert.doesNotMatch(said, /\/box/);
  assert.match(nextStep("https://app.example"), /^next: push this folder to a GitHub repository, then open https:\/\/app\.example/);
});
