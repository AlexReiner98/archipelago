/**
 * Made-up data for each state the view is checked in (guide/ui.md, "The
 * check"): `plugins try <this folder> --seed some` opens a map of its own,
 * `try-my-plugin-some`, seeded once through the plugin's own actions. Add a
 * state for each one the view has: `alldone`, `broken`, any name. With no
 * `--seed`, the try map starts empty.
 */
import type { Seed } from "archipelago/sdk/seed.ts";

const NAMES = ["Fern", "Basil", "Monstera", "Aloe", "Pothos", "Snake plant", "Mint", "Ivy"];

/** A few plants, as a person has them. */
export const some: Seed = async (act) => {
  for (const name of NAMES.slice(0, 4)) await act("my-plugin.water", { name });
};

/** Too many: 500 rows, to see the view stay quick and readable. */
export const many: Seed = async (act) => {
  for (let i = 0; i < 500; i++) await act("my-plugin.water", { name: `${NAMES[i % NAMES.length]} ${Math.floor(i / NAMES.length) + 1}` });
};
