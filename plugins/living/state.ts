/** What the living plugin's two halves say to each other. Types only, and the names both use. */
import type { Dispose } from "../../spec/common.ts";
import type { ManifestEntry } from "./code.ts";

/** The key the bridge serves to the page. */
export const PAGES = "living.pages";
/** Where the page server serves the copies (runtime/serve.ts). */
export const SERVED = "/ext/@living/";

/** A version, and what a page loads of it. */
export interface Version {
  version: string;
  page: ManifestEntry[];
}

/**
 * - `checking`: pages fetch `next` without starting it.
 * - `away`: pages put the plugin away, then the server swaps.
 * - `trying`: pages start `load`; the server goes back if one can't.
 * - `steady`: pages run `load`, or nothing.
 */
export type Phase = "checking" | "away" | "trying" | "steady";

export interface PluginState {
  name: string;
  phase: Phase;
  /** Goes up with each switch, across restarts too. */
  n: number;
  /** What pages run now. */
  load?: Version;
  /** What they fetch, while checking. */
  next?: Version;
  /** The version the server runs. */
  running?: string;
  /** The version on the map. */
  map?: string;
  /** Its files on the map. */
  files: string[];
  /** Why the map's version isn't the one that runs. */
  error?: string;
  /** The map's version wasn't saved on this computer: a person can allow it. */
  elsewhere?: boolean;
  /** Just switched: if a view of it can't draw, both sides go back to the version before. */
  trial?: boolean;
  /** A view that couldn't draw once it was kept. */
  view?: string;
  /** The last switch: how long it took from the save, the pages that took part, and those that didn't answer in time. */
  last?: { ms: number; ok: boolean; pages: number; late: number };
  /** The last save still in place: what Undo takes back. */
  undo?: string;
}

/** `living.pages`. */
export interface LivingPages {
  /** Calls `on` with every plugin's state now, and after each change. `loads`: this page runs living code, so switches wait for it. */
  watch(page: string, loads: boolean, on: (states: PluginState[]) => void): Dispose;
  /** A page did its part of switch `n` in `phase`, or why it couldn't. */
  did(page: string, name: string, n: number, phase: Phase, error?: string | null): Promise<void> | void;
  /** A view of this version, on the page, couldn't draw. */
  failed(page: string, name: string, version: string, error: string): Promise<void> | void;
}
