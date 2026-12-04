/**
 * Moving a map kept in clear to encryption at rest (spec/vault.md,
 * Migration; plugins/vault/migrate.ts, plugins/history/upgrade.ts): a
 * plaintext map made by the plain plugins, moved, loaded at rest (its
 * journal sealed on that load), checked as before, and searched for its
 * content in every file and in every decrypted page of the journal.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionContext, ActionInvoke, ActionRegister, Outcome } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Json } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import type { VaultStore } from "../spec/vault.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";
import { Loader, type Entry as TreeEntry } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graph from "../plugins/graph/index.ts";
import graphAtRest from "../plugins/graph/at-rest.ts";
import history from "../plugins/history/index.ts";
import historyAtRest from "../plugins/history/at-rest.ts";
import schema from "../plugins/schema/index.ts";
import schemaAtRest from "../plugins/schema/at-rest.ts";
import types from "../plugins/types/index.ts";
import vault from "../plugins/vault/index.ts";
import { storeKey } from "../plugins/vault/crypto.ts";
import { MIGRATING, openChain, rootKey } from "../plugins/vault/keys.ts";
import { linesOf, migrate } from "../plugins/vault/migrate.ts";
import { recordCodec } from "../plugins/vault/records.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const SECRET = "Settlement owed to Pat Client";
const OLDER = "First draft of the settlement";
const NOTE = "The account number is in the drawer";
const WHY = "Pat Client asked for it";
const BEFORE = "Written before any journal";
const EXCH = "Exchanged note about the settlement";
const NEEDLES = [SECRET, OLDER, NOTE, WHY, BEFORE, EXCH];

const probe: Plugin = {
  id: "probe",
  inject: ["action.invoke", "action.register", "graph.read"],
  apply(ctx) {
    ctx.get<ActionRegister>("action.register").register({
      name: "probe.write",
      title: "Write facts",
      input: { type: "object", required: ["facts"] },
      async run(input: { facts: Fact[] }, call: ActionContext) {
        call.write(input.facts);
        return null;
      },
    });
  },
};

const clean = (dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
};

/** A map's plugins, plain or at rest, on the stores in `data`. */
type Shape = "fold" | "checkpoint" | "both";

async function load(data: string, opts: { atRest?: { keys: string; root: string }; history?: boolean; shape?: Shape } = {}) {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const at = opts.atRest;
  const modules: Record<string, Plugin> = {
    "vault.ts": vault,
    "graph.ts": at ? graphAtRest : graph,
    "types.ts": types,
    "work.ts": work,
    "action.ts": action,
    "history.ts": at ? historyAtRest : history,
    "schema.ts": at ? schemaAtRest : schema,
    "probe.ts": probe,
  };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  const tree: TreeEntry[] = [
    ...(at ? [{ id: "vault", plugin: "vault.ts", config: { data, keys: at.keys, root: at.root } }] : []),
    { id: "graph", plugin: "graph.ts", config: { db: join(data, "graph.sqlite"), keep: 1 } },
    { id: "types", plugin: "types.ts" },
    { id: "work", plugin: "work.ts" },
    { id: "action", plugin: "action.ts" },
    ...(opts.history === false ? [] : [{ id: "history", plugin: "history.ts", config: { db: join(data, "history.sqlite"), ...(opts.shape === "fold" || opts.shape === "both" ? { keep: 2, fold: 2 } : {}) } }]),
    { id: "schema", plugin: "schema.ts", config: { db: join(data, "schema.sqlite") } },
    { id: "probe", plugin: "probe.ts" },
  ];
  await loader.apply(tree);
  await rt.settle();
  const states = loader.status().filter((s) => s.state !== "active");
  if (states.length) assert.fail(`not active: ${JSON.stringify(states)} ${errors.map(String).join("; ")}`);
  const invoke = loader.fiber("probe")!.ctx.intercept({ actor: { id: "person:me", kind: "human" } }).get<ActionInvoke>("action.invoke");
  const call = async <O extends Json = Json>(name: string, input: Json = {}, reason = "a test"): Promise<O> => {
    const o: Outcome<O> = await invoke.invoke<O>({ action: name, input, authority: { of: "human", basis: "said on the page" }, reason });
    if (!o.ok) assert.fail(`${name} refused: ${o.refused.code} ${o.refused.message}`);
    return o.output;
  };
  const write = (facts: Fact[], reason?: string) => call("probe.write", { facts } as unknown as Json, reason);
  return { rt, errors, call, write, read: rt.root.get<GraphRead>("graph.read"), stop: () => loader.apply([]) };
}

/**
 * A map as one written before edition 15 is: every store in clear. As
 * "checkpoint", its first sets are made before any journal, so the log
 * begins at a checkpoint; as "fold", its older entries fold into
 * snapshots. Later sets retract values the checkpoint or a snapshot, and
 * an entry, asserted.
 */
async function plainMap(data: string, shape: Shape) {
  if (shape === "fold") {
    const m = await load(data, { shape });
    await m.write([["+", "a1", "type", "work"], ["+", "a1", "title", BEFORE], ["+", "a1", "status", "todo"]]);
    await m.write([["+", "a2", "type", "work"], ["+", "a2", "title", "Second before"]]);
    await m.stop();
  } else {
    const m = await load(data, { history: false });
    await m.write([["+", "a1", "type", "work"], ["+", "a1", "title", BEFORE], ["+", "a1", "status", "todo"]]);
    await m.write([["+", "a2", "type", "work"], ["+", "a2", "title", "Second before"]]);
    await m.stop();
  }
  const m = await load(data, { shape });
  await m.write([["+", "w1", "type", "work"], ["+", "w1", "title", OLDER], ["+", "w1", "status", "todo"], ["+", "w1", "note", NOTE]], WHY);
  await m.write([["+", "w2", "type", "work"], ["+", "w2", "title", "Other work"], ["+", "w2", "note", "kept as it is"]]);
  await m.write([["+", "l1", "type", "relates"], ["+", "l1", "from", "w2"], ["+", "l1", "to", "w1"], ["+", "l1", "note", `tied to ${SECRET}`]]);
  // The checkpoint's value retracted.
  await m.write([["-", "a1", "title", BEFORE], ["+", "a1", "title", `${BEFORE}, revised`]]);
  await m.write([["-", "w1", "title", OLDER], ["+", "w1", "title", SECRET]], WHY);
  await m.write([["-", "w1", "status", "todo"], ["+", "w1", "status", "doing"]]);
  // Values asserted by sets folded into a snapshot by now, retracted by a kept entry.
  await m.write([["-", "w2", "note", "kept as it is"], ["+", "w2", "note", "changed late"], ["-", "w1", "note", NOTE]]);
  const verify = await m.call<any>("history.verify");
  const since = await m.call<any>("history.since", { limit: 50 });
  await m.stop();
  if (shape !== "fold") assert.ok(since.checkpoint, "the fixture's log begins at a checkpoint");
  if (shape !== "checkpoint") assert.ok((await snapshots(data)) > 0, "the fixture's log has folded");
  // The exchange's journal in clear: a record a line.
  writeFileSync(join(data, "exchange.jsonl"), JSON.stringify({ at: "2026-01-01T00:00:00Z", kind: "note", text: EXCH }) + "\n");
  return verify as { complete: boolean; from: number; items: number; differ: number };
}

/** Every page of a SQLCipher 4 store decrypted with its key, in use or free, then its write-ahead log's frames. */
function pages(file: string, keyHex: string): Buffer {
  const SIZE = 4096;
  const RESERVE = 80;
  const key = Buffer.from(keyHex, "hex");
  const dec = (page: Buffer, n: number) => {
    const iv = page.subarray(SIZE - RESERVE, SIZE - RESERVE + 16);
    const d = createDecipheriv("aes-256-cbc", key, iv);
    d.setAutoPadding(false);
    return Buffer.concat([d.update(page.subarray(n === 1 ? 16 : 0, SIZE - RESERVE)), d.final()]);
  };
  const out: Buffer[] = [];
  if (existsSync(file)) {
    const b = readFileSync(file);
    for (let i = 0; (i + 1) * SIZE <= b.length; i++) out.push(dec(b.subarray(i * SIZE, (i + 1) * SIZE), i + 1));
  }
  if (existsSync(`${file}-wal`)) {
    const w = readFileSync(`${file}-wal`);
    for (let o = 32; o + 24 + SIZE <= w.length; o += 24 + SIZE) out.push(dec(w.subarray(o + 24, o + 24 + SIZE), w.readUInt32BE(o)));
  }
  return Buffer.concat(out);
}

/** How many snapshots a journal in clear holds. */
async function snapshots(data: string): Promise<number> {
  const { openStore } = await import("../runtime/sqlite.ts");
  const db = openStore(join(data, "history.sqlite"), { readOnly: true });
  try {
    return (db.prepare("SELECT count(*) AS n FROM snapshots").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

const keyFor = (data: string, keys: string, root: string, store: string) => {
  const chain = openChain({ data, keys, root: rootKey({ keys, given: root }), create: false });
  return storeKey(chain.dataKey, chain.map, store).toString("hex");
};

/** The map loaded at rest: its journal sealed now, the log checked, the content as it was. */
async function checkMoved(data: string, keys: string, root: string, shape: Shape, before: { complete: boolean; from?: number; items: number; differ: number }) {
  const m = await load(data, { atRest: { keys, root }, shape });
  const v = await m.call<any>("history.verify");
  assert.deepEqual([v.complete, v.from, v.items, v.differ], [before.complete, before.from, before.items, before.differ], JSON.stringify(v.examples));
  assert.ok(v.items >= 5);
  assert.equal(v.differ, 0);
  const got = await m.read.get(["w1", "l1", "a1", "w2"]);
  const fields = Object.fromEntries(got.map((it) => [it!.id, it!.fields as Record<string, Json>]));
  assert.equal(fields.w1!.title, SECRET);
  assert.equal(fields.w1!.note, undefined);
  assert.equal(fields.l1!.note, `tied to ${SECRET}`);
  assert.equal(fields.a1!.title, `${BEFORE}, revised`);
  assert.equal(fields.w2!.note, "changed late");
  // The log, opened, still says what each set did and why.
  const since = await m.call<any>("history.since", { limit: 50 });
  assert.ok(JSON.stringify(since).includes(SECRET) && JSON.stringify(since).includes(WHY));
  const about = await m.rt.root.get<VaultStore>("vault.store").about();
  assert.equal(about.atRest, true);
  assert.equal(about.migrate, undefined);
  // It takes new sets, sealed as any.
  await m.write([["-", "w1", "status", "doing"], ["+", "w1", "status", "done"]]);
  assert.deepEqual(m.errors, []);
  await m.stop();

  // No file holds the content in clear, and the journal's pages, decrypted, hold it only sealed.
  for (const f of readdirSync(data)) {
    const bytes = readFileSync(join(data, f));
    for (const n of NEEDLES) assert.ok(!bytes.includes(n), `${f} holds "${n}" in clear`);
  }
  assert.ok(!existsSync(join(data, MIGRATING)));
  const journal = pages(join(data, "history.sqlite"), keyFor(data, keys, root, "history.sqlite"));
  for (const n of NEEDLES) assert.ok(!journal.includes(n), `the journal's pages hold "${n}"`);
  // The decryption reads the pages: the graph's tables hold the content, inside their encrypted store.
  assert.ok(pages(join(data, "graph.sqlite"), keyFor(data, keys, root, "graph.sqlite")).includes(SECRET));
  // The exchange's journal: a sealed record a line, opening to the line it was.
  const codec = recordCodec(keyFor(data, keys, root, "exchange.jsonl"), "exchange.jsonl", join(data, "exchange.jsonl"));
  const lines = readFileSync(join(data, "exchange.jsonl"), "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(codec.decode(lines[0]!)).text, EXCH);

  // Loaded again: the journal sealed already, the log still checks.
  const again = await load(data, { atRest: { keys, root }, shape });
  const v2 = await again.call<any>("history.verify");
  assert.equal(v2.differ, 0, JSON.stringify(v2.examples));
  assert.deepEqual(again.errors, []);
  await again.stop();
}

test("a map kept in clear is served as it is, and says how to move it", async () => {
  const home = mkdtempSync(join(tmpdir(), "migrate-clear-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    await plainMap(data, "checkpoint");
    const m = await load(data, { atRest: { keys, root }, shape: "checkpoint" });
    const about = await m.rt.root.get<VaultStore>("vault.store").about();
    assert.equal(about.atRest, false);
    assert.match(about.migrate ?? "", /npm run vault -- migrate --data /);
    await m.write([["+", "w9", "type", "work"], ["+", "w9", "title", "Written in clear mode"]]);
    const v = await m.call<any>("history.verify");
    assert.equal(v.differ, 0);
    assert.deepEqual(m.errors, []);
    await m.stop();
    // Nothing was made for it: no key, no vault store, and the stores still in clear.
    assert.ok(!existsSync(keys) || !readdirSync(keys).some((f) => f.endsWith(".json") && f !== "root.json"));
    assert.ok(!existsSync(join(data, "vault.json")) && !existsSync(join(data, "vault.sqlite")));
    assert.ok(readFileSync(join(data, "graph.sqlite")).subarray(0, 15).toString() === "SQLite format 3");
  } finally {
    clean(home);
  }
});

test("migrate: a map kept in clear (its log folded), moved, checks as before, and no file holds its content in clear", async () => {
  const SHAPE: Shape = "fold";
  const home = mkdtempSync(join(tmpdir(), "migrate-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const before = await plainMap(data, SHAPE);
    assert.equal(before.differ, 0);
    for (const n of [SECRET, WHY]) assert.ok(readFileSync(join(data, "history.sqlite")).includes(n), "the fixture is in clear");

    const lines: string[] = [];
    const done = migrate({ data, keys, root: rootKey({ keys, given: root }), say: (l) => lines.push(l) });
    assert.equal(done.checked.differ, 0);
    assert.deepEqual(done.files, ["graph.sqlite", "history.sqlite", "schema.sqlite", "exchange.jsonl", "vault.sqlite", "vault.json"]);
    assert.ok(lines.some((l) => l.includes("encrypted at rest")));
    await checkMoved(data, keys, root, SHAPE, before);

    // An export is made in clear, by design, and says so where it is made: the copy is out of a forget's reach.
    const out = join(home, "export.jsonl");
    const ex = spawnSync(process.execPath, ["scripts/graph.ts", "export", join(data, "graph.sqlite"), out, "--keys", keys], { env: { ...process.env, ARCHIPELAGO_ROOT_KEY: root }, encoding: "utf8" });
    assert.equal(ex.status, 0, ex.stderr);
    assert.ok(readFileSync(out, "utf8").includes(SECRET));
    assert.match(ex.stderr, /exported in clear, by design/);
    assert.match(ex.stderr, /out of any forget's reach/);

    // Once moved, a second run refuses.
    assert.throws(() => migrate({ data, keys, root: rootKey({ keys, given: root }) }), /encrypted at rest already/);
    // A server holding the folder: refused, nothing touched.
    assert.throws(() => migrate({ data, keys, root: rootKey({ keys, given: root }), busy: () => "served by pid 1" }), /stop it first/);
  } finally {
    clean(home);
  }
});

test("migrate: stopped after its copies, the map doesn't open; run again, it finishes", async () => {
  const SHAPE: Shape = "both";
  const home = mkdtempSync(join(tmpdir(), "migrate-stop-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const before = await plainMap(data, SHAPE);
    assert.throws(() => migrate({ data, keys, root: rootKey({ keys, given: root }), stopAt: "ready" }), /stopped after the copies/);
    assert.ok(existsSync(join(data, MIGRATING, "READY")));
    // The old files are as they were, and the map refuses to open, so it is never half moved.
    assert.ok(readFileSync(join(data, "history.sqlite")).includes(SECRET));
    assert.throws(() => openChain({ data, keys, root: rootKey({ keys, given: root }), create: true }), /being moved to encryption at rest/);
    // Half switched, as a stop between two renames leaves it.
    const r = JSON.parse(readFileSync(join(data, MIGRATING, "READY"), "utf8")) as { files: string[] };
    rmSync(join(data, "graph.sqlite"));
    writeFileSync(join(data, "graph.sqlite"), readFileSync(join(data, MIGRATING, "graph.sqlite")));
    unlinkSync(join(data, MIGRATING, "graph.sqlite"));
    assert.ok(r.files.includes("graph.sqlite"));

    const done = migrate({ data, keys, root: rootKey({ keys, given: root }) });
    assert.equal(done.finished, true);
    await checkMoved(data, keys, root, SHAPE, before);
  } finally {
    clean(home);
  }
});

test("migrate: stopped before its copies were whole, run again, it starts over from the files in clear", async () => {
  const SHAPE: Shape = "fold";
  const home = mkdtempSync(join(tmpdir(), "migrate-restart-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    const before = await plainMap(data, SHAPE);
    assert.throws(() => migrate({ data, keys, root: rootKey({ keys, given: root }), stopAt: "ready" }), /stopped/);
    // As a stop before READY leaves it: copies, a key made for them, no READY.
    const first = JSON.parse(readFileSync(join(data, MIGRATING, "vault.json"), "utf8")).map as string;
    unlinkSync(join(data, MIGRATING, "READY"));
    assert.ok(existsSync(join(keys, `${first}.json`)));

    const lines: string[] = [];
    const done = migrate({ data, keys, root: rootKey({ keys, given: root }), say: (l) => lines.push(l) });
    assert.ok(lines.some((l) => l.includes("dropped")));
    assert.ok(!done.finished);
    assert.notEqual(done.map, first);
    // The abandoned copies' key went with them.
    assert.ok(!existsSync(join(keys, `${first}.json`)));
    await checkMoved(data, keys, root, SHAPE, before);
  } finally {
    clean(home);
  }
});

test("migrate: linesOf gives a file's whole lines as a split would, whatever the size of the pieces it reads", () => {
  const home = mkdtempSync(join(tmpdir(), "migrate-lines-"));
  try {
    const file = join(home, "exchange.jsonl");
    // Characters of two, three and four bytes, blank lines, a line ended by \r\n, and a last line no newline ends.
    const text = `{"a":"é"}\n\n{"b":"日本語"}\r\n   \n{"c":"🜂🜂"}\n${"x".repeat(50)}\n{"cut":"sh`;
    writeFileSync(file, text);
    const whole = text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter((l) => l.trim());
    for (const chunk of [1, 2, 3, 5, 7, 64, 1 << 20]) assert.deepEqual([...linesOf(file, chunk)], whole, `pieces of ${chunk} bytes`);
    writeFileSync(file, "");
    assert.deepEqual([...linesOf(file)], []);
  } finally {
    clean(home);
  }
});

test("migrate: an exchange journal bigger than a piece read at a time is sealed a line at a time, every whole line opening to what it was", async () => {
  const home = mkdtempSync(join(tmpdir(), "migrate-big-exchange-"));
  const data = join(home, "maps", "m");
  const keys = join(home, "keys");
  const root = randomBytes(32).toString("hex");
  try {
    await plainMap(data, "checkpoint");
    // About 3 MB, past the 1 MB pieces migrate reads, then a line a stop cut short.
    const lines = Array.from({ length: 20000 }, (_, i) => JSON.stringify({ at: "2026-01-01T00:00:00Z", kind: "note", n: i, text: `${EXCH} — ${"é".repeat(i % 97)}` }));
    writeFileSync(join(data, "exchange.jsonl"), lines.join("\n") + "\n" + '{"kind":"no');
    const done = migrate({ data, keys, root: rootKey({ keys, given: root }) });
    assert.ok(done.files.includes("exchange.jsonl"));
    const codec = recordCodec(keyFor(data, keys, root, "exchange.jsonl"), "exchange.jsonl", join(data, "exchange.jsonl"));
    const sealed = [...linesOf(join(data, "exchange.jsonl"))];
    assert.equal(sealed.length, lines.length);
    sealed.forEach((l, i) => assert.equal(codec.decode(l), lines[i]));
    assert.ok(!readFileSync(join(data, "exchange.jsonl")).includes(EXCH), "no line is left in clear");
  } finally {
    clean(home);
  }
});
