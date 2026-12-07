/**
 * The `connection` type: a folder whose Claude Code sessions reported to
 * this map through the hooks connect wrote into it, before #129. Nothing
 * makes one now: a client reaches a map through MCP alone, by the relay
 * (relay/README.md). The type stays defined so that the connections a map
 * already holds, and their history, stay readable.
 */
import type { BaseDef } from "../../spec/types.ts";

export const TYPE = "connection";

export const CONNECTION: BaseDef = {
  name: TYPE,
  doc: "A folder whose Claude Code sessions reported to this map through hooks, before #129. Kept for its history; nothing makes one now.",
  statuses: { open: ["on"], closed: ["off"] },
  fields: { folder: { kind: "text", doc: "The folder, as the server's machine named it." } },
};
