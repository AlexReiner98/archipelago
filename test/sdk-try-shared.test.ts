/**
 * `plugins try --shared`: a plugin tried as a team's map runs a member's,
 * at a distance. Its server side runs in a process of its own and reaches
 * the map only through the bridge; its view is served as a box; nothing of
 * it loads in the map's own process or page.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { newFolder } from "../sdk/folder.ts";
import { act, ask, core, portsFrom, served, titles, tmp, up } from "./sdk-run.ts";

portsFrom(5700);

const ferns = newFolder(join(tmp, "fern-box"), core, { shared: true }).dir;
const MAP = "try-fern-box";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a shared plugin is tried at a distance: its action, its check and its view work, and none of it is in the map's process", async () => {
  const port = await up(MAP, ["plugins", "try", ferns, "--shared"]);
  assert.deepEqual(served(MAP)?.plugins?.loaded, [{ name: "fern-box", dir: ferns }]);

  // Its process connects once the bridge listens: its action is there when it has.
  let actions: { name: string }[] = [];
  for (let i = 0; i < 150 && !actions.some((a) => a.name === "fern-box.water"); i++) {
    actions = (await ask(port, "action.list", "list")) ?? [];
    if (!actions.some((a) => a.name === "fern-box.water")) await wait(100);
  }
  assert.ok(actions.some((a) => a.name === "fern-box.water"), "the plugin connected at a distance");

  const watered = await act(port, "fern-box.water", { name: "Fern" });
  assert.ok(watered.ok, JSON.stringify(watered));
  assert.deepEqual(await titles(port, "fern-box.plant"), ["Fern"]);
  assert.equal(watered.committed.header.plugin.id, "fern-box");
  assert.ok((await act(port, "history.undo", { change: watered.change })).ok);
  assert.deepEqual(await titles(port, "fern-box.plant"), []);

  const long = await act(port, "items.create", { type: "fern-box.plant", title: "F".repeat(61) });
  assert.equal(long.ok, false);
  assert.match(long.refused.message, /fern-box's check short-name: A plant's name is 60 characters at most/);

  // The page is given its view as a box, from an origin of its own, and no page entry of it.
  const listed = (await (await fetch(`http://127.0.0.1:${port}/app/plugins.json`)).json()) as { id: string; config?: { src?: string } }[];
  assert.ok(listed.every((e) => !String((e as { plugin?: string }).plugin ?? "").startsWith("/ext/fern-box/")), JSON.stringify(listed));
  const html = await fetch(`http://127.0.0.1:${port + 3}/fern-box/box/plants.html`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-security-policy") ?? "", /sandbox allow-scripts/);
});

