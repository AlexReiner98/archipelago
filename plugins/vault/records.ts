/**
 * How a plain file kept in a data folder (an append-only log) holds its
 * lines: as they are, or each sealed with the store's key, one record a
 * line, `{ "$n", "$c" }` (spec/vault.md, Stores).
 */
import type { SealedRecord } from "../../spec/vault.ts";
import { openRecord, sealRecord } from "./crypto.ts";

export interface LineCodec {
  /** A line as it is written: no newline in it. */
  encode(line: string): string;
  decode(kept: string): string;
}

export const PLAIN: LineCodec = { encode: (l) => l, decode: (k) => k };

const isRecord = (v: unknown): v is SealedRecord =>
  typeof v === "object" && v !== null && Object.keys(v).length === 2 && typeof (v as SealedRecord).$n === "string" && typeof (v as SealedRecord).$c === "string";

/** Lines sealed with a store key (64 hex digits). A line in clear, or one that won't open, is refused with what it is. */
export function recordCodec(keyHex: string, store: string, file: string): LineCodec {
  const key = Buffer.from(keyHex, "hex");
  return {
    encode: (line) => JSON.stringify(sealRecord(key, store, line)),
    decode(kept) {
      let r: unknown;
      try {
        r = JSON.parse(kept);
      } catch {
        r = undefined;
      }
      if (!isRecord(r)) {
        throw new Error(
          `${file} holds a line in clear, written before encryption at rest; this version opens only sealed records. ` +
            "Moving a map is step 4 of the sealing plan (spec/vault.md, Migration).",
        );
      }
      try {
        return openRecord(key, store, r);
      } catch {
        throw new Error(`${file}: a record doesn't open with this store's key: it is another map's, or it was changed`);
      }
    },
  };
}
