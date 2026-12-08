/**
 * Two maps at rest for the sync tests (sync-sealed*.test.ts), each in its
 * own folder with its own keys. They are files apart so that they run at
 * once: each makes two encrypted maps, seconds of Postgres apiece.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ActionInvoke } from "../spec/action.ts";
import type { Fact } from "../spec/changeset.ts";
import type { Actor, Json } from "../spec/common.ts";
import { META } from "../spec/common.ts";
import type { GraphRead } from "../spec/graph.ts";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import graphAtRest from "../plugins/graph/at-rest.ts";
import historyAtRest from "../plugins/history/at-rest.ts";
import interchange from "../plugins/interchange/index.ts";
import schemaAtRest from "../plugins/schema/at-rest.ts";
import syncAtRest from "../plugins/sync/at-rest.ts";
import type { End } from "../plugins/sync/run.ts";
import types from "../plugins/types/index.ts";
import vault from "../plugins/vault/index.ts";
import work from "../plugins/work/index.ts";

const BASE = "mem:/plugins/";
const OWNER: Actor = { id: "person:owner", kind: "person" };
export const SECRET = "Settlement owed to Pat Client";
export const tick = () => new Promise((r) => setTimeout(r, 3));

/** A map at rest in its own folder, with its own keys: an End onto it, and helpers to change it as a person. */
export async function map(home: string, name: string) {
  const data = join(home, name, "data");
  const keys = join(home, name, "keys");
  const root = randomBytes(32).toString("hex");
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  let probe!: Context;
  const p: Plugin = { id: "probe", inject: ["graph.read", "action.invoke"], apply(ctx) { probe = ctx; } };
  const modules: Record<string, Plugin> = {
    "vault.ts": vault,
    "graph.ts": graphAtRest,
    "types.ts": types,
    "work.ts": work,
    "action.ts": action,
    "history.ts": historyAtRest,
    "schema.ts": schemaAtRest,
    "interchange.ts": interchange,
    "sync.ts": syncAtRest,
    "probe.ts": p,
  };
  const loader = new Loader(rt, { base: BASE, import: async (url) => ({ default: modules[url.slice(BASE.length)] }) });
  await loader.apply([
    { id: "vault", plugin: "vault.ts", config: { data, keys, root } },
    { id: "graph", plugin: "graph.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "types", plugin: "types.ts" },
    { id: "work", plugin: "work.ts" },
    { id: "action", plugin: "action.ts" },
    { id: "history", plugin: "history.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "schema", plugin: "schema.ts", config: { store: { dir: join(data, "postgres") } } },
    { id: "interchange", plugin: "interchange.ts" },
    { id: "sync", plugin: "sync.ts", config: { name, store: { dir: join(data, "postgres") } } },
    { id: "probe", plugin: "probe.ts" },
  ]);
  await rt.settle();
  assert.deepEqual(errors, []);
  const as = (who: Actor) => probe.intercept({ [META.actor]: who });
  const end: End = {
    async call<T>(key: string, method: string, args: unknown[], who?: Actor): Promise<T> {
      const cap = as(who ?? OWNER).get<Record<string, (...a: unknown[]) => unknown>>(key);
      return (await cap[method]!(...args)) as T;
    },
  };
  const read = probe.get<GraphRead>("graph.read");
  const invoke = (a: string, input: Json, reason = `${name}: ${a}`) =>
    as(OWNER).get<ActionInvoke>("action.invoke").invoke({ action: a, input, authority: { of: "human", basis: "said on the page" }, reason });
  const write = async (facts: Fact[], reason?: string) => {
    const r = await invoke("interchange.import", { facts: facts as unknown as Json }, reason);
    assert.ok(r.ok, JSON.stringify(r));
    await tick();
  };
  const fields = async (id: string) => {
    const [it] = await read.get([id]);
    return it ? ({ type: it.type, ...it.fields } as Record<string, Json>) : null;
  };
  const set = async (id: string, field: string, value: Json) => {
    const cur = (await fields(id))?.[field];
    await write([...(cur !== undefined ? ([["-", id, field, cur]] as Fact[]) : []), ["+", id, field, value]]);
  };
  /** The journal's own rows: what is stored, sealed or digested. */
  const stored = async () => {
    const r = await invoke("history.since", { limit: 100 });
    assert.ok(r.ok);
    return r.output as unknown as { items: { id: string; header: { action: string; reason: Json; actor: Actor }; facts: Fact[] }[] };
  };
  const verify = async () => {
    const r = await invoke("history.verify", {});
    assert.ok(r.ok, JSON.stringify(r));
    return r.output as { differ: number; examples: Json };
  };
  return { data, end, read, invoke, write, fields, set, stored, verify, errors, stop: () => loader.apply([]) };
}

export const make = (id: string, title: string, note?: string): Fact[] => [["+", id, "type", "work"], ["+", id, "title", title], ["+", id, "status", "todo"], ...(note ? ([["+", id, "note", note]] as Fact[]) : [])];

/** No file of a map's folder holds `needle` in clear. */
export const inClear = (data: string, needle: string) =>
  (readdirSync(data, { recursive: true }) as string[]).filter((f) => statSync(join(data, f)).isFile() && readFileSync(join(data, f)).includes(needle));
