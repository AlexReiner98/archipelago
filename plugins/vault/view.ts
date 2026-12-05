/**
 * The vault, page side: whether this map is encrypted at rest and where its
 * keys are, from `vault-status.keys` (status.ts). A short line in the header
 * ("encrypted"), and in the Plugins view a section "Keys": the root key's
 * place, the data key's version, each store with the plugin it is kept by,
 * and whether a recovery copy was written (and how to write one). A map
 * kept in clear (written before edition 15) says so, with the command that
 * moves it (`about.migrate`).
 *
 * Asks once, and again when the page comes back into view. Nothing while
 * the server has no vault. Injects action.invoke and slot.fill. Writes
 * nothing.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { VaultAbout } from "../../spec/vault.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, TopItem } from "../../sdk/ui.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export type Status = VaultAbout & { rootPlace: string };

/** The header's words and title, or nothing to show. Pure. */
export function lineOf(s: Status | undefined): { text: string; title: string; atRest: boolean } | undefined {
  if (!s) return undefined;
  if (s.migrate) {
    return { text: "in clear", title: `This map was written before encryption at rest: its stores are in clear. Move it, with the server stopped:
${s.migrate}`, atRest: false };
  }
  if (!s.atRest) return { text: "in memory", title: "This map is kept in memory: nothing is written, so nothing is encrypted at rest.", atRest: false };
  return {
    text: "encrypted",
    title: `Every store of this map is encrypted at rest, and the journal's content sealed per item.\nRoot key: ${s.rootPlace}\nData key: version ${s.version}${s.recovery ? `, recovery copy written ${s.recovery.slice(0, 10)}` : ", no recovery copy yet"}`,
    atRest: true,
  };
}

/** The Plugins view's section: its rows. Pure. */
export function rowsOf(s: Status): { label: string; text: string; warn?: boolean }[] {
  // A map in clear has no keys yet: only what it is and the command that moves it.
  if (s.migrate) {
    return [
      { label: "In clear", text: `written before encryption at rest: every store in clear. Move it once, with the server stopped: ${s.migrate}`, warn: true },
      { label: "At rest", text: "not yet: once moved, every store is encrypted and the journal's content sealed per item on the next start" },
    ];
  }
  return [
    { label: "At rest", text: s.atRest ? "every store encrypted (SQLCipher 4 pages, sealed records), content sealed per item in the journal" : "in memory: nothing written" },
    { label: "Root key", text: s.rootPlace },
    { label: "Data key", text: `version ${s.version}, in the keys folder beside the root key, never in the map's folder or a backup of it` },
    {
      label: "Recovery",
      text: s.recovery ? `a copy written ${s.recovery}` : "no copy yet: without one, this map opens only where its key is. npm run vault -- recovery --data <the map's folder> --out <a file you keep elsewhere>",
      ...(s.recovery || !s.atRest ? {} : { warn: true }),
    },
    { label: "Stores", text: s.stores.map((x) => `${x.store} (${x.plugin})`).join(", ") || "none yet" },
    { label: "Vault id", text: s.map },
  ];
}

const STYLE = sheet(`
.vt-keys .vt-row { display:flex; gap:var(--space-2); align-items:baseline; padding:var(--space-1) 0; }
.vt-keys .vt-label { font-weight:var(--bold); min-width:8em; }
.vt-keys .vt-text { overflow-wrap:anywhere; }
.vt-keys .vt-warn { color:var(--failed); }
`);

const vaultView: Plugin = {
  id: "vault",
  about: "Shows whether the map is encrypted at rest, and where its keys are.",
  category: "data",
  inject: ["action.invoke", "slot.fill"],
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

    const Line = () => {
      const l = lineOf(useStatus());
      return l ? html`<${TopItem} tone=${l.atRest ? "done" : l.text === "in clear" ? "bad" : "off"} title=${l.title}>${l.text[0]!.toUpperCase() + l.text.slice(1)}</${TopItem}>` : null;
    };
    const Keys = () => {
      const s = useStatus();
      if (!s) return null;
      return html`<section class="dk-list vt-keys" data-vault=${s.map}>
        <h3>Keys<span>${s.migrate ? "this map is kept in clear" : s.atRest ? "this map is encrypted at rest" : "this map is in memory"}</span></h3>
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
    ctx.get<SlotFill>("slot.fill").fill({ slot: "docs.list", name: "vault-keys", view: Keys });
  },
};

export default vaultView;
