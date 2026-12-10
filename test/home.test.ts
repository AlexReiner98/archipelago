import { test } from "node:test";
import assert from "node:assert/strict";
import { kindOf, newest, tabQuery } from "../plugins/home/view.ts";

test("a tab adds its side to the find line's query, unless the query names one", () => {
  assert.equal(tabQuery("", "open"), "is:open");
  assert.equal(tabQuery("deploy", "closed"), "deploy is:closed");
  assert.equal(tabQuery("deploy is:closed", "open"), "deploy is:closed");
  assert.equal(tabQuery("this:is fine", "open"), "this:is fine is:open", "only an is: term counts");
});

test("lines are newest first, and a kind reads in words", () => {
  const row = (id: string) => ({ id, type: "task", fields: {} });
  assert.deepEqual(newest([row("i_a"), row("i_c"), row("i_b")]).map((r) => r.id), ["i_c", "i_b", "i_a"]);
  assert.equal(kindOf("email.channel"), "Channel", "without the plugin it comes from");
  assert.equal(kindOf("due_date"), "Due date");
  assert.equal(kindOf("plants_plant", "plants"), "Plant", "without the plugin that defined it");
  assert.equal(kindOf("plantsy", "plants"), "Plantsy", "only a whole prefix");
  assert.equal(kindOf("question"), "Question");
});
