/**
 * plugins: the plugins a map was given from the map itself, in the Plugins
 * view or by an agent. Edition 21, proposed. See plugins.md.
 *
 * A format, not a capability: nothing is injected. Each plugin given is an
 * item of the flavour `plugin` (`FLAVOUR`), and the actions below write it,
 * so every change is a change set with its actor, and undo takes it back.
 * Whatever runs the map follows those items (fetches, starts, stops) and
 * says how each one is going with `plugins.state`.
 */
import type { Term } from "./common.ts";

/** The flavour of a plugin given to the map (base `record`). */
export const FLAVOUR = "plugin";

/** What a map takes plugins from: a folder on its machine, or a repository's address. */
export type Kind = "folder" | "repository";

/** How a plugin given is going, as whatever runs it says. None yet: nothing has picked it up. */
export type State = "installing" | "running" | "failed" | "stopped";
export const STATES: readonly State[] = ["installing", "running", "failed", "stopped"];

/** A plugin's name: lowercase letters, digits and -, 2 to 40 long; its types and actions are `<name>.…`. */
export const PLUGIN_NAME = /^[a-z][a-z0-9-]{1,39}$/;

/** The actions, each registered by the plugin that keeps the items. */
export const ACTIONS = {
  /** `{ from }` → `Given`: gives the map a plugin from a folder or a repository. */
  add: "plugins.add",
  /** `{ name }` → `Given`: fetches or reads it again and starts it again. */
  reload: "plugins.reload",
  /** `{ name }` → `Given`: takes it off; what it added goes with it. */
  remove: "plugins.remove",
  /** `StateInput` → `Given`: whatever runs it says how it is going. */
  state: "plugins.state",
  /** `{ limit?, after? }` → `GivenPage`: the plugins given, a page at a time. Writes nothing. */
  list: "plugins.list",
} as const;

/** A plugin given to the map, as `plugins.list` reads it. */
export interface Given {
  /** Its item. */
  id: string;
  name: string;
  /** The folder or the repository's address it comes from. */
  from: string;
  kind: Kind;
  /** Who gave it: an actor id. */
  by?: string;
  /** Given and not taken off (status `current`); taken off, `superseded`. */
  on: boolean;
  /** One more at every add and reload: what runs it starts again when it moves. */
  generation: number;
  /** How it is going, for this generation; absent, nothing has said yet. */
  state?: State;
  /** Why, in words: what failed, or what it waits for. */
  detail?: string;
  /** Where a person goes to let it go on (a sign-in that reads a private repository): a link the view offers. */
  go?: string;
  /** What the way on is called, short, as its button says it (such as "Give access on GitHub"); absent, "Let it go on". Only with `go`. */
  goWords?: string;
}

/** `plugins.state`'s input: for one generation; a word for an older one is refused. */
export interface StateInput {
  name: string;
  generation: number;
  state: State;
  detail?: string;
  go?: string;
  goWords?: string;
}

/** `plugins.list`'s output: what the map takes plugins from (none: it can't be given any), and a page of them. */
export interface GivenPage {
  kinds: Kind[];
  /** Where to read how to make a plugin for this map, when what runs it says. A path or an https address. */
  help?: string;
  items: Given[];
  next?: string;
}

/** The plugins vocabulary, edition 21. */
export const terms: Term[] = [
  { term: "plugin given", doc: "A plugin the map was given from the map itself, from a folder or a repository: an item of the flavour plugin, which whatever runs the map follows.", since: 21 },
];
