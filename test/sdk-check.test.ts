/**
 * `plugins check` (sdk/README.md) on a bad import with the types fine, run
 * as a person runs it.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newFolder } from "../sdk/folder.ts";
import { core, run, tmp } from "./sdk-run.ts";

test("a bad import alone fails a check, with the types fine", async () => {
  const dir = newFolder(join(tmp, "broken"), core).dir;
  writeFileSync(join(dir, "extra.ts"), `import "archipelago/runtime/core.ts";\nexport {};\n`);
  const alone = await run("plugins", "check", dir);
  assert.deepEqual([alone.code, alone.out.trim().split(/\r?\n/).length], [1, 1], alone.out);
});
