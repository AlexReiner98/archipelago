/**
 * share: who may see and change what on a map (edition 18, proposed;
 * issue #99; roles, edition 20, issue #118). See share.md.
 *
 * You see what's shared with you and everything inside it, and the
 * database enforces it for every person, agent and plugin. A role grants
 * its members what they may see and do, under conditions.
 */
import type { Capability, Id, Json } from "./common.ts";

/** What a share lets someone do with an item and everything part of it, each including the ones before it. */
export type Level = "see" | "add" | "edit" | "share";

/** The levels in order, lowest first. */
export const LEVELS: readonly Level[] = ["see", "add", "edit", "share"];

/** The links the model is made of: kinds of link on the map, written through the share plugin's actions. */
export const LINKS = {
  /** item → person, agent or group, with `can` (a Level): they may do that with it and every part of it. */
  sharedWith: "shared_with",
  /** actor → group: in the group, and so in everything shared with it. Groups nest. */
  memberOf: "member_of",
  /** agent → person, with `can` and `until`: has that person's rights, narrowed by them, never more. */
  actsFor: "acts_for",
  /** part → whole: a share of the whole reaches the part. */
  partOf: "part_of",
} as const;

/** The kinds of item roles are made of (edition 20): a role is an actor its members join with `member_of`, as a group. */
export const KINDS = {
  /** An actor of this flavour grants its members what its `grants` say. Roles nest, as groups do. */
  role: "role",
  /** A group of people and agents: what is shared with it is shared with each. */
  group: "group",
} as const;

/** A test in a condition (edition 20): equal, not equal, the four comparisons, one of a list. */
export type Op = "=" | "!=" | "<" | "<=" | ">" | ">=" | "in";
export const OPS: readonly Op[] = ["=", "!=", "<", "<=", ">", ">=", "in"];

/**
 * A condition on fields (edition 20), every key of which must hold:
 * `{ "amount": { "<": 10000 }, "status": "draft", "maker": "$me" }`. A key
 * names a field of the item; on acting also `input.<name>`, a field of the
 * action's input, and on acting and writing `links.<type>`, how many links of
 * that type lead from the item, and `$check`, conditions plugins registered
 * in code. A value is a literal, a list (for `in`), `$me` or `$my.<field>`.
 * On seeing, a condition names the item's own fields only.
 */
export type When = { [key: string]: Json };

/**
 * What a role grants (edition 20). `can` is a level (`see`, `add`, `edit`,
 * `share`) or an action, by name or a prefix ending in `*` (`books.approve`,
 * `sync.*`). `on` is one item and everything part of it, or every item of a
 * kind; a level needs one, an action may narrow its target with it. `when`
 * must hold of the item, or of the action's input and target.
 */
export interface Grant {
  can: string;
  on?: { item: Id } | { kind: string };
  when?: When;
}

/** `share.can`: what the caller may do with items. */
export interface ShareCan {
  /** For each id, the highest level the caller has, or null where they can't see it. At most LIMIT_MAX ids. */
  can(ids: Id[]): Promise<(Level | null)[]>;
}

export interface Capabilities {
  "share.can": ShareCan;
}

export const capabilities: Capability[] = [{ key: "share.can", since: 18, doc: "The highest level the caller has on each item: see, add, edit, share, or none." }];
