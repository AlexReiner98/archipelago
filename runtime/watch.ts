/**
 * Watches directories for hot reload: the Node host's (node.ts) and the
 * page server's (serve.ts).
 *
 * - A directory inside another that is watched has no watcher of its own,
 *   so one edit is one change. Its changes are still named from each.
 * - Nothing under `node_modules` or `.git` is looked at.
 * - Only a file that was written, replaced, made or removed is a change.
 *   Windows reports one that was only read too, as its access time moves.
 *   So each file's write time, size and number are kept from before the
 *   watching starts, and what leaves them the same isn't a change. A file
 *   in a folder whose name starts with a dot (agents' worktrees, say) is
 *   kept from its first report on, which is a change.
 * - A directory that can't be watched, or is moved or removed, is said once
 *   (`failed`), and the others go on. It isn't watched again until a
 *   restart: what changed meanwhile is unknown.
 *
 * Node only.
 */
import { readdirSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface WatchOptions {
  /**
   * What to call a changed file, or undefined to leave it out. `at` is its
   * directory's index, `path` its path from there with `/`, and `file` the
   * whole path, with the directory's links followed, as Node names a module.
   */
  key(at: number, path: string, file: string): string | undefined;
  /** Told what changed, once it has been quiet for a moment. */
  changed(keys: Set<string>): void;
  /** Told when a directory isn't watched, and why. */
  failed?(dir: string, why: string): void;
}

export interface Watching {
  /** Why a directory isn't watched; undefined while it is. */
  unwatched(dir: string): string | undefined;
  close(): void;
}

/** How often each directory is looked for: not every system says that one has gone. */
const LOOK_MS = 2000;
const QUIET_MS = 50;

interface Place {
  dir: string;
  at: number;
  real: string;
  /** Which directory it is, so another put in its place isn't taken for it. */
  id: string;
  why?: string;
}

const idOf = (dir: string) => {
  const s = statSync(dir, { bigint: true });
  if (!s.isDirectory()) throw new Error("it isn't a folder");
  return `${s.dev}:${s.ino}`;
};

/** What changes when a file is written or another takes its place, and not when it is read; undefined when it isn't there. */
const stampOf = (file: string): string | undefined => {
  try {
    const s = statSync(file, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    return undefined;
  }
};

/** Not looked at, whatever is in them. */
const IGNORED = new Set(["node_modules", ".git"]);

/** Either case will do on Windows. */
const fold = (file: string) => (process.platform === "win32" ? file.toLowerCase() : file);

/** `file`'s path from `dir`, or undefined when it is outside. Either case will do on Windows. */
const within = (dir: string, file: string): string | undefined => {
  const path = relative(dir, file);
  return path === ".." || path.startsWith(".." + sep) || isAbsolute(path) ? undefined : path;
};

export function watchDirs(dirs: string[], options: WatchOptions): Watching {
  const groups = new Map<Place, { watcher: FSWatcher; places: Place[] }>();
  let pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  /** Each file as it was last seen, by its folded path; undefined when it wasn't there. */
  const stamps = new Map<string, string | undefined>();

  /** Keeps every file in a directory as it is now. */
  const keep = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // Gone, or it can't be read: its files' first reports are changes.
      return;
    }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name) && !e.name.startsWith(".")) keep(path);
      } else if (e.isFile()) stamps.set(fold(path), stampOf(path));
    }
  };

  /** Whether a file isn't as it was last seen. One never seen, or not there, always is. */
  const written = (file: string) => {
    const at = fold(file);
    const was = stamps.get(at);
    const now = stampOf(file);
    stamps.set(at, now);
    return now === undefined || now !== was;
  };

  const fail = (place: Place, why: string) => {
    if (place.why) return;
    place.why = why;
    options.failed?.(place.dir, why);
  };

  const places = dirs.map((dir, at): Place => {
    const place: Place = { dir, at, real: resolve(dir), id: "" };
    try {
      place.real = realpathSync(place.real);
      place.id = idOf(place.real);
    } catch (e) {
      fail(place, (e as NodeJS.ErrnoException).code === "ENOENT" ? "the folder isn't there" : (e as Error).message);
    }
    return place;
  });

  const seen = (group: Place[], file: string) => {
    const named = group.flatMap((p) => {
      const path = p.why ? undefined : within(p.real, file)?.replaceAll(sep, "/");
      return path && !path.split("/").some((part) => IGNORED.has(part)) ? [{ p, path }] : [];
    });
    // Looked at once for them all, asked for or not: one asked for later is known as it was then.
    if (!named.length || !written(file)) return;
    for (const { p, path } of named) {
      const key = options.key(p.at, path, join(p.real, path));
      if (key === undefined) continue;
      // Only what is asked for starts the wait, so a busy file elsewhere never holds an edit back.
      pending.add(key);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const keys = pending;
        pending = new Set();
        options.changed(keys);
      }, QUIET_MS);
    }
  };

  /** Watches each place that no other holds, for those inside it too. */
  const start = (some: Place[]) => {
    if (closed) return;
    const left = some.filter((p) => !p.why).sort((a, b) => a.real.length - b.real.length);
    while (left.length) {
      const top = left.shift()!;
      const inside = left.filter((p) => within(top.real, p.real) !== undefined);
      const group = [top, ...inside];
      try {
        const watcher = watch(top.real, { recursive: true });
        groups.set(top, { watcher, places: group });
        watcher.on("change", (_event, name) => name && seen(group, join(top.real, String(name))));
        watcher.on("error", (e: NodeJS.ErrnoException) => {
          look();
          // A folder inside that went while it was being read: the rest is watched still.
          if (!top.why && e.code !== "ENOENT") fail(top, e.message);
          regroup();
        });
        for (const p of inside) left.splice(left.indexOf(p), 1);
      } catch (e) {
        fail(top, (e as Error).message);
      }
    }
  };

  /** What was inside a directory no longer watched gets its own watcher. */
  const regroup = () => {
    for (const [top, group] of [...groups]) {
      if (!top.why) continue;
      groups.delete(top);
      group.watcher.close();
      start(group.places);
    }
  };

  /** Finds the directories that have gone. */
  const look = () => {
    for (const p of places) {
      if (p.why) continue;
      try {
        if (idOf(p.real) === p.id) continue;
      } catch {
        // Gone, or going.
      }
      fail(p, "the folder was moved or removed");
    }
  };

  // Before any watcher: a write in between is never taken for how a file was.
  for (const p of places) if (!p.why) keep(p.real);
  start(places);
  const looking = setInterval(() => (look(), regroup()), LOOK_MS);
  looking.unref();

  return {
    unwatched: (dir) => {
      const place = places.find((p) => p.dir === dir);
      return place ? place.why : "it isn't one of those watched";
    },
    close: () => {
      closed = true;
      clearInterval(looking);
      clearTimeout(timer);
      for (const { watcher } of groups.values()) watcher.close();
      groups.clear();
    },
  };
}
