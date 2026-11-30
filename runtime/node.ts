/**
 * The Node host: a runtime, a loader over file URLs, and HMR.
 *
 * A resolve hook (`module.registerHooks`) records every import into the
 * module graph and puts each changed module's version into its URL, so a
 * re-import evaluates the changed modules and their importers afresh while
 * everything else stays shared. A watcher (watch.ts) reports changed files.
 */
import { realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Runtime } from "./core.ts";
import { ModuleGraph, Reloads } from "./hmr.ts";
import { Loader, type Entry } from "./loader.ts";
import { watchDirs, type Watching } from "./watch.ts";

const strip = (url: string) => url.split("?")[0]!;

/**
 * This repository's package name, as a plugin folder imports it
 * (runtime/folders.ts): always this checkout, whatever the folder's own
 * node_modules holds, so the folder and the plugins here share one copy of
 * every module.
 */
const PACKAGE = "archipelago/";
const ROOT = new URL("../", import.meta.url).href;

/** The one graph of this process: hooks are process-wide. */
export const graph = new ModuleGraph();
let hooked = false;

function hook(): void {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      const target = specifier.startsWith(PACKAGE) ? new URL(specifier.slice(PACKAGE.length), ROOT).href : specifier;
      let r: ReturnType<typeof next>;
      try {
        r = next(target, context);
      } catch (error) {
        // A file that isn't there yet: adding it reloads what imports it.
        if (/^(\.{1,2}\/|file:)/.test(target) && context.parentURL?.startsWith("file:")) graph.record(strip(context.parentURL), strip(new URL(target, context.parentURL).href));
        throw error;
      }
      if (!r.url.startsWith("file:")) return r;
      const url = strip(r.url);
      if (context.parentURL?.startsWith("file:")) graph.record(strip(context.parentURL), url);
      return { ...r, url: graph.versioned(url) };
    },
  });
}

/** The runtime's own modules: a change to one needs a restart. */
const RUNTIME = strip(new URL("./", import.meta.url).href);
export const declinedByDefault = (url: string) => url.startsWith(RUNTIME) || url.includes("/node_modules/");

export interface NodeHostOptions {
  /** The config tree. */
  tree: Entry[];
  /** What entry urls resolve against: a directory's file URL, ending in `/`. */
  base: string;
  /** The directories to watch for changes; HMR is off without any. */
  watch?: string | string[];
  /** Told when one of them isn't watched, and why. */
  onUnwatched?: (dir: string, why: string) => void;
  declined?: (url: string) => boolean;
  /** Told what each change did. */
  onReload?: (result: HotResult) => void;
}

export interface HotResult {
  changed: string[];
  reloaded: string[];
  /** Declined modules the change reached: a restart is needed for them. */
  restart: string[];
  error?: unknown;
}

export class NodeHost {
  readonly runtime = new Runtime();
  readonly loader: Loader;
  readonly reloads: Reloads;
  private watching?: Watching;
  /** The entries in a linked folder, and the file each is: the graph knows the file. */
  private links = new Map<string, string>();
  private options: NodeHostOptions;

  constructor(options: NodeHostOptions) {
    hook();
    this.options = options;
    this.loader = new Loader(this.runtime, {
      base: options.base,
      import: (url) => {
        this.follow(strip(url));
        return import(graph.versioned(strip(url)));
      },
    });
    this.reloads = new Reloads(this.loader);
  }

  private follow(url: string): void {
    if (!url.startsWith("file:")) return;
    try {
      const real = pathToFileURL(realpathSync(fileURLToPath(url))).href;
      if (real !== url) this.links.set(url, real);
    } catch {
      // Not there: its import says so.
    }
  }

  async start(): Promise<this> {
    // A host starts from the files as they are now, not from instances an
    // earlier host in this process left in Node's cache.
    const declined = this.options.declined ?? declinedByDefault;
    graph.bump(graph.modules().filter((u) => !declined(u)));
    await this.loader.apply(this.options.tree);
    const dirs = [this.options.watch ?? []].flat();
    if (dirs.length) {
      this.watching = watchDirs(dirs, {
        key: (_at, _path, file) => {
          const url = pathToFileURL(file).href;
          return graph.has(url) ? url : undefined;
        },
        changed: (files) => void this.hot(files),
        failed: this.options.onUnwatched,
      });
    }
    return this;
  }

  /**
   * Hot-reloads after `files` changed (file URLs or paths): the modules the
   * change reaches get new versions, and the entries built on them are
   * rebuilt (Algorithms 8 to 10).
   */
  async hot(files: Iterable<string>): Promise<HotResult> {
    const changed = [...files].map((f) => (f.startsWith("file:") ? f : pathToFileURL(f).href)).filter((u) => graph.has(u));
    const { accepted, declined } = graph.classify(changed, this.options.declined ?? declinedByDefault);
    graph.bump(accepted);
    const reached = [...accepted, ...[...this.links].filter(([, real]) => accepted.has(real)).map(([url]) => url)];
    const result: HotResult = { changed, restart: [...declined], ...(await this.reloads.run({ changed, reached, restart: declined })) };
    if (result.error) this.runtime.onError(this.runtime.rootFiber, result.error);
    this.options.onReload?.(result);
    return result;
  }

  /** Why a directory isn't watched; undefined while it is. */
  unwatched(dir: string): string | undefined {
    return this.watching ? this.watching.unwatched(dir) : "hot reload is off";
  }

  async stop(): Promise<void> {
    this.watching?.close();
    await this.loader.apply([]);
  }
}
