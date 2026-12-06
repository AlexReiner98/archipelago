/**
 * The vault plugin (spec/vault.md, edition 15): the map's key chain, and
 * the keys of every item, link and change set whose content the journal
 * seals.
 *
 * Provides `vault.store` (a store's key, so each store is encrypted at
 * rest), `vault.seal` (seal and open values with their item's key, made
 * with them), `vault.forgotten` (which keys are gone) and `vault.forget`
 * (destroy keys for real; given only to history, the provider of
 * `history.forget`, which is step 3, and from edition 17 to the exchange,
 * whose `exchange.forget` destroys a run's key).
 *
 * With `config.data` it keeps `vault.sqlite` there, encrypted with its own
 * store key, and the chain in keys.ts: the root key in the system's key
 * store, the map's data key wrapped by it in the keys folder. Without it,
 * everything is in memory: keys made now, gone when it stops.
 *
 * A data folder kept in clear (a map written before this edition, no
 * `vault.json`) is served as it is, until it is moved (`npm run vault --
 * migrate`, migrate.ts): each store's key is empty, so each store stays
 * plain, the journal isn't sealed, and `about` says how to move it, which
 * the page shows. Node only.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller, Id, Json, Page, PageRequest } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { Digest, Place, Sealed, StoreKey, Tombstone, VaultAbout, VaultForget, VaultForgotten, VaultSeal, VaultStore } from "../../spec/vault.ts";
import { aad, CODES, isDigest, isSealed } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { inTransaction, openStore, type Db } from "../../runtime/sqlite.ts";
import { digestOf, itemKeyAad, open, seal, storeKey, unwrap, wrap } from "./crypto.ts";
import { clearStores, keysDir, migrateLine, openChain, rootKey, type RootPlace } from "./keys.ts";

export interface VaultConfig {
  /** The map's data folder: `vault.json` and `vault.sqlite` are kept there. None: in memory. */
  data?: string;
  /** Where the data key is kept, wrapped (and Windows' root key): outside every data folder. Default `<home>/keys`. */
  keys?: string;
  /** A root key as 64 hex digits, from a host's own key service. None: ARCHIPELAGO_ROOT_KEY, else the system's key store. */
  root?: string;
}

const by = { plugin: "vault" };
/** Keys' version: 1 until keys rotate, which edition 15 doesn't do. */
const K = 1;
/** Who may destroy keys: the provider of `history.forget`, and the exchange's `exchange.forget`, which forgets a run's key (edition 17). */
const FORGETTERS = ["history", "exchange"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS keys (id TEXT NOT NULL, version INTEGER NOT NULL, wrapped TEXT NOT NULL, made TEXT NOT NULL, PRIMARY KEY (id, version)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tombstones (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stores (store TEXT PRIMARY KEY, plugin TEXT NOT NULL, at TEXT NOT NULL);
`;
const LAYOUT = "1";

/** The vault's keys, opened. Exported for tests and the CLI; plugins reach it through its capabilities. */
export class Keys {
  readonly db: Db;
  /** Unwrapped item keys while the vault runs. */
  private readonly cache = new Map<Id, Buffer>();
  private readonly watchers = new Set<(t: Tombstone) => void>();

  readonly map: string;
  private readonly dataKey: Buffer;

  constructor(map: string, dataKey: Buffer, file: string | undefined) {
    this.map = map;
    this.dataKey = dataKey;
    this.db = openStore(file ?? ":memory:", file ? { key: storeKey(dataKey, map, "vault.sqlite").toString("hex") } : {});
    // Deleted keys are zeroed on the page, even in memory (spec/vault.md, Forgotten keys are gone for real).
    this.db.pragma("secure_delete = ON");
    this.db.exec(SCHEMA);
    const layout = this.db.prepare("SELECT value FROM meta WHERE key = 'layout'").get() as { value: string } | undefined;
    if (!layout) this.db.prepare("INSERT INTO meta (key, value) VALUES ('layout', ?)").run(LAYOUT);
    else if (layout.value !== LAYOUT) throw new Error(`vault store has layout ${layout.value}; this plugin reads ${LAYOUT}`);
  }

  close(): void {
    if (this.db.open) this.db.close();
    for (const k of this.cache.values()) k.fill(0);
    this.cache.clear();
  }

  /** Which of these ids are forgotten. */
  forgottenOf(ids: Id[]): Id[] {
    if (!ids.length) return [];
    const rows = this.db.prepare("SELECT id FROM tombstones WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** An id's key, or undefined where it has none. */
  private keyOf(id: Id): Buffer | undefined {
    const hit = this.cache.get(id);
    if (hit) return hit;
    const row = this.db.prepare("SELECT wrapped FROM keys WHERE id = ? AND version = ?").get(id, K) as { wrapped: string } | undefined;
    if (!row) return undefined;
    const key = unwrap(this.dataKey, JSON.parse(row.wrapped), itemKeyAad(this.map, id, K));
    this.cache.set(id, key);
    return key;
  }

  /** Seals each value with its id's key, making the keys it lacks (kept before it returns). */
  seal(values: (Place & { value: Json })[]): Sealed[] {
    if (values.length > LIMIT_MAX) throw new Refused({ code: "vault.too_many", message: `At most ${LIMIT_MAX} values a call.`, by });
    const ids = [...new Set(values.map((v) => v.id))];
    const gone = this.forgottenOf(ids);
    if (gone.length) throw new Refused({ code: CODES.forgotten, message: `${gone.join(", ")} ${gone.length === 1 ? "is" : "are"} forgotten: nothing is written to a forgotten item.`, by, detail: gone });
    const lacking = ids.filter((id) => !this.keyOf(id));
    if (lacking.length) {
      const made = new Date().toISOString();
      inTransaction(this.db, () => {
        const add = this.db.prepare("INSERT INTO keys (id, version, wrapped, made) VALUES (?, ?, ?, ?)");
        for (const id of lacking) {
          const key = randomBytes(32);
          add.run(id, K, JSON.stringify(wrap(this.dataKey, key, itemKeyAad(this.map, id, K))), made);
          this.cache.set(id, key);
        }
      });
    }
    return values.map((v) => seal(this.keyOf(v.id)!, K, aad(this.map, v.id, v.field), v.value));
  }

  /** Opens each: its value, its digest where its key is forgotten, or broken where the key doesn't open it. */
  open(values: (Place & { value: Sealed | Digest })[]): ({ value: Json } | { digest: Digest } | { broken: true })[] {
    if (values.length > LIMIT_MAX) throw new Refused({ code: "vault.too_many", message: `At most ${LIMIT_MAX} values a call.`, by });
    const gone = new Set(this.forgottenOf([...new Set(values.filter((v) => isSealed(v.value)).map((v) => v.id))]));
    return values.map((v) => {
      if (isDigest(v.value)) return { digest: v.value };
      if (!isSealed(v.value)) return { value: v.value as Json };
      if (gone.has(v.id)) return { digest: digestOf(v.value) };
      try {
        const key = this.keyOf(v.id);
        if (!key) return { broken: true as const };
        return { value: open(key, aad(this.map, v.id, v.field), v.value) };
      } catch {
        return { broken: true as const };
      }
    });
  }

  /** Destroys these ids' keys and writes their tombstones, in one transaction; the write-ahead log is truncated after. */
  forget(ids: Id[]): Id[] {
    if (ids.length > LIMIT_MAX) throw new Refused({ code: "vault.too_many", message: `At most ${LIMIT_MAX} ids a call.`, by });
    const at = new Date().toISOString();
    const fresh: Tombstone[] = [];
    inTransaction(this.db, () => {
      const drop = this.db.prepare("DELETE FROM keys WHERE id = ?");
      const stone = this.db.prepare("INSERT INTO tombstones (id, at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING");
      for (const id of ids) {
        drop.run(id);
        if (stone.run(id, at).changes) fresh.push({ id, at });
      }
    });
    for (const id of ids) {
      this.cache.get(id)?.fill(0);
      this.cache.delete(id);
    }
    if (!this.db.memory) this.db.pragma("wal_checkpoint(TRUNCATE)");
    for (const t of fresh) for (const on of [...this.watchers]) on(t);
    return ids;
  }

  since(page?: PageRequest): Page<Tombstone> {
    const limit = Math.max(1, Math.min(page?.limit ?? 100, LIMIT_MAX));
    const rows = this.db.prepare("SELECT n, id, at FROM tombstones WHERE n > ? ORDER BY n LIMIT ?").all(Number(page?.after ?? 0) || 0, limit + 1) as { n: number; id: string; at: string }[];
    const items = rows.slice(0, limit).map((r) => ({ id: r.id, at: r.at }));
    return rows.length > limit ? { items, next: String(rows[limit - 1]!.n) } : { items };
  }

  watch(on: (t: Tombstone) => void): () => void {
    this.watchers.add(on);
    return () => void this.watchers.delete(on);
  }

  /** A store's key, given to the first plugin that names it, and refused to any other. */
  store(store: string, plugin: string): StoreKey {
    if (!/^[\w.-]{1,64}$/.test(store)) throw new Refused({ code: "vault.store", message: `"${store}" is not a store's name: a file's name, letters, digits, ".", "_" and "-".`, by });
    const had = this.db.prepare("SELECT plugin FROM stores WHERE store = ?").get(store) as { plugin: string } | undefined;
    if (had && had.plugin !== plugin) throw new Refused({ code: "vault.store", message: `${store} is ${had.plugin}'s store: its key is given to no other plugin.`, by, detail: { store, plugin: had.plugin } });
    if (!had) this.db.prepare("INSERT INTO stores (store, plugin, at) VALUES (?, ?, ?)").run(store, plugin, new Date().toISOString());
    return { store, key: storeKey(this.dataKey, this.map, store).toString("hex"), version: K };
  }

  stores(): { store: string; plugin: string }[] {
    return this.db.prepare("SELECT store, plugin FROM stores ORDER BY store").all() as { store: string; plugin: string }[];
  }
}

const vault: Plugin<VaultConfig> = {
  id: "vault",
  about: "Encrypts the map's files with a key kept on this computer.",
  category: "data",
  async apply(ctx: Context, config: VaultConfig = {}) {
    let map: string;
    let dataKey: Buffer;
    let root: RootPlace;
    let version = K;
    let keyFile: string | undefined;
    /** A map kept in clear: the command that moves it, shown until it is run. */
    const clear = config.data ? clearStores(config.data) : [];
    const migrate = clear.length ? migrateLine(config.data!) : undefined;
    if (migrate) {
      map = randomUUID();
      dataKey = randomBytes(32);
      root = "memory";
      console.log(`vault: this map is kept in clear (${clear.join(", ")}), written before encryption at rest. Encrypt it, with the server stopped: ${migrate}`);
    } else if (config.data) {
      const keys = config.keys ?? keysDir();
      const chain = openChain({ data: config.data, keys, root: rootKey({ keys, ...(config.root !== undefined ? { given: config.root } : {}) }) });
      ({ map, dataKey, root, version } = chain);
      keyFile = join(keys, `${map}.json`);
      if (chain.made) console.log(`vault: a new map, encrypted at rest; its data key is in ${keys}. Keep a recovery copy: npm run vault -- recovery --data ${config.data} --out <a file outside the map>`);
    } else {
      map = randomUUID();
      dataKey = randomBytes(32);
      root = "memory";
    }
    // In clear, nothing is sealed: the item keys are in memory, and no vault.sqlite is written beside the plain stores.
    const keys = new Keys(map, dataKey, config.data && !migrate ? join(config.data, "vault.sqlite") : undefined);
    ctx.effect(() => () => {
      keys.close();
      dataKey.fill(0);
    });

    ctx.provide<VaultStore>("vault.store", (caller: Caller) => ({
      async key(store: string) {
        // A map in clear: no key, so the store stays as it is (at-rest.ts keyOf).
        if (migrate) return { store, key: "", version: 0 };
        return keys.store(store, caller.plugin);
      },
      async about(): Promise<VaultAbout> {
        let recovery: string | undefined;
        try {
          if (keyFile && existsSync(keyFile)) recovery = (JSON.parse(readFileSync(keyFile, "utf8")) as { recovery?: string }).recovery;
        } catch {}
        return { map, atRest: !!config.data && !migrate, root, version, stores: keys.stores(), ...(recovery ? { recovery } : {}), ...(migrate ? { migrate } : {}) };
      },
    }));

    ctx.provide<VaultSeal>("vault.seal", () => ({
      async map() {
        return map;
      },
      async seal(values) {
        return keys.seal(values);
      },
      async open(values) {
        return keys.open(values);
      },
    }));

    ctx.provide<VaultForgotten>("vault.forgotten", (_caller, from) => ({
      async has(ids: Id[]) {
        if (ids.length > LIMIT_MAX) throw new Refused({ code: "vault.too_many", message: `At most ${LIMIT_MAX} ids a call.`, by });
        return keys.forgottenOf(ids);
      },
      async since(page?: PageRequest) {
        return keys.since(page);
      },
      watch(on: (t: Tombstone) => void) {
        return from.effect(() => keys.watch(on));
      },
    }));

    ctx.provide<VaultForget>("vault.forget", (caller: Caller) => ({
      async forget(ids: Id[]) {
        if (!FORGETTERS.includes(caller.plugin)) {
          throw new Refused({ code: "vault.forget", message: `Only history and the exchange, the providers of history.forget and exchange.forget, destroy keys; not ${caller.plugin}.`, by });
        }
        return { forgotten: keys.forget(ids) };
      },
    }));
  },
};

export default vault;
