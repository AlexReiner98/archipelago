/**
 * The loader (Cordis §5.2): a config tree the orchestrator edits, realised
 * as fibers and kept in step with them.
 *
 * - An entry names a plugin module, its config, whether it is disabled, and
 *   the interception metadata its context carries. An entry without a plugin
 *   is a group: its children inherit `disabled` and `intercept`.
 * - Applying a tree reconciles by id and changes each fiber the least it
 *   can: a new url rebuilds it, a new config reloads it, `disabled` unloads
 *   or loads it, `intercept` updates in place, a move only changes order.
 * - Order: an entry's position is its path of indices from the root, read
 *   live, so every broker orders contributions by the tree (`byPosition`).
 * - HMR (§5.2.2, Algorithm 10): `reload` re-imports changed modules first
 *   and swaps fibers only if every import succeeded. One that fails as they
 *   start is tried again once the rest have. If a changed one that ran before
 *   still doesn't start, what ran before comes back, for all that changed.
 * - `swap` changes a group of entries or none of them: it imports first,
 *   and starts what ran before again when the new ones don't start. An
 *   entry that doesn't unload is stuck: off until the host restarts.
 *
 * Isomorphic: the host gives it `import`. It provides `loader.tree` and
 * `loader.entries` (spec/loader.md) on the runtime's root, so a plugin can
 * change the tree too.
 */
import type { EntrySwap, LoaderEntries, LoaderTree, SwapResult } from "../spec/loader.ts";
import type { Context, Fiber, Meta, Plugin, Runtime, State } from "./core.ts";

export interface Entry {
  /** Stable: the key the tree is reconciled by. */
  id: string;
  /** The plugin module's URL, relative to the loader's base. Absent: a group. */
  plugin?: string;
  config?: unknown;
  disabled?: boolean;
  /** Interception metadata for its context (`actor`, `run`, …). */
  intercept?: Meta;
  /** A group's entries. */
  children?: Entry[];
}

export interface LoaderOptions {
  /** What entry urls resolve against. */
  base: string;
  /** Imports a plugin module. The host decides how a changed module is fetched fresh. */
  import(url: string): Promise<unknown>;
}

export interface EntryStatus {
  id: string;
  plugin?: string;
  /**
   * `off`: disabled in the tree. `waiting`: on, but a capability it injects
   * isn't provided (see `missing`). `failed`: its import or apply threw.
   * Otherwise its fiber's state.
   */
  state: State | "off" | "waiting" | "group";
  position: number[];
  /** What a waiting entry waits for. */
  missing?: string[];
  error?: string;
}

interface Node {
  entry: Entry;
  url?: string;
  path: number[];
  disabled: boolean;
  meta: Meta;
  fiber?: Fiber;
  error?: unknown;
}

interface Planned {
  entry: Entry;
  url?: string;
  path: number[];
  disabled: boolean;
  meta: Meta;
}

/** The plugin a module exports. */
export function pluginOf(mod: unknown, url: string): Plugin {
  const m = mod as { default?: unknown };
  const plugin = (m && typeof m === "object" && "default" in m ? m.default : mod) as Plugin;
  if (!plugin || typeof plugin.id !== "string" || typeof plugin.apply !== "function") {
    throw new Error(`${url} does not export a plugin (an object with id and apply)`);
  }
  return plugin;
}

/** The tree's entries copied, configs shared: a config may hold functions, which can't be cloned. */
const copy = (tree: Entry[]): Entry[] => tree.map((e) => ({ ...e, ...(e.children ? { children: copy(e.children) } : {}) }));

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const textOf = (e: unknown) => String((e as Error)?.message ?? e);

/** An entry before a swap: what to compare with after it. */
interface Was {
  state: EntryStatus["state"];
  committed: unknown;
  /** The keys it provided, its children's included. */
  provides: string[];
  /** How much of it hadn't undone. */
  left: number;
  /** Why it had failed, as thrown. */
  error: unknown;
  fiber?: Fiber;
}

/** A hot reload whose new versions don't all start: what ran before is back, but for what is stuck. */
export class DidNotStart extends Error {}

type Failed = Extract<SwapResult, { ok: false }>;

export class Loader {
  readonly runtime: Runtime;
  readonly options: LoaderOptions;
  tree: Entry[] = [];
  /** The first tree applied: the host's template. */
  private first?: Entry[];
  /** The host's template with every swap's changes. */
  private template?: Entry[];
  private watchers = new Set<() => void>();
  private templateWatchers = new Set<() => void>();
  private nodes = new Map<string, Node>();
  /** One apply or reload at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(runtime: Runtime, options: LoaderOptions) {
    this.runtime = runtime;
    this.options = options;
    runtime.root.provide<LoaderTree>("loader.tree", (_caller, from) => ({
      tree: () => copy(this.tree),
      base: () => copy(this.first ?? this.tree),
      status: () => this.status(),
      edit: (change) => this.edit(change as (t: Entry[]) => Entry[]),
      watch: (on) =>
        from.effect(() => {
          this.watchers.add(on);
          return () => void this.watchers.delete(on);
        }),
    }));
    runtime.root.provide<LoaderEntries>("loader.entries", (_caller, from) => ({
      template: () => copy(this.template ?? this.tree),
      swap: (change, keep) => this.swap(change, keep),
      watch: (on) =>
        from.effect(() => {
          this.templateWatchers.add(on);
          return () => void this.templateWatchers.delete(on);
        }),
    }));
  }

  private fire(watchers: Set<() => void>): void {
    for (const on of [...watchers]) {
      try {
        on();
      } catch (err) {
        this.runtime.onError(this.runtime.rootFiber, err);
      }
    }
  }

  /** Why an entry stays off until the host restarts; undefined when it isn't stuck. */
  private stuck(id: string): Error | undefined {
    const note = this.runtime.swaps.get(id);
    return note?.stuck ? new Error(note.message) : undefined;
  }

  /** Forgets that an entry was kept, once it has changed. A stuck one stays stuck. */
  private changed(id: string): void {
    if (!this.stuck(id)) this.runtime.swaps.delete(id);
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => {});
    return next;
  }

  url(plugin: string): string {
    return new URL(plugin, this.options.base).href;
  }

  private plan(tree: Entry[]): Map<string, Planned> {
    const out = new Map<string, Planned>();
    const walk = (entries: Entry[], path: number[], disabled: boolean, meta: Meta) => {
      entries.forEach((entry, i) => {
        if (out.has(entry.id)) throw new Error(`config tree: the id ${entry.id} is used twice`);
        const p = { entry, path: [...path, i], disabled: disabled || !!entry.disabled, meta: { ...meta, ...entry.intercept } };
        out.set(entry.id, { ...p, url: entry.plugin ? this.url(entry.plugin) : undefined });
        if (entry.children) walk(entry.children, p.path, p.disabled, p.meta);
      });
    };
    walk(tree, [], false, {});
    return out;
  }

  /**
   * Makes the running system match `tree`. Modules are imported together;
   * dependencies decide when each fiber activates, not the order here.
   */
  apply(tree: Entry[]): Promise<void> {
    return this.serial(() => this.reconcile(tree));
  }

  private async reconcile(tree: Entry[]): Promise<void> {
    const plan = this.plan(tree);
    const leaving: Promise<void>[] = [];
    for (const [id, node] of this.nodes) {
      const next = plan.get(id);
      if (!next || next.url !== node.url) {
        if (node.fiber) leaving.push(Promise.resolve(node.fiber.dispose()));
        this.nodes.delete(id);
        this.changed(id);
      }
    }
    await Promise.all(leaving);

    const fresh = [...plan.values()].filter((p) => !this.nodes.has(p.entry.id));
    const imported = await Promise.allSettled(
      fresh.map((p) => (p.url && !this.stuck(p.entry.id) ? this.options.import(p.url).then((m) => pluginOf(m, p.url!)) : Promise.resolve(undefined))),
    );

    const changes: Promise<void>[] = [];
    for (const [id, node] of this.nodes) {
      const next = plan.get(id)!;
      const was = node.entry;
      node.entry = next.entry;
      node.path = next.path;
      if (!same(node.meta, next.meta)) {
        node.meta = next.meta;
        // Interception is read at call time: no reload.
        if (node.fiber) node.fiber.ctx.meta = { all: { ...next.meta }, keys: node.fiber.ctx.meta.keys };
      }
      if (!node.fiber) continue;
      if (!same(was.config, next.entry.config)) changes.push(node.fiber.update(next.entry.config));
      if (node.disabled !== next.disabled) {
        node.disabled = next.disabled;
        changes.push(node.fiber.setDisabled(next.disabled));
      }
    }

    fresh.forEach((p, i) => {
      const node: Node = { entry: p.entry, url: p.url, path: p.path, disabled: p.disabled, meta: p.meta };
      this.nodes.set(p.entry.id, node);
      const r = imported[i]!;
      if (r.status === "rejected") {
        node.error = r.reason;
        this.runtime.onError(this.runtime.rootFiber, r.reason);
      } else if (r.value) {
        node.fiber = this.instantiate(node, r.value);
      } else {
        node.error = this.stuck(p.entry.id);
      }
    });

    this.tree = tree;
    this.first ??= copy(tree);
    this.template ??= copy(tree);
    // A move changes which provider is first: let every fiber look again.
    this.runtime.reorder();
    await Promise.all(changes);
    await this.runtime.settle();
    this.fire(this.watchers);
  }

  private instantiate(node: Node, plugin: Plugin): Fiber {
    const ctx: Context = this.runtime.root.intercept(node.meta);
    const fiber = ctx.plugin(plugin, node.entry.config, { position: () => node.path, disabled: node.disabled, source: node.url });
    return fiber;
  }

  /**
   * Hot reload (Algorithm 10): the entries whose module is in `urls` are
   * rebuilt from a fresh import. Every module is imported before any fiber
   * is touched, so a module that fails to import leaves the system as it
   * was, and the error is thrown. When one that was active doesn't start
   * again, they all go back to what ran before, and `DidNotStart` is thrown.
   * One that only waits isn't put back: what it waits for may come next.
   */
  reload(urls: Iterable<string>): Promise<string[]> {
    const set = new Set(urls);
    return this.serial(async () => {
      // In the tree's order, as the host starts them, whatever has been put back since.
      const stale = this.status().map((s) => this.nodes.get(s.id)!).filter((n) => n.url && set.has(n.url) && !this.stuck(n.entry.id));
      const plugins = await Promise.all(stale.map((n) => this.options.import(n.url!).then((m) => pluginOf(m, n.url!))));
      const was = this.before();
      const old = new Map(stale.map((n) => [n.entry.id, { ...n }] as const));
      await Promise.all(stale.map((n) => n.fiber?.dispose()));
      stale.forEach((n, i) => {
        n.error = undefined;
        n.fiber = this.instantiate(n, plugins[i]!);
      });
      await this.runtime.settle();
      await this.again(was);
      const bad = this.status().filter((s) => old.has(s.id) && s.state === "failed" && was.get(s.id)!.state === "active");
      if (bad.length) throw await this.putBack(old, bad.map((s) => `${s.id} didn't start: ${s.error}`).join("; "), was);
      for (const id of old.keys()) this.changed(id);
      return [...old.keys()];
    });
  }

  /** Puts back what a hot reload replaced (`old`), and says why. */
  private async putBack(old: Map<string, Node>, why: string, was: Map<string, Was>): Promise<DidNotStart> {
    const made = new Map([...old.keys()].map((id) => [id, this.nodes.get(id)!] as const));
    await Promise.all([...made.values()].map((n) => n.fiber?.dispose()));
    for (const id of made.keys()) this.nodes.delete(id);
    await this.runtime.settle();
    // What is left of either version, or of one that uses them, may be running still.
    const hung = new Map([...this.unclean(was, old), ...this.unclean(was, made)]);
    const { message } = await this.restore("apply", why, old, hung, was);
    const stuck = [...hung].map(([id, r]) => `${id} didn't unload cleanly (${r})`).join(", ");
    const said = stuck ? `${message}; off until a restart: ${stuck}` : message;
    const time = new Date().toISOString();
    for (const id of old.keys()) if (!this.stuck(id)) this.runtime.swaps.set(id, { stuck: false, message: said, time });
    return new DidNotStart(said);
  }

  /**
   * Tries again what failed since `was`, in the tree's order: one may have
   * started before another had added what it needs, which isn't a key it
   * injects (a type's base, say). It goes on while that helps, at most once
   * for each that failed at first. One with something left to undo isn't
   * tried: it may be running still.
   */
  private async again(was: Map<string, Was>): Promise<void> {
    const failed = () =>
      this.status().flatMap((s) => {
        const f = this.nodes.get(s.id)!.fiber;
        const w = was.get(s.id);
        const left = f === w?.fiber ? (w?.left ?? 0) : 0;
        return s.state === "failed" && f && f.error !== w?.error && f.left.length <= left ? [f] : [];
      });
    let todo = failed();
    for (let rounds = todo.length; rounds && todo.length; rounds--) {
      let helped = false;
      for (const f of todo) {
        // Another's start may have moved it on already.
        if (f.state !== "failed") continue;
        await f.update(f.config);
        await this.runtime.settle();
        if (f.state !== "failed") helped = true;
      }
      if (!helped) return;
      todo = failed();
    }
  }

  /** Edits the tree and applies it. */
  edit(change: (tree: Entry[]) => Entry[]): Promise<void> {
    // Copied, configs shared: a server config holds functions, which structuredClone refuses.
    return this.serial(() => this.reconcile(change(copy(this.tree))));
  }

  /**
   * Changes a group of entries, or none of them (spec/loader.md). It takes
   * one turn, so no edit or hot reload runs partway through. The tree and
   * the template change only once `keep` has finished.
   */
  swap(change: EntrySwap, keep?: () => Promise<void>): Promise<SwapResult> {
    return this.serial(async () => {
      try {
        return await this.exchange(change, keep);
      } finally {
        this.handed?.();
        this.handed = undefined;
      }
    });
  }

  /** Ends the running swap's handover (Fiber `handover`). */
  private handed?: () => void;

  private async exchange(change: EntrySwap, keep?: () => Promise<void>): Promise<SwapResult> {
    const puts = change.put ?? [];
    const removed = new Set(change.remove ?? []);
    const ids = [...new Set([...puts.map((p) => p.now.id), ...removed])];
    /** Said on each entry that stays as it was. */
    const kept = (result: Failed): Failed => {
      for (const id of ids) {
        if (this.nodes.has(id) && !this.stuck(id)) this.runtime.swaps.set(id, { stuck: false, message: result.message, time: new Date().toISOString() });
      }
      return result;
    };
    const no = (at: Failed["at"], message: string, stuck: string[] = []) => kept({ ok: false, at, message, stuck });

    const template = this.template ?? this.tree;
    const wrong = this.misfit(change, template);
    if (wrong) return no("plan", wrong, puts.map((p) => p.now.id).filter((id) => this.stuck(id)));
    const lay = (tree: Entry[], pick: "template" | "now"): Entry[] => {
      const out = copy(tree);
      for (const id of removed) {
        const at = locate(out, id);
        if (at) at.list.splice(at.index, 1);
      }
      for (const p of puts) {
        const at = locate(out, p[pick].id);
        if (at) at.list[at.index] = { ...p[pick] };
        else out.push({ ...p[pick] });
      }
      return out;
    };
    const nextTemplate = lay(template, "template");
    const next = lay(this.tree, "now");
    let plan: Map<string, Planned>;
    try {
      this.plan(nextTemplate);
      plan = this.plan(next);
    } catch (err) {
      return no("plan", textOf(err));
    }

    // An entry put as it already runs isn't touched; one that failed is tried again.
    const fresh = puts.map((p) => plan.get(p.now.id)!).filter((p) => {
      const n = this.nodes.get(p.entry.id);
      return !n?.fiber || n.url !== p.url || n.disabled !== p.disabled || !same(n.meta, p.meta) || !same(n.entry.config, p.entry.config);
    });
    const imported = await Promise.allSettled(fresh.map((p) => this.options.import(p.url!).then((m) => pluginOf(m, p.url!))));
    const bad = imported.findIndex((r) => r.status === "rejected");
    if (bad >= 0) {
      const reason = (imported[bad] as PromiseRejectedResult).reason;
      this.runtime.onError(this.runtime.rootFiber, reason);
      return no("import", `${fresh[bad]!.entry.id} didn't import: ${textOf(reason)}`);
    }

    const leaving = [...fresh.map((p) => p.entry.id), ...removed].map((id) => this.nodes.get(id)).filter((n) => !!n);
    // Something of it may be running still, from when it last reloaded: it goes on as it is.
    const unsure = leaving.find((n) => n.fiber?.left.length);
    if (unsure) return no("unload", `${unsure.entry.id} didn't undo cleanly when it last reloaded (${textOf(unsure.fiber!.left[0])}): restart before changing it`);

    // Each one loaded again in its place hands over: what draws its views can keep them until this swap ends.
    const handover = new Promise<void>((ok) => (this.handed = ok));
    for (const n of leaving) if (n.fiber && !removed.has(n.entry.id)) n.fiber.handover = handover;
    const was = this.before();
    const gone = new Map(leaving.map((n) => [n.entry.id, n] as const));
    await Promise.all(leaving.map((n) => n.fiber?.dispose()));
    for (const id of gone.keys()) this.nodes.delete(id);
    await this.runtime.settle();
    const hung = this.unclean(was, gone);
    if (hung.size) return kept(await this.restore("unload", "", gone, hung, was));

    for (const [id, node] of this.nodes) {
      node.entry = plan.get(id)!.entry;
      node.path = plan.get(id)!.path;
    }
    const made = fresh.map((p, i) => {
      const node: Node = { entry: p.entry, url: p.url, path: p.path, disabled: p.disabled, meta: p.meta };
      this.nodes.set(p.entry.id, node);
      node.fiber = this.instantiate(node, (imported[i] as PromiseFulfilledResult<Plugin>).value);
      return node;
    });
    this.runtime.reorder();
    await this.runtime.settle();

    let at: Failed["at"] = "apply";
    // A plugin that used only what was taken out waits for it: that is what removing it means.
    let why = this.broken(was, new Set([...removed].flatMap((id) => was.get(id)?.provides ?? [])), new Set(), fresh.map((p) => p.entry.id));
    // One that moved to a new provider unloaded just now, too.
    const late = this.unclean(was, new Map());
    if (late.size && !why) {
      at = "unload";
      why = [...late].map(([id, r]) => `${id} didn't unload cleanly: ${r}`).join("; ");
    }
    if (!why && keep) {
      try {
        await keep();
      } catch (err) {
        at = "keep";
        why = textOf(err);
      }
    }
    if (why) {
      await Promise.all(made.map((n) => n.fiber?.dispose()));
      for (const n of made) this.nodes.delete(n.entry.id);
      await this.runtime.settle();
      return kept(await this.restore(at, why, gone, this.unclean(was, new Map(made.map((n) => [n.entry.id, n]))), was));
    }

    this.tree = next;
    this.template = nextTemplate;
    for (const id of ids) this.changed(id);
    // In the tree's order: what loaded, or loaded again.
    const reloaded = this.status().map((s) => s.id).filter((id) => {
      const committed = this.fiber(id)?.committed;
      return committed && committed !== was.get(id)?.committed;
    });
    this.fire(this.watchers);
    this.fire(this.templateWatchers);
    return { ok: true, reloaded };
  }

  /** What is wrong with a swap before anything is imported; undefined when it will do. */
  private misfit({ put = [], remove = [] }: EntrySwap, template: Entry[]): string | undefined {
    const entry = (id: string) => [template, this.tree].map((t) => locate(t, id)).find((at) => !!at);
    const isGroup = (id: string) => {
      const at = entry(id);
      return !!at && !at.list[at.index]!.plugin;
    };
    const seen = new Set<string>();
    for (const { template: t, now } of put) {
      if (t.id !== now.id || t.plugin !== now.plugin) return `${t.id}: its template and what loads now are two plugins`;
      if (!now.plugin || t.children || now.children || isGroup(now.id)) return `${now.id}: a swap changes plugins, not groups`;
      if (seen.has(now.id)) return `${now.id} is there twice`;
      seen.add(now.id);
      const stuck = this.stuck(now.id);
      if (stuck) return stuck.message;
    }
    for (const id of remove) {
      if (seen.has(id)) return `${id} is both put and removed`;
      if (!entry(id)) return `no entry ${id}`;
      if (isGroup(id)) return `${id}: a swap changes plugins, not groups`;
    }
    return undefined;
  }

  /** Each entry as it is before a swap. */
  private before(): Map<string, Was> {
    const provides = new Map<Fiber, string[]>();
    for (const f of this.runtime.fibers) {
      let top = f;
      while (top.parent && top.parent !== this.runtime.rootFiber) top = top.parent;
      provides.set(top, [...(provides.get(top) ?? []), ...f.provided()]);
    }
    return new Map(
      this.status().map((s) => {
        const f = this.nodes.get(s.id)!.fiber;
        return [s.id, { state: s.state, committed: f?.committed, provides: (f && provides.get(f)) ?? [], left: f?.left.length ?? 0, error: f?.error, fiber: f }];
      }),
    );
  }

  /** The entries with something that hasn't undone since `was`, and what: of those unloaded (`out`) and those still here. */
  private unclean(was: Map<string, Was>, out: Map<string, Node>): Map<string, string> {
    const found = new Map<string, string>();
    for (const [id, n] of out) {
      // What was unloaded is checked whole: one that just started had nothing to undo before.
      if (n.fiber?.left.length) found.set(id, textOf(n.fiber.left[0]));
    }
    for (const [id, n] of this.nodes) {
      const left = n.fiber?.left ?? [];
      const had = was.get(id)?.left ?? 0;
      if (left.length > had) found.set(id, textOf(left[had]));
    }
    return found;
  }

  /**
   * Why a swap's entries won't do, or undefined. One that ran before must
   * run now, unless it waits only for what was taken out (`lost`, and what
   * those that wait for it provided) or is in `skip`. A new one (`fresh`)
   * must start, or wait where the one it replaced did.
   */
  private broken(was: Map<string, Was>, lost: Set<string>, skip: Set<string>, fresh: string[] = []): string | undefined {
    const now = this.status();
    const fine = new Set(skip);
    for (let grew = true; grew; ) {
      grew = false;
      for (const s of now) {
        if (fine.has(s.id) || fresh.includes(s.id) || s.state !== "waiting" || !s.missing!.every((k) => lost.has(k))) continue;
        fine.add(s.id);
        for (const k of was.get(s.id)?.provides ?? []) lost.add(k);
        grew = true;
      }
    }
    const bad = now.find((s) => {
      if (fine.has(s.id)) return false;
      if (fresh.includes(s.id)) return s.state === "failed" || (s.state === "waiting" && was.get(s.id)?.state !== "waiting");
      return was.get(s.id)?.state === "active" && (s.state === "failed" || s.state === "waiting");
    });
    return bad && `${bad.id} ${bad.state === "failed" ? `failed: ${bad.error}` : `would wait for ${bad.missing!.join(", ")}`}`;
  }

  /** Keeps entries off until the host restarts. */
  private async hold(hung: Map<string, string>): Promise<void> {
    const time = new Date().toISOString();
    for (const [id, reason] of hung) {
      this.runtime.swaps.set(id, { stuck: true, message: `Off until a restart: ${id} didn't unload cleanly (${reason})`, time });
      const node = this.nodes.get(id);
      if (!node) continue;
      await node.fiber?.dispose();
      node.fiber = undefined;
      node.error = this.stuck(id);
    }
    if (hung.size) await this.runtime.settle();
  }

  /**
   * Starts what ran before a swap or a hot reload again, from the modules it
   * had, except what `hung` names: those are stuck, since something of
   * theirs may still be running. One that fails as they start is tried again.
   */
  private async restore(at: Failed["at"], why: string, gone: Map<string, Node>, hung: Map<string, string>, was: Map<string, Was>): Promise<Failed> {
    await this.hold(hung);
    for (const [id, node] of gone) {
      this.nodes.set(id, node);
      const plugin = node.fiber?.plugin;
      const stuck = this.stuck(id);
      if (stuck) node.error = stuck;
      node.fiber = plugin && !stuck ? this.instantiate(node, plugin) : undefined;
    }
    for (const [id, p] of this.plan(this.tree)) {
      const node = this.nodes.get(id);
      if (node) (node.entry = p.entry), (node.path = p.path);
    }
    this.runtime.reorder();
    await this.runtime.settle();
    await this.again(was);
    // Coming back can leave something running too: one that failed to start, or moved to another provider.
    const again = this.unclean(was, new Map());
    await this.hold(again);
    for (const [id, r] of again) if (!hung.has(id)) hung.set(id, r);
    const reason = why || [...hung].map(([id, r]) => `${id} didn't unload cleanly: ${r}`).join("; ");
    const lost = new Set([...hung.keys()].flatMap((id) => was.get(id)?.provides ?? []));
    const bad = again.size ? `${[...again.keys()].join(", ")} didn't unload cleanly` : this.broken(was, lost, new Set(hung.keys()));
    const stuck = [...hung.keys()];
    return bad ? { ok: false, at: "restore", message: `${reason}. Then, putting back what ran before, ${bad}`, stuck } : { ok: false, at, message: reason, stuck };
  }

  fiber(id: string): Fiber | undefined {
    return this.nodes.get(id)?.fiber;
  }

  /** Each entry: its state, its place in the tree, and why it failed. */
  status(): EntryStatus[] {
    return [...this.nodes.values()]
      .sort((a, b) => {
        for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
          const d = a.path[i]! - b.path[i]!;
          if (d) return d;
        }
        return a.path.length - b.path.length;
      })
      .map((n): EntryStatus => {
        const error = n.error ?? n.fiber?.error;
        const f = n.fiber;
        const missing = f && f.state === "inactive" && !n.disabled ? f.missing() : [];
        const state: EntryStatus["state"] = !n.url
          ? "group"
          : !f
            ? "failed"
            : n.disabled && f.state === "inactive"
              ? "off"
              : missing.length
                ? "waiting"
                : f.state;
        return {
          id: n.entry.id,
          plugin: f?.plugin.id,
          state,
          position: n.path,
          ...(missing.length ? { missing } : {}),
          ...(error ? { error: String((error as Error).message ?? error) } : {}),
        };
      });
  }
}

/** Helpers for `edit`: find an entry and the list it sits in. */
export function locate(tree: Entry[], id: string): { list: Entry[]; index: number } | undefined {
  for (let i = 0; i < tree.length; i++) {
    if (tree[i]!.id === id) return { list: tree, index: i };
    const inner = tree[i]!.children && locate(tree[i]!.children!, id);
    if (inner) return inner;
  }
  return undefined;
}

/** Moves an entry to `index` in the group `parent` (null: the root). */
export function move(tree: Entry[], id: string, parent: string | null, index: number): Entry[] {
  const at = locate(tree, id);
  if (!at) throw new Error(`no entry ${id}`);
  const [entry] = at.list.splice(at.index, 1);
  const into = parent === null ? tree : locate(tree, parent);
  const list = Array.isArray(into) ? into : into && (into.list[into.index]!.children ??= []);
  if (!list) throw new Error(`no group ${parent}`);
  list.splice(index, 0, entry!);
  return tree;
}
