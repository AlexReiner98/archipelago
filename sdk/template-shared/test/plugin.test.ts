/** The plugin on a map in memory, as a team's map would hold it: what it saves and refuses, and that nothing of it stays when it unloads. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "archipelago/spec/common.ts";
import { testMap } from "archipelago/sdk/testing.ts";
import { PLANT } from "../plant.ts";
import server from "../server.ts";

test("a plant is added, then watered again; undo takes back each change", async () => {
  const map = await testMap([server], { shared: true });
  const added = await map.person.act("my-plugin.water", { name: " Fern " });
  assert.ok(added.ok, JSON.stringify(added));
  const plant = async () => (await map.graph.get([added.output.id]))[0];
  const first = await plant();
  assert.deepEqual([first?.type, first?.fields.title], [PLANT, "Fern"]);

  await new Promise((done) => setTimeout(done, 5));
  const again = await map.agent.act("my-plugin.water", { plant: added.output.id });
  assert.ok(again.ok, JSON.stringify(again));
  assert.notEqual((await plant())?.fields.watered_at, first?.fields.watered_at);

  assert.ok((await map.person.undo(again.change)).ok);
  assert.equal((await plant())?.fields.watered_at, first?.fields.watered_at);
  assert.ok((await map.person.undo(added.change)).ok);
  assert.equal(await plant(), null);
  assert.deepEqual(map.errors, []);
  await map.close();
});

test("a call that doesn't say which plant is refused, and saves nothing", async () => {
  const map = await testMap([server], { shared: true });
  const inputs: Json[] = [{}, { name: "  " }, { name: "Fern", plant: "i_1" }, { plant: "i_nothere" }];
  for (const input of inputs) {
    const out = await map.person.act("my-plugin.water", input);
    assert.equal(out.ok, false, JSON.stringify(input));
  }
  assert.deepEqual((await map.graph.of(PLANT)).items, []);
  await map.close();
});

test("its check refuses a long name, whoever writes it and however", async () => {
  const map = await testMap([server], { shared: true });
  const out = await map.person.act("items.create", { type: PLANT, title: "F".repeat(61) });
  assert.equal(out.ok, false, JSON.stringify(out));
  assert.match(out.ok ? "" : out.refused.message, /60 characters at most/);
  assert.ok((await map.person.act("items.create", { type: PLANT, title: "Fern" })).ok);
  await map.close();
});

test("when it unloads, nothing it registered stays", async () => {
  const map = await testMap([server], { shared: true });
  for (const one of ["action my-plugin.water", `type ${PLANT}`]) assert.ok(map.registered().includes(one), one);
  assert.deepEqual(await map.unload(), []);
  assert.deepEqual(map.errors, []);
  await map.close();
});
