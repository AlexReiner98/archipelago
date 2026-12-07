/**
 * slot: UI composition. See slot.md.
 *
 * Panels are Preact function components (20 Nov 2026). The graph is
 * not drawn with components: it is one scene surface that plugins fill with
 * layers (scene.ts).
 */
import type { JsonSchema } from "./action.ts";
import type { FunctionComponent } from "preact";
import type { Capability, Dispose, Json, PluginId } from "./common.ts";

/**
 * A component: what a plugin puts in a slot. A Preact function component,
 * written with htm so no build step is needed. Every plugin's components run
 * on the one copy of Preact the renderer plugin provides. Unmounting is
 * complete, and hook cleanups are where a component's disposers go.
 */
export type View<P = Record<string, unknown>> = FunctionComponent<P>;

/**
 * - `many`: every fill shows, in config-tree order of the filling plugins
 *   (`byPosition` in common.ts), then the order each plugin filled in.
 * - `one`: the first of those shows. To show another, move its plugin's
 *   entry in the config tree, or disable the one in front.
 */
export type Merge = "many" | "one";

export interface SlotDef {
  /**
   * Dotted, starting with the declaring plugin's id (`harness.node`); the
   * provider refuses a name outside the caller's own. `root` is reserved.
   */
  name: string;
  merge: Merge;
  /** The props every fill receives. */
  props?: JsonSchema;
  doc?: string;
}

export interface FillDef<P = Record<string, unknown>> {
  /** A region (`REGIONS`) or a slot a plugin declared. */
  slot: string;
  /** Unique within the plugin, stable across reloads. */
  name: string;
  /** What a frame shows for it: a tab, a heading. */
  title?: string;
  /**
   * Shown only while `here` matches, every key: a value matches that
   * value, `true` matches any value set. Edition 7.
   */
  when?: Record<string, Json>;
  view: View<P>;
}

export interface FillInfo extends Omit<FillDef, "view"> {
  /** The plugin that filled it, from its context. */
  plugin: PluginId;
}

/** The renderer mounts the fill of `root`: the frame. */
export const ROOT = "root";

/**
 * The six regions of the page (frame.md, edition 7): places with no role.
 * Reserved like `root` and declared by the broker, each `many`. A frame
 * fills `root` and decides how a region's fills share it.
 */
export const REGIONS = ["top", "left", "center", "right", "bottom", "over"] as const;
export type Region = (typeof REGIONS)[number];

/**
 * Where fills show, as config of the broker (edition 7), keyed by
 * `plugin/name`: a region or slot moves the fill there, `"off"` hides it.
 */
export type Arrange = Record<string, string>;

/**
 * A link of the host's own, for the frame to show (frame.md, "The host's
 * links", edition 19): a page the host serves beside the map's, such as
 * the person's account or the host's list of maps. Whoever serves the page
 * gives them as the config `links` of the entry that fills `root`; a frame
 * shows them as plain links, in order, and nothing when there are none.
 */
export interface HostLink {
  /** What the link says. */
  label: string;
  /** A path on the page's own origin (`/account`) or an `https:` or `http:` URL. A frame drops any other. */
  href: string;
  /** A longer line, shown on hover. */
  title?: string;
}

/** The most host links a frame shows; past these it drops the rest. */
export const HOST_LINKS_MAX = 8;

/** A fill's key in `Arrange` and in `here.view`. */
export const fillKey = (f: { plugin: PluginId; name: string }): string => `${f.plugin}/${f.name}`;

/** `slot.declare`. */
export interface SlotDeclare {
  /** Declares a slot, as the calling plugin's. A taken name is refused. */
  declare(def: SlotDef): Dispose;
}

/** `slot.fill`. */
export interface SlotFill {
  /** Fills a slot, as the calling plugin's. A fill for a slot nobody has declared waits, shown nowhere, until one is. */
  fill<P>(def: FillDef<P>): Dispose;
}

/** `slot.read`: what the renderer reads, and a view of the UI's own structure. */
export interface SlotRead {
  /**
   * What shows in a slot now, in order (one entry for `one`): arranged
   * into it, and its `when` matching.
   */
  fills(slot: string): (FillDef & FillInfo)[];
  /**
   * Draws a slot's fills in order, and redraws when they change. The one
   * every plugin and frame uses for a hole in its own UI (edition 7).
   */
  Slot: View<{ name: string }>;
  /** Every slot declared now, with the plugin that declared it. */
  slots(): (SlotDef & { plugin: PluginId })[];
  /** Calls `on` when a slot's fills change, `when` included. */
  watch(slot: string, on: () => void): Dispose;
}

/**
 * `slot.arrange` (edition 8): an `Arrange` laid over the broker's config
 * while the caller holds it, so a view can move fills without the page
 * reloading. Layers stack in the order they were laid; a later one wins
 * for a key. Disposing it takes it back, and every slot it touched redraws.
 */
export interface SlotArrange {
  lay(arrange: Arrange): Dispose;
}

export interface Capabilities {
  "slot.declare": SlotDeclare;
  "slot.fill": SlotFill;
  "slot.read": SlotRead;
  "slot.arrange": SlotArrange;
}

export const capabilities: Capability[] = [
  { key: "slot.declare", since: 1, doc: "Declares a place in the UI that plugins can fill." },
  { key: "slot.fill", since: 1, doc: "Puts a component in a slot." },
  { key: "slot.read", since: 1, doc: "What fills each slot now, in order, and when that changes; the shared Slot." },
  { key: "slot.arrange", since: 8, doc: "Lays an arrange over the broker's config while held: fills move without a reload." },
];
