/**
 * The plugin folders' entries on an open page, kept as the server lists them
 * at `/app/plugins.json` (runtime/folders.ts). app/boot.ts starts the page
 * with them, then asks again (`check`) when the page server says something
 * changed, when the page is shown again, and every few seconds while it is
 * shown: a host can change the list while a page is open (a box plugin
 * updated, say), and its views come and go without a reload.
 *
 * A change is one `loader.entries` swap (spec/loader.md): only the entries
 * that changed or are new load, the ones gone unload, and each old one
 * unloads before its new one starts, so its fills go before the new ones come.
 */
import type { EntryPut, EntrySwap, SwapResult } from "../spec/loader.ts";
import type { Entry } from "../runtime/loader.ts";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What turns the folders' list `was` into `next`, or undefined when they are
 * the same. `tree` is the page's tree now: an entry a person turned off or on
 * since (its `disabled` differs from `was`) keeps that, and the page plugin
 * lays the rest of their changes over the template again (plugins/page).
 */
export function folderSwap(was: Entry[], next: Entry[], tree: Entry[]): EntrySwap | undefined {
  const before = new Map(was.map((e) => [e.id, e] as const));
  const ids = new Set(next.map((e) => e.id));
  const now = new Map(tree.map((e) => [e.id, e] as const));
  const put: EntryPut[] = [];
  for (const e of next) {
    const old = before.get(e.id);
    if (old && same(old, e)) continue;
    const running = now.get(e.id);
    const kept = old && running && running.disabled !== old.disabled;
    const disabled = kept ? running.disabled : e.disabled;
    const { disabled: _, ...rest } = e;
    put.push({ template: e, now: disabled === undefined ? rest : { ...rest, disabled } });
  }
  const remove = was.filter((e) => !ids.has(e.id)).map((e) => e.id);
  if (!put.length && !remove.length) return undefined;
  return { ...(put.length ? { put } : {}), ...(remove.length ? { remove } : {}) };
}

export interface FolderFollower {
  /** Reads the list again and applies what changed. One at a time: asked while one runs, it runs once more after. */
  check(): Promise<void>;
}

/**
 * Follows the folders' entries from `first`, the list the page started with.
 * `read` gives the list now, or undefined when it can't be read: then
 * nothing changes, since a page that lost its server for a moment keeps
 * its plugins. A list that fails to swap is said once (`onError`) and not
 * tried again until it changes.
 */
export function followFolders(options: {
  /** The page's tree now, and `loader.entries`' swap. */
  loader: { tree(): Entry[]; swap(change: EntrySwap): Promise<SwapResult> };
  first: Entry[];
  read: () => Promise<Entry[] | undefined>;
  onError?: (message: string) => void;
}): FolderFollower {
  let was = options.first;
  let failed = "";
  let running: Promise<void> | undefined;
  let again = false;
  const once = async () => {
    const next = await options.read();
    if (!next) return;
    const key = JSON.stringify(next);
    if (key === failed) return;
    const change = folderSwap(was, next, options.loader.tree());
    if (!change) return;
    const result: SwapResult = await options.loader.swap(change);
    if (result.ok) {
      was = next;
      failed = "";
    } else {
      failed = key;
      options.onError?.(`plugin folders: the page kept what it had (${result.at}: ${result.message})`);
    }
  };
  const check = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await once();
        } while (again);
      } catch (err) {
        options.onError?.(`plugin folders: ${(err as Error)?.message ?? String(err)}`);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  return { check };
}
