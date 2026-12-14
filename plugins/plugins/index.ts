/**
 * The plugins plugin, server side: the plugins a map was given from the map
 * itself (spec/plugins.md, edition 21). Each is an item of the flavour
 * `plugin`, written only by its actions: `plugins.add`, `plugins.reload`,
 * `plugins.follow`, `plugins.remove`, and `plugins.state` for whatever runs the map to say how
 * each is going. `plugins.list` reads them, a page at a time.
 *
 * It runs nothing itself. Whatever runs the map follows the items (a host's
 * box fetches and starts a repository); the kinds it takes are this entry's
 * config, `kinds`. With none, every add is refused, and the Plugins view
 * offers no way to add one.
 */
import type { ActionContext, ActionRegister, JsonSchema } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import { LIMIT_MAX, type GraphRead, type Item } from "../../spec/graph.ts";
import { ACTIONS, FLAVOUR, PLUGIN_NAME, shortVersion, STATES, VERSION_ID, type Given, type GivenPage, type Kind, type State, type StateInput, type Version } from "../../spec/plugins.ts";
import type { FlavourDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

export const PLUGIN_DEF: FlavourDef = {
  name: FLAVOUR,
  base: "record",
  doc: "A plugin the map was given from the map itself: current while given, superseded once taken off. Whatever runs the map follows it.",
  trial: false,
  fields: {
    name: { kind: "text", doc: "The plugin's name: its types and actions are <name>.…" },
    source: { kind: "text", doc: "The folder or the repository's address it comes from (not `from`, which makes an item a link)." },
    by: { kind: "text", doc: "Who gave it: an actor id." },
    generation: { kind: "number", doc: "One more at every add and reload." },
    version: { kind: "text", doc: "The version a reload pinned it to: what runs it fetches this one. Absent, the version it ran at this generation, else the newest." },
    follow: { kind: "boolean", doc: "False: it stays on its version until a person reloads it. Absent, a repository's follows its default branch." },
  },
};

/** The flavour of how a plugin given is going: an item of its own, so undoing an add never meets what was said of it since. */
export const STATE_FLAVOUR = "plugin-state";

export const STATE_DEF: FlavourDef = {
  name: STATE_FLAVOUR,
  base: "record",
  doc: "How a plugin given to the map is going, as whatever runs the map says: one per plugin item, for its generation.",
  trial: false,
  fields: {
    plugin: { kind: "text", doc: "The plugin item's id." },
    generation: { kind: "number", doc: "The plugin's generation it says this of." },
    state: { kind: "text", doc: "How it is going: installing, running, failed or stopped." },
    detail: { kind: "text", doc: "Why, in words." },
    go: { kind: "text", doc: "Where a person goes to let it go on." },
    goWords: { kind: "text", doc: "What the way on is called, as the view's button says it." },
    source: { kind: "text", doc: "The plugin's source when this was said: versions said of another source don't count." },
    runs: { kind: "json", doc: "The version that runs for this generation: { id, at?, words? }." },
    newest: { kind: "json", doc: "The newest version at its source, as last checked: { id, at?, words? }." },
    ran: { kind: "json", doc: "The version that ran at each recent generation, by generation: an undo back to one fetches it again." },
    passed: { kind: "text", doc: "The version an undo last went back from: following the source doesn't take it again, a newer one it does." },
  },
};

/** How many generations `ran` remembers. */
export const RAN_MAX = 20;

/** A version as a plugin's state may hold it, or nothing: an id that isn't a commit's hash is dropped. */
export function versionOf(v: unknown): Version | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.toLowerCase() : "";
  if (!VERSION_ID.test(id)) return undefined;
  const at = typeof o.at === "string" && !Number.isNaN(Date.parse(o.at)) ? new Date(o.at).toISOString() : undefined;
  const words = typeof o.words === "string" ? o.words.split("\n")[0]!.trim().slice(0, 120) || undefined : undefined;
  return { id, ...(at ? { at } : {}), ...(words ? { words } : {}) };
}

/** The versions said to have run, by generation: only well-formed ones. */
const ranOf = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, id]) => /^\d+$/.test(k) && typeof id === "string" && VERSION_ID.test(id))) as Record<string, string> : {};

/** How many plugins a map runs at most, when its config doesn't say. */
export const MAX_DEFAULT = 8;

export interface PluginsConfig {
  /** What the map takes plugins from: whatever runs it follows these. None: it can't be given any. */
  kinds?: Kind[];
  /** At most this many given and not taken off. Default 8. */
  max?: number;
  /** The repositories' hosts it takes, as origins. Default GitHub's. */
  origins?: string[];
  /** Where to read how to make a plugin for this map, shown by the Add line: a path or an https address. */
  help?: string;
  /**
   * The actor that runs the map's plugins (a host's box: `agent:box`). Set, only it may say how a plugin is going
   * (`plugins.state`): what it says of versions is what a reload pins, so no one else may say it.
   */
  runner?: string;
}

/** The id of a plugin item's state item: one per plugin, fixed by it, so no other item can pass for it. */
export const stateIdOf = (plugin: string): string => `${plugin}_state`;

/** What a source is, and the plugin's name from it; or why it is no source this map takes. */
export function sourceOf(raw: string, kinds: readonly Kind[], origins: readonly string[] = ["https://github.com"]): { kind: Kind; from: string; name: string } | { error: string } {
  const from = raw.trim();
  if (!kinds.length) return { error: "This map can't be given plugins: nothing here runs them." };
  if (!from) return { error: "Give a repository's address or a folder." };
  const named = (n: string) =>
    n
      .toLowerCase()
      .replace(/\.git$/, "")
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^[^a-z]+/, "")
      .replace(/-+$/, "")
      .slice(0, 40);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(from)) {
    if (!kinds.includes("repository")) return { error: "This map takes plugins from folders, not repositories." };
    let u: URL;
    try {
      u = new URL(from);
    } catch {
      return { error: "That isn't an address." };
    }
    if (!origins.includes(u.origin)) return { error: `Only repositories on ${origins.map((o) => new URL(o).host).join(" or ")} are taken here.` };
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length !== 2 || u.search || u.hash) return { error: `A repository's address is ${origins[0]}/<owner>/<repository>.` };
    const name = named(parts[1]!);
    if (!PLUGIN_NAME.test(name)) return { error: `"${parts[1]}" doesn't make a plugin's name.` };
    return { kind: "repository", from: `${u.origin}/${parts[0]}/${parts[1]!.replace(/\.git$/, "")}`, name };
  }
  if (!kinds.includes("folder")) return { error: "This map takes plugins from repositories: give its address (https://…)." };
  if (!/^(\/|[a-zA-Z]:[\\/])/.test(from)) return { error: "Give the folder's whole path." };
  // Either separator, whatever system this runs on: a server on Linux can be given a Windows folder.
  const last = from.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const name = named(last);
  if (!PLUGIN_NAME.test(name)) return { error: `"${last}" doesn't make a plugin's name.` };
  return { kind: "folder", from, name };
}

/** An item read as a plugin given, with what was said of its generation (its `plugin-state` item). */
export function givenOf(item: Item, said?: Item): Given {
  const generation = typeof item.fields.generation === "number" ? item.fields.generation : 0;
  const version = typeof item.fields.version === "string" && VERSION_ID.test(item.fields.version) ? item.fields.version : undefined;
  // What runs it and the newest are said for a generation, but the newest holds across generations: the source's.
  // Versions said of another source (the plugin given again from elsewhere under its name) don't count.
  const ofSource = !!said && said.fields.source === item.fields.source;
  const sameGen = ofSource && said!.fields.generation === generation;
  const runs = sameGen ? versionOf(said!.fields.runs) : undefined;
  const newest = ofSource ? versionOf(said!.fields.newest) : undefined;
  const ran = ofSource ? ranOf(said!.fields.ran) : {};
  const want = version ?? ran[String(generation)];
  const now = runs?.id ?? want;
  const on = item.fields.status !== "superseded";
  // A check from before a fetch of the head (newest older than what runs, both dated) says nothing newer.
  const newer = !!newest && on && !!now && newest.id !== now && !olderThan(newest, runs);
  const kind: Kind = /^[a-z][a-z0-9+.-]*:\/\//i.test(String(item.fields.source ?? "")) ? "repository" : "folder";
  const follow = kind === "repository" ? item.fields.follow !== false : undefined;
  const update = !!follow && newer && !passedOf(item, said).has(newest!.id) && !olderThan(newest!, runs);
  const f: Record<string, Json | undefined> = { ...item.fields, ...(said && said.fields.generation === item.fields.generation ? { state: said.fields.state, detail: said.fields.detail, go: said.fields.go, goWords: said.fields.goWords } : { state: undefined, detail: undefined, go: undefined, goWords: undefined }) };
  const from = String(f.source ?? "");
  return {
    id: item.id,
    name: String(f.name ?? ""),
    from,
    kind: /^[a-z][a-z0-9+.-]*:\/\//i.test(from) ? "repository" : "folder",
    ...(typeof f.by === "string" ? { by: f.by } : {}),
    on: f.status !== "superseded",
    generation: typeof f.generation === "number" ? f.generation : 0,
    ...(STATES.includes(f.state as State) ? { state: f.state as State } : {}),
    ...(typeof f.detail === "string" && f.detail ? { detail: f.detail } : {}),
    ...(typeof f.go === "string" && f.go ? { go: f.go, ...(typeof f.goWords === "string" && f.goWords ? { goWords: f.goWords } : {}) } : {}),
    ...(version ? { version } : {}),
    ...(want ? { want } : {}),
    ...(runs ? { runs } : {}),
    ...(newest ? { newest } : {}),
    ...(newer ? { newer } : {}),
    ...(follow !== undefined ? { follow } : {}),
    ...(update ? { update } : {}),
  };
}

/**
 * The versions an undo went back from, which following the source doesn't take again: the one said when it was
 * noticed (`passed`), what ran at a generation after this one, and, until what runs it speaks again, the newest
 * said for a generation after this one. A person may still reload to any of them.
 */
function passedOf(item: Item, said?: Item): Set<string> {
  const out = new Set<string>();
  if (!said || said.fields.source !== item.fields.source) return out;
  const generation = typeof item.fields.generation === "number" ? item.fields.generation : 0;
  if (typeof said.fields.passed === "string" && VERSION_ID.test(said.fields.passed)) out.add(said.fields.passed);
  for (const [g, id] of Object.entries(ranOf(said.fields.ran))) if (Number(g) > generation) out.add(id);
  const at = said.fields.generation;
  const newest = versionOf(said.fields.newest);
  if (typeof at === "number" && at > generation && newest) out.add(newest.id);
  return out;
}

/** The newest is older than what runs, both dated: a check from before a fetch of the head. Never followed back. */
const olderThan = (newest: Version, runs?: Version): boolean => !!newest.at && !!runs?.at && Date.parse(newest.at) < Date.parse(runs.at);

const newId = () => `i_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
/** A field from one value to another: nothing when it stays. */
const move = (id: string, field: string, was: Json | undefined, now: Json | undefined): Fact[] =>
  JSON.stringify(was) === JSON.stringify(now) ? [] : [...(was !== undefined ? [["-", id, field, was] as Fact] : []), ...(now !== undefined ? [["+", id, field, now] as Fact] : [])];

const refuse = (code: string, message: string): never => {
  throw new Refused({ code: `plugins.${code}`, message, by: { plugin: "plugins" } });
};

const plugins: Plugin<PluginsConfig> = {
  id: "plugins",
  about: "The plugins this map was given from the map itself, from a folder or a repository.",
  category: "system",
  inject: ["types.define", "action.register", "graph.read"],
  apply(ctx: Context, config: PluginsConfig = {}) {
    const define = ctx.get<TypesDefine>("types.define");
    define.flavour(PLUGIN_DEF);
    define.flavour(STATE_DEF);
    const graph = ctx.get<GraphRead>("graph.read");
    const register = ctx.get<ActionRegister>("action.register");
    const kinds = (config.kinds ?? []).filter((k): k is Kind => k === "folder" || k === "repository");
    const max = Number.isInteger(config.max) && config.max! >= 0 ? config.max! : MAX_DEFAULT;
    const runner = typeof config.runner === "string" && config.runner ? config.runner : undefined;
    const help = typeof config.help === "string" && /^(\/[^/]|https:\/\/)/.test(config.help) ? config.help : undefined;
    const origins = config.origins?.length ? config.origins.map((o) => new URL(o).origin) : ["https://github.com"];

    /** Every item, a page at a time: the map holds at most a few, so the first page is nearly always all. */
    const all = async (type = FLAVOUR): Promise<Item[]> => {
      const out: Item[] = [];
      let after: string | undefined;
      do {
        const page = await graph.of(type, { limit: LIMIT_MAX, ...(after ? { after } : {}) });
        out.push(...page.items);
        after = page.next;
      } while (after);
      return out;
    };
    const named = async (name: unknown): Promise<Item> => {
      if (typeof name !== "string" || !PLUGIN_NAME.test(name)) return refuse("name", "Name a plugin given to this map.");
      const item = (await all()).find((i) => i.fields.name === name);
      return item ?? refuse("unknown", `No plugin named ${name} was given to this map.`);
    };
    const NAME: JsonSchema = { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false };
    const VERSION: JsonSchema = {
      type: "object",
      properties: { id: { type: "string", description: "A commit's full hash." }, at: { type: "string", description: "When it was made, ISO 8601." }, words: { type: "string", description: "Its first line." } },
      required: ["id"],
      additionalProperties: false,
    };

    register.register({
      name: ACTIONS.add,
      title: "Give the map a plugin, from a repository or a folder",
      doc: "Whatever runs the map fetches it and starts it. Its name is the repository's or the folder's.",
      input: { type: "object", properties: { from: { type: "string", description: "A repository's address (https://…) or a folder's whole path." } }, required: ["from"], additionalProperties: false },
      async run(input: { from: string }, call: ActionContext) {
        const s = sourceOf(input.from, kinds, origins);
        if ("error" in s) return refuse("source", s.error);
        const items = await all();
        const had = items.find((i) => i.fields.name === s.name);
        const on = items.filter((i) => i.fields.status !== "superseded");
        if (had && had.fields.status !== "superseded") return refuse("taken", had.fields.source === s.from ? `${s.name} is given already.` : `${had.fields.source} runs as ${s.name} here already: take it off first.`);
        if (on.length >= max) return refuse("max", `This map runs at most ${max} plugins given to it. Take one off first.`);
        const by = call.caller.actor?.id;
        if (had) {
          const f = had.fields;
          const generation = (typeof f.generation === "number" ? f.generation : 0) + 1;
          // From another source, a version pinned of the one before means nothing: it goes.
          // From another source, a version pinned of the one before means nothing: it goes, and it follows again.
          const same = f.source === s.from;
          const version = same ? f.version : undefined;
          const follow = same ? f.follow : undefined;
          call.write([...move(had.id, "status", f.status, "current"), ...move(had.id, "source", f.source, s.from), ...move(had.id, "by", f.by, by), ...move(had.id, "generation", f.generation, generation), ...move(had.id, "version", f.version, version), ...move(had.id, "follow", f.follow, follow)]);
          const { version: _v, follow: _f, ...rest } = f;
          return givenOf({ ...had, fields: { ...rest, status: "current", source: s.from, generation, ...(by ? { by } : {}), ...(version !== undefined ? { version } : {}), ...(follow !== undefined ? { follow } : {}) } }) as unknown as Json;
        }
        const id = newId();
        const fields: Record<string, Json> = { type: FLAVOUR, status: "current", title: s.name, name: s.name, source: s.from, generation: 1, ...(by ? { by } : {}) };
        call.write(Object.entries(fields).map(([k, v]) => ["+", id, k, v] as Fact));
        const { type: _t, ...rest } = fields;
        return givenOf({ id, type: FLAVOUR, fields: rest }) as unknown as Json;
      },
    });

    /** What was said of a plugin item: its `plugin-state` item. */
    const saidOf = async (item: Item): Promise<Item | undefined> => (await saidOfAll([item.id])).get(item.id);
    /** The state items of plugin items, by their fixed ids: none that isn't one passes for it. */
    const saidOfAll = async (ids: string[]): Promise<Map<string, Item>> => {
      const out = new Map<string, Item>();
      for (let i = 0; i < ids.length; i += LIMIT_MAX) {
        const got = await graph.get(ids.slice(i, i + LIMIT_MAX).map(stateIdOf));
        for (const s of got) if (s && s.type === STATE_FLAVOUR && typeof s.fields.plugin === "string" && s.id === stateIdOf(s.fields.plugin)) out.set(s.fields.plugin, s);
      }
      return out;
    };

    register.register({
      name: ACTIONS.reload,
      title: "Update a plugin given to the map to its newest version, and start it again",
      doc:
        "From the source it was given from, never another: what runs it fetches the source's default branch as it is now, " +
        "whatever was last checked, and starts it again. Undo goes back to the version before. Agents may, as people may.",
      input: NAME,
      async run(input: { name: string }, call: ActionContext) {
        const item = await named(input.name);
        if (item.fields.status === "superseded") return refuse("off", `${input.name} is taken off: add it again.`);
        const said = await saidOf(item);
        const was = givenOf(item, said);
        const generation = was.generation + 1;
        // The newest now, whatever was last checked: the pin goes, and what runs it fetches its source's default branch
        // as it is, then says which version that was (`runs`, `ran`), so an undo still goes back to the version before.
        // Only the version and the generation move: the source, its name and who gave it stay as they are.
        call.write([...move(item.id, "version", item.fields.version, undefined), ...move(item.id, "generation", item.fields.generation, generation)]);
        const { version: _pin, ...rest } = item.fields;
        const fields = { ...rest, generation };
        const from = was.runs?.id ?? was.want;
        return { ...givenOf({ ...item, fields }, said), ...(from ? { from: shortVersion(from) } : {}) } as unknown as Json;
      },
    });

    register.register({
      name: ACTIONS.follow,
      title: "Have a plugin follow its repository, or stay on the version that runs",
      doc:
        "follow true: what runs the map updates it to each newer version at its source by itself, starting now when one is there. " +
        "follow false: it stays on the version that runs until someone reloads it. Undo takes it back.",
      input: { type: "object", properties: { name: { type: "string" }, follow: { type: "boolean" } }, required: ["name", "follow"], additionalProperties: false },
      async run(input: { name: string; follow: boolean }, call: ActionContext) {
        const item = await named(input.name);
        if (item.fields.status === "superseded") return refuse("off", `${input.name} is taken off: add it again.`);
        const said = await saidOf(item);
        const was = givenOf(item, said);
        if (was.kind !== "repository") return refuse("folder", `${input.name} runs what its folder holds: it has no versions to follow.`);
        const fields: Record<string, Json> = { ...item.fields };
        if (input.follow) {
          // Following again takes the newest now, if there is a newer one: what an undo went back from too, since a person
          // asked. The pin goes; a generation on, what runs it fetches the default branch as it is now.
          delete fields.follow;
          delete fields.version;
          call.write([...move(item.id, "follow", item.fields.follow, undefined), ...move(item.id, "version", item.fields.version, undefined)]);
          if (was.newer) {
            const generation = was.generation + 1;
            call.write(move(item.id, "generation", item.fields.generation, generation));
            Object.assign(fields, { generation });
          }
        } else {
          // It stays on what runs: pinned, so a restart or an undo elsewhere fetches it again.
          const at = was.runs?.id ?? was.want ?? (typeof item.fields.version === "string" ? item.fields.version : undefined);
          call.write([...move(item.id, "follow", item.fields.follow, false), ...move(item.id, "version", item.fields.version, at)]);
          Object.assign(fields, { follow: false, ...(at ? { version: at } : {}) });
        }
        return givenOf({ ...item, fields }, said) as unknown as Json;
      },
    });

    register.register({
      name: ACTIONS.remove,
      title: "Take a plugin given to the map off",
      doc: "It stops, and what it added goes with it. Undo gives it back.",
      input: NAME,
      async run(input: { name: string }, call: ActionContext) {
        const item = await named(input.name);
        if (item.fields.status === "superseded") return refuse("off", `${input.name} is taken off already.`);
        call.write(move(item.id, "status", item.fields.status, "superseded"));
        return givenOf({ ...item, fields: { ...item.fields, status: "superseded" } }) as unknown as Json;
      },
    });

    register.register({
      name: ACTIONS.state,
      title: "Say how a plugin given to the map is going",
      doc: "For whatever runs the map. Refused for an older generation.",
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          generation: { type: "integer" },
          state: { type: "string", enum: [...STATES] },
          detail: { type: "string" },
          go: { type: "string" },
          goWords: { type: "string" },
          runs: VERSION,
          newest: VERSION,
        },
        required: ["name", "generation", "state"],
        additionalProperties: false,
      },
      async run(input: StateInput, call: ActionContext) {
        if (runner && call.caller.actor?.id !== runner) return refuse("runner", "Only what runs this map's plugins says how one is going.");
        const item = await named(input.name);
        if (input.generation !== item.fields.generation) return refuse("stale", `${input.name} is at generation ${item.fields.generation}, not ${input.generation}.`);
        const detail = input.detail ? input.detail.slice(0, 2000) : undefined;
        const go = input.go && /^(https?:\/\/|\/)/.test(input.go) ? input.go : undefined;
        const goWords = go && input.goWords ? input.goWords.trim().slice(0, 60) || undefined : undefined;
        // Said on an item of its own, never on the plugin's: an add can be undone after its plugin started.
        const had = await saidOf(item);
        const runs = versionOf(input.runs);
        // The newest is the source's, not the generation's: kept when this word doesn't say it.
        const same = had?.fields.source === item.fields.source;
        const newest = input.newest !== undefined ? versionOf(input.newest) : same ? versionOf(had?.fields.newest) : undefined;
        // What ran at each generation, the last RAN_MAX of them: an undo back to a generation fetches it again.
        const ranWas = same ? ranOf(had?.fields.ran) : {};
        // Said for a generation after this one: an undo went back, from the version that generation ran or wanted.
        const back = same && typeof had?.fields.generation === "number" && had.fields.generation > input.generation;
        const passedWas = same && typeof had?.fields.passed === "string" && VERSION_ID.test(had.fields.passed) ? had.fields.passed : undefined;
        const passed = back ? (ranWas[String(had!.fields.generation)] ?? versionOf(had!.fields.newest)?.id ?? passedWas) : passedWas;
        const ranNow = runs ? Object.fromEntries(Object.entries({ ...ranWas, [String(input.generation)]: runs.id }).sort(([a], [b]) => Number(b) - Number(a)).slice(0, RAN_MAX)) : ranWas;
        const ran = Object.keys(ranNow).length ? ranNow : undefined;
        const source = String(item.fields.source ?? "");
        const now: Record<string, Json | undefined> = { source, generation: input.generation, state: input.state, detail, go, goWords, runs: runs as Json | undefined, newest: newest as Json | undefined, ran, passed };
        if (had) call.write(Object.entries(now).flatMap(([k, v]) => move(had.id, k, had.fields[k], v)));
        else {
          const id = stateIdOf(item.id);
          call.write([["+", id, "type", STATE_FLAVOUR], ["+", id, "status", "current"], ["+", id, "title", `How ${input.name} is going`], ["+", id, "plugin", item.id], ...Object.entries(now).flatMap(([k, v]) => (v === undefined ? [] : [["+", id, k, v] as Fact]))]);
        }
        const said: Item = { id: had?.id ?? "", type: STATE_FLAVOUR, fields: Object.fromEntries(Object.entries(now).filter(([, v]) => v !== undefined)) as Record<string, Json> };
        return givenOf(item, said) as unknown as Json;
      },
    });

    register.register({
      name: ACTIONS.list,
      title: "List the plugins given to the map",
      doc: "Writes nothing: what the map takes plugins from, and a page of the plugins given, taken off ones too.",
      input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: LIMIT_MAX }, after: { type: "string" } }, additionalProperties: false },
      async run(input: { limit?: number; after?: string }) {
        const page = await graph.of(FLAVOUR, { limit: Math.min(input.limit ?? LIMIT_MAX, LIMIT_MAX), ...(input.after ? { after: input.after } : {}) });
        const said = await saidOfAll(page.items.map((i) => i.id));
        const out: GivenPage = { kinds, ...(help ? { help } : {}), items: page.items.map((i) => givenOf(i, said.get(i.id))), ...(page.next ? { next: page.next } : {}) };
        return out as unknown as Json;
      },
    });
  },
};

export default plugins;
