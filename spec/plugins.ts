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
  /**
   * `{ name }` → `Given`: fetches it again from the source it was given from and starts it again, at the newest
   * version what runs it reported (`newest`), pinned as `version`. It never changes the source. Undo goes back to the
   * version before. An agent may do it as a person may: whoever may change the plugin's item.
   */
  reload: "plugins.reload",
  /**
   * `{ name, follow }` → `Given`: from a repository, follow its default branch (what runs it reloads it to each newer
   * version by itself, `update`), or stay on the version that runs (pinned as `version`). Undo takes it back.
   */
  follow: "plugins.follow",
  /** `{ name }` → `Given`: takes it off; what it added goes with it. */
  remove: "plugins.remove",
  /** `StateInput` → `Given`: whatever runs it says how it is going. */
  state: "plugins.state",
  /** `{ limit?, after? }` → `GivenPage`: the plugins given, a page at a time. Writes nothing. */
  list: "plugins.list",
} as const;

/**
 * One version of a plugin's code, as what runs it says: a repository's commit. `id` is the commit's full hash
 * (`VERSION_ID`); `at`, when it was made (ISO 8601); `words`, its first line, for a person (at most 120 characters).
 */
export interface Version {
  id: string;
  at?: string;
  words?: string;
}

/** A version's id: a commit's hash, 7 to 64 hexadecimal digits, lowercase. */
export const VERSION_ID = /^[0-9a-f]{7,64}$/;

/** A version as a person reads it: its first 7 digits. */
export const shortVersion = (id: string): string => id.slice(0, 7);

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
  /** The version a reload pinned it to (the item's `version`); absent, never reloaded at a known version. */
  version?: string;
  /**
   * The version what runs it should fetch for this generation: `version`, else the one it said ran at this generation
   * (an undo back to a generation before any pin). Absent: the source's newest.
   */
  want?: string;
  /** The version that runs, as what runs it said for this generation. */
  runs?: Version;
  /** The newest version at its source, as what runs it last checked. */
  newest?: Version;
  /** The source has a newer version than the one that runs (or is wanted): a reload fetches it. */
  newer?: boolean;
  /**
   * From a repository: it follows its source's default branch (the item has no `follow: false`). What runs it reloads
   * it to each newer version by itself; false, it stays on its version until a person reloads it.
   */
  follow?: boolean;
  /**
   * What runs it should reload it now (`plugins.reload`, as itself): it follows, it is on, the source has a newer
   * version not older than the one that runs, and no undo went back from that version (`passed`).
   */
  update?: boolean;
}

/** `plugins.state`'s input: for one generation; a word for an older one is refused. */
export interface StateInput {
  name: string;
  generation: number;
  state: State;
  detail?: string;
  go?: string;
  goWords?: string;
  /** The version that runs for this generation. */
  runs?: Version;
  /** The newest version at its source, as last checked. */
  newest?: Version;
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
  { term: "follow", doc: "A plugin given from a repository follows its default branch: what runs the map reloads it to each newer version by itself, unless a person keeps it on its version.", since: 21 },
  { term: "plugin version", doc: "One version of a plugin given's code, a repository's commit: the one that runs, the newest at its source, and the one a reload pinned it to.", since: 21 },
];
