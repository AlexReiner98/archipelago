/**
 * What a new map is seeded with, as facts for one change set: the Profile
 * builder (on, the workspace's fallback), the wording of its code-made
 * nodes (one node item per voice), its correction node, and where research
 * starts (`source` items about it). Every item is the map's, so words.set rewords
 * them, items.set edits them and history.undo takes the whole seed back.
 */
import type { Fact } from "../../spec/changeset.ts";
import type { Id, Json } from "../../spec/common.ts";
import { CHECK_SEED, CORRECT_SEED, SOURCE_SEED, STARTER, VOICE_SEED } from "./model.ts";

let n = 0;
/** An id like the graph's own: time, a counter, a little randomness. */
export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(n++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 5)}`;

/** A link as facts. */
export const link = (type: string, from: Id, to: Id): Fact[] => {
  const l = newId("l_");
  return [["+", l, "type", type], ["+", l, "from", from], ["+", l, "to", to]];
};

export const PROFILE_NOTE =
  "The profile every new map starts with. Its nodes walk a person through their first sessions, help them make a profile of their own, bring in proven skills and hooks with their sources, and improve it from runs and benchmarks. A profile made with builder.make is part of it, so its guidance still reaches those runs; unlink the part_of to stop it.";

export function seedFacts(): { facts: Fact[]; profile: Id } {
  const profile = newId("i_");
  const facts: Fact[] = [
    ["+", profile, "type", "profile"],
    ["+", profile, "title", "Profile builder"],
    ["+", profile, "status", "on"],
    ["+", profile, "fallback", true],
    ["+", profile, "starter", STARTER],
    ["+", profile, "note", PROFILE_NOTE],
  ];
  for (const v of [...VOICE_SEED, CHECK_SEED]) {
    const id = newId("n_");
    facts.push(["+", id, "type", "node"], ["+", id, "title", v.title], ["+", id, "kind", "instruction"], ["+", id, "at", v.at as Json], ["+", id, "words", v.words], ["+", id, "voice", v.voice]);
    facts.push(...link("in_profile", id, profile));
  }
  const correct = newId("n_");
  facts.push(["+", correct, "type", "node"], ["+", correct, "title", CORRECT_SEED.title], ["+", correct, "kind", CORRECT_SEED.kind], ["+", correct, "at", CORRECT_SEED.at as Json], ["+", correct, "words", CORRECT_SEED.words], ["+", correct, "repeat", CORRECT_SEED.repeat]);
  facts.push(...link("in_profile", correct, profile));
  for (const s of SOURCE_SEED) {
    const id = newId("i_");
    facts.push(["+", id, "type", "source"], ["+", id, "title", s.title], ["+", id, "status", "current"], ["+", id, "url", s.url], ["+", id, "domain", s.domain], ["+", id, "note", s.note]);
    facts.push(...link("about", id, profile));
  }
  return { facts, profile };
}
