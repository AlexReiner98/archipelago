/**
 * The shape of what `get` and `query` answer, as JSON Schema (`outputSchema`
 * in host.ts). The code tool makes its types from these. An item and a link
 * have their own fields beside the fixed ones: `additionalProperties`.
 */
import type { Json } from "../../spec/common.ts";

type Schema = { [key: string]: Json };
const text: Schema = { type: "string" };
const texts: Schema = { type: "array", items: text };
const title: Schema = { type: ["string", "null"] };

/** The item at a link's other end: only its id when it can't be read. */
const end: Schema = { type: "object", properties: { id: text, type: text, title, status: text }, required: ["id"] };

export const GET_OUTPUT: Schema = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: text,
          type: text,
          base: text,
          links: {
            type: "array",
            items: { type: "object", properties: { id: text, type: text, to: end, from: end }, required: ["id", "type"], additionalProperties: true },
          },
          more_links: { type: "boolean" },
        },
        required: ["id", "type"],
        additionalProperties: true,
      },
    },
    missing: texts,
  },
  required: ["items"],
};

export const QUERY_OUTPUT: Schema = {
  type: "object",
  properties: {
    items: { type: "array", items: { type: "object", properties: { id: text, type: text, title, status: text }, required: ["id", "type", "title"] } },
    links: { type: "array", items: { type: "object", properties: { id: text, type: text, from: text, to: text }, required: ["id", "type", "from", "to"] } },
    more: { type: "number" },
    missing: texts,
    empty_by: text,
  },
  required: ["items", "links"],
};
