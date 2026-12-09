/**
 * `plugins check` (sdk/README.md) on a bad import and a wrong type at once,
 * run as a person runs it.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newFolder } from "../sdk/folder.ts";
import { core, run, tmp } from "./sdk-run.ts";

test("a check says a bad import and a wrong type at once: one doesn't hide the other", async () => {
  const dir = newFolder(join(tmp, "broken"), core).dir;
  writeFileSync(join(dir, "extra.ts"), `import "archipelago/runtime/core.ts";\nexport const n: number = "one";\n`);
  const checked = await run("plugins", "check", dir);
  assert.equal(checked.code, 1, checked.out);
  assert.match(checked.out, /extra\.ts:1: /);
  assert.match(checked.out, /extra\.ts\(2,14\): error TS2322/);
});
