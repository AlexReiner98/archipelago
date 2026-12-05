/**
 * The code plugin on a hosted map: no tool, and nothing that could run a
 * script. The page is told why.
 *
 * It is a file of its own, loaded in place of index.ts (app/tree.ts), and
 * never index.ts with a setting. The switch can turn any entry on, and an
 * edited `server` item can change any key of its config, but neither can
 * change which file an entry loads or add an entry.
 *
 * Injects action.register.
 */
import type { ActionRegister } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { READ, type CodeState } from "./log.ts";

const hosted: Plugin = {
  id: "code",
  about: "Says that the code tool never runs on a hosted map.",
  category: "agents",
  inject: ["action.register"],
  apply(ctx: Context) {
    const state: CodeState = {
      state: "hosted",
      why: "The code tool never runs on a hosted map, because what runs its scripts isn't a security boundary.",
      allow: [],
      tools: [],
      refused: { count: 0 },
      keep: 0,
      since: new Date().toISOString(),
      scripts: [],
    };
    ctx.get<ActionRegister>("action.register").register({
      name: READ,
      title: "The code tool's state",
      doc: "Says why the code tool isn't on this map. Writes nothing.",
      input: { type: "object", properties: {} },
      run: async () => state as unknown as Json,
    });
  },
};

export default hosted;
