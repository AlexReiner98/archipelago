/** Watching directories for hot reload (runtime/watch.ts). */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { watchDirs } from "../runtime/watch.ts";

const tmp = mkdtempSync(join(tmpdir(), "watch-"));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const make = (...parts: string[]) => {
  const dir = join(tmp, ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const put = (dir: string, file: string) => {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), String(Math.random()));
};

/** Watches, keeping each batch of changes and each failure. Every `.ts` file is asked for. */
function watched(dirs: string[]) {
  const batches: string[][] = [];
  const failed: string[] = [];
  let on: () => void = () => {};
  const w = watchDirs(dirs, {
    key: (at, path) => (path.endsWith(".ts") ? `${at}:${path}` : undefined),
    changed: (keys) => {
      batches.push([...keys].sort());
      on();
    },
    failed: (dir, why) => {
      failed.push(`${dir}: ${why}`);
      on();
    },
  });
  const until = (want: () => boolean) =>
    new Promise<void>((ok) => {
      on = () => want() && ok();
      on();
    });
  const seen = (key: string) => until(() => batches.flat().includes(key));
  return { ...w, batches, failed, until, seen };
}

const watchers = () => process.getActiveResourcesInfo().filter((r) => /FSEvent|Stat/.test(r)).length;
/** A closed watcher is gone a moment later. */
const none = async () => {
  while (watchers()) await new Promise((ok) => setImmediate(ok));
};

test("a directory inside another is named in the same batch, by each one's own path", async () => {
  const outer = make("outer");
  const inner = make("outer", "apps", "shop");
  const elsewhere = make("elsewhere");
  // On Windows a path may be given in another case: the inner one still has no watcher of its own.
  const given = process.platform === "win32" ? inner.toUpperCase() : inner;
  const w = watched([outer, given, elsewhere]);
  try {
    put(inner, "lib/plan.ts");
    await w.seen("1:lib/plan.ts");
    put(elsewhere, "a.ts");
    await w.seen("2:a.ts");
    for (const b of w.batches) assert.equal(b.includes("0:apps/shop/lib/plan.ts"), b.includes("1:lib/plan.ts"));
    assert.ok(w.batches.flat().every((k) => ["0:apps/shop/lib/plan.ts", "1:lib/plan.ts", "2:a.ts"].includes(k)));
    assert.deepEqual(w.failed, []);
  } finally {
    w.close();
  }
});

test("node_modules, .git and files that aren't asked for are left out", async () => {
  const dir = make("quiet");
  for (const d of ["node_modules/pkg", ".git/objects", "deep/node_modules/pkg", ".archipelago"]) make("quiet", d);
  const w = watched([dir]);
  try {
    put(dir, "node_modules/pkg/index.ts");
    put(dir, ".git/objects/x.ts");
    put(dir, "deep/node_modules/pkg/index.ts");
    put(dir, ".archipelago/tsconfig.json");
    put(dir, "plan.ts");
    await w.seen("0:plan.ts");
    assert.deepEqual([...new Set(w.batches.flat())], ["0:plan.ts"]);
  } finally {
    w.close();
  }
});

test("a directory that isn't there, or is a file, is said once, and the others are watched", async () => {
  const dir = make("fine");
  writeFileSync(join(tmp, "file"), "");
  const w = watched([join(tmp, "nowhere"), join(tmp, "file"), dir]);
  try {
    assert.deepEqual(w.failed, [`${join(tmp, "nowhere")}: the folder isn't there`, `${join(tmp, "file")}: it isn't a folder`]);
    assert.equal(w.unwatched(join(tmp, "nowhere")), "the folder isn't there");
    put(dir, "a.ts");
    await w.seen("2:a.ts");
    assert.equal(w.unwatched(dir), undefined);
  } finally {
    w.close();
  }
});

for (const [how, go] of [
  ["removed", (dir: string) => rmSync(dir, { recursive: true, force: true })],
  ["moved, with another put in its place", (dir: string) => (renameSync(dir, `${dir}-moved`), mkdirSync(dir))],
] as const) {
  test(`a watched directory that is ${how} is said once, and the others are still watched`, async () => {
    const name = how.slice(0, 5);
    const dir = make(name);
    const inner = make("holder", name, "inner");
    const other = make(`${name}-other`);
    const w = watched([dir, join(tmp, "holder", name), inner, other]);
    try {
      go(dir);
      go(inner);
      await w.until(() => w.failed.length >= 2);
      const why = "the folder was moved or removed";
      assert.deepEqual([...w.failed].sort(), [`${dir}: ${why}`, `${inner}: ${why}`].sort());
      assert.equal(w.unwatched(dir), why);
      put(other, "a.ts");
      await w.seen("3:a.ts");
      put(join(tmp, "holder", name), "b.ts");
      await w.seen("1:b.ts");
      assert.equal(w.failed.length, 2);
    } finally {
      w.close();
    }
  });
}

test("closing lets every watcher go", async () => {
  await none();
  const w = watched([make("one"), make("two")]);
  assert.ok(watchers() > 0);
  w.close();
  await none();
});
