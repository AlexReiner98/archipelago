/**
 * The shape of what the memory tools answer, as JSON Schema (`outputSchema`
 * in host.ts). The code tool makes its types from these. An item and a link
 * have their own fields beside the fixed ones: `additionalProperties`.
 */
import type { Json } from "../../spec/common.ts";

type Schema = { [key: string]: Json };
const text: Schema = { type: "string" };
const texts: Schema = { type: "array", items: text };
const title: Schema = { type: ["string", "null"] };

/** What `recall` answers (spec/memory.ts, `Recalled`). */
const near: Schema = { type: "object", properties: { type: text, dir: { type: "string", enum: ["to", "from"] }, id: text, title, status: text }, required: ["type", "dir", "id"] };
export const RECALL_OUTPUT: Schema = {
  type: "object",
  properties: {
    count: { type: "number" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { id: text, type: text, title, text, status: text, links: { type: "array", items: near }, more_links: { type: "boolean" } },
        required: ["id", "type", "title", "links"],
      },
    },
    next: text,
    missing: texts,
    unknown: texts,
  },
  required: ["count", "items"],
};

/** What `remember` answers (`Remembered`). */
export const REMEMBER_OUTPUT: Schema = { type: "object", properties: { id: text, change: text, replaced: text }, required: ["id", "change"] };

/** What `forget` answers (`Forgot`). */
export const FORGET_OUTPUT: Schema = { type: "object", properties: { id: text, title, status: text, change: text }, required: ["id", "title", "status", "change"] };
