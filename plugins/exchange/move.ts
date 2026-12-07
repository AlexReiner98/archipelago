/**
 * Moving a map's old journal (exchange.jsonl, before the move to Postgres)
 * into the schema `exchange` of its database: run by `npm run vault --
 * migrate` (plugins/vault/migrate.ts). `key` is the store key the vault kept
 * for `exchange.jsonl` when its lines are sealed; none, they are in clear.
 * `vault` is the map's vault keys: a run sealed at rest (each under its own
 * key, at-rest.ts) is opened and sealed with them as the running map does.
 */
import type { Sql } from "../../runtime/store.ts";
import type { VaultForget, VaultSeal } from "../../spec/vault.ts";
import type { MoveVault } from "../vault/migrate.ts";
import { recordCodec, PLAIN } from "../vault/records.ts";
import { ExchangeStore, runSealer } from "./index.ts";
import { importJournal } from "./journal.ts";

/** Brings `sql` to the newest layout, then streams the file's events into it. Returns how many moved. */
export async function fromFile(path: string, key: string | undefined, sql: Sql, vault?: MoveVault): Promise<number> {
  const store = await ExchangeStore.open(sql, vault ? runSealer(vault as unknown as VaultSeal, vault as unknown as VaultForget) : undefined);
  return importJournal(path, store, key ? recordCodec(key, "exchange.jsonl", path) : PLAIN);
}
