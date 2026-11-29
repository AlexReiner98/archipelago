/**
 * effect: what a plugin does outside the map, declared. See effect.md.
 *
 * A format, not a capability, edition 13: a plugin carries a fixed list of
 * these beside its `about` (`effects` on `Plugin`, runtime/core.ts), so it
 * can be read while the plugin is off. Nothing enforces it.
 */

/** One kind of effect a plugin has outside the map. */
export interface EffectDef {
  /** What it does, in one plain sentence. */
  does: string;
  /** What starts it, in plain words: by itself, after each reply. */
  starts: string;
  /** The plugin's own actions that start it, by name. Absent or empty: no action starts it. */
  actions?: readonly string[];
  /**
   * Whether undoing the change that led to it takes it back. `yes`: all of
   * it, though maybe not at once. `partly`: `note` says what stays. `no`:
   * none of it, or there is no change to undo.
   */
  undo: "yes" | "partly" | "no";
  /** For `partly`, what undo leaves behind. */
  note?: string;
}

/** Whether an action is irreversible, as these effects declare it: one that names it can't be undone. */
export function irreversible(effects: readonly EffectDef[] | undefined, action: string): boolean {
  return (effects ?? []).some((e) => e.undo === "no" && (e.actions ?? []).includes(action));
}
