/** A sample living plugin, page half: the count, a button, and the label each half has. */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import { LABEL, type Now, type TallyNow } from "./shared.ts";

const html = (htm as any).bind(h);

const tally = {
  id: "tally",
  about: "A sample plugin whose code is on the map: shows the count.",
  inject: ["tally.now", "action.invoke", "slot.fill"],
  apply(ctx: any) {
    const served: TallyNow = ctx.get("tally.now");
    const invoke = ctx.get("action.invoke");

    const View = () => {
      const [now, setNow] = useState<Now | undefined>();
      const [error, setError] = useState("");
      useEffect(() => {
        const read = () => void served.read().then(setNow, (e: Error) => setError(e.message));
        read();
        return served.watch(setNow) as () => void;
      }, []);
      const add = () =>
        void invoke
          .invoke({ action: "tally.add", input: {}, reason: "Count up", authority: { of: "human", basis: "clicked the count" } })
          .then((out: any) => setError(out.ok ? "" : out.refused.message), (e: Error) => setError(e.message));
      return html`<div style="padding:var(--space-5)">
        <h2 id="tally-page">${LABEL}</h2>
        <p>The server says <b id="tally-server">${now?.label ?? "…"}</b>.</p>
        <button id="tally-add" onClick=${add}>Count: <span id="tally-count">${now?.count ?? "…"}</span></button>
        ${error && html`<p id="tally-error">${error}</p>`}
      </div>`;
    };
    ctx.get("slot.fill").fill({ slot: "center", name: "view", title: "Tally", view: View });
  },
};

export default tally;
