/** Watching directories for hot reload (runtime/watch.ts). */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

/** Hours ago, to the second: a time that is the same once it is set again. */
const ago = (hours: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - hours * 3600_000);
const quiet = () => new Promise((ok) => setTimeout(ok, 400));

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

test("a file that is only read isn't a change, the first time or later", async () => {
  const dir = make("read");
  const inner = make("read", "apps", "shop");
  const at = ago(3);
  for (const [d, f] of [[dir, "a.ts"], [dir, "lib/b.ts"], [inner, "c.ts"]] as const) {
    put(d, f);
    utimesSync(join(d, f), at, at);
  }
  await quiet();
  const w = watched([dir, inner]);
  try {
    await quiet();
    w.batches.length = 0;
    // Windows says so when a read moves the access time, which it does for one this old.
    readFileSync(join(dir, "a.ts"));
    readFileSync(join(inner, "c.ts"));
    // The access time alone, as a read moves it: said on Linux too.
    utimesSync(join(dir, "lib/b.ts"), ago(1), at);
    await quiet();
    utimesSync(join(dir, "lib/b.ts"), ago(0), at);
    await quiet();
    assert.deepEqual(w.batches, []);
    put(dir, "lib/b.ts");
    await w.seen("0:lib/b.ts");
    put(inner, "c.ts");
    await w.seen("1:c.ts");
    assert.deepEqual([...new Set(w.batches.flat())].sort(), ["0:apps/shop/c.ts", "0:lib/b.ts", "1:c.ts"]);
  } finally {
    w.close();
  }
});

test("a write of the same size, a file removed, one put back and another in its place are each a change", async () => {
  const dir = make("write");
  const aside = make("aside");
  const at = ago(3);
  writeFileSync(join(dir, "a.ts"), "one");
  writeFileSync(join(aside, "b.ts"), "two");
  utimesSync(join(dir, "a.ts"), at, at);
  await quiet();
  const w = watched([dir]);
  const next = async (how: string, go: () => void) => {
    await quiet();
    w.batches.length = 0;
    go();
    await quiet();
    assert.deepEqual([...new Set(w.batches.flat())], ["0:a.ts"], how);
  };
  try {
    await next("written", () => writeFileSync(join(dir, "a.ts"), "six"));
    await next("removed", () => renameSync(join(dir, "a.ts"), join(aside, "a.ts")));
    await next("put back", () => renameSync(join(aside, "a.ts"), join(dir, "a.ts")));
    // As old and as long as the one it replaces. Last: on Linux, Node 22 goes on
    // watching the file that was replaced, and says nothing of the new one.
    for (const file of [join(dir, "a.ts"), join(aside, "b.ts")]) utimesSync(file, at, at);
    await next("replaced", () => renameSync(join(aside, "b.ts"), join(dir, "a.ts")));
  } finally {
    w.close();
  }
});

test("a file made or written before it is asked for isn't a change when it is read afterwards", async () => {
  const dir = make("later");
  const at = ago(3);
  writeFileSync(join(dir, "old.ts"), "one");
  utimesSync(join(dir, "old.ts"), at, at);
  await quiet();
  let asked = false;
  const seen: string[] = [];
  const w = watchDirs([dir], { key: (_at, path) => (asked ? path : undefined), changed: (keys) => seen.push(...keys) });
  try {
    await quiet();
    for (const f of ["old.ts", "new.ts"]) {
      writeFileSync(join(dir, f), "another");
      utimesSync(join(dir, f), at, at);
    }
    await quiet();
    asked = true;
    for (const f of ["old.ts", "new.ts"]) utimesSync(join(dir, f), ago(1), at);
    await quiet();
    assert.deepEqual(seen, []);
    writeFileSync(join(dir, "new.ts"), "more");
    await quiet();
    assert.deepEqual([...new Set(seen)], ["new.ts"]);
  } finally {
    w.close();
  }
});

test("closing lets every watcher go", async () => {
  await none();
  const w = watched([make("one"), make("two")]);
  assert.ok(watchers() > 0);
  w.close();
  await none();
});
