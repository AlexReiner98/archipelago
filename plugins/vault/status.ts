/**
 * `vault-status.keys`: where this map's keys are, for a person to read (the
 * Plugins view, view.ts). Never a key: the vault's id, whether the stores
 * are encrypted at rest, where the root key is, the data key's version,
 * which store's key went to which plugin, and when a recovery copy was
 * last written. An entry of its own, since the vault starts before the
 * action plugin that registers actions (which waits on the graph, which
 * waits on the vault). Writes nothing.
 */
import type { ActionRegister } from "../../spec/action.ts";
import type { Json } from "../../spec/common.ts";
import type { VaultStore } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { ROOT_PLACES } from "./keys.ts";

export const STATUS = "vault-status.keys";

const status: Plugin = {
  id: "vault-status",
  about: "Says where the map's keys are kept, never the keys themselves.",
  category: "data",
  inject: ["vault.store", "action.register"],
  apply(ctx: Context) {
    const vault = ctx.get<VaultStore>("vault.store");
    ctx.get<ActionRegister>("action.register").register({
      name: STATUS,
      title: "Where this map's keys are",
      doc: "Whether the map's stores are encrypted at rest, where its root key is kept, its data key's version, each store's key and the plugin it was given to, and when a recovery copy of the data key was last written. Never a key. Writes nothing.",
      input: { type: "object", properties: {} },
      async run() {
        const about = await vault.about();
        return { ...about, rootPlace: ROOT_PLACES[about.root] } as unknown as Json;
      },
    });
  },
};

export default status;
