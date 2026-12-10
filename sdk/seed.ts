/**
 * Made-up data for a plugin's try map (`plugins try <dir> --seed <state>`,
 * sdk/README.md). A plugin folder's `try.ts` exports one function per state
 * the view must be checked in (guide/ui.md, "The check"): `some`, `alldone`,
 * `many` (500 rows), `broken`, any name. Each gets `act`, which runs one of
 * the map's actions as the person at the page, so made-up data goes in the
 * way real data does: through declared actions, with a reason, undoable.
 *
 *   // try.ts
 *   import type { Seed } from "archipelago/sdk/seed.ts";
 *   export const some: Seed = async (act) => {
 *     const { id } = (await act("loans.add", { name: "Tripod 1" })) as { id: string };
 *     await act("loans.lend", { item: id, to: "Pat Lee", due: "2026-12-17" });
 *   };
 *
 * A state's map is its own, `try-<name>-<state>`, seeded once, when it is
 * made: try again and it opens as it was left. Remove it to seed afresh.
 */
import type { ActionInvoke } from "../spec/action.ts";
import type { Json } from "../spec/common.ts";

/** Runs an action; its output, or it throws with the refusal's words. */
export type Act = (action: string, input: Json, reason?: string) => Promise<Json>;
export type Seed = (act: Act) => Promise<void> | void;

/** A seed state's name: letters, digits and "-", so it can end a map's name. */
export const SEED_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** `act` over the map's invoke, as the person at the page, counting what it ran. */
export function actor(invoke: ActionInvoke, state: string): { act: Act; ran: () => number } {
  let ran = 0;
  return {
    act: async (action, input, reason) => {
      const r = await invoke.invoke({ action, input, authority: { of: "human", basis: "plugins try" }, reason: reason ?? `made-up data for the ${state} state` });
      if (!r.ok) throw new Error(`${action} refused: ${r.refused.message}`);
      ran++;
      return r.output;
    },
    ran: () => ran,
  };
}

/** The state's seed from a folder's `try.ts` module, or why there is none. */
export function seedOf(mod: Record<string, unknown>, state: string): Seed {
  const s = mod[state];
  if (typeof s === "function") return s as Seed;
  const have = Object.keys(mod).filter((k) => typeof mod[k] === "function");
  throw new Error(`try.ts has no seed named ${state}${have.length ? `: it has ${have.join(", ")}` : ""}`);
}
