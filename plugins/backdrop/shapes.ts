/**
 * Where the backdrop's shapes go: from a seed and a count, the same shapes
 * every time. No DOM here, so it is tested on its own.
 */

/** The backdrop's config (`page.set { plugin: "backdrop", config }`). */
export interface BackdropConfig {
  /** How many shapes, from 1 to 8 (default 4). */
  shapes?: number;
  /** Which shapes: the same seed draws the same ones (default 1). */
  seed?: number;
  /** Whether they drift (default true); never under reduced motion. */
  motion?: boolean;
}

/** Which token a shape is mixed from: `fg` reads as shade, `panel` as light. */
export type Tone = "fg" | "panel";

export interface Shape {
  /** Its centre, in % of the backdrop's width and height. */
  x: number;
  y: number;
  /** Its width, in vmax, and its height as a share of that. */
  size: number;
  aspect: number;
  /** Its turn, in degrees. */
  rotate: number;
  /** How strong its colour is, in % of the token. */
  strength: number;
  tone: Tone;
  /** How far it drifts, in vmax, and how long one way takes, in seconds. */
  dx: number;
  dy: number;
  duration: number;
  /** Where in its drift it starts, in seconds (negative: already under way). */
  delay: number;
}

export const SHAPES = 4;
export const SHAPES_MAX = 8;
export const SEED = 1;

/** The bounds every shape keeps to. */
export const BOUNDS = {
  x: [-10, 110],
  y: [-10, 110],
  size: [35, 75],
  aspect: [0.45, 1],
  rotate: [0, 360],
  strength: [6, 16],
  drift: [-8, 8],
  duration: [40, 90],
} as const;

/** How many shapes: a whole number from 1 to 8; anything else is the default. */
export function count(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return SHAPES;
  return Math.max(1, Math.min(SHAPES_MAX, Math.floor(v)));
}

/** A seeded generator of numbers in [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The shapes for a config: `count(cfg.shapes)` of them, placed by `cfg.seed`.
 * Each takes its slice of the width, so they spread rather than pile up, and
 * shade and light take turns.
 */
export function shapes(cfg: BackdropConfig = {}): Shape[] {
  const n = count(cfg.shapes);
  const seed = typeof cfg.seed === "number" && Number.isFinite(cfg.seed) ? cfg.seed : SEED;
  const r = random(Math.floor(seed * 1000) ^ 0x9e3779b9);
  const span = (b: readonly [number, number]) => b[0] + r() * (b[1] - b[0]);
  const first = r() < 0.5 ? 0 : 1;
  const out: Shape[] = [];
  for (let i = 0; i < n; i++) {
    // A slice of the width each, jittered inside it.
    const [lo, hi] = BOUNDS.x;
    const w = (hi - lo) / n;
    const duration = span(BOUNDS.duration);
    out.push({
      x: round(lo + w * i + r() * w),
      y: round(span(BOUNDS.y)),
      size: round(span(BOUNDS.size)),
      aspect: round(span(BOUNDS.aspect)),
      rotate: round(span(BOUNDS.rotate)),
      strength: round(span(BOUNDS.strength)),
      tone: (i + first) % 2 === 0 ? "fg" : "panel",
      dx: round(span(BOUNDS.drift)),
      dy: round(span(BOUNDS.drift)),
      duration: round(duration),
      delay: round(-r() * duration),
    });
  }
  return out;
}
