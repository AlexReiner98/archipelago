/**
 * The page side: the Plants view, built from the map's parts (sdk/ui.ts) so
 * it looks like every other view and follows the map's theme. It reads the
 * map and runs the plugin's action; it never writes to the map itself.
 *
 * The parts: `Page` (the column), `Head` (what the screen is for), `Field`
 * and `Button`, a `Row` per plant with its `Status`, `Notice` for a
 * problem and `Foot` for what was just done, with Undo. Their look is the
 * map's; this file adds no styles of its own. If a part doesn't fit, read
 * the map's rules for a view in AGENTS.md before writing CSS: only the
 * style's tokens.
 */
import type { Outcome } from "archipelago/spec/action.ts";
import type { GraphRead, GraphWatch, Item } from "archipelago/spec/graph.ts";
import type { SlotFill } from "archipelago/spec/slot.ts";
import { html, person, useEffect, useState } from "archipelago/sdk/page.ts";
import { addUi, Button, Field, Foot, Head, Notice, Page, Row, Status } from "archipelago/sdk/ui.ts";
import type { Context, Plugin } from "archipelago/sdk/plugin.ts";
import { ago, DAYS, PLANT, thirsty } from "./plant.ts";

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
    addUi(ctx);

    const Plants = () => {
      const [plants, setPlants] = useState<Item[] | undefined>();
      const [more, setMore] = useState(false);
      const [name, setName] = useState("");
      const [open, setOpen] = useState<string>();
      const [last, setLast] = useState<{ change: string; said: string }>();
      const [problem, setProblem] = useState("");

      useEffect(() => {
        const read = () =>
          graph.of(PLANT, { limit: SHOWN }).then(
            (page) => {
              setPlants(page.items);
              setMore(!!page.next);
            },
            (error: Error) => setProblem(`The plants couldn't be read: ${error.message}`),
          );
        const stop = watch.watch({ types: [PLANT] }, () => void read());
        void read();
        return () => void stop();
      }, []);

      // What needs the person first: the thirsty plants, the driest at the top.
      const shown = [...(plants ?? [])].sort((a, b) => Number(thirsty(b.fields.watered_at)) - Number(thirsty(a.fields.watered_at)) || String(a.fields.watered_at).localeCompare(String(b.fields.watered_at)));
      const dry = shown.filter((p) => thirsty(p.fields.watered_at));

      /** Shows why a call was refused, or keeps its change for Undo. */
      const after = (out: Outcome, said: string): boolean => {
        setProblem(out.ok ? "" : out.refused.message);
        if (out.ok && out.change) setLast({ change: out.change, said });
        return out.ok;
      };
      const water = async (p: Item) => {
        const ok = after(await me.act("my-plugin.water", { plant: p.id }, { reason: "Watered a plant", basis: "clicked Water in the Plants view" }), `Watered ${String(p.fields.title)}.`);
        // Move on: the next plant that needs water opens.
        if (ok) setOpen(dry.find((d) => d.id !== p.id)?.id);
      };
      const add = async (event: Event) => {
        event.preventDefault();
        const title = name.trim();
        if (title && after(await me.act("my-plugin.water", { name: title }, { reason: "Added a plant", basis: "added it in the Plants view" }), `Added ${title}, watered now.`)) setName("");
      };
      const undo = async () => {
        if (!last) return;
        const out = await me.undo(last.change, { reason: "Took back the last change", basis: "clicked Undo in the Plants view" });
        setProblem(out.ok ? "" : out.refused.message);
        if (out.ok) setLast(undefined);
      };

      const lead = !plants ? "Reading the map…" : !shown.length ? "No plants yet. Name one below to add it, watered now." : dry.length ? html`<b>${dry.length} of ${shown.length}</b> need water: none for ${DAYS} days or more.` : (shown.length === 1 ? "It is watered." : `All ${shown.length} are watered.`);

      return html`<${Page}>
        <${Head} title="Plants">${lead}</${Head}>
        ${problem ? html`<${Notice} bad onClose=${() => setProblem("")}>${problem}</${Notice}>` : null}
        <form onSubmit=${add}>
          <${Field} label="A new plant" hint="Press Enter to add it, watered now.">
            ${(id: string) => html`<input id=${id} placeholder="Fern" maxlength="60" value=${name} onInput=${(e: Event) => setName((e.target as HTMLInputElement).value)} />`}
          </${Field}>
        </form>
        ${shown.length
          ? html`<div class="ui-list">
              ${shown.map((p) => {
                const needs = thirsty(p.fields.watered_at);
                return html`<${Row}
                  key=${p.id}
                  wide
                  status=${html`<${Status} tone=${needs ? "todo" : "done"}>${needs ? "Needs water" : "Watered"}</${Status}>`}
                  title=${String(p.fields.title)}
                  aside=${ago(p.fields.watered_at)}
                  open=${open === p.id}
                  onToggle=${() => setOpen(open === p.id ? undefined : p.id)}
                >
                  <p class="ui-why">Last watered ${new Date(String(p.fields.watered_at)).toLocaleString()}.</p>
                  <div class="ui-actions"><${Button} primary onClick=${() => water(p)}>Water ${String(p.fields.title)}</${Button}></div>
                </${Row}>`;
              })}
            </div>`
          : null}
        ${more ? html`<p class="ui-why">Only the first ${SHOWN} are shown.</p>` : null}
        ${last
          ? html`<${Foot}>
              <span class="said">${last.said}</span>
              <${Button} link onClick=${undo}>Undo</${Button}>
            </${Foot}>`
          : null}
      </${Page}>`;
    };

    ctx.get<SlotFill>("slot.fill").fill({ slot: "center", name: "plants", title: "Plants", view: Plants });
  },
};

export default plugin;
