/**
 * Which fill the center shows. The one `here.view` names; else, once the
 * page has waited for a view to be picked (or for the named one's pack to
 * load), the first. While it waits, none: a stand-in drawn for a moment
 * before the view arrives is a flash of the wrong page (22 Nov 2026: the
 * Sensory interface showed for a couple of frames before a new map's home).
 */
export function centerOf<F>(fills: F[], key: (f: F) => string, view: string | undefined, waiting: boolean): F | undefined {
  return fills.find((f) => key(f) === view) ?? (waiting ? undefined : fills[0]);
}

/** How long the frame waits for a view at first, in ms: a little past the views pack's own wait for a hash's view (3 s). */
export const WAIT_MS = 3500;
