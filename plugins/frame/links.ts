/**
 * The host's links (spec/frame.md, "The host's links"): the frame's config
 * `links`, as whoever serves the page gives them, read into the ones it
 * shows. A link without a label, or whose href is neither a path on the
 * page's own origin nor an http(s) URL, is dropped, so a config can never
 * put a `javascript:` link or another scheme in the page; past
 * `HOST_LINKS_MAX` the rest are dropped too.
 */
import { HOST_LINKS_MAX, type HostLink } from "../../spec/slot.ts";

/** An href the frame follows: `/path` on this origin (not `//host`), or an http(s) URL. */
export function linkable(href: string): boolean {
  if (href.startsWith("/")) return !href.startsWith("//") && !href.startsWith("/\\");
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** The links the frame shows, from its config's `links`: none when it gives none. */
export function hostLinks(raw: unknown): HostLink[] {
  if (!Array.isArray(raw)) return [];
  const out: HostLink[] = [];
  for (const l of raw) {
    if (out.length >= HOST_LINKS_MAX) break;
    if (!l || typeof l !== "object") continue;
    const { label, href, title } = l as Record<string, unknown>;
    if (typeof label !== "string" || !label.trim() || typeof href !== "string" || !linkable(href.trim())) continue;
    out.push({ label: label.trim(), href: href.trim(), ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}) });
  }
  return out;
}
