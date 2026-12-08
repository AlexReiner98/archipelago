/**
 * Sync between two maps at rest (spec/vault.md, "Sync and export"): a
 * forget reaching the other map runs history.forget there, and wins over
 * the other's changes to the item, whatever their time; a forgotten value
 * reaches the other as its digest and writes nothing.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FORGET, isDigest } from "../spec/vault.ts";
import { syncMaps } from "../plugins/sync/run.ts";
import { inClear, make, map, SECRET, tick } from "./sync-sealed-map.ts";

test("a forget syncs: the other map forgets the item, the forget wins over its later change, and a digest writes nothing", async () => {
  const home = mkdtempSync(join(tmpdir(), "sync-forget-"));
  try {
    const a = await map(home, "local"), b = await map(home, "hosted");
    await a.write(make("x", SECRET, "the drawer"));
    await a.write(make("k", "Kept on both"));
    await syncMaps(a.end, b.end);
    assert.equal((await b.fields("x"))?.title, SECRET);

    // On local, the item is changed and then forgotten; on hosted, a person changes it after the forget.
    await a.set("x", "status", "doing");
    // A link made since, its note forgotten with the item: it reaches hosted with its ends, not the note.
    await a.write([["+", "l1", "type", "relates"], ["+", "l1", "from", "k"], ["+", "l1", "to", "x"], ["+", "l1", "note", `tied to ${SECRET}`]]);
    const f = await a.invoke(FORGET, { item: "x" }, "Pat asked us to forget it");
    assert.ok(f.ok, JSON.stringify(f));
    await tick();
    await b.set("x", "title", "Hosted's later title");
    await b.set("k", "status", "done");
    // Local's log now holds digests where x's values were.
    const since = await a.stored();
    assert.ok(since.items.some((c) => c.facts.some(([, id, , v]) => id === "x" && isDigest(v))));

    const dry = await syncMaps(a.end, b.end, { dry: true });
    assert.deepEqual(dry.forgotten, [{ to: "b", item: "x", ok: true }]);
    assert.equal((await b.fields("x"))?.title, "Hosted's later title", "dry writes nothing");

    const r = await syncMaps(a.end, b.end);
    assert.deepEqual(r.forgotten, [{ to: "b", item: "x", ok: true }]);
    assert.deepEqual(r.refused, []);
    // Forgotten on hosted, its later title gone too: the forget wins, whatever the time.
    const xb = await b.fields("x");
    assert.equal(xb?.forgotten, true);
    assert.equal(xb?.title, undefined);
    assert.equal(xb?.note, undefined);
    // Hosted's change to x didn't reach local, and its other change did.
    const xa = await a.fields("x");
    assert.deepEqual([xa?.forgotten, xa?.title], [true, undefined]);
    assert.equal((await a.fields("k"))?.status, "done");
    const lb = await b.fields("l1");
    assert.deepEqual([lb?.from, lb?.to, lb?.note], ["k", "x", undefined]);

    // The forget on hosted ran there, on local's set's authority, as the sync from local.
    const forget = (await b.stored()).items.find((c) => c.header.action === FORGET)!;
    assert.match(forget.header.actor.id, /^agent:sync\//);
    assert.equal(forget.header.reason, "From local: Pat asked us to forget it");
    // No digest was written as a value on hosted: what it holds of x is its own, digested by its own forget.
    for (const c of (await b.stored()).items) {
      for (const [, id, field, v] of c.facts) if (field !== "forgotten" && id !== "x") assert.ok(!isDigest(v), `${c.id} carries a digest for ${id}.${field}`);
    }
    for (const m of [a, b]) assert.equal((await m.verify()).differ, 0, JSON.stringify(await m.verify()));
    assert.deepEqual([...inClear(a.data, SECRET), ...inClear(b.data, SECRET)], []);

    // Synced again: nothing goes back and forth, nothing is refused, and nothing writes to x.
    const again = await syncMaps(a.end, b.end);
    assert.deepEqual([again.refused, again.forgotten ?? []], [[], []]);
    await b.write([["+", "z", "type", "work"], ["+", "z", "title", "After the forget"]]);
    const third = await syncMaps(a.end, b.end);
    assert.deepEqual(third.refused, []);
    assert.equal((await a.fields("z"))?.title, "After the forget");
    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.stop();
    await b.stop();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
