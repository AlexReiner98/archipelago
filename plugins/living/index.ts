/**
 * The living plugin, server side: plugins whose code is kept on the map. A
 * trial, loaded only with `--living` (app/server.ts).
 *
 * `living.save` writes a plugin's files as one change set. This follows the
 * map: it makes a copy of the version there (copies.ts) and switches the
 * server and the open pages to it together, or neither (README, "A switch").
 *
 * A version runs only if it was saved or allowed on this computer, which is
 * kept beside the map and never on it, so code that comes by sync or import
 * doesn't run. That isn't a sandbox: what runs has the server's rights.
 */
import { createHash } from "node:crypto";
import type { ActionContext, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import type { EntryPut, LoaderEntries, LoaderEntry } from "../../spec/loader.ts";
import type { FlavourDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { SERVE, type BridgeServe } from "../bridge/server.ts";
import { badPath, lines, manifestOf, NAME, problemsOf, VERSION, versionOf, type Files } from "./code.ts";
import { Copies } from "./copies.ts";
import { mergeFiles } from "./merge.ts";
import { PAGES, SERVED, type LivingPages, type Phase, type PluginState, type Version } from "./state.ts";

export const PLUGIN = "living_plugin";
export const FILE = "living_file";

export const FLAVOURS: FlavourDef[] = [
  { name: PLUGIN, base: "record", doc: "A plugin whose code is on the map: its files are part_of it.", fields: { version: { kind: "text", doc: "The hash of its files. Each save changes it, so two saves from one version can't both apply." } } },
  { name: FILE, base: "record", doc: "A file of a plugin whose code is on the map.", fields: { path: { kind: "text", doc: "Its path in the plugin." }, text: { kind: "text", doc: "The whole file." } } },
];

export interface LivingConfig {
  /** Where the copies and what may run here are kept. */
  dir: string;
  /** How long a switch waits for the open pages at each step, in ms. Default 2000, and 4000 for them to start. */
  wait?: { check?: number; away?: number; start?: number };
  /** How long after a page has started a version a view that can't draw still sends both sides back, in ms. Default 10000. */
  trial?: number;
}

/** A plugin as the map has it. */
interface OnMap {
  item: Item;
  files: Files;
  /** Each path's item. */
  items: Map<string, Item>;
  version: string;
  /** Whether its files make the version it says. */
  sound: boolean;
}

const idOf = (name: string) => `living_${name}`;
const fileId = (name: string, path: string) => `${idOf(name)}_${createHash("sha256").update(path).digest("hex").slice(0, 16)}`;
const linkId = (file: string) => `${file}_in`;
const textOf = (e: unknown) => String((e as Error)?.message ?? e);
const short = (v: string) => v.slice(0, 8);

const refuse = (code: string, message: string, detail?: Json): never => {
  throw new Refused({ code: `living.${code}`, message, by: { plugin: "living" }, ...(detail !== undefined ? { detail } : {}) });
};

/** Every entry id of a tree. */
const idsOf = (tree: LoaderEntry[]): string[] => tree.flatMap((e) => [e.id, ...idsOf(e.children ?? [])]);

const living: Plugin<LivingConfig> = {
  id: "living",
  about: "Keeps plugins' code on the map, and switches the server and open pages to each saved version together.",
  effects: [
    { does: "Runs the saved code in this server and in open pages, with their full rights, and keeps copies of each version beside the map's data.", starts: "When a plugin's code on the map changes, if it was saved or allowed on this computer, and when the server starts.", actions: ["living.save"], undo: "partly", note: "Undo brings the earlier code back. The copies, the record of what may run here, and anything the code did stay." },
    { does: "Lets a version from elsewhere run on this computer.", starts: "When a person allows it.", actions: ["living.allow"], undo: "no" },
    { does: "Tries a version that failed here again.", starts: "When someone asks for it.", actions: ["living.retry"], undo: "no" },
  ],
  inject: ["action.register", "graph.read", "graph.watch", "types.define", "loader.entries", SERVE],
  apply(ctx: Context, config: LivingConfig) {
    const graph = ctx.get<GraphRead>("graph.read");
    const entries = ctx.get<LoaderEntries>("loader.entries");
    const register = ctx.get<ActionRegister>("action.register");
    const bridge = ctx.get<BridgeServe>(SERVE);
    for (const f of FLAVOURS) ctx.get<TypesDefine>("types.define").flavour(f);
    const copies = new Copies(config.dir);
    const wait = { check: 2000, away: 2000, start: 4000, ...config.wait };
    const trial = config.trial ?? 10_000;
    let stopped = false;

    // ── What the map has ──────────────────────────────────────────────

    const onMap = async (name: string): Promise<OnMap | undefined> => {
      const [item] = await graph.get([idOf(name)]);
      if (!item || item.type !== PLUGIN) return undefined;
      const ids: string[] = [];
      for (let after: string | undefined; ; ) {
        const page = await graph.links(item.id, { type: "part_of", dir: "in" }, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
        ids.push(...page.items.map((l) => l.from));
        if (typeof page.next !== "string") break;
        after = page.next;
      }
      const files: Files = {};
      const items = new Map<string, Item>();
      let twice = false;
      for (let i = 0; i < ids.length; i += LIMIT_MAX) {
        for (const f of await graph.get(ids.slice(i, i + LIMIT_MAX))) {
          if (f?.type !== FILE) continue;
          const path = String(f.fields.path);
          if (items.has(path)) twice = true;
          files[path] = String(f.fields.text ?? "");
          items.set(path, f);
        }
      }
      const version = String(item.fields.version ?? "");
      return { item, files, items, version, sound: !twice && versionOf(files) === version };
    };

    const names = async (): Promise<string[]> => {
      const out = new Set(copies.names());
      for (let after: string | undefined; ; ) {
        const page = await graph.of(PLUGIN, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
        for (const i of page.items) if (i.id.startsWith("living_") && NAME.test(i.id.slice(7))) out.add(i.id.slice(7));
        if (typeof page.next !== "string") return [...out];
        after = page.next;
      }
    };

    // ── The open pages ────────────────────────────────────────────────

    const states = new Map<string, PluginState>();
    const pages = new Map<string, { loads: boolean; on: (s: PluginState[]) => void }>();
    const watchers = new Set<() => void>();
    /** What a step is waiting for. */
    let asked: { name: string; n: number; phase: Phase; left: Set<string>; errors: string[]; done: () => void } | undefined;
    /** The version whose page code may call the server, by plugin: none during a switch. */
    const open = new Map<string, string>();

    const stateOf = (name: string): PluginState => {
      let s = states.get(name);
      if (!s) states.set(name, (s = { name, phase: "steady", n: Date.now(), files: [] }));
      return s;
    };
    const all = () => [...states.values()].filter((s) => s.map || s.running || s.error).sort((a, b) => (a.name < b.name ? -1 : 1));
    const tell = () => {
      for (const s of states.values()) s.trial = !!copies.of(s.name).before;
      const now = structuredClone(all());
      for (const p of [...pages.values()]) p.on(now);
      for (const on of [...watchers]) on();
    };
    const gone = (page: string) => {
      if (asked?.left.delete(page) && !asked.left.size) asked.done();
    };

    /** The end of each version's trial, once a page has started it. */
    const trials = new Map<string, ReturnType<typeof setTimeout>>();
    const endTrial = (name: string) => {
      clearTimeout(trials.get(name));
      trials.delete(name);
    };
    const startTrial = (name: string, version: string) => {
      if (trials.has(name) || !copies.of(name).before) return;
      trials.set(
        name,
        setTimeout(() => {
          trials.delete(name);
          if (stopped || copies.of(name).running !== version) return;
          copies.set(name, (k) => void delete k.before);
          tell();
        }, trial),
      );
    };
    ctx.effect(() => () => [...trials.keys()].forEach(endTrial));

    /** A page found something wrong with the version that runs. In its trial, both sides go back; after it, it is only said. */
    const wrong = (name: string, version: string, error: string) =>
      later(async () => {
        const s = stateOf(name);
        if (s.running !== version) return;
        const { before } = copies.of(name);
        const files = before && copies.allows(name, before) ? copies.read(name, before) : undefined;
        if (!before || !files) {
          s.view = error;
          return tell();
        }
        copies.set(name, (k) => (k.failed[version] = error));
        const why = await change(name, before, files, performance.now());
        // Its own words, unless the version before couldn't come back either.
        s.error = `${short(version)} didn't work: ${error}${why ? `. Going back to ${short(before)} failed too: ${why}` : ""}`;
        tell();
      });

    /** Has the open pages do a step, and waits for them, at most `ms`. */
    const step = async (s: PluginState, phase: Phase, ms: number): Promise<{ errors: string[]; pages: number; late: number }> => {
      s.phase = phase;
      const left = new Set([...pages].filter(([, p]) => p.loads).map(([id]) => id));
      const asking = left.size;
      const errors: string[] = [];
      if (!asking) {
        tell();
        return { errors, pages: 0, late: 0 };
      }
      await new Promise<void>((ok) => {
        const timer = setTimeout(ok, ms);
        asked = { name: s.name, n: s.n, phase, left, errors, done: () => (clearTimeout(timer), ok()) };
        tell();
      });
      asked = undefined;
      return { errors, pages: asking, late: left.size };
    };

    const served: LivingPages = {
      watch(page, loads, on) {
        const me = { loads, on };
        pages.set(page, me);
        on(structuredClone(all()));
        return () => {
          if (pages.get(page) !== me) return;
          pages.delete(page);
          gone(page);
        };
      },
      did(page, name, n, phase, error) {
        const s = states.get(name);
        if (!s || s.n !== n || !pages.has(page)) return;
        if (asked && asked.name === name && asked.n === n && asked.phase === phase) {
          if (error) asked.errors.push(error.slice(0, 500));
          gone(page);
          return;
        }
        if (phase !== "steady" || s.phase !== "steady" || !s.running) return;
        // Its first page, when none was open as it switched.
        if (!error) startTrial(name, s.running);
        else if (copies.of(name).before) wrong(name, s.running, `a page couldn't load it: ${error.slice(0, 500)}`);
      },
      failed(page, name, version, error) {
        if (pages.has(page) && states.has(name)) wrong(name, version, error.slice(0, 500));
      },
    };
    ctx.effect(() => bridge.serve(PAGES, served));
    // A page that missed a switch can't call the server with code it doesn't run.
    ctx.effect(() =>
      bridge.guard((code) => {
        if (!code.startsWith(SERVED)) return undefined;
        const [name, version] = code.slice(SERVED.length).split("/");
        return open.get(name!) === version ? undefined : `This page runs another version of ${name} than the server. It loads the new one by itself; reload the page if it doesn't.`;
      }),
    );

    // ── Switching ─────────────────────────────────────────────────────

    /** The server entries each plugin has in the loader now. */
    const ours = new Map<string, string[]>();

    /** One switch at a time. */
    let queue: Promise<unknown> = Promise.resolve();
    const later = (task: () => Promise<void>) => {
      queue = queue.then(() => (stopped ? undefined : task())).catch((err) => ctx.runtime.report(ctx.fiber, err));
    };

    /** Why a plugin's server entries can't be added; undefined when they can. */
    const taken = (name: string, files: Files): string | undefined => {
      const mine = new Set(ours.get(name) ?? []);
      const used = new Set(idsOf(entries.template()).filter((id) => !mine.has(id)));
      const clash = manifestOf(name, files).server.find((e) => used.has(e.id));
      return clash && `The server has an entry ${clash.id} already: give this one another id.`;
    };

    const swapOf = (name: string, version: string | undefined, files: Files) => {
      const put: EntryPut[] = !version
        ? []
        : manifestOf(name, files).server.map((e) => {
            const entry = { id: e.id, plugin: pathToFileURL(join(copies.at(name, version), ...e.plugin.split("/"))).href };
            return { template: entry, now: entry };
          });
      const ids = new Set(put.map((p) => p.now.id));
      return { put, remove: (ours.get(name) ?? []).filter((id) => !ids.has(id)) };
    };

    /** Switches the server and the open pages to a version, or to none. Says why it couldn't. */
    const change = async (name: string, version: string | undefined, files: Files, since: number): Promise<string | undefined> => {
      const s = stateOf(name);
      const was = { running: s.running, load: s.load };
      const next: Version | undefined = version ? { version, page: manifestOf(name, files).page } : undefined;
      s.n = Math.max(s.n + 1, Date.now());
      delete s.error;
      delete s.elsewhere;
      endTrial(name);
      let seen = { pages: 0, late: 0 };
      /** `lost`: what ran before couldn't be put back, so nothing of it runs until a restart. */
      const failed = (why: string, lost = false) => {
        s.phase = "steady";
        delete s.next;
        delete s.load;
        delete s.running;
        open.delete(name);
        if (was.running && !lost) {
          s.running = was.running;
          s.load = was.load;
          open.set(name, was.running);
        }
        s.error = version ? `${short(version)} didn't work: ${why}` : `It couldn't be taken out: ${why}`;
        s.last = { ms: Math.round(performance.now() - since), ok: false, ...seen };
        copies.set(name, (k) => {
          delete k.trying;
          if (version) k.failed[version] = why;
        });
        if (s.running) startTrial(name, s.running);
        tell();
        return why;
      };
      try {
        const clash = version && taken(name, files);
        if (clash) return failed(clash);
        if (version) {
          copies.write(name, files);
          s.next = next;
          const r = await step(s, "checking", wait.check);
          if (r.errors.length) return failed(`a page couldn't load it: ${r.errors[0]}`);
          delete s.next;
        }
        // From here until the server has changed, no page's code for it may call the server.
        open.delete(name);
        delete s.load;
        const away = await step(s, "away", wait.away);
        if (away.errors.length) return failed(`a page couldn't put the old one away: ${away.errors[0]}`);
        copies.set(name, (k) => (version ? (k.trying = version) : delete k.trying));
        const swap = swapOf(name, version, files);
        const result = await entries.swap(swap, async () => {
          if (version) {
            open.set(name, version);
            s.load = next;
            const r = await step(s, "trying", wait.start);
            seen = { pages: r.pages, late: r.late };
            if (r.errors.length) throw new Error(`a page couldn't start it: ${r.errors[0]}`);
          }
          copies.set(name, (k) => {
            delete k.trying;
            // Through its trial, the version before it is kept to go back to: not one that failed.
            if (version && was.running && !k.failed[was.running] && next!.page.length) k.before = was.running;
            else delete k.before;
            if (version) k.running = version;
            else delete k.running;
          });
        });
        if (!result.ok) return failed(result.message + (result.stuck.length ? ` (off until a restart: ${result.stuck.join(", ")})` : ""), result.at === "restore" || (ours.get(name) ?? []).some((id) => result.stuck.includes(id)));
        ours.set(name, swap.put.map((p) => p.now.id));
        if (version) s.running = version;
        else delete s.running;
        delete s.view;
        if (version && seen.pages > seen.late) startTrial(name, version);
        s.phase = "steady";
        s.last = { ms: Math.round(performance.now() - since), ok: true, ...seen };
        tell();
        return undefined;
      } catch (err) {
        ctx.runtime.report(ctx.fiber, err);
        return failed(textOf(err));
      }
    };

    /** Makes what runs match the map, where it may. */
    const follow = async (name: string, since: number): Promise<void> => {
      const at = await onMap(name);
      const s = stateOf(name);
      const kept = copies.of(name);
      s.files = Object.keys(at?.files ?? {}).sort();
      s.undo = kept.saves?.at(-1);
      if (at) s.map = at.version;
      else delete s.map;
      delete s.elsewhere;
      if (!at) {
        delete s.error;
        if (s.running) await change(name, undefined, {}, since);
      } else if (!at.sound) s.error = "Its files on the map aren't the version it says: something other than living.save changed them. Undo that change.";
      else if (!copies.allows(name, at.version)) {
        s.elsewhere = true;
        s.error = `${short(at.version)} wasn't saved on this computer, so it doesn't run here until a person allows it.`;
      } else if (at.version === s.running) delete s.error;
      else if (kept.failed[at.version]) s.error = `${short(at.version)} didn't work: ${kept.failed[at.version]}`;
      else await change(name, at.version, at.files, since);
      tell();
    };

    /** Runs the version that ran when the server stopped. It never tries a new one. */
    const start = async (name: string): Promise<void> => {
      const s = stateOf(name);
      const { trying } = copies.of(name);
      if (trying) {
        copies.set(name, (k) => {
          k.failed[trying] = "the server stopped while it was being tried";
          delete k.trying;
        });
      }
      const { running, before } = copies.of(name);
      for (const version of [running, before]) {
        if (!version || !copies.allows(name, version)) continue;
        let files = copies.read(name, version);
        if (!files) {
          const at = await onMap(name);
          if (at?.sound && at.version === version) files = (copies.write(name, at.files), at.files);
        }
        let why = files ? taken(name, files) : "its copy is gone, and the map has another version";
        if (files && !why) {
          const swap = swapOf(name, version, files);
          const r = await entries.swap(swap);
          if (r.ok) {
            ours.set(name, swap.put.map((p) => p.now.id));
            open.set(name, version);
            s.running = version;
            s.load = { version, page: manifestOf(name, files).page };
            s.n = Math.max(s.n + 1, Date.now());
            copies.set(name, (k) => {
              if (version !== running) delete k.before;
              k.running = version;
            });
            tell();
            return;
          }
          why = r.message;
        }
        const reason = why!;
        copies.set(name, (k) => (k.failed[version] = `it didn't start with the server: ${reason}`));
      }
    };

    // ── Actions ───────────────────────────────────────────────────────

    const named = (name: string) => (NAME.test(name) ? name : refuse("name", `${name}: a plugin's name is lower case letters, digits and "-", starting with a letter.`));

    register.register({
      name: "living.read",
      title: "Read a living plugin's files",
      doc: "Every file, with the version they make: give it as base to living.save. At most 50 files and 1 MB.",
      input: { type: "object", required: ["plugin"], properties: { plugin: { type: "string" } } },
      async run({ plugin }: { plugin: string }) {
        const at = await onMap(named(plugin));
        if (!at) return refuse("gone", `There is no living plugin ${plugin} on the map.`);
        if (!at.sound) return refuse("outside", `${plugin}'s files aren't the version it says: something other than living.save changed them. Undo that change.`);
        // Too much to be a save here: from elsewhere.
        const wrong = problemsOf(plugin, at.files);
        if (wrong.length) return refuse("files", `${plugin}'s files on the map can't be read as a plugin: ${wrong[0]}`, { problems: wrong });
        return { plugin, version: at.version, files: at.files };
      },
    });

    register.register({
      name: "living.save",
      title: "Save a living plugin's files, together",
      doc: "files: path to its whole text, or null to remove it; only those that changed. base: the version they were changed from (living.read), or null for a new plugin. Edits others saved since are merged; where they overlap it is refused (living.conflict) with both, marked. It is one change set, and the server and open pages then switch to it together: ask living.wait how that went.",
      input: {
        type: "object",
        required: ["plugin", "base", "files"],
        properties: {
          plugin: { type: "string" },
          base: { type: ["string", "null"], description: "The version the files were changed from; null for a new plugin." },
          files: { type: "object", description: "Path to text, or null to remove it.", additionalProperties: { type: ["string", "null"] } },
        },
      },
      async run(input: { plugin: string; base: string | null; files: Record<string, string | null> }, call: ActionContext) {
        const name = named(input.plugin);
        const now = await onMap(name);
        if (!now && input.base !== null) return refuse("gone", `${name} isn't on the map any more. Give base null to make it again.`);
        if (now && input.base === null) return refuse("exists", `${name} is on the map already. Read it with living.read and give its version as base.`);
        if (now && !now.sound) return refuse("outside", `${name}'s files aren't the version it says: something other than living.save changed them. Undo that change first.`);
        // Saving over it would allow its code as if it were written here.
        if (now && !copies.allows(name, now.version)) return refuse("elsewhere", `${name}'s version on the map (${short(now.version)}) wasn't saved on this computer. A person has to allow it before anything is saved over it.`);
        let base: Files = {};
        if (now && input.base !== null) {
          const known = input.base === now.version ? now.files : VERSION.test(input.base) && copies.allows(name, input.base) ? copies.read(name, input.base) : undefined;
          if (!known) return refuse("base", `${name} has no version ${short(input.base)} saved here. Read it again with living.read.`, { version: now.version });
          base = known;
        }
        const mine: Files = { ...base };
        for (const [path, text] of Object.entries(input.files)) {
          const bad = badPath(path);
          if (bad) return refuse("files", bad, { problems: [bad] });
          if (text === null) delete mine[path];
          else mine[path] = lines(text);
        }
        const m = now && input.base !== now.version ? mergeFiles(base, mine, now.files) : { files: mine, merged: [], conflicts: [] };
        if (m.conflicts.length) {
          return refuse("conflict", `Someone saved ${name} since, and their edits and yours overlap in ${m.conflicts.join(", ")}. Nothing was saved. Settle the marked lines, then save with base ${now!.version}.`, {
            version: now!.version,
            conflicts: Object.fromEntries(m.conflicts.map((p) => [p, m.files[p]!])),
          });
        }
        const wrong = problemsOf(name, m.files);
        if (!wrong.length) {
          const clash = taken(name, m.files);
          if (clash) wrong.push(clash);
        }
        if (wrong.length) return refuse("files", `Nothing was saved. ${wrong.join("; ")}`, { problems: wrong });
        const version = versionOf(m.files);
        if (version === now?.version) return { plugin: name, version, merged: m.merged, unchanged: true };
        // Kept first: what is committed has to be allowed and whole as soon as it is seen.
        copies.write(name, m.files);
        copies.set(name, (k) => {
          if (!k.allowed.includes(version)) k.allowed.push(version);
          delete k.failed[version];
        });

        const facts: Fact[] = [];
        const id = idOf(name);
        if (now) facts.push(["-", id, "version", now.version], ["+", id, "version", version]);
        else facts.push(["+", id, "type", PLUGIN], ["+", id, "title", name], ["+", id, "status", "current"], ["+", id, "version", version]);
        for (const [path, text] of Object.entries(m.files)) {
          const had = now?.items.get(path);
          if (had) {
            if (had.fields.text !== text) facts.push(["-", had.id, "text", had.fields.text!], ["+", had.id, "text", text]);
            continue;
          }
          const f = fileId(name, path);
          facts.push(["+", f, "type", FILE], ["+", f, "title", path], ["+", f, "status", "current"], ["+", f, "path", path], ["+", f, "text", text]);
          facts.push(["+", linkId(f), "type", "part_of"], ["+", linkId(f), "from", f], ["+", linkId(f), "to", id]);
        }
        for (const [path, item] of now?.items ?? []) {
          if (Object.hasOwn(m.files, path)) continue;
          for (const link of (await graph.links(item.id, { dir: "both" }, { limit: LIMIT_MAX })).items) {
            if (link.to !== id || link.type !== "part_of") return refuse("linked", `${path} has other links on the map (${link.id}). Take them off before removing it.`);
            for (const [field, value] of Object.entries(link.fields)) facts.push(["-", link.id, field, value]);
            facts.push(["-", link.id, "from", link.from], ["-", link.id, "to", link.to], ["-", link.id, "type", link.type]);
          }
          for (const [field, value] of Object.entries(item.fields)) facts.push(["-", item.id, field, value]);
          facts.push(["-", item.id, "type", item.type]);
        }
        call.write(facts);
        return { plugin: name, version, merged: m.merged };
      },
    });

    register.register({
      name: "living.wait",
      title: "How a switch to a saved version went",
      doc: "Waits until the server and the open pages run this version, or why they don't, at most seconds (10, at most 25).",
      input: { type: "object", required: ["plugin", "version"], properties: { plugin: { type: "string" }, version: { type: "string" }, seconds: { type: "number", minimum: 0, maximum: 25 } } },
      async run({ plugin, version, seconds = 10 }: { plugin: string; version: string; seconds?: number }) {
        const look = (): { [k: string]: Json } | undefined => {
          const s = states.get(named(plugin));
          if (!s || s.phase !== "steady") return undefined;
          const now = { running: s.running ?? null, map: s.map ?? null, ...(s.last ? { last: s.last as unknown as Json } : {}) };
          if (s.running === version) return { ok: true, ...now };
          const why = copies.of(plugin).failed[version];
          if (why) return { ok: false, error: why, ...now };
          if (s.map === version && s.error) return { ok: false, error: s.error, ...now };
          return undefined;
        };
        return await new Promise<{ [k: string]: Json }>((ok) => {
          const done = (v: { [k: string]: Json }) => (clearTimeout(timer), watchers.delete(check), ok(v));
          const check = () => {
            const v = look();
            if (v) done(v);
          };
          const timer = setTimeout(() => done({ ok: false, error: "It hasn't switched yet, or a newer save took its place.", running: states.get(plugin)?.running ?? null, map: states.get(plugin)?.map ?? null }), seconds * 1000);
          watchers.add(check);
          check();
        });
      },
    });

    register.register({
      name: "living.state",
      title: "The living plugins, and what runs of each",
      input: { type: "object" },
      async run() {
        return { plugins: structuredClone(all().slice(0, LIMIT_MAX)) as unknown as Json, pages: pages.size };
      },
    });

    register.register({
      name: "living.allow",
      title: "Let a version from elsewhere run on this computer",
      doc: "For a person, once they have read its code: it runs with full rights here. version is the one on the map now. Kept on this computer only, so undo doesn't take it back.",
      input: { type: "object", required: ["plugin", "version"], properties: { plugin: { type: "string" }, version: { type: "string" } } },
      async run({ plugin, version }: { plugin: string; version: string }, call: ActionContext) {
        const name = named(plugin);
        if (call.authority.of !== "human") return refuse("person", "Only a person can let code from elsewhere run here.");
        const at = await onMap(name);
        if (!at?.sound || at.version !== version) return refuse("version", `${name} on the map isn't version ${short(version)}, or its files don't match it.`);
        const wrong = problemsOf(name, at.files);
        if (wrong.length) return refuse("files", wrong.join("; "), { problems: wrong });
        copies.write(name, at.files);
        copies.set(name, (k) => {
          if (!k.allowed.includes(version)) k.allowed.push(version);
          delete k.failed[version];
        });
        later(() => follow(name, performance.now()));
        return { plugin: name, version };
      },
    });

    register.register({
      name: "living.retry",
      title: "Try the map's version of a living plugin again",
      input: { type: "object", required: ["plugin"], properties: { plugin: { type: "string" } } },
      async run({ plugin }: { plugin: string }) {
        const name = named(plugin);
        const at = await onMap(name);
        if (!at) return refuse("gone", `There is no living plugin ${name} on the map.`);
        copies.set(name, (k) => void delete k.failed[at.version]);
        later(() => follow(name, performance.now()));
        return { plugin: name, version: at.version };
      },
    });

    // ── Following ─────────────────────────────────────────────────────

    ctx.get<GraphWatch>("graph.watch").watch({ types: [PLUGIN, FILE] }, (c) => {
      const since = performance.now();
      const touched = new Set(c.facts.map(([, id]) => /^living_([a-z][a-z0-9-]*)/.exec(id)?.[1]).filter((n) => n !== undefined && NAME.test(n)) as string[]);
      for (const name of touched) {
        const { saves = [] } = copies.of(name);
        if (c.header.action === "living.save") copies.set(name, (k) => (k.saves = [...saves, c.id].slice(-50)));
        else if (c.header.undoes && saves.includes(c.header.undoes)) copies.set(name, (k) => (k.saves = saves.filter((x) => x !== c.header.undoes)));
        later(() => follow(name, since));
      }
    });
    ctx.effect(() => () => {
      stopped = true;
      asked?.done();
      // Not waited for: this may be unloading in the loader's own turn, and the swap takes the next one.
      const remove = [...ours.values()].flat();
      if (remove.length) void entries.swap({ remove }).catch(() => {});
    });
    later(async () => {
      const found = await names();
      for (const name of found) await start(name);
      for (const name of found) await follow(name, performance.now());
    });
  },
};

export default living;
