/**
 * The views a person can pick, as data: one for each kind of fill in
 * `center` (seeded from the fills, no item needed), and one for each item
 * of the flavour `view`. Which is home, which are pinned, the sections and
 * the search. No page, no graph: Node can test it.
 */
import type { Id, Json } from "../../spec/common.ts";
import type { Arrange } from "../../spec/slot.ts";
import type { FlavourDef } from "../../spec/types.ts";

export const TYPE = "view";
export const HOME = "home";
export const PINNED = "pinned";

/** The flavour: a view is one item holding a whole arrangement. */
export const VIEW: FlavourDef = {
  name: TYPE,
  base: "record",
  doc: "A whole arrangement of the page: what fills center, its settings, and where every other fill goes.",
  trial: false,
  fields: {
    center: { kind: "text", doc: "The fill shown in center, as plugin/name (map/map, views/home)." },
    here: { kind: "json", doc: "Settings: here keys set while it shows ({ \"find.query\": \"in:i_…\" })." },
    arrange: { kind: "json", doc: "Fill (plugin/name) to a region, a slot or \"off\", laid over the page's while it shows." },
    tags: { kind: "text", doc: "Words: home (opens first, tops the list), pinned (next in the list)." },
  },
};

/**
 * Where a view came from, when a plugin added it: the plugin folder (a box's
 * plugin, an app, a folder of one's own) by its name, and its repository
 * when the host says. Absent: the view is built in.
 */
export interface From {
  /** The plugin folder's name (`job-search`). */
  name: string;
  /** The repository it came from (`acme/job-search`), when the host gives it. */
  repo?: string;
  /** The view is a box that compiles WebAssembly (spec/box.md, edition 25): the menu says so. */
  wasm?: true;
  /** The view is a box that gives the person files (spec/box.md, edition 27): the menu says so. */
  download?: true;
  /** The view is a box that opens web links in a new tab (spec/box.md, edition 30): the menu says so. */
  links?: true;
  /** The view is a box: the frame plugin draws it, so what that plugin is for says nothing of this one. */
  box?: true;
}

/** A fill in center, as the slot broker gives it. */
export interface Kind {
  plugin: string;
  name: string;
  title?: string;
}

/** An item as the page's copy of the map holds it. */
export interface Row {
  id: Id;
  type: string;
  fields: Record<string, Json>;
}

export interface View {
  /** The item's id, or for a kind its hash: its plugin, or plugin/name when the plugin has two. */
  id: string;
  title: string;
  /** The center fill, plugin/name. */
  center: string;
  here: Record<string, Json>;
  arrange: Arrange;
  home: boolean;
  pinned: boolean;
  /** Seeded from a fill, not an item. */
  kind: boolean;
  /** What it is part_of: the section it is listed under. */
  section?: { id: Id; title: string };
  /** The plugin that added its center fill; absent when built in. */
  from?: From;
}

export interface Config {
  /** The kind that is home while no view item is tagged home. Default `views`, the plugins' views. */
  home?: string;
  /** Kinds listed next after home, in order. */
  pinned?: string[];
}

const words = (v: Json | undefined) => (typeof v === "string" ? v.toLowerCase().split(/[\s,]+/).filter(Boolean) : []);
const obj = <T>(v: Json | undefined): T => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : ({} as T));

/**
 * Every view there is, home first, then the pinned in order, then the rest by
 * section and title. A view whose center fill isn't loaded is left out.
 * `parent` answers what an item is part_of.
 */
export function views(
  kinds: Kind[],
  rows: Row[],
  parent: (id: Id) => { id: Id; title: string } | undefined,
  config: Config = {},
  fromOf: (fill: Kind) => From | undefined = () => undefined,
): View[] {
  const centers = new Set(kinds.map((k) => `${k.plugin}/${k.name}`));
  const froms = new Map<string, From | undefined>(kinds.map((k) => [`${k.plugin}/${k.name}`, fromOf(k)]));
  const withFrom = (center: string) => {
    const from = froms.get(center);
    return from ? { from } : {};
  };
  const hashOf = (k: Kind) => (kinds.filter((g) => g.plugin === k.plugin).length > 1 ? `${k.plugin}/${k.name}` : k.plugin);
  const pinned = config.pinned ?? [];
  const seeded: View[] = kinds.map((k) => {
    const id = hashOf(k);
    return { id, title: k.title ?? k.plugin, center: `${k.plugin}/${k.name}`, here: {}, arrange: {}, home: false, pinned: pinned.includes(id), kind: true, ...withFrom(`${k.plugin}/${k.name}`) };
  });
  const stored: View[] = rows
    .filter((r) => r.type === TYPE && typeof r.fields.center === "string" && centers.has(r.fields.center))
    .map((r) => {
      const tags = words(r.fields.tags);
      const section = parent(r.id);
      return {
        id: r.id,
        title: typeof r.fields.title === "string" && r.fields.title ? r.fields.title : r.id,
        center: r.fields.center as string,
        here: obj(r.fields.here),
        arrange: obj(r.fields.arrange),
        home: tags.includes(HOME),
        pinned: tags.includes(PINNED),
        kind: false,
        ...(section ? { section } : {}),
        ...withFrom(r.fields.center as string),
      };
    });
  // One home: the newest item tagged home (ids grow with time), else the configured kind, else the first.
  const tagged = stored.filter((v) => v.home).sort((a, b) => (a.id < b.id ? 1 : -1));
  for (const v of stored) v.home = false;
  const home = tagged[0] ?? seeded.find((v) => v.id === (config.home ?? "views")) ?? seeded[0] ?? stored[0];
  if (home) home.home = true;

  const all = [...seeded, ...stored];
  const rank = (v: View) => (v.home ? 0 : v.pinned ? 1 : 2);
  const pinOrder = (v: View) => (v.kind ? pinned.indexOf(v.id) : pinned.length);
  const sectionOf = (v: View) => v.section?.title ?? "";
  return all.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 1 ? pinOrder(a) - pinOrder(b) : 0) ||
      Number(a.kind) - Number(b.kind) ||
      sectionOf(a).localeCompare(sectionOf(b)) ||
      a.title.localeCompare(b.title),
  );
}

/** Sections for the list, in order: each section's title (`""` for views part of nothing) and its views. */
export function sections(list: View[]): { title: string; views: View[] }[] {
  const out: { title: string; views: View[] }[] = [];
  for (const v of list) {
    const title = v.home || v.pinned ? "" : v.kind ? "" : (v.section?.title ?? "");
    let s = out.find((x) => x.title === title);
    if (!s) out.push((s = { title, views: [] }));
    s.views.push(v);
  }
  return out;
}

/** A plugin folder's name as words: `job-search` is "Job search". */
export const plainName = (name: string): string => {
  const words = name.replace(/[-_.]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
};

/** A group of the list: the views built in (`from` absent), or the ones one plugin added. */
export interface Group {
  /** "Built in", or the plugin's name as words. */
  title: string;
  from?: From;
  views: View[];
}

/** The center fills of the built-in views that are Help; every other built-in view but home is Settings. */
export const HELP = ["guide/view"];

/**
 * Where a view goes in the side list: home; a view a plugin added (the
 * product, guide/ui.md "Useful first"); Help; or Settings, the views that
 * run the map. A view item a person or agent made counts as added.
 */
export function place(v: View): "home" | "added" | "help" | "settings" {
  if (v.home) return "home";
  if (v.from || !v.kind) return "added";
  return HELP.includes(v.center) ? "help" : "settings";
}

/**
 * A view's summary on its Home card: the `views.card` fill its own plugin made under the name of the view's
 * center fill. Another plugin can't speak for a view it didn't add.
 */
export function cardFor<F extends { plugin: string; name: string }>(view: Pick<View, "center">, fills: readonly F[]): F | undefined {
  const at = view.center.indexOf("/");
  const [plugin, name] = [view.center.slice(0, at), view.center.slice(at + 1)];
  return fills.find((f) => f.plugin === plugin && f.name === name);
}

/**
 * The list in groups by where each view came from: built in, then one group
 * for each plugin that added views, by name. Each keeps the list's order.
 * Home's group leads, so home still tops the list when a plugin added it.
 */
export function groups(list: View[]): Group[] {
  const out: Group[] = [];
  for (const v of list) {
    const key = v.from?.name;
    let g = out.find((x) => x.from?.name === key);
    if (!g) out.push((g = { title: key ? plainName(key) : "Built in", ...(v.from ? { from: v.from } : {}), views: [] }));
    g.views.push(v);
  }
  const lead = out.find((g) => g.views.some((v) => v.home));
  const rank = (g: Group) => (g === lead ? 0 : g.from ? 2 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}

/** An entry of the page's config tree, as `loader.tree` gives it, and its status. */
export interface TreeEntry {
  id: string;
  plugin?: string;
  config?: unknown;
  children?: TreeEntry[];
}

/** The plugin folder a page entry's URL is served from (`/ext/<name>/…`, runtime/folders.ts `mountOf`). */
const FOLDER_URL = /^\/ext\/([^/]+)\//;
/** The box host (plugins/box/host.ts): one entry for each plugin folder with boxes. */
const BOX_HOST = /(^|\/)plugins\/box\/host\.ts$/;

/**
 * Where each fill came from, read from the page's config tree: a fill whose
 * plugin was loaded from a plugin folder (`/ext/<name>/`) is that folder's;
 * a box's fill is the box host's whose `config.boxes` names it, and the
 * plugin it acts as is `config.plugin`, with `config.repo` when the host
 * gives it, and `wasm`, `download` and `links` when the box declares them. Any other fill is built in.
 * `status` gives each entry's plugin id.
 */
export function sources(tree: TreeEntry[], status: { id: string; plugin?: string }[]): (fill: Kind) => From | undefined {
  const idOf = new Map(status.map((s) => [s.id, s.plugin] as const));
  const flat: TreeEntry[] = [];
  const walk = (es: TreeEntry[]) => es.forEach((e) => (flat.push(e), e.children && walk(e.children)));
  walk(tree);
  return (fill) => {
    for (const e of flat) {
      if (!e.plugin || idOf.get(e.id) !== fill.plugin) continue;
      const c = (e.config ?? {}) as { plugin?: unknown; repo?: unknown; boxes?: unknown };
      if (BOX_HOST.test(e.plugin) && typeof c.plugin === "string" && Array.isArray(c.boxes)) {
        const box = c.boxes.find((b) => (b as { name?: unknown })?.name === fill.name) as { wasm?: unknown; download?: unknown; links?: unknown } | undefined;
        if (!box) continue;
        return { name: c.plugin, box: true as const, ...(typeof c.repo === "string" && c.repo ? { repo: c.repo } : {}), ...(box.wasm === true ? { wasm: true as const } : {}), ...(box.download === true ? { download: true as const } : {}), ...(box.links === true ? { links: true as const } : {}) };
      }
      const at = FOLDER_URL.exec(e.plugin);
      return at ? { name: decodeURIComponent(at[1]!) } : undefined;
    }
    return undefined;
  };
}

/** The views whose title or section hold every word typed. */
export function search(list: View[], q: string): View[] {
  const want = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!want.length) return list;
  return list.filter((v) => {
    const text = `${v.title} ${v.section?.title ?? ""} ${v.from ? `${plainName(v.from.name)} ${v.from.repo ?? ""}` : ""}`.toLowerCase();
    return want.every((w) => text.includes(w));
  });
}

/**
 * What the page opens on, as views arrive. The view the hash names, as soon
 * as it is there. While it isn't, wait: its plugin may load after the others,
 * and the map's items after the first read. With no hash, wait for home
 * itself, not whichever view came first. After `waited`, home stands in,
 * and a hash that named a view not there yet is `held`: kept in the URL and
 * shown as soon as it arrives, never dropped for home.
 */
export function firstView(
  all: View[],
  hash: string,
  o: { ready: boolean; waited: boolean; home?: string },
): { pick: View; chosen: boolean; held?: string } | undefined {
  const hashed = byHash(all, hash);
  if (hashed) return { pick: hashed, chosen: true };
  const want = decodeURIComponent(hash.replace(/^#/, ""));
  if (want && !o.waited) return undefined;
  const homeHere = all.some((v) => v.home && (!v.kind || v.id === (o.home ?? "views")));
  if (!homeHere && !o.waited) return undefined;
  const home = all.find((v) => v.home) ?? all[0];
  if (!home) return undefined;
  return { pick: home, chosen: false, ...(want ? { held: want } : {}) };
}

/** The view a hash names: its id, or its center fill (an older `#map/map` link). */
export function byHash(list: View[], hash: string): View | undefined {
  const want = decodeURIComponent(hash.replace(/^#/, ""));
  if (!want) return undefined;
  return list.find((v) => v.id === want) ?? list.find((v) => v.kind && v.center === want);
}

/**
 * What a pick does to the URL. A view chosen whose id the hash doesn't
 * already name gets a history entry of its own, so the browser's Back
 * returns to the view before it: "push". Home shown on its own clears a
 * hash in place, without an entry: "clear". Otherwise the URL stays.
 */
export function hashStep(hash: string, id: string, chosen: boolean, keepHash: boolean): "push" | "clear" | undefined {
  const now = decodeURIComponent(hash.replace(/^#/, ""));
  if (chosen) return now === id ? undefined : "push";
  return !keepHash && now ? "clear" : undefined;
}

/**
 * The view to show when the hash changes under the page (Back, Forward, a
 * link): the one it names, or home when it names none, as a bare URL opens
 * home. Undefined when it names a view not there (yet).
 */
export function byUrl(list: View[], hash: string): View | undefined {
  if (!decodeURIComponent(hash.replace(/^#/, ""))) return list.find((v) => v.home);
  return byHash(list, hash);
}
