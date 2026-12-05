/**
 * The server side: what a plant is, and the one action that changes one.
 * It works through items.create and items.set, so one call is one change,
 * and one undo takes it back.
 */
import type { ActionContext, ActionRegister } from "archipelago/spec/action.ts";
import type { Id } from "archipelago/spec/common.ts";
import { Refused } from "archipelago/spec/common.ts";
import type { GraphRead } from "archipelago/spec/graph.ts";
import type { TypesDefine } from "archipelago/spec/types.ts";
import type { Context, Plugin } from "archipelago/sdk/plugin.ts";
import { PLANT } from "./plant.ts";

const refuse = (code: string, message: string): never => {
  throw new Refused({ code: `my-plugin.${code}`, message, by: { plugin: "my-plugin" } });
};

const plugin: Plugin = {
  id: "my-plugin",
  about: "Plants, and when each was last watered.",
  category: "apps",
  inject: ["action.register", "graph.read", "types.define"],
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
        if (!plant === !title) return refuse("which", "Give either plant or name.");
        const fields = { watered_at: new Date().toISOString() };
        if (title) return call.call("items.create", { type: PLANT, title, fields });
        const [item] = await graph.get([plant!]);
        if (item?.type !== PLANT) return refuse("missing", `There is no plant ${plant}.`);
        return call.call("items.set", { id: plant!, fields });
      },
    });
  },
};

export default plugin;
