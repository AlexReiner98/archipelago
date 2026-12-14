/**
 * The page box in a real browser (spec/box.md): the box host fills a slot
 * with the sandboxed frame from the box server's origin, and the probe box
 * (test/fixtures/box) tries what an untrusted plugin might. It draws, gets
 * the tokens, reads the map and runs an action, each call as the plugin
 * (its reads read again as the person at the page, edition 23);
 * it reaches none of the page's DOM, cookies, storage or network, and
 * can't compile WebAssembly, which the box that declares `wasm` can
 * (edition 25), still with no network. Only the box that declares
 * `download` (edition 27) can give the person a file: the browser saves it,
 * and saves nothing the probe made. Downloads go to a folder of the test's,
 * set over the browser's DevTools protocol before the page opens. Only the
 * box that declares `links` (edition 30) opens a web link in a new tab when
 * the person clicks it, and the page there is an ordinary one (it has its
 * own storage); the same click on the probe's link opens nothing. The
 * clicks are the mouse's, over the DevTools protocol.
 *
 * Runs headless Chrome or Edge, found where they install or at `CHROME`;
 * skipped on a machine with neither.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
import { downloadBoxes, linkBoxes, readFolder, wasmBoxes } from "../runtime/folders.ts";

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

/**
 * The browser's DevTools protocol, at its browser target: the port it chose is in its profile's
 * `DevToolsActivePort`. `send` answers a command's result, to a target's session when given one; `heard` keeps
 * the events.
 */
async function devtools(profile: string) {
  const file = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 600 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
  const [port, path] = readFileSync(file, "utf8").split(/\r?\n/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let n = 0;
  const waiting = new Map<number, (m: { result?: unknown; error?: unknown }) => void>();
  const heard: { method: string; params: Record<string, unknown> }[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (typeof m.id === "number") waiting.get(m.id)?.(m);
    else heard.push(m);
  };
  return {
    heard,
    send: (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
      new Promise<any>((ok, no) => {
        const id = ++n;
        waiting.set(id, (m) => (m.error ? no(new Error(`${method}: ${JSON.stringify(m.error)}`)) : ok(m.result)));
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    close: () => ws.close(),
  };
}

test("a box in a real browser: draws, reads, acts as the plugin, has the tokens, reaches nothing of the page, and compiles WebAssembly, saves a file or opens a link only when it asks", { skip: !browser && "no Chrome or Edge here", timeout: 150000 }, async () => {
  // The test's bridge: records each call and what the page reports.
  const calls: { key: string; method: string; args: unknown[]; actor?: unknown; for?: unknown }[] = [];
  const reports: Record<string, unknown>[] = [];
  let heard: () => void = () => {};
  const said = (what: string) => calls.find((c) => (c.args[0] as string[] | undefined)?.[0] === what);
  const both = new Promise<void>((ok) => (heard = () => reports.length === 1 && said("report") && said("compiled") && said("saved") && said("linked") && ok()));
  // The pages outside the map a box's link opens, by the box, and what each could do there.
  const outside: Record<string, string> = {};
  const bridge = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", req.headers.origin ?? "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    // A page outside the map: it says it opened, and whether it has storage of its own (a page that kept the box's
    // sandbox would have none).
    const out = /^\/outside\/(\w+)(\/ran\?storage=(\w+))?$/.exec(req.url ?? "");
    if (req.method === "GET" && out) {
      if (out[3]) outside[out[1]!] = out[3];
      else outside[out[1]!] ??= "opened";
      const script = `let s = "blocked"; try { localStorage.setItem("k", "v"); s = "reached"; } catch {} fetch("/outside/${out[1]}/ran?storage=" + s);`;
      return res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Outside</title><script>${script}</script>`);
    }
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
      const asked = (msg.args?.[0] as string[] | undefined) ?? [];
      const value =
        msg.key !== "graph.read"
          ? { ok: true, output: { id: "i_2" } }
          : asked[0] === "outside"
            ? [{ id: "i_3", type: "page", fields: { url: `${bridgeAt}outside/${asked[1]}` } }]
            : [{ id: "i_1", type: "work", fields: { title: "From the map" } }];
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
  await loader.apply([{ id: "box-server", plugin: "s.ts", config: { port: 0, folders: { probe: join(root, "test/fixtures/box") }, wasm: wasmBoxes([readFolder(join(root, "test/fixtures/box"))]), download: downloadBoxes([readFolder(join(root, "test/fixtures/box"))]), links: linkBoxes([readFolder(join(root, "test/fixtures/box"))]), ancestors: localOrigins(pagePort), onListen: (p: number) => (boxPort = p) } }]);
  await rt.settle();

  const profile = mkdtempSync(join(tmpdir(), "box-browser-"));
  const saved = mkdtempSync(join(tmpdir(), "box-saved-"));
  const url = `${page.url}test/browser/box.html?bridge=${encodeURIComponent(bridgeAt)}&box=${encodeURIComponent(`http://127.0.0.1:${boxPort}/`)}`;
  // The browser's own log (its console included), said when the page never reports: the only view into a browser on CI.
  const chrome = spawn(browser!, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", "--window-size=1280,2000", "--enable-logging=stderr", "--log-level=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  chrome.stderr!.on("data", (c: Buffer) => (log = (log + c.toString("utf8")).slice(-20000)));
  let cdp: Awaited<ReturnType<typeof devtools>> | undefined;
  try {
    // Downloads to the test's folder, said as they go; then the page.
    cdp = await devtools(profile);
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: saved, eventsEnabled: true });
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetId } = await cdp.send("Target.createTarget", { url });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    // A cold browser on a CI runner can take half a minute to start, and as long again to load the box.
    let late: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([both, new Promise((_, no) => (late = setTimeout(() => no(new Error(`no report in time: ${JSON.stringify({ calls, reports })}\nbrowser ${browser}, its log:\n${log}`)), 120000)))]).finally(() => clearTimeout(late));

    // The page: the frame in its slot, sandboxed, sized to what it holds, and closed to the page.
    const seen = reports[0]!;
    assert.equal(seen.sandbox, "allow-scripts");
    assert.equal(seen.box, "probe/probe");
    assert.match(String(seen.height), /^\d+px$/);
    assert.equal(seen.scrolls, "auto"); // as tall as its content, in a box that scrolls when the slot is shorter
    assert.equal(seen.inside, "blocked");

    // The box: every call as the plugin, for the person at the page (edition 24), and no other call.
    assert.ok(calls.length > 0);
    for (const c of calls) assert.deepEqual([c.actor, c.for], [{ id: "box:probe", kind: "agent" }, "page"], JSON.stringify(c));
    const invoked = calls.find((c) => c.key === "action.invoke")!;
    assert.deepEqual((invoked.args[0] as { authority: unknown }).authority, { of: "agent", basis: "a person told me" });
    const probe = JSON.parse((said("report")!.args[0] as string[])[1]!);
    assert.deepEqual(probe, {
      parentDom: "blocked",
      topDom: "blocked",
      cookie: "blocked",
      storage: "blocked",
      fetchPage: "blocked",
      fetchOut: "blocked",
      wasm: "csp",
      origin: "null",
      fg: "rgb(1, 2, 3)",
      color: "rgb(1, 2, 3)",
      read: "From the map",
      invoked: true,
    });
    // The box that declares `wasm`: it compiles and runs the module, and its network is still shut.
    assert.deepEqual(JSON.parse((said("compiled")!.args[0] as string[])[1]!), { wasm: "ran 42", fetchOut: "blocked" });

    // The box that declares `download`: the person gets its file, and its network is still shut.
    assert.deepEqual(JSON.parse((said("saved")!.args[0] as string[])[1]!), { clicked: true, fetchOut: "blocked" });
    const done = () => cdp!.heard.some((m) => m.method === "Browser.downloadProgress" && m.params.state === "completed");
    for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 100));
    // The probe's try had long been made by then (it reported after it); a moment more for a late one.
    await new Promise((r) => setTimeout(r, 1000));
    const begun = cdp.heard.filter((m) => m.method === "Browser.downloadWillBegin").map((m) => m.params.suggestedFilename);
    assert.deepEqual(begun, ["saved.txt"], `downloads begun: ${JSON.stringify(cdp.heard.map((m) => m.method))}`);
    assert.deepEqual(readdirSync(saved), ["saved.txt"]);
    assert.equal(readFileSync(join(saved, "saved.txt"), "utf8"), "Made in the box.");

    // The box that declares `links`: the person's click on its link opens the page in a new tab, an ordinary page
    // there, not the box's sandbox. The same click on the probe's link opens nothing.
    const refs = seen.refs as { sandbox: string; at: { x: number; y: number } };
    assert.equal(refs.sandbox, "allow-scripts allow-popups allow-popups-to-escape-sandbox");
    const click = async (at: { x: number; y: number }) => {
      for (const type of ["mousePressed", "mouseReleased"]) await cdp!.send("Input.dispatchMouseEvent", { type, x: at.x + 20, y: at.y + 20, button: "left", clickCount: 1 }, sessionId);
    };
    // The tabs whose address is the page's: a new tab is created blank, and says its address as it loads.
    const opened = (who: string) =>
      new Set(
        cdp!.heard
          .filter((m) => /^Target\.target(Created|InfoChanged)$/.test(m.method))
          .map((m) => m.params.targetInfo as { targetId: string; type: string; url: string })
          .filter((t) => t.type === "page" && t.url.includes(`/outside/${who}`))
          .map((t) => t.targetId),
      ).size;
    await click(refs.at);
    for (let i = 0; i < 100 && outside.refs !== "reached"; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(outside.refs, "reached", `the outside page: ${JSON.stringify(outside)}`);
    assert.equal(opened("refs"), 1, "one new tab");
    await click(seen.at as { x: number; y: number });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(outside.probe, undefined, "the probe declared no links: its link opens nothing");
    assert.equal(opened("probe"), 0);
  } finally {
    cdp?.close();
    chrome.kill();
    await new Promise((r) => chrome.once("exit", r).once("error", r));
    await loader.apply([]);
    await page.close();
    await new Promise<void>((ok) => bridge.close(() => ok()));
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      rmSync(saved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A browser that still holds a file of its profile: the system's temp folder clears it.
    }
  }
});
