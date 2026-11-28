/**
 * `plugins check` and `plugins test` (sdk/README.md) when something is
 * wrong, run as a person runs them.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newFolder } from "../sdk/folder.ts";
import { core, run, tmp } from "./sdk-run.ts";

test("a check fails on a bad import or a wrong type, and a test that fails fails the command", async () => {
  const dir = newFolder(join(tmp, "broken"), core).dir;
  writeFileSync(join(dir, "extra.ts"), `import "archipelago/runtime/core.ts";\nexport const n: number = "one";\n`);
  // Both are said at once: a bad import doesn't hide a wrong type.
  const checked = await run("plugins", "check", dir);
  assert.equal(checked.code, 1, checked.out);
  assert.match(checked.out, /extra\.ts:1: /);
  assert.match(checked.out, /extra\.ts\(2,14\): error TS2322/);

  // A bad import alone fails it too, with the types fine.
  writeFileSync(join(dir, "extra.ts"), `import "archipelago/runtime/core.ts";\nexport {};\n`);
  const alone = await run("plugins", "check", dir);
  assert.deepEqual([alone.code, alone.out.trim().split(/\r?\n/).length], [1, 1], alone.out);

  writeFileSync(join(dir, "test", "bad.test.ts"), `throw new Error("no good");\n`);
  const tested = await run("plugins", "test", dir);
  assert.equal(tested.code, 1, tested.out);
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
