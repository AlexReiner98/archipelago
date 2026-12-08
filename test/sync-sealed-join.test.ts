/**
 * Sync between two maps at rest (spec/vault.md, "Sync and export"): a
 * forget made before the two maps ever synced. The join copies nothing of
 * the item, and forgets the one the other map has.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FORGET, isDigest, isSealed } from "../spec/vault.ts";
import { syncMaps } from "../plugins/sync/run.ts";
import { make, map, SECRET } from "./sync-sealed-map.ts";

test("a forget before the first sync: the join copies nothing of the item, and forgets the one the other map has", async () => {
  const home = mkdtempSync(join(tmpdir(), "sync-forget-join-"));
  try {
    const a = await map(home, "local"), b = await map(home, "hosted");
    // Both have x (the same id, as a copy of one map would); local forgets it before they ever sync.
    await a.write(make("x", SECRET));
    await b.write(make("x", SECRET, "hosted's note"));
    await a.write(make("w", "Only on local, forgotten"));
    assert.ok((await a.invoke(FORGET, { item: "x" }, "forget it")).ok);
    assert.ok((await a.invoke(FORGET, { item: "w" }, "and this")).ok);
    const r = await syncMaps(a.end, b.end);
    assert.deepEqual(r.refused, []);
    assert.deepEqual(r.forgotten, [{ to: "b", item: "x", ok: true }]);
    const xb = await b.fields("x");
    assert.deepEqual([xb?.forgotten, xb?.title, xb?.note], [true, undefined, undefined]);
    // A forgotten item local alone had is not copied as a husk.
    assert.equal(await b.fields("w"), null);
    for (const m of [a, b]) assert.equal((await m.verify()).differ, 0);
    // Values sealed on hosted are its own: sealed, never a digest from local.
    const j = (await b.stored()).items.flatMap((c) => c.facts).filter(([, id]) => id !== "x");
    assert.ok(j.every(([, , , v]) => !isDigest(v)));
    void isSealed;
    await a.stop();
    await b.stop();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
