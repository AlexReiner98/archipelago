/**
 * `serve` and `up` with `--empty`: a new map with nothing of live's on it.
 * Without it, a new map is still a copy of live.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { mapDir } from "../plugins/claude-code/registry.ts";
import { down, home, portsFrom, privateLive, run, titles, up } from "./sdk-run.ts";

portsFrom(5800);

test("--empty starts a new map with nothing of live's; without it, a new map is a copy; a map with data is refused", async () => {
  await privateLive();
  const serve = (map: string, ...more: string[]) => up(map, ["serve", "--map", map, "--no-watch", "--no-write", ...more]);
  const [copied, empty] = await Promise.all([serve("copied"), serve("fresh", "--empty")]);
  assert.deepEqual(await titles(copied, "work"), ["Private note"], "the default hasn't changed");
  assert.deepEqual(await titles(empty, "work"), []);
  await Promise.all([down("copied"), down("fresh")]);

  const refused: [string[], RegExp][] = [
    [["serve", "--map", "fresh", "--empty"], /has data already/],
    [["up", "--map", "copied", "--empty"], /has data already/],
    [["serve", "--map", "live", "--empty"], /the map you keep/],
    [["up", "--map", "newer", "--empty", "--from", "live"], /--from/],
  ];
  await Promise.all(refused.map(async ([args, why]) => {
    const said = await run(...args);
    assert.equal(said.code, 1, said.out);
    assert.match(said.out, why);
  }));
  assert.ok(!existsSync(mapDir("newer", home)));
});
