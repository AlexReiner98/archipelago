/**
 * Frost: pale frosted-grey panels over a soft grey, raised a little, with a
 * near-black main button. Neutral greys, no accent hue: the picked thing is
 * told by being dark and raised, and the option chosen in a filter by a
 * lit, raised pill. By night the same, inverted.
 */
import { theme, type Seeds } from "../style/theme.ts";

/** Its values, for the tests and to copy. */
export const SEEDS: Seeds = {
  accent: 260,
  grey: 0,
  chroma: 0,
  second: 155,
  // The Landscape's six hues: cool and quiet. The style makes each readable on this theme's background.
  hues: { angles: [250, 25, 145, 85, 310, 195], chroma: 0.11 },
  both: {
    glass: "blur(18px) saturate(1.2)",
    radius: "14px",
    "radius-control": "10px",
  },
  light: {
    bg: "#e8e9eb",
    surface: "linear-gradient(180deg, #eff0f2 0%, #e2e3e6 100%)",
    panel: "rgb(255 255 255 / .58)",
    line: "rgb(20 22 26 / .09)",
    fg: "#1b1c1f",
    dim: "#5d6067",
    lit: "#dcdee2",
    pick: "#1f2024",
    say: "#1f2024",
    "pick-fg": "#ffffff",
    "accent-2": "#3f9f6c",
    chosen: "linear-gradient(180deg, #ffffff 0%, #eef0f2 100%)",
    shadow: "inset 0 1px 0 rgb(255 255 255 / .85), 0 8px 24px rgb(20 22 26 / .08)",
  },
  dark: {
    bg: "#17181a",
    surface: "linear-gradient(180deg, #1c1d20 0%, #131416 100%)",
    panel: "rgb(44 46 50 / .55)",
    line: "rgb(255 255 255 / .08)",
    fg: "#ececee",
    dim: "#a2a5ab",
    lit: "#2c2e33",
    pick: "#f1f1f3",
    say: "#f1f1f3",
    "pick-fg": "#141416",
    "accent-2": "#5cc58f",
    chosen: "linear-gradient(180deg, #3b3d42 0%, #2d2f33 100%)",
    shadow: "inset 0 1px 0 rgb(255 255 255 / .06), 0 10px 28px rgb(0 0 0 / .35)",
  },
};

export default theme("theme-frost", "Frosted grey panels, softly raised, with a near-black main button.", SEEDS);
