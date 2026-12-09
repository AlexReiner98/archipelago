/**
 * runtime/store.ts: a map's stores in one Postgres database, a schema
 * each; numbered migrations; transactions all or nothing.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { LEAN, map, migrate, newCluster, openStore } from "../runtime/store.ts";

test("a store is a schema: its tables are its own, and two in-memory maps never meet", async () => {
  const a = map();
  const b = map();
  const [ga, ha, gb] = await Promise.all([a("graph"), a("history"), b("graph")]);
  try {
    for (const s of [ga, ha, gb]) await s.exec(`CREATE TABLE ${s.t("notes")} (v text)`);
    await ga.query(`INSERT INTO ${ga.t("notes")} (v) VALUES ($1)`, ["map a, graph"]);
    assert.deepEqual(await ha.query(`SELECT v FROM ${ha.t("notes")}`), [], "another store of the same map has its own table");
    assert.deepEqual(await gb.query(`SELECT v FROM ${gb.t("notes")}`), [], "the same store of another map is apart");
    assert.notEqual(ga.schema, gb.schema);
  } finally {
    await Promise.all([ga.close(), ha.close(), gb.close()]);
  }
});

test("a store's name is refused unless it is a plain lowercase name", async () => {
  await assert.rejects(openStore("Graph"), /lowercase letters/);
  await assert.rejects(openStore('x"; DROP SCHEMA public; --'), /lowercase letters/);
  await assert.rejects(openStore("graph", { url: "postgres://me@example.org/x", dir: "/home/me/map" }), /not both/);
});

test("migrations: each step once, in order, recorded; a store newer than the steps is refused", async () => {
  const s = await openStore("notes");
  try {
    const steps = [`CREATE TABLE {t:notes} (v text)`, `ALTER TABLE {t:notes} ADD COLUMN n integer NOT NULL DEFAULT 0`];
    assert.equal(await migrate(s, steps.slice(0, 1)), 1);
    await s.query(`INSERT INTO ${s.t("notes")} (v) VALUES ('kept')`);
    assert.equal(await migrate(s, steps), 2, "the next step runs on what is there");
    assert.equal(await migrate(s, steps), 2, "running again changes nothing");
    assert.deepEqual(await s.query(`SELECT v, n FROM ${s.t("notes")}`), [{ v: "kept", n: 0 }]);
    assert.deepEqual((await s.query<{ n: number }>(`SELECT n FROM ${s.t("migrations")} ORDER BY n`)).map((r) => r.n), [1, 2]);
    await assert.rejects(migrate(s, steps.slice(0, 1)), /layout 2; this version knows 1/);
  } finally {
    await s.close();
  }
});

test("a failing migration step leaves the store at the last one that passed", async () => {
  const s = await openStore("notes");
  try {
    await assert.rejects(migrate(s, [`CREATE TABLE {t:notes} (v text)`, `CREATE TABLE {t:notes} (v text)`]));
    assert.deepEqual((await s.query<{ n: number }>(`SELECT n FROM ${s.t("migrations")}`)).map((r) => r.n), [1]);
  } finally {
    await s.close();
  }
});

test("a transaction is all or nothing", async () => {
  const s = await openStore("notes");
  try {
    await migrate(s, [`CREATE TABLE {t:notes} (v text PRIMARY KEY)`]);
    await assert.rejects(
      s.tx(async (q) => {
        await q.query(`INSERT INTO ${s.t("notes")} (v) VALUES ('a')`);
        await q.query(`INSERT INTO ${s.t("notes")} (v) VALUES ('a')`);
      }),
    );
    assert.deepEqual(await s.query(`SELECT v FROM ${s.t("notes")}`), []);
    assert.equal(await s.tx(async (q) => (await q.query<{ v: string }>(`INSERT INTO ${s.t("notes")} (v) VALUES ('b') RETURNING v`))[0]!.v), "b");
  } finally {
    await s.close();
  }
});

test("a map in a folder: its stores share one database, and it is there after every store closes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "store-"));
  try {
    const m = map({ dir });
    const [g, h] = await Promise.all([m("graph"), m("history")]);
    await migrate(g, [`CREATE TABLE {t:notes} (v text)`]);
    await g.query(`INSERT INTO ${g.t("notes")} (v) VALUES ('kept')`);
    assert.deepEqual(await h.query(`SELECT v FROM ${g.t("notes")}`), [{ v: "kept" }], "one database: a store can be read across, by whoever is given both");
    await g.close();
    await h.close();
    const again = await openStore("graph", { dir });
    assert.deepEqual(await again.query(`SELECT v FROM ${again.t("notes")}`), [{ v: "kept" }]);
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a new database starts from initdb's files, made once a process: two new folders from it are two databases, each kept", async () => {
  const copy = await newCluster();
  assert.equal(await newCluster(), copy, "made once");
  const [a, b] = [await mkdtemp(join(tmpdir(), "store-")), await mkdtemp(join(tmpdir(), "store-"))];
  try {
    const [sa, sb] = [await openStore("graph", { dir: a }), await openStore("graph", { dir: b })];
    await sa.exec(`CREATE TABLE ${sa.t("notes")} (v text)`);
    await sa.query(`INSERT INTO ${sa.t("notes")} (v) VALUES ('only in a')`);
    assert.deepEqual(await sb.query(`SELECT to_regclass($1) AS t`, [sa.t("notes")]), [{ t: null }], "b is a database of its own");
    await Promise.all([sa.close(), sb.close()]);
    assert.match(await readFile(join(b, "PG_VERSION"), "utf8"), /^\d+/);
    const again = await openStore("graph", { dir: a });
    assert.deepEqual(await again.query(`SELECT v FROM ${again.t("notes")}`), [{ v: "only in a" }], "reopened, not made again");
    await again.close();
  } finally {
    await Promise.all([rm(a, { recursive: true, force: true }), rm(b, { recursive: true, force: true })]);
  }
});

test("a map's Postgres runs lean: its buffers sized for one map, set at start, its postgresql.conf left as initdb wrote it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "store-"));
  try {
    const s = await openStore("graph", { dir });
    const want = Object.fromEntries(LEAN.map((x) => x.split("=")));
    const got = await s.query(`SELECT name, setting, unit, source FROM pg_settings WHERE name = ANY($1)`, [Object.keys(want)]);
    assert.equal(got.length, Object.keys(want).length);
    for (const r of got as { name: string; setting: string; unit: string; source: string }[]) {
      assert.equal(r.source, "command line", r.name);
      const kb = Number(r.setting) * (r.unit === "8kB" ? 8 : 1);
      assert.equal(`${kb / 1024}MB`, want[r.name], r.name);
    }
    await s.close();
    assert.match(await readFile(join(dir, "postgresql.conf"), "utf8"), /^shared_buffers = 128MB/m, "initdb's file, not rewritten");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("once its in-memory stores have closed, a process ends: the database doesn't hold it, and a store open meanwhile keeps it", async () => {
  // PGlite arms a 10 s timer after every query; were the database left open, it would hold the process that long.
  const store = pathToFileURL(join(import.meta.dirname, "..", "runtime", "store.ts")).href;
  const script = `
    const { openStore } = await import(${JSON.stringify(store)});
    const a = await openStore("a");
    await a.exec("SELECT 1");
    await a.close();
    const b = await openStore("b");
    await new Promise((r) => setTimeout(r, 300));
    await b.exec("CREATE TABLE " + b.t("n") + " (v int)");
    await b.close();
    console.log("closed");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let closed = 0;
  child.stdout.on("data", (d) => {
    out += d;
    if (out.includes("closed")) closed ||= performance.now();
  });
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise((ok) => child.on("close", ok));
  assert.equal(code, 0, out);
  assert.ok(closed, out);
  const after = performance.now() - closed;
  assert.ok(after < 5000, `the process ended ${Math.round(after)} ms after its last store closed`);
});

test("a process that leaves a new database open still ends, once PGlite's timer after its last query has run", { timeout: 60_000 }, async () => {
  // A new database starts from newCluster's files; Postgres's report on replaying them re-armed a timer every 10 s, for
  // good, until QUIET turned it off (a test in the apps left a store open, and never ended).
  const store = pathToFileURL(join(import.meta.dirname, "..", "runtime", "store.ts")).href;
  const script = `
    const { openStore } = await import(${JSON.stringify(store)});
    const s = await openStore("left");
    await s.exec("SELECT 1");
    console.log("left open");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const kill = setTimeout(() => child.kill(), 40_000);
  const code = await new Promise((ok) => child.on("close", ok));
  clearTimeout(kill);
  assert.equal(code, 0, `ended by itself, not killed after 40 s: ${out}`);
  assert.match(out, /left open/);
});
