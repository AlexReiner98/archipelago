/**
 * `plugins try --firm` (sdk/firm.ts): a firm's map read as a member reads
 * it, through `/mcp` with a token, before the plugin is tried on a map of
 * its own. A stand-in answers as a host's `/mcp` does; it records every
 * message, so the test sees nothing but `initialize` and `tools/list` is
 * sent.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { declaredOf, firmLines, nameFromRepo, readFirm, repoName } from "../sdk/firm.ts";
import { home, run, tmp } from "./sdk-run.ts";

const TOKEN = "t-member-1";
const seen: { auth?: string; method?: string; session?: string }[] = [];
let server: Server;
let address = "";

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const msg = body ? JSON.parse(body) : {};
      seen.push({ auth: req.headers.authorization, method: msg.method, session: req.headers["mcp-session-id"] as string | undefined });
      if (req.url !== "/mcp") return void res.writeHead(404).end();
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401, { "content-type": "application/json" }).end('{"error":"sign in"}');
      if (msg.method === "notifications/initialized") return void res.writeHead(202).end();
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "archipelago", version: "0.2.0" } }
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
