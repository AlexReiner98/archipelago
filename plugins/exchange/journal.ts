/**
 * Moving an old journal into the map's database: `exchange.jsonl`, one
 * event a JSON line (sealed records from a map at rest: give the codec its
 * key opens them with, plugins/vault/records.ts), as the exchange kept its
 * record before the move to Postgres. Node only.
 *
 * The file is streamed a line at a time, and written in transactions of
 * `BATCH` events, so a journal of hundreds of MB never sits in memory. A
 * line from before events carried a seq and an id gets them as it is read,
 * numbered after its run's last, as the journal gave them. A record that
 * already holds events is refused: an import runs once, into an empty one.
 */
import type { ExchangeEvent } from "../../spec/exchange.ts";
import { eventNow } from "../graph/renamed.ts";
import { PLAIN, type LineCodec } from "../vault/records.ts";
import type { ExchangeStore, NewEvent } from "./index.ts";

/** Events written per transaction. */
export const BATCH = 500;

/** Each event of a journal file, in order, as it was written (renamed fields brought up to date). A missing file has none. */
export async function* readJournal(file: string, codec: LineCodec = PLAIN): AsyncGenerator<NewEvent> {
  const { createReadStream } = await import("node:fs");
  const { stat } = await import("node:fs/promises");
  try {
    await stat(file);
  } catch {
    return;
  }
  let rest = "";
  const take = (line: string): NewEvent | undefined => (line.trim() ? eventNow(JSON.parse(codec.decode(line)) as ExchangeEvent) : undefined);
  for await (const chunk of createReadStream(file, { encoding: "utf8" }) as AsyncIterable<string>) {
    const text = rest + chunk;
    const lines = text.split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const e = take(line);
      if (e) yield e;
    }
  }
  const last = take(rest);
  if (last) yield last;
}

/** Moves a journal file's events into an empty record. Returns how many it moved. */
export async function importJournal(file: string, into: ExchangeStore, codec: LineCodec = PLAIN): Promise<number> {
  if ((await into.count()) > 0) throw new Error(`exchange: the record already holds events, so ${file} is not imported again`);
  let n = 0;
  let batch: NewEvent[] = [];
  const flush = async () => {
    if (!batch.length) return;
    const these = batch;
    batch = [];
    await into.sql.tx(async (q) => {
      for (const e of these) await into.add(q, e);
    });
  };
  for await (const e of readJournal(file, codec)) {
    batch.push(e);
    n++;
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  return n;
}
