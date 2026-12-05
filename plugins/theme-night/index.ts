/**
 * Night: near black with thin lines and a bright orange accent, a blue
 * second; flat, no shadow or blur. By day it turns to clean white panels
 * on a light grey, the same orange a shade deeper to read on white.
 */
import { theme, type Seeds } from "../style/theme.ts";

/** Its values, for the tests and to copy. */
export const SEEDS: Seeds = {
  accent: 45,
  grey: 0,
  // The Landscape's six hues: clear, leaving orange to the accent. The style makes each readable on this theme's background.
  hues: { angles: [250, 135, 90, 300, 185, 350], chroma: 0.14 },
  both: {
    radius: "12px",
    "radius-control": "8px",
    bold: "650",
  },
  light: {
    bg: "#f5f5f6",
    panel: "#ffffff",
    line: "#e4e4e7",
    fg: "#111113",
    dim: "#66666d",
    lit: "#ffe6d6",
    pick: "#b5430a",
    say: "#b5430a",
    "pick-fg": "#ffffff",
    "accent-2": "#2563eb",
  },
  dark: {
    bg: "#0b0b0c",
    panel: "#131314",
    line: "#242427",
    fg: "#f2f2f3",
    dim: "#8f8f96",
    lit: "#2b1a0f",
    pick: "#ff6a1f",
    say: "#ff6a1f",
    "pick-fg": "#160800",
    "accent-2": "#5b8def",
    chosen: "#26262a",
  },
};

export default theme("theme-night", "Near black with thin lines and a bright orange accent.", SEEDS);
