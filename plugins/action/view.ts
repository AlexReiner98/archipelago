/**
 * The action plugin, page side: the record of refused calls
 * (`action.refusals`, edition 13), live, on a plugin's page in the Plugins
 * view (docs' slot `docs.page`). On the action plugin's own page, every
 * refusal; on another plugin's, the ones it refused, and nothing when there
 * are none. Each row: when, who called, what, and the refusal's words.
 *
 * Reads only. Injects action.refusals (over the bridge), bridge.link and
 * slot.fill. Its styles go when it unloads.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionRefusals, RefusalFilter, RefusalRecord } from "../../spec/action.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { sheet } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { BridgeLink } from "../bridge/client.ts";
import type { PluginDoc } from "../docs/read.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** How many refusals a page shows, the newest. */
const SHOWN = 30;
/** Refusals come in bursts: one reload for those this close together, ms. */
const TOGETHER = 250;

const STYLE = sheet(`
.ar-scroll { overflow-x:auto; }
.ar table { border-collapse:collapse; font-size:var(--text-s); }
.ar td, .ar th { padding:2px var(--space-3) 2px 0; vertical-align:top; text-align:left; font-weight:normal; overflow-wrap:anywhere; }
.ar th, .ar-dim { color:var(--dim); }
.ar td.ar-time { white-space:nowrap; font-variant-numeric:tabular-nums; }
.ar td.ar-why { color:var(--failed); }
`);

const view: Plugin = {
  id: "action",
  about: "Shows the record of refused changes, on each plugin's page.",
  category: "system",
  inject: ["action.refusals", "bridge.link", "slot.fill"],
  apply(ctx: Context) {
    const record = ctx.get<ActionRefusals>("action.refusals");
    const link = ctx.get<BridgeLink>("bridge.link");

    /** The newest refusals of these filters, live: undefined while reading, null when the server doesn't answer. */
    const useRefusals = (filters: RefusalFilter[]): RefusalRecord[] | null | undefined => {
      const [shown, setShown] = useState<{ key: string; value: RefusalRecord[] | null } | undefined>(undefined);
      const what = JSON.stringify(filters);
      useEffect(() => {
        let live = true;
        let asked = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const read = async () => {
          const mine = ++asked;
          const value = await Promise.all(filters.map((f) => record.list(f, { limit: SHOWN }))).then(
            (pages) => pages.flatMap((p) => p.items).sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0)).slice(0, SHOWN),
            () => null,
          );
          if (live && mine === asked) setShown({ key: what, value });
        };
        const soon = () => {
          timer ??= setTimeout(() => {
            timer = undefined;
            void read();
          }, TOGETHER);
        };
        const stops = [...filters.map((f) => record.watch(f, soon)), link.watch(soon)];
        void read();
        return () => {
          live = false;
          clearTimeout(timer);
          for (const stop of stops) void stop();
        };
      }, [what]);
      return shown?.key === what ? shown.value : undefined;
    };

    const Section = ({ plugin }: { plugin: PluginDoc }) => {
      const self = plugin.id === "action";
      const ids = plugin.ids ?? [plugin.id];
      const rows = useRefusals(self ? [{}] : ids.map((by) => ({ by })));
      if (rows === undefined) return null;
      if (rows === null) return self ? html`<section class="dk-sec ar"><h4>Refused</h4><p class="ar-dim">The record of refusals can't be read now.</p></section>` : null;
      if (!rows.length && !self) return null;
      return html`<section class="dk-sec ar">
        <h4>Refused</h4>
        ${rows.length
          ? html`<div class="ar-scroll"><table>
              <tr><th>When</th><th>Called</th><th>By</th>${self && html`<th>Refused by</th>`}<th>Why</th></tr>
              ${rows.map(
                (r) => html`<tr key=${r.id}>
                  <td class="ar-time" title=${r.time}>${new Date(r.time).toLocaleTimeString([], { hour12: false })}</td>
                  <td>${r.action}</td>
                  <td>${r.actor?.id ?? r.plugin}</td>
                  ${self && html`<td>${r.refused.by?.plugin}${r.refused.by?.node ? ` (${r.refused.by.node})` : ""}</td>`}
                  <td class="ar-why" title=${r.refused.code}>${r.refused.message}</td>
                </tr>`,
              )}
            </table></div>`
          : html`<p class="ar-dim">Nothing refused yet.</p>`}
        <p class="ar-dim">The newest refusals are kept in memory, so the record starts again when the server restarts.</p>
      </section>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "docs.page", name: "refused", view: Section as any });
  },
};

export default view;
