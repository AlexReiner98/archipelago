import { DidNotStart, locate, type Loader } from "./loader.ts";

/**
 * The module graph HMR walks (Cordis §5.2.2). Isomorphic: the Node host
 * fills it from a resolve hook, the dev server from the modules it serves.
 *
 * A changed module, and every module that imports one, must be evaluated
 * again for the change to be seen (Algorithm 8). Each such module gets a
 * new version, and the hosts put it in the module's URL (`?v=3`), so the
 * next import is a fresh instance while untouched modules stay shared.
 * Declined modules (the runtime itself, node_modules) are never versioned:
 * a change that reaches one needs a restart, and the host says so.
 */
export class ModuleGraph {
  private imports = new Map<string, Set<string>>();
  private versions = new Map<string, number>();

  /** Records that `from` imports `to`. Both are URLs without a query. */
  record(from: string, to: string): void {
    let set = this.imports.get(from);
    if (!set) this.imports.set(from, (set = new Set()));
    set.add(to);
  }

  /** Replaces what `from` imports (the dev server, as it serves a module again). */
  setImports(from: string, to: Iterable<string>): void {
    this.imports.set(from, new Set(to));
  }

  has(url: string): boolean {
    if (this.imports.has(url)) return true;
    for (const set of this.imports.values()) if (set.has(url)) return true;
    return false;
  }

  /** Every module it knows. */
  modules(): string[] {
    const all = new Set<string>();
    for (const [from, to] of this.imports) {
      all.add(from);
      for (const u of to) all.add(u);
    }
    return [...all];
  }

  version(url: string): number {
    return this.versions.get(url) ?? 0;
  }

  /** The URL to import `url` at now: with its version, if it has one. */
  versioned(url: string): string {
    const v = this.version(url);
    return v ? `${url}${url.includes("?") ? "&" : "?"}v=${v}` : url;
  }

  /**
   * Algorithm 8: what a change reaches. `accepted` is the changed modules
   * and every module that imports one, up to the entries; `declined` is
   * any declined module the change reached, which needs a restart.
   */
  classify(changed: Iterable<string>, declined: (url: string) => boolean) {
    const accepted = new Set<string>();
    const refused = new Set<string>();
    for (const url of changed) (declined(url) ? refused : accepted).add(url);
    for (let progress = true; progress; ) {
      progress = false;
      for (const [from, to] of this.imports) {
        if (accepted.has(from) || refused.has(from)) continue;
        if ([...to].some((u) => accepted.has(u))) {
          (declined(from) ? refused : accepted).add(from);
          progress = true;
        }
      }
    }
    return { accepted, declined: refused };
  }

  /** Gives each module a new version. */
  bump(urls: Iterable<string>): void {
    for (const url of urls) this.versions.set(url, this.version(url) + 1);
  }

  /** Every versioned module and its version. */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.versions);
  }
}

const textOf = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, " ").trim().slice(0, 300);

/** What hot reload has done to a part of the code, such as a plugin folder. */
export interface HotState {
  /** Its last reload: when, and the entries. */
  reloaded?: { time: string; entries: string[] };
  /** What is wrong now, a line each: an old version that still runs, or an entry that didn't start. */
  problems: string[];
}

/**
 * A host's hot reloads, one at a time, and what they did. A change that
 * didn't import, or didn't start, is kept. The next change that reaches any
 * of its modules reloads them all, so a fix in one file doesn't leave
 * another entry on the old version.
 */
export class Reloads {
  private loader: Loader;
  private explain: (error: unknown, urls: Set<string>) => string | Promise<string>;
  private queue: Promise<unknown> = Promise.resolve();
  private failed: { urls: Set<string>; why: string }[] = [];
  private last = new Map<string, { url: string; time: string }>();
  private restart = new Set<string>();

  /** `explain` says why an import failed, where its error doesn't (a browser's). */
  constructor(loader: Loader, explain: (error: unknown, urls: Set<string>) => string | Promise<string> = textOf) {
    this.loader = loader;
    this.explain = explain;
  }

  /** Reloads the entries among `reached`, after `changed`. `restart` is what needs a restart instead. */
  run(change: { changed: string[]; reached: Iterable<string>; restart?: Iterable<string> }): Promise<{ reloaded: string[]; error?: unknown }> {
    const next = this.queue.then(() => this.reload(change));
    this.queue = next.catch(() => {});
    return next;
  }

  private async reload({ changed, reached, restart = [] }: Parameters<Reloads["run"]>[0]) {
    for (const url of restart) this.restart.add(url);
    const urls = new Set(reached);
    const owed = this.failed.filter((f) => [...f.urls].some((u) => urls.has(u)));
    for (const f of owed) for (const u of f.urls) urls.add(u);
    if (!urls.size) return { reloaded: [] };
    try {
      const reloaded = await this.loader.reload(urls);
      const time = new Date().toISOString();
      for (const id of reloaded) this.last.set(id, { url: this.urlOf(id), time });
      this.failed = this.failed.filter((f) => !owed.includes(f));
      return { reloaded };
    } catch (error) {
      const names = changed.map((u) => decodeURIComponent(u.split("/").pop()!)).join(", ");
      const why = `${names} changed, but it didn't ${error instanceof DidNotStart ? `start (${textOf(error)})` : `import (${await this.explain(error, urls)})`}`;
      this.failed = [...this.failed.filter((f) => !owed.includes(f)), { urls, why }];
      return { reloaded: [], error };
    }
  }

  private urlOf(id: string): string {
    const at = locate(this.loader.tree, id);
    const plugin = at?.list[at.index]!.plugin;
    return plugin ? this.loader.url(plugin) : "";
  }

  /** What reloading has done to the modules `inside` says are part of something. */
  state(inside: (url: string) => boolean): HotState {
    const last = [...this.last].filter(([, l]) => inside(l.url));
    const time = last.map(([, l]) => l.time).sort().pop();
    const failed = this.failed.filter((f) => [...f.urls].some(inside));
    const down = this.loader.status().map((s) => ({ ...s, url: this.urlOf(s.id) })).filter((s) => s.state === "failed" && inside(s.url));
    const restart = [...this.restart].filter(inside).map((u) => decodeURIComponent(u.split("/").pop()!));
    return {
      ...(time ? { reloaded: { time, entries: last.filter(([, l]) => l.time === time).map(([id]) => id) } } : {}),
      problems: [
        // One that isn't running has no old version, and the reason it gave is from before this change.
        ...failed.map((f) => `${down.some((s) => f.urls.has(s.url)) ? "not reloaded" : "kept the old version"}: ${f.why}`),
        ...down.map((s) => (failed.some((f) => f.urls.has(s.url)) ? `${s.id} isn't running` : `${s.id} didn't start (${textOf(s.error)})`)),
        ...(restart.length ? [`${restart.join(", ")} changed: restart to run it`] : []),
      ],
    };
  }
}
