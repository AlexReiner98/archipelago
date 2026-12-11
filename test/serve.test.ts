import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { besideOf, serve } from "../runtime/serve.ts";

const root = mkdtempSync(join(tmpdir(), "cordis-serve-"));
mkdirSync(join(root, "plugins"));
writeFileSync(join(root, "plugins/word.ts"), `export const word: string = "hello";\n`);
writeFileSync(
  join(root, "plugins/provider.ts"),
  `import type { X } from "./types.ts";\nimport { word } from "./word.ts";\nexport default { id: "p", apply(ctx: any): void { ctx.provide("k", () => word); } };\n`,
);

const server = await serve({ root });

/** An open page: what it is sent, one message at a time. */
async function listen(url: string) {
  const reader = (await fetch(new URL("@hmr", url))).body!.getReader();
  let text = "";
  const next = async () => {
    for (;;) {
      const m = text.match(/data: (.*)\n\n/);
      if (m) {
        text = text.slice(m.index! + m[0].length);
        return JSON.parse(m[1]!) as { changed: string[]; accepted: string[]; versions: Record<string, number>; restart: string[] };
      }
      text += new TextDecoder().decode((await reader.read()).value);
    }
  };
  await reader.read(); // the greeting comment
  return { reader, next };
}
after(() => server.close().then(() => rmSync(root, { recursive: true, force: true })));

test("serves TypeScript with its types stripped and its imports recorded", async () => {
  const res = await fetch(new URL("plugins/provider.ts", server.url));
  assert.equal(res.headers.get("content-type"), "text/javascript");
  const code = await res.text();
  assert.doesNotMatch(code, /: any|: void|import type/);
  assert.match(code, /from "\.\/word\.ts"/);
  assert.deepEqual(server.graph.classify(["/plugins/word.ts"], () => false).accepted, new Set(["/plugins/word.ts", "/plugins/provider.ts"]));
});

test("the root sends the browser to the app", async () => {
  const res = await fetch(server.url, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/app/");
});

test("a change is pushed to pages, and importers then ask for the new version", async () => {
  const { reader, next } = await listen(server.url);
  writeFileSync(join(root, "plugins/word.ts"), `export const word: string = "hej";\n`);
  const event = await next();
  assert.deepEqual(event.accepted.sort(), ["/plugins/provider.ts", "/plugins/word.ts"]);
  assert.deepEqual(event.versions, { "/plugins/provider.ts": 1, "/plugins/word.ts": 1 });
  const code = await (await fetch(new URL("plugins/provider.ts?v=1", server.url))).text();
  assert.match(code, /from "\.\/word\.ts\?v=1"/);
  await reader.cancel();
});

test("files: a raster image in the folder is served at /files/; nothing else is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cordis-files-"));
  mkdirSync(join(dir, "files"));
  // A 1x1 PNG: neutral bytes, enough for the type.
  writeFileSync(join(dir, "files", "dot.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  writeFileSync(join(dir, "files", "draw.svg"), "<svg/>");
  writeFileSync(join(dir, "secret.png"), "x");
  const s = await serve({ root, files: join(dir, "files"), watch: false });
  try {
    const ok = await fetch(new URL("files/dot.png", s.url));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.equal((await ok.arrayBuffer()).byteLength, 8);
    assert.equal((await fetch(new URL("files/none.png", s.url))).status, 404);
    assert.equal((await fetch(new URL("files/draw.svg", s.url))).status, 403);
    assert.equal((await fetch(new URL("files/..%2Fsecret.png", s.url))).status, 403);
    // Without the option, /files/ is the repository's like any path.
    assert.equal((await fetch(new URL("files/dot.png", server.url))).status, 404);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a plugin folder's change is pushed by its own address: the helper, and what imports it there", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "cordis-mounts-"));
  const core = join(tmp, "core");
  const shop = join(tmp, "shop");
  // Inside the root, so it is served at two addresses, and with a space in a name.
  const inner = join(core, "inner");
  for (const d of [join(core, "app"), shop, join(inner, "my lib")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(shop, "plan.ts"), "export const plan = 1;\n");
  writeFileSync(join(shop, "view.ts"), 'import { plan } from "./plan.ts";\nexport default plan;\n');
  writeFileSync(join(shop, "map.ts"), 'import { plan } from "./plan.ts";\nexport default plan;\n');
  writeFileSync(join(inner, "my lib", "plan.ts"), "export const plan = 1;\n");
  writeFileSync(join(inner, "view.ts"), 'import { plan } from "./my lib/plan.ts";\nexport default plan;\n');
  const lines: string[] = [];
  const s = await serve({ root: core, mounts: { shop, inner }, log: (line) => lines.push(line) });
  const { reader, next } = await listen(s.url);
  const get = async (path: string) => (await fetch(new URL(path, s.url))).text();
  try {
    assert.equal(s.unwatched(shop), undefined);
    await get("ext/shop/view.ts");
    await get("ext/inner/view.ts");
    // No page loaded map.ts: an edit to it isn't sent. The next message is the helper's.
    writeFileSync(join(shop, "map.ts"), "export default 2;\n");
    writeFileSync(join(shop, "plan.ts"), "export const plan = 2;\n");
    const event = await next();
    assert.deepEqual(event.changed, ["/ext/shop/plan.ts"]);
    assert.deepEqual(event.accepted.sort(), ["/ext/shop/plan.ts", "/ext/shop/view.ts"]);
    const v = event.versions["/ext/shop/plan.ts"];
    assert.match(await get("ext/shop/view.ts"), new RegExp(`"\\./plan\\.ts\\?v=${v}"`));
    assert.match(lines.join("\n"), /^page: sent \/ext\/shop\/plan\.ts to 1 open page$/m);

    // A page that asked for a module by both addresses hears of both at once.
    await get("inner/view.ts");
    writeFileSync(join(inner, "my lib", "plan.ts"), "export const plan = 2;\n");
    let both = await next();
    while (!both.changed.some((c) => c.includes("inner"))) both = await next();
    assert.deepEqual(both.accepted.sort(), ["/ext/inner/my%20lib/plan.ts", "/ext/inner/view.ts", "/inner/my%20lib/plan.ts", "/inner/view.ts"]);
  } finally {
    await reader.cancel();
    await s.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a module with a syntax error says why and is logged once, and fixing it is pushed even if it never loaded", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "cordis-broken-"));
  mkdirSync(join(tmp, "shop"));
  const file = join(tmp, "shop", "view.ts");
  writeFileSync(file, "export default {{{ not code\n");
  const lines: string[] = [];
  const s = await serve({ root: join(tmp, "shop"), mounts: { shop: join(tmp, "shop") }, log: (line) => lines.push(line) });
  const { reader, next } = await listen(s.url);
  try {
    for (let i = 0; i < 2; i++) {
      const res = await fetch(new URL("ext/shop/view.ts", s.url));
      assert.equal(res.status, 500);
      assert.match(await res.text(), /^\/ext\/shop\/view\.ts: /);
    }
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /^page: \/ext\/shop\/view\.ts won't load \(/);
    writeFileSync(file, "export default 1;\n");
    assert.deepEqual((await next()).accepted, ["/ext/shop/view.ts"]);
    assert.equal((await fetch(new URL("ext/shop/view.ts", s.url))).status, 200);
    // What reloads nothing in a page can still be told to it.
    s.tell();
    let told = await next();
    while (told.changed.length) told = await next();
    assert.deepEqual(told, { changed: [], accepted: [], versions: {}, restart: [] });
  } finally {
    await reader.cancel();
    await s.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("with watching off, nothing is watched, and a folder that isn't there is said when it is on", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "cordis-off-"));
  const gone = join(tmp, "gone");
  const said: string[] = [];
  const onUnwatched = (dir: string, why: string) => void said.push(`${dir}: ${why}`);
  const watchers = () => process.getActiveResourcesInfo().filter((r) => /FSEvent|Stat/.test(r)).length;
  const before = watchers();
  const off = await serve({ root: tmp, watch: false, mounts: { gone }, onUnwatched });
  assert.ok(watchers() <= before);
  assert.equal(off.unwatched(tmp), "hot reload is off");
  assert.deepEqual(said, []);
  await off.close();
  const on = await serve({ root: tmp, mounts: { gone }, onUnwatched });
  assert.deepEqual(said, [`${gone}: the folder isn't there`]);
  assert.equal(on.unwatched(tmp), undefined);
  await on.close();
  rmSync(tmp, { recursive: true, force: true });
});

test("a rewritten import stays relative to its module, so a page served under a prefix keeps every import under it", () => {
  assert.equal(besideOf("/ext/shop/view.ts", "/ext/shop/plan.ts?v=2"), "./plan.ts?v=2");
  assert.equal(besideOf("/plugins/item/view.ts", "/runtime/core.ts"), "../../runtime/core.ts");
  assert.equal(besideOf("/app/boot.ts", "/app/page-tree.ts?v=3"), "./page-tree.ts?v=3");
  assert.equal(besideOf("/plugins/a/b/c.ts", "/plugins/a/d.ts"), "../d.ts");
  assert.equal(besideOf("/plugins/a.ts", "/node_modules/x/index.js"), "../node_modules/x/index.js");
  // Resolved from /m/<map>/, it stays under it.
  assert.equal(new URL(besideOf("/plugins/item/view.ts", "/runtime/core.ts"), "https://h.example.org/m/firm/plugins/item/view.ts").pathname, "/m/firm/runtime/core.ts");
});
