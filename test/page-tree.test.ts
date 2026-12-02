import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { pageTree as fromPage } from "../app/page-tree.ts";
import { pageTree } from "../app/tree.ts";
import { serve } from "../runtime/serve.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = mkdtempSync(join(tmpdir(), "page-tree-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("the page's tree: one entry per id, each a file in this repository, from app/tree.ts too", () => {
  assert.equal(pageTree, fromPage);
  const tree = pageTree();
  assert.equal(new Set(tree.map((e) => e.id)).size, tree.length);
  for (const e of tree) assert.ok(e.plugin && existsSync(join(repo, e.plugin)), `${e.id}: ${e.plugin}`);
  // The bridge comes first, so every other page plugin finds the server's capabilities.
  assert.equal(tree[0]!.id, "bridge");
  // What only the page knows is filled in there (app/boot.ts), so the list is plain JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(tree)), tree);
});

test("each call is a fresh list: a host that changes one leaves the next as it was", () => {
  const one = pageTree();
  one.find((e) => e.id === "renderer")!.config = { mount: "#elsewhere" };
  one.pop();
  const two = pageTree();
  assert.deepEqual(two.find((e) => e.id === "renderer")!.config, { mount: "#app" });
  assert.equal(two.length, one.length + 1);
});

test("the server serves the tree it chooses at /app/tree.json; a host leaves page plugins out by id", async () => {
  const HELD_OUT = new Set(["claim", "switch", "code"]);
  const tree = pageTree().filter((e) => !HELD_OUT.has(e.id));
  const s = await serve({ root, watch: false, tree });
  try {
    const r = await fetch(new URL("app/tree.json", s.url));
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /json/);
    const list = (await r.json()) as { id: string }[];
    assert.deepEqual(list, tree);
    assert.ok(!list.some((e) => HELD_OUT.has(e.id)));
    assert.ok(list.some((e) => e.id === "bridge"));
  } finally {
    await s.close();
  }
});

test("a server given no tree serves no list, and the page starts with every one of its own", async () => {
  const s = await serve({ root, watch: false });
  try {
    assert.equal((await fetch(new URL("app/tree.json", s.url))).status, 404);
  } finally {
    await s.close();
  }
});
