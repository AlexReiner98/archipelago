/**
 * `plugins new`, `check` and `test` (sdk/README.md), run as a person runs
 * them: a plugin is made, checked and tested with no packages installed.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newFolder } from "../sdk/folder.ts";
import { core, run, tmp } from "./sdk-run.ts";

test("a new plugin passes its own check and tests, with no packages in its folder", async () => {
  const plants = join(tmp, "pot-plants");
  const made = await run("plugins", "new", plants);
  assert.equal(made.code, 0, made.out);
  const [checked, tested] = await Promise.all([run("plugins", "check", plants), run("plugins", "test", plants)]);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /its imports and types are fine/);
  assert.equal(tested.code, 0, tested.out);
  assert.match(tested.out, /pass 3\b/);
  assert.ok(!existsSync(join(plants, "node_modules")));
});

test("a check fails on a bad import or a wrong type, and a test that fails fails the command", async () => {
  const imports = newFolder(join(tmp, "imports"), core).dir;
  writeFileSync(join(imports, "extra.ts"), `import "archipelago/runtime/core.ts";\nexport {};\n`);
  const types = newFolder(join(tmp, "typing"), core).dir;
  writeFileSync(join(types, "extra.ts"), `export const n: number = "one";\n`);
  writeFileSync(join(types, "test", "bad.test.ts"), `throw new Error("no good");\n`);
  const [a, b, c] = await Promise.all([run("plugins", "check", imports), run("plugins", "check", types), run("plugins", "test", types)]);
  // The import is all that is wrong there: the types are fine.
  assert.deepEqual([a.code, a.out.trim().split(/\r?\n/).length], [1, 1], a.out);
  assert.match(a.out, /extra\.ts:1: /);
  assert.equal(b.code, 1, b.out);
  assert.match(b.out, /extra\.ts\(1,14\): error TS2322/);
  assert.equal(c.code, 1, c.out);
});

test("a folder plugins new didn't make is left as it was by a check", async () => {
  const dir = newFolder(join(tmp, "other"), core).dir;
  rmSync(join(dir, ".archipelago"), { recursive: true });
  writeFileSync(join(dir, "tsconfig.json"), "{}");
  const said = await run("plugins", "check", dir);
  assert.equal(said.code, 1);
  assert.match(said.out, /the types aren't checked/);
  assert.ok(!existsSync(join(dir, ".archipelago")));
});
