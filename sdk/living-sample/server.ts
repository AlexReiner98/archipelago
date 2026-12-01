/** A sample living plugin, server half: one action, and the count served to the page. */
import { ITEM, LABEL, STEP, type Now, type TallyNow } from "./shared.ts";

const tally = {
  id: "tally",
  about: "A sample plugin whose code is on the map: counts up.",
  inject: ["action.register", "graph.read", "graph.watch", "bridge.serve"],
  apply(ctx: any) {
    const graph = ctx.get("graph.read");
    const item = async () => (await graph.get([ITEM]))[0];
    const now = async (): Promise<Now> => ({ label: LABEL, count: Number((await item())?.fields.note ?? 0) });

    ctx.get("action.register").register({
      name: "tally.add",
      title: "Count up",
      input: { type: "object" },
      async run(_input: unknown, call: any) {
        const had = await item();
        const count = Number(had?.fields.note ?? 0) + STEP;
        if (had) call.write([["-", ITEM, "note", had.fields.note], ["+", ITEM, "note", String(count)]]);
        else call.write([["+", ITEM, "type", "record"], ["+", ITEM, "title", "The sample's count"], ["+", ITEM, "status", "current"], ["+", ITEM, "note", String(count)]]);
        return { count };
      },
    });

    const watchers = new Set<(now: Now) => void>();
    ctx.get("graph.watch").watch({ ids: [ITEM] }, () => void now().then((n) => watchers.forEach((on) => on(n))));
    const served: TallyNow = {
      read: now,
      watch(on) {
        watchers.add(on);
        return () => watchers.delete(on);
      },
    };
    ctx.effect(() => ctx.get("bridge.serve").serve("tally.now", served));
  },
};

export default tally;
