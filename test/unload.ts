/**
 * Unloads every tree a test file loaded once its tests end. A plugin left
 * loaded keeps its store open, and an open store holds the process for
 * PGlite's 10 s timer after the last test (runtime/store.ts, idleMemory).
 */
import { after } from "node:test";
import type { Loader } from "../runtime/loader.ts";

const loaders = new Set<Loader>();
after(async () => {
  for (const loader of loaders) await loader.apply([]);
});

/** The loader, unloaded when the file's tests end. */
export function unloadAfter(loader: Loader): Loader {
  loaders.add(loader);
  return loader;
}
