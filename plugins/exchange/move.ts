/**
 * Moving a map's old journal (exchange.jsonl, before the move to Postgres)
 * into the schema `exchange` of its database: run by `npm run vault --
 * migrate` (plugins/vault/migrate.ts). `key` is the store key the vault kept
 * for `exchange.jsonl` when its lines are sealed; none, they are in clear.
 */
import type { Sql } from "../../runtime/store.ts";
import { recordCodec, PLAIN } from "../vault/records.ts";
import { ExchangeStore } from "./index.ts";
import { importJournal } from "./journal.ts";

/** Brings `sql` to the newest layout, then streams the file's events into it. Returns how many moved. */
export async function fromFile(path: string, key: string | undefined, sql: Sql): Promise<number> {
  const store = await ExchangeStore.open(sql);
  return importJournal(path, store, key ? recordCodec(key, "exchange.jsonl", path) : PLAIN);
}
