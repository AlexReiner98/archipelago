/**
 * effect (spec/effect.md): what makes an action irreversible, and that what
 * this repository's plugins declare keeps the format's rules.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ActionDef, ActionRegister } from "../spec/action.ts";
import { irreversible, type EffectDef } from "../spec/effect.ts";
import { Runtime, type Plugin } from "../runtime/core.ts";

const effect = (over: Partial<EffectDef>): EffectDef => ({ does: "Does it.", starts: "By itself.", undo: "yes", ...over });

test("an action is irreversible when any effect naming it can't be undone", () => {
  const effects = [
    effect({ actions: ["a.both"], undo: "yes" }),
    effect({ actions: ["a.both", "a.sent"], undo: "no" }),
    effect({ actions: ["a.part"], undo: "partly", note: "a file" }),
    effect({ undo: "no" }),
    effect({ actions: [], undo: "no" }),
  ];
  assert.deepEqual(["a.both", "a.sent", "a.part", "a.other"].map((a) => irreversible(effects, a)), [true, true, false, false]);
  assert.equal(irreversible(undefined, "a.both"), false);
  assert.equal(irreversible([], "a.both"), false);
});

/** Config that has a plugin register every action its effects name. */
const CONFIG: Record<string, unknown> = { connect: { token: "tokens.make" }, living: { dir: mkdtempSync(join(tmpdir(), "effect-living-")) } };
after(() => rmSync((CONFIG.living as { dir: string }).dir, { recursive: true, force: true }));

/** The plugins in this repository that declare effects. Only a file that holds both a plugin and effects is imported: some others run when they are. */
async function declaring(): Promise<{ file: string; plugin: Plugin }[]> {
  const root = new URL("../plugins/", import.meta.url);
  const out: { file: string; plugin: Plugin }[] = [];
  for (const dir of await readdir(root)) {
    for (const file of await readdir(new URL(`${dir}/`, root)).catch(() => [] as string[])) {
      if (!file.endsWith(".ts")) continue;
      const url = new URL(`${dir}/${file}`, root);
      const src = await readFile(url, "utf8");
      if (!/^ {2}id: "[a-z-]+",/m.test(src) || !/^ {2}effects: \[/m.test(src)) continue;
      const plugin = ((await import(url.href)) as { default: Plugin }).default;
      out.push({ file: `${dir}/${file}`, plugin });
    }
  }
  return out;
}

/** The names of the actions a plugin registers when it loads, with everything else it injects stubbed. */
async function registered(plugin: Plugin): Promise<string[]> {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_fiber: unknown, e: unknown) => void errors.push(e);
  const names: string[] = [];
  const stub: unknown = new Proxy(() => stub, { get: (_t, key) => (key === "then" ? undefined : stub) });
  rt.root.plugin({
    id: "stubs",
    apply(ctx) {
      for (const key of plugin.inject ?? []) {
        if (key === "action.register") ctx.provide<ActionRegister>(key, () => ({ register: (def: ActionDef<any, any>) => (names.push(def.name), () => {}) }) as ActionRegister);
        else ctx.provide(key, () => stub);
      }
    },
  });
  const fiber = rt.root.plugin(plugin, CONFIG[plugin.id] ?? {});
  await rt.settle();
  assert.equal(fiber.state, "active", `${plugin.id} loads: ${errors.map(String).join("; ")}`);
  return names;
}

test("what this repository's plugins declare keeps the rules, and each action it names exists", async () => {
  const all = await declaring();
  assert.deepEqual(all.map((x) => x.file).sort(), ["code/process.ts", "connect/index.ts", "connect/view.ts", "connect/write.ts", "living/index.ts", "living/view.ts"]);
  for (const { file, plugin } of all) {
    assert.ok(plugin.effects?.length, `${file}: its effects are on the plugin itself`);
    for (const e of plugin.effects) {
      assert.match(e.does, /^[A-Z].*\.$/, `${file}: does is a sentence`);
      assert.match(e.starts, /^[A-Z].*\.$/, `${file}: starts is a sentence`);
      assert.ok(["yes", "partly", "no"].includes(e.undo), file);
      if (e.undo === "partly") assert.ok(e.note, `${file}: partly says what undo leaves`);
      for (const a of e.actions ?? []) assert.ok(a.startsWith(`${plugin.id}.`), `${file}: ${a} is its own action`);
    }
    const named = new Set(plugin.effects.flatMap((e) => e.actions ?? []));
    if (!named.size) continue;
    const names = await registered(plugin);
    for (const a of named) assert.ok(names.includes(a), `${file}: ${a} is registered when it loads (${names.join(", ")})`);
  }
});
