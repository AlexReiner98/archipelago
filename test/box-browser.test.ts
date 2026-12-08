/**
 * The page box in a real browser (spec/box.md): the box host fills a slot
 * with the sandboxed frame from the box server's origin, and the probe box
 * (test/fixtures/box) tries what an untrusted plugin might. It draws, gets
 * the tokens, reads the map and runs an action, each call as the plugin
 * (its reads read again as the person at the page, edition 23);
 * it reaches none of the page's DOM, cookies, storage or network.
 *
 * Runs headless Chrome or Edge, found where they install or at `CHROME`;
 * skipped on a machine with neither.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import { localOrigins } from "../runtime/guard.ts";
import { serve } from "../runtime/serve.ts";
import boxServer from "../plugins/box/server.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const browser = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((p) => p && existsSync(p));

test("a box in a real browser: draws, reads, acts as the plugin, has the tokens, and reaches nothing of the page", { skip: !browser && "no Chrome or Edge here", timeout: 150000 }, async () => {
  // The test's bridge: records each call and what the page reports.
  const calls: { key: string; method: string; args: unknown[]; actor?: unknown }[] = [];
  const reports: Record<string, unknown>[] = [];
  let heard: () => void = () => {};
  const both = new Promise<void>((ok) => (heard = () => reports.length === 1 && calls.some((c) => c.args[0]?.[0 as never] === "report") && ok()));
  const bridge = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (req.url === "/report") {
        reports.push({ ...msg, origin: req.headers.origin });
        heard();
        return res.writeHead(200).end("{}");
      }
      calls.push(msg);
      heard();
      const value = msg.key === "graph.read" ? [{ id: "i_1", type: "work", fields: { title: "From the map" } }] : { ok: true, output: { id: "i_2" } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ value }));
    });
  });
  await new Promise<void>((ok) => bridge.listen(0, "127.0.0.1", ok));
  const bridgeAt = `http://127.0.0.1:${(bridge.address() as { port: number }).port}/`;

  const page = await serve({ root, watch: false });
  const pagePort = Number(new URL(page.url).port);
  let boxPort = 0;
  const rt = new Runtime();
  const loader = new Loader(rt, { base: "mem:/", import: async () => ({ default: boxServer as Plugin }) });
  await loader.apply([{ id: "box-server", plugin: "s.ts", config: { port: 0, folders: { probe: join(root, "test/fixtures/box") }, ancestors: localOrigins(pagePort), onListen: (p: number) => (boxPort = p) } }]);
  await rt.settle();

  const profile = mkdtempSync(join(tmpdir(), "box-browser-"));
  const url = `${page.url}test/browser/box.html?bridge=${encodeURIComponent(bridgeAt)}&box=${encodeURIComponent(`http://127.0.0.1:${boxPort}/`)}`;
  // The browser's own log (its console included), said when the page never reports: the only view into a browser on CI.
  const chrome = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--enable-logging=stderr", "--log-level=0", `--user-data-dir=${profile}`, url], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  chrome.stderr!.on("data", (c: Buffer) => (log = (log + c.toString("utf8")).slice(-20000)));
  try {
    // A cold browser on a CI runner can take half a minute to start, and as long again to load the box.
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([both, new Promise((_, no) => (late = setTimeout(() => no(new Error(`no report in time: ${JSON.stringify({ calls, reports })}\nbrowser ${browser}, its log:\n${log}`)), 120000)))]).finally(() => clearTimeout(late));

    // The page: the frame in its slot, sandboxed, sized to what it holds, and closed to the page.
    const seen = reports[0]!;
    assert.equal(seen.sandbox, "allow-scripts");
    assert.equal(seen.box, "probe/probe");
    assert.match(String(seen.height), /^\d+px$/);
    assert.equal(seen.inside, "blocked");

    // The box: every call as the plugin. The host's own reads as the person at the page (edition 23, seen by both)
    // are the same ids again, by graph.read get, and nothing else.
    const own = calls.filter((c) => c.actor === undefined);
    for (const c of calls) if (c.actor !== undefined) assert.deepEqual(c.actor, { id: "box:probe", kind: "agent" });
    assert.ok(own.length > 0 && own.every((c) => c.key === "graph.read" && c.method === "get" && JSON.stringify(c.args) === JSON.stringify([["i_1"]])), JSON.stringify(own));
    const invoked = calls.find((c) => c.key === "action.invoke")!;
    assert.deepEqual((invoked.args[0] as { authority: unknown }).authority, { of: "agent", basis: "a person told me" });
    const said = JSON.parse((calls.find((c) => (c.args[0] as string[])[0] === "report")!.args[0] as string[])[1]!);
    assert.deepEqual(said, {
      parentDom: "blocked",
      topDom: "blocked",
      cookie: "blocked",
      storage: "blocked",
      fetchPage: "blocked",
      fetchOut: "blocked",
      origin: "null",
      fg: "rgb(1, 2, 3)",
      color: "rgb(1, 2, 3)",
      read: "From the map",
      invoked: true,
    });
  } finally {
    chrome.kill();
    await new Promise((r) => chrome.once("exit", r).once("error", r));
    await loader.apply([]);
    await page.close();
    await new Promise<void>((ok) => bridge.close(() => ok()));
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A browser that still holds a file of its profile: the system's temp folder clears it.
    }
  }
});
