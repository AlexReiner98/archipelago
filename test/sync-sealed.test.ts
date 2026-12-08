/**
 * Sync between two maps at rest (spec/vault.md, "Sync and export"): each
 * sends its log opened and the other seals what it takes with its own
 * keys; a forgotten value reaches the other as its digest and writes
 * nothing; a forget reaching the other runs history.forget there, and wins
 * over the other's changes to the item, whatever their time.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { syncMaps } from "../plugins/sync/run.ts";
import { inClear, make, map, SECRET } from "./sync-sealed-map.ts";

test("sync between two maps at rest: each takes the other's changes opened, and seals them with its own keys", async () => {
  const home = mkdtempSync(join(tmpdir(), "sync-sealed-"));
  try {
    const a = await map(home, "local"), b = await map(home, "hosted");
    await a.write(make("x", SECRET, "a note made on local"));
    await b.write(make("y", "Made on hosted"));
    const r = await syncMaps(a.end, b.end);
    assert.deepEqual([r.a.sent, r.b.sent, r.refused.length], [1, 1, 0], JSON.stringify(r.refused));
    assert.equal((await b.fields("x"))?.title, SECRET);
    assert.equal((await a.fields("y"))?.title, "Made on hosted");

    // After the join: a change goes over, and the taker's journal holds it sealed under its own key.
    await a.set("x", "title", `${SECRET}, revised`);
    await b.set("y", "status", "doing");
    const r2 = await syncMaps(a.end, b.end);
    assert.deepEqual([r2.refused.length, r2.conflicts.length], [0, 0]);
    assert.equal((await b.fields("x"))?.title, `${SECRET}, revised`);
    assert.equal((await a.fields("y"))?.status, "doing");
    for (const m of [a, b]) assert.equal((await m.verify()).differ, 0);

    // Each journal seals with its own keys: the same value, sealed on each, is two ciphertexts.
    const page = await b.invoke("history.since", { limit: 100 });
    assert.ok(page.ok && JSON.stringify(page.output).includes(`${SECRET}, revised`), "the log is read opened");
    assert.deepEqual([...inClear(a.data, SECRET), ...inClear(b.data, SECRET)], [], "no file holds the content in clear");
    // The keys never travelled: each map's vault has its own map id.
    const ids = [a.data, b.data].map((d) => JSON.parse(readFileSync(join(d, "vault.json"), "utf8")).map as string);
    assert.notEqual(ids[0], ids[1]);
    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.stop();
    await b.stop();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
