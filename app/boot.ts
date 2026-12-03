/**
 * The app, page side: the browser runtime, started with the config tree the
 * server chooses (app/page-tree.ts `pageTree`, at `/app/tree.json`). The bridge
 * provides the server's capabilities here; the style, renderer, here, frame, views (the picker),
 * harness, activity, history (the Then view: what changed between two points in the log), find, command, field (home), connect (a new map's first step), serving (which map, commit and checkout, in the header), sync (what the map syncs with, in the header), item, docs (the Plugins view), guide (the Guide), graph-scope (how each plugin reads the map) and switch (its on/off switches) plugins make the page. The bridge is two ports above the page
 * (5180 serves the page and 5182 the bridge, 5280 and 5282 for dev), or at
 * `/bridge/` on the page's own origin when a host in front serves both. `host` is on window, so a plugin can be turned
 * off from the console: `host.loader.edit(t => (t.find(e => e.id === "harness").disabled = true, t))`.
 */
import type { PageHot } from "../plugins/serving/view.ts";
import { startBrowser, type BrowserHost } from "../runtime/browser.ts";
import type { Entry } from "../runtime/loader.ts";
import { pageTree } from "./page-tree.ts";

/**
 * Where the bridge is: at `/bridge/` on the page's origin when a host serves
 * both there (it answers `caps`); where the dev server's `/bridge/caps`
 * says (`{ at }`, runtime/serve.ts); else two ports above the page.
 */
async function bridgeUrl(): Promise<string> {
  const same = new URL("/bridge/", location.href).href;
  try {
    const r = await fetch(same + "caps");
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) {
      const at = ((await r.json()) as { at?: unknown }).at;
      return typeof at === "string" ? at : same;
    }
  } catch {
    // Not there: the dev server's own ports.
  }
  return `http://${location.hostname}:${Number(location.port) + 2}/`;
}

/**
 * The page's entries from plugin folders kept outside this repository, as
 * the server lists them at `/app/plugins.json` (runtime/folders.ts): after
 * the ones here, in the folders' order. None when it isn't there.
 */
async function folderEntries(): Promise<Entry[]> {
  try {
    const r = await fetch(new URL("plugins.json", location.href));
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) {
      const list = (await r.json()) as unknown;
      if (Array.isArray(list)) return list as Entry[];
    }
  } catch {
    // A host that serves none.
  }
  return [];
}

/**
 * The page's own entries, as the server chooses them at `/app/tree.json`
 * (app/tree.ts `pageTree`, runtime/serve.ts): a host leaves a page plugin
 * out there by id. Every one of this repository's when it serves no list.
 */
async function pageEntries(): Promise<Entry[]> {
  try {
    const r = await fetch(new URL("tree.json", location.href));
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) {
      const list = (await r.json()) as unknown;
      if (Array.isArray(list)) return list as Entry[];
    }
  } catch {
    // A host that serves none: the page's own list.
  }
  return pageTree();
}

/** What hot reload did in this page, for the Plugins view (plugins/serving). */
const asked = new Set<() => void>();
let started: BrowserHost | undefined;
const bridge = await bridgeUrl();
const hot: PageHot = {
  folder: (name) => {
    const at = new URL(`/ext/${name}/`, location.href).href;
    return started?.reloads.state((url) => url.startsWith(at)) ?? { problems: [] };
  },
  watch: (on) => {
    asked.add(on);
    return () => void asked.delete(on);
  },
};

// The page's own entries, as the server chose them, with what only the page knows, then the plugin folders'.
const tree = (await pageEntries()).map((e): Entry => {
  if (e.plugin === "plugins/bridge/client.ts") return { ...e, config: { ...(e.config as object), url: bridge } };
  if (e.plugin === "plugins/serving/view.ts") return { ...e, config: { ...(e.config as object), hot } };
  return e;
});
// A box host calls the map through the bridge, as its plugin (plugins/box).
const folder = (await folderEntries()).map((e): Entry =>
  e.plugin === "plugins/box/host.ts" ? { ...e, config: { ...(e.config as object), bridge } } : e,
);
const host = await startBrowser({
  base: new URL("../", location.href).href,
  tree: [...tree, ...folder],
});
started = host;
host.onHot = () => asked.forEach((on) => on());
host.runtime.onError = (fiber, error) => console.error(`[${fiber.plugin.id}]`, error);
(globalThis as { host?: unknown }).host = host;
