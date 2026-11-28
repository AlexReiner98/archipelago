/**
 * `plugins new`, `check` and `test` (sdk/README.md), run as a person runs
 * them: a plugin is made, checked and tested with no packages installed.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run, tmp } from "./sdk-run.ts";

test("a new plugin passes its own check and tests, with no packages in its folder", async () => {
  const plants = join(tmp, "pot-plants");
  const made = await run("plugins", "new", plants);
  assert.equal(made.code, 0, made.out);
  const checked = await run("plugins", "check", plants);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /its imports and types are fine/);
  const tested = await run("plugins", "test", plants);
  assert.equal(tested.code, 0, tested.out);
  assert.match(tested.out, /pass 3\b/);
  assert.ok(!existsSync(join(plants, "node_modules")));
});
