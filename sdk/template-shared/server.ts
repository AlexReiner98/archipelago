/**
 * The server side, written to run at a distance: on a team's map it runs
 * outside the map, and reaches it only through the bridge. So it injects
 * only what a team's map gives a plugin there (sdk/remote.ts
 * `SHARED_KEYS`), and its action writes its own facts with `call.write`:
 * at a distance there is no `call.call`. One call is still one change, and
 * one undo takes it back.
 */
import type { ActionContext, ActionRegister } from "archipelago/spec/action.ts";
import type { Fact } from "archipelago/spec/changeset.ts";
import type { Id } from "archipelago/spec/common.ts";
import type { GraphRead } from "archipelago/spec/graph.ts";
import type { TypesDefine } from "archipelago/spec/types.ts";
import type { BoxCheck } from "archipelago/sdk/remote.ts";
import type { Context, Plugin } from "archipelago/sdk/plugin.ts";
import { PLANT } from "./plant.ts";

/** A new item's id, made here: at a distance an action can't call items.create. */
const newId = () => `i_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

/** A refusal's words: at a distance, whatever an action throws is its refusal. */
const refuse = (message: string): never => {
  throw new Error(message);
};

const plugin: Plugin = {
  id: "my-plugin",
  about: "Plants, and when each was last watered.",
  category: "apps",
  inject: ["action.register", "graph.read", "types.define", "box.check"],
  apply(ctx: Context) {
    const graph = ctx.get<GraphRead>("graph.read");

    ctx.get<TypesDefine>("types.define").flavour({
      name: PLANT,
      base: "record",
      doc: "A plant, and when it was last watered.",
      fields: { watered_at: { kind: "date", doc: "When it was last watered." } },
    });

    ctx.get<ActionRegister>("action.register").register({
      name: "my-plugin.water",
      title: "Water a plant",
      doc: "Give plant to water one again, or name to add a new one, watered now.",
      input: {
        type: "object",
        properties: {
          plant: { type: "string", description: "The plant's id." },
          name: { type: "string", maxLength: 60, description: "A new plant's name." },
        },
      },
      async run({ plant, name }: { plant?: Id; name?: string }, call: ActionContext) {
        const title = name?.trim();
        if (!plant === !title) return refuse("Give either plant or name.");
        const now = new Date().toISOString();
        if (title) {
          const id = newId();
          call.write([["+", id, "type", PLANT], ["+", id, "title", title], ["+", id, "status", "current"], ["+", id, "watered_at", now]]);
          return { id };
        }
        const [item] = await graph.get([plant!]);
        if (item?.type !== PLANT) return refuse(`There is no plant ${plant}.`);
        const facts: Fact[] = [];
        if (item.fields.watered_at !== undefined) facts.push(["-", plant!, "watered_at", item.fields.watered_at]);
        facts.push(["+", plant!, "watered_at", now]);
        call.write(facts);
        return { id: plant! };
      },
    });

    // A rule the map keeps for this plugin: a change that breaks it is refused, whoever makes it, and the refusal recorded.
    ctx.get<BoxCheck>("box.check").check("short-name", [PLANT], (change: { facts: Fact[] }) => {
      for (const [op, , field, value] of change.facts) if (op === "+" && field === "title" && String(value).length > 60) return "A plant's name is 60 characters at most.";
      return true;
    });
  },
};

export default plugin;
