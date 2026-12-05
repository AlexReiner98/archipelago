/**
 * Prism: a deep colour wash behind the page and near-black panels on it,
 * rounded like pills, with a warm orange accent and a yellow second. The
 * same by day and by night: the panels are dark either way, and the wash
 * is dimmed most at the top, where the page's own words sit on it.
 */
import { theme, type Seeds } from "../style/theme.ts";

const look = {
  bg: "#121216",
  surface:
    "linear-gradient(180deg, rgb(12 12 16 / .74) 0%, rgb(12 12 16 / .5) 45%, rgb(12 12 16 / .22) 100%), linear-gradient(135deg, #ff7a59 0%, #ffc46b 22%, #74dbbd 48%, #6f9dff 74%, #c084fc 100%)",
  panel: "rgb(10 10 13 / .86)",
  line: "rgb(255 255 255 / .1)",
  fg: "#f5f5f7",
  dim: "#b4b4bd",
  lit: "#3a2418",
  pick: "#ff7a45",
  say: "#ff7a45",
  "pick-fg": "#1a0b04",
  "accent-2": "#f2dc4b",
  control: "rgb(10 10 13 / .86)",
  chosen: "#f5f5f7",
  "chosen-fg": "#121216",
};

/** Its values, for the tests and to copy. */
export const SEEDS: Seeds = {
  accent: 45,
  // The Landscape's six hues: vivid. The style makes each readable on this theme's background.
  hues: { angles: [255, 20, 145, 90, 325, 195], chroma: 0.17 },
  both: {
    shadow: "0 12px 32px rgb(0 0 0 / .35)",
    glass: "blur(10px)",
    radius: "20px",
    "radius-control": "999px",
  },
  light: look,
  dark: look,
};

export default theme("theme-prism", "A deep colour wash behind near-black pill panels, with an orange accent.", SEEDS);
