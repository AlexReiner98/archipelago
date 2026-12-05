/**
 * Lavender: a soft lavender and peach glow behind white cards, an orange
 * accent on pill-shaped controls, and violet as the second accent. By night
 * the glow turns to deep plum behind dark cards. The option chosen in a
 * filter is filled orange, like the original's period pills.
 */
import { theme, type Seeds } from "../style/theme.ts";

/** Its values, for the tests and to copy. */
export const SEEDS: Seeds = {
  accent: 45,
  tint: 300,
  // The Landscape's six hues: soft, leaning violet and rose. The style makes each readable on this theme's background.
  hues: { angles: [285, 50, 160, 95, 335, 215], chroma: 0.11 },
  both: {
    radius: "16px",
    "radius-control": "999px",
  },
  light: {
    bg: "#f8f4fb",
    surface: "radial-gradient(60% 50% at 0% 0%, #eedcff 0%, transparent 100%), radial-gradient(55% 50% at 100% 100%, #ffe2d2 0%, transparent 100%), #f8f4fb",
    panel: "#ffffff",
    line: "#ece5f2",
    fg: "#1d1827",
    dim: "#6b6378",
    lit: "#fde6d8",
    pick: "#b4470f",
    say: "#b4470f",
    "pick-fg": "#ffffff",
    "accent-2": "#8b5cf6",
    chosen: "#b4470f",
    "chosen-fg": "#ffffff",
    shadow: "0 10px 30px rgb(110 80 150 / .10)",
  },
  dark: {
    bg: "#18151d",
    surface: "radial-gradient(60% 50% at 0% 0%, #2f2240 0%, transparent 100%), radial-gradient(55% 50% at 100% 100%, #3a2219 0%, transparent 100%), #18151d",
    panel: "#221e29",
    line: "#332d3c",
    fg: "#f2eff6",
    dim: "#aba3b8",
    lit: "#3b2416",
    pick: "#ff8b4d",
    say: "#ff8b4d",
    "pick-fg": "#1c0e05",
    "accent-2": "#a78bfa",
    chosen: "#ff8b4d",
    "chosen-fg": "#1c0e05",
    shadow: "0 10px 30px rgb(0 0 0 / .35)",
  },
};

export default theme("theme-lavender", "A soft lavender glow behind white cards, with orange pills and a violet second.", SEEDS);
