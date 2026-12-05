/**
 * The page side: the plants, in the middle of the page. It reads the map
 * and runs the plugin's action. It never writes to the map itself.
 */
import type { Outcome } from "archipelago/spec/action.ts";
import type { GraphRead, GraphWatch, Item } from "archipelago/spec/graph.ts";
import type { SlotFill } from "archipelago/spec/slot.ts";
import { addStyle, html, person, useEffect, useState } from "archipelago/sdk/page.ts";
import type { Context, Plugin } from "archipelago/sdk/plugin.ts";
import { PLANT } from "./plant.ts";

/** The most plants shown. */
const SHOWN = 100;

const plugin: Plugin = {
  id: "my-plugin",
  about: "Shows the plants, and when each was last watered.",
  category: "apps",
  inject: ["action.invoke", "graph.read", "graph.watch", "slot.fill"],
  apply(ctx: Context) {
    const graph = ctx.get<GraphRead>("graph.read");
    const watch = ctx.get<GraphWatch>("graph.watch");
    const me = person(ctx);

    addStyle(ctx, `
      .my-plugin { padding:var(--space-5); color:var(--fg); font:var(--text)/var(--leading) var(--font); }
      .my-plugin li, .my-plugin form { display:flex; flex-wrap:wrap; gap:var(--space-4); align-items:center; margin:var(--space-3) 0; }
      .my-plugin ul { padding:0; }
      .my-plugin time { color:var(--dim); }
      .my-plugin button { background:var(--control); color:var(--control-fg); border:1px solid var(--control-line); border-radius:var(--radius); }
      .my-plugin button:disabled { opacity:.5; }
      .my-plugin [role=alert] { color:var(--failed); }
    `);

    const Plants = () => {
      const [plants, setPlants] = useState<Item[]>([]);
      const [more, setMore] = useState(false);
      const [name, setName] = useState("");
      const [last, setLast] = useState<string>();
      const [problem, setProblem] = useState("");

      useEffect(() => {
        const read = () =>
          graph.of(PLANT, { limit: SHOWN }).then(
            (page) => {
              setPlants(page.items);
              setMore(!!page.next);
            },
            (error: Error) => setProblem(error.message),
          );
        const stop = watch.watch({ types: [PLANT] }, () => void read());
        void read();
        return () => void stop();
      }, []);

      /** Shows why a call was refused, or keeps its change for Undo. */
      const after = (out: Outcome, change?: string): boolean => {
        setProblem(out.ok ? "" : out.refused.message);
        if (out.ok) setLast(change);
        return out.ok;
      };
      const water = async (input: { plant: string } | { name: string }) => {
        const out = await me.act("my-plugin.water", input, { reason: "Watered a plant", basis: "clicked in the Plants view" });
        return after(out, out.ok ? out.change : undefined);
      };
      const add = async (event: Event) => {
        event.preventDefault();
        if (await water({ name })) setName("");
      };
      const undo = async () => {
        if (last) after(await me.undo(last, { reason: "Took back the last change", basis: "clicked Undo in the Plants view" }));
      };

      return html`<section class="my-plugin">
        <h2>Plants</h2>
        <form onSubmit=${add}>
          <input aria-label="A new plant's name" placeholder="A new plant" maxlength="60" value=${name} onInput=${(e: Event) => setName((e.target as HTMLInputElement).value)} />
          <button disabled=${!name.trim()}>Add and water</button>
          <button type="button" disabled=${!last} onClick=${undo}>Undo</button>
        </form>
        ${problem ? html`<p role="alert">${problem}</p>` : null}
        <ul>
          ${plants.map(
            (p) => html`<li key=${p.id}>
              <span>${String(p.fields.title)}</span>
              <time>${new Date(String(p.fields.watered_at)).toLocaleString()}</time>
              <button type="button" onClick=${() => water({ plant: p.id })}>Water</button>
            </li>`,
          )}
        </ul>
        ${more ? html`<p>Only the first ${SHOWN} are shown.</p>` : null}
      </section>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "plants", title: "Plants", view: Plants });
  },
};

export default plugin;
