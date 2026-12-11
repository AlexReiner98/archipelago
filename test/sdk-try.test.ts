/**
 * `plugins try`: a new plugin on a map of its own, with nothing of live's,
 * loading nothing else, and opened again only by the same folder.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { currentFile, mapDir } from "../plugins/claude-code/registry.ts";
import { newFolder } from "../sdk/folder.ts";
import { act, core, down, home, portsFrom, privateLive, run, served, titles, tmp, up } from "./sdk-run.ts";

portsFrom(5900);

const plants = newFolder(join(tmp, "pot-plants"), core).dir;
const other = newFolder(join(tmp, "other"), core).dir;
const MAP = "try-pot-plants";

test("a plugin is tried on an empty map of its own, its action and view work there, and the map is kept for it alone", async () => {
  await privateLive();
  // What this shell is set to load or listen on doesn't reach the map.
  const port = await up(MAP, ["plugins", "try", plants], { ARCHIPELAGO_PLUGINS: other, ARCHIPELAGO_PORT: "1" });
  assert.deepEqual(await titles(port, "work"), []);
  assert.deepEqual(served(MAP)?.plugins?.loaded, [{ name: "pot-plants", dir: plants }]);
  assert.ok(!existsSync(currentFile(home)), "the switch is left alone");

  // One undo takes its action's change back.
  const watered = await act(port, "pot-plants.water", { name: "Fern" });
  assert.ok(watered.ok, JSON.stringify(watered));
  assert.deepEqual(await titles(port, "pot_plants_plant"), ["Fern"]);
  assert.ok((await act(port, "history.undo", { change: watered.change })).ok);
  assert.deepEqual(await titles(port, "pot_plants_plant"), []);

  // The page is given its view, which imports the SDK the core serves.
  const page = `http://127.0.0.1:${port}`;
  assert.deepEqual(await (await fetch(`${page}/app/plugins.json`)).json(), [{ id: "pot-plants", plugin: "ext/pot-plants/view.ts" }]);
  const view = await (await fetch(`${page}/ext/pot-plants/view.ts`)).text();
  assert.match(view, /from "\.\.\/\.\.\/sdk\/page\.ts/);
  assert.doesNotMatch(view, /archipelago\//);
  assert.equal((await fetch(`${page}/sdk/page.ts`)).status, 200);

  assert.ok((await act(port, "pot-plants.water", { name: "Moss" })).ok);
  await down(MAP);
  assert.deepEqual(await titles(await up(MAP, ["plugins", "try", plants]), "pot_plants_plant"), ["Moss"]);
});

test("a map that plugins try didn't make is never opened or changed", async () => {
  const kept = mapDir("try-other", home);
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, "graph.sqlite"), "kept");
  const said = await run("plugins", "try", other);
  assert.equal(said.code, 1, said.out);
  assert.match(said.out, /plugins try didn't make/);
  assert.equal(readFileSync(join(kept, "graph.sqlite"), "utf8"), "kept");
});
