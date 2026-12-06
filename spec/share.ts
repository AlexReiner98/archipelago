/**
 * share: who may see and change what on a map (edition 18, proposed;
 * issue #99). See share.md.
 *
 * You see what's shared with you and everything inside it, and the
 * database enforces it for every person, agent and plugin.
 */
import type { Capability, Id } from "./common.ts";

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

/** `share.can`: what the caller may do with items. */
export interface ShareCan {
  /** For each id, the highest level the caller has, or null where they can't see it. At most LIMIT_MAX ids. */
  can(ids: Id[]): Promise<(Level | null)[]>;
}

export interface Capabilities {
  "share.can": ShareCan;
}

export const capabilities: Capability[] = [{ key: "share.can", since: 18, doc: "The highest level the caller has on each item: see, add, edit, share, or none." }];
