/**
 * The vault, page side: whether this map is encrypted at rest and where its
 * keys are, from `vault-status.keys` (status.ts). A fact at the end of the
 * top bar: "Encrypted", ticked; "No recovery copy", tinted, until one is
 * written, since without it a lost machine loses the map; "In clear" for a
 * map written before edition 15. A click opens the vault's own page in the
 * Plugins view, where a section "Keys" (a fill of `docs.page`) says the root
 * key's place, the data key's version, each store with the plugin it is kept
 * by, whether a recovery copy was written and how to write one, and for a
 * map in clear the command that moves it (`about.migrate`).
 *
 * Asks once, and again when the page comes back into view. Nothing while
 * the server has no vault. Injects action.invoke, slot.fill and here.set
 * (`docs.plugin`, the Plugins view's open page). Writes nothing.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { HereSet } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { VaultAbout } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, TopItem } from "../../sdk/ui.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export type Status = VaultAbout & { rootPlace: string };

/**
 * The top bar's fact: its words, its tone and its title, or nothing to show.
 * What needs the person (a map in clear, no recovery copy) is tinted, so it
 * stays in words when the bar is narrow. Pure.
 */
export function lineOf(s: Status | undefined): { text: string; title: string; atRest: boolean; tone: "done" | "todo" | "bad" | "off" } | undefined {
  if (!s) return undefined;
  if (s.migrate) {
    return { text: "Not encrypted", tone: "bad", title: `This map's files are not encrypted. To encrypt them, stop the server and run:
${s.migrate}`, atRest: false };
  }
  if (!s.atRest) return { text: "In memory", tone: "off", title: "This map is kept in memory only. Nothing is saved.", atRest: false };
  const keys = `This map's files are encrypted.
Its key is kept in ${s.rootPlace}.`;
  if (!s.recovery) return { text: "No recovery copy", tone: "todo", title: `${keys}
There is no recovery copy of the key yet. Without one, the map opens only where its key is. Click to see how to make one.`, atRest: true };
  return { text: "Encrypted", tone: "done", title: `${keys}
Recovery copy made ${s.recovery.slice(0, 10)}.`, atRest: true };
}

/** The section on the vault's page in the Plugins view: its rows. Pure. */
export function rowsOf(s: Status): { label: string; text: string; warn?: boolean }[] {
  // A map in clear has no keys yet: only what it is and the command that moves it.
  if (s.migrate) {
    return [{ label: "Not encrypted", text: `To encrypt this map's files, stop the server and run: ${s.migrate}`, warn: true }];
  }
  return [
    { label: "Files", text: s.atRest ? "Encrypted" : "Kept in memory only. Nothing is saved." },
    { label: "Key", text: `Kept in ${s.rootPlace}. Never in the map's folder or its backups.` },
    {
      label: "Recovery",
      text: s.recovery
        ? `Copy made ${s.recovery}`
        : "No copy yet. Without one, the map opens only where its key is. To make one, run: npm run vault -- recovery --data <the map's folder> --out <a file you keep elsewhere>",
      ...(s.recovery || !s.atRest ? {} : { warn: true }),
    },
    { label: "Vault id", text: s.map },
  ];
}

const STYLE = sheet(`
.vt-keys .vt-row { display:flex; gap:var(--space-2); align-items:baseline; padding:var(--space-1) 0; }
.vt-keys .vt-label { font-weight:var(--bold); min-width:8em; }
.vt-keys .vt-text { overflow-wrap:anywhere; }
.vt-keys .vt-warn { color:var(--failed); }
.vt-top { color:inherit; text-decoration:none; }
`);

const vaultView: Plugin = {
  id: "vault",
  about: "Shows whether the map is locked, and where its keys are.",
  category: "data",
  inject: ["action.invoke", "slot.fill", "here.set"],
  apply(ctx: Context) {
    addUi(ctx);
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    let asked: Promise<Status | undefined> | undefined;
    const ask = () =>
      (asked ??= invoke
        .invoke({ action: "vault-status.keys", input: {}, authority: { of: "human", basis: "the page says where the map's keys are" }, reason: "show the map's keys" })
        .then((out) => (out.ok ? (out.output as unknown as Status) : undefined))
        .catch(() => undefined));
    const shown = new Set<() => void>();
    ctx.effect(() => {
      const back = () => {
        if (document.visibilityState !== "visible") return;
        asked = undefined;
        for (const on of shown) on();
      };
      document.addEventListener("visibilitychange", back);
      return () => document.removeEventListener("visibilitychange", back);
    });
    const useStatus = () => {
      const [s, set] = useState<Status | undefined>();
      useEffect(() => {
        let live = true;
        const on = () => void ask().then((x) => live && set(x));
        on();
        shown.add(on);
        return () => {
          live = false;
          shown.delete(on);
        };
      }, []);
      return s;
    };

    const set = ctx.get<HereSet>("here.set");
    /** Opens the vault's page in the Plugins view; without the docs plugin, the tab alone. */
    const openKeys = () => {
      try {
        set.set("docs.plugin", "vault");
      } catch {
        // The Plugins view isn't loaded: nothing to open on.
      }
    };
    const Line = () => {
      const l = lineOf(useStatus());
      return l ? html`<a class="vt-top" href="#docs" onClick=${openKeys}><${TopItem} tone=${l.tone} title=${l.title}>${l.text}</${TopItem}></a>` : null;
    };
    /** On the vault's own page in the Plugins view: where its keys are. */
    const Keys = ({ plugin }: { plugin: { id: string; ids?: string[] } }) => {
      const s = useStatus();
      if (!s || !(plugin.id === "vault" || plugin.ids?.includes("vault"))) return null;
      return html`<section class="dk-sec vt-keys" data-vault=${s.map}>
        <h4>Keys</h4>
        ${rowsOf(s).map(
          (r) => html`<div class="vt-row" key=${r.label}><span class="vt-label">${r.label}</span><span class=${r.warn ? "vt-text vt-warn" : "vt-text"}>${r.text}</span></div>`,
        )}
      </section>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "top", name: "vault", view: Line });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "docs.page", name: "vault-keys", view: Keys as any });
  },
};

export default vaultView;
