/** Which versioned copy a plugin's code is in. Page side. */
import type { Context } from "../../runtime/core.ts";

/** The path of the module a context's plugin came from, when it is in a versioned copy (under /ext/@…, plugins/living); undefined for any other. */
export function codeOf(from: Context): string | undefined {
  for (let f: Context["fiber"] | null = from.fiber; f; f = f.parent) {
    if (!f.source) continue;
    const path = new URL(f.source, "http://x").pathname;
    return path.startsWith("/ext/@") ? path : undefined;
  }
  return undefined;
}
