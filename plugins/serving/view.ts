/**
 * The serving plugin, page side: one fact at the end of the top bar, the
 * map in words (`live · current`, `try · not current`), ticked when it is
 * the current map. Commit, checkout, the whole path and the port are in its
 * tooltip, so two servers never look the same (index.ts). A server without
 * a map name shows its port in the map's place.
 * Nothing while the server's plugin is not loaded.
 *
 * In the Plugins view (a fill of `docs.list`): "Plugin folders", each
 * folder the server loaded from outside this repository with its path,
 * where the list came from (--plugins, ARCHIPELAGO_PLUGINS, or remembered
 * by the map), and each named folder that didn't load, with why. Each
 * loaded folder says whether an edit reloads it, on the server and on the
 * page. Below it are its last reload and what is wrong, on each side: the
 * server's from `serving.about`, this page's from its own host (config
 * `hot`, app/boot.ts).
 *
 * Asks `serving.about` once, then again when the page comes back into view
 * and when hot reload did something on either side. Injects action.invoke
 * and slot.fill. Writes nothing.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { HotState } from "../../runtime/hmr.ts";
import type { Dispose } from "../../spec/common.ts";
import { sheet } from "../../spec/style.ts";
import { addUi, TopItem } from "../../sdk/ui.ts";
import type { About } from "./index.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export const ABOUT = "serving.about";

/** What hot reload did in this page (app/boot.ts). */
export interface PageHot {
  folder(name: string): HotState;
  /** Told when it may have changed, here or on the server. */
  watch(on: () => void): Dispose;
}

/** The header's words and title, or nothing to show. */
export function lineOf(a: About | undefined): { text: string; title: string; current?: boolean } | undefined {
  if (!a || (!a.map && !a.commit && !a.checkout && !a.port)) return undefined;
  const folder = a.checkout?.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  const map = a.map ?? (a.port ? `:${a.port}` : undefined);
  const sw = a.map && a.switch ? a.switch : undefined;
  const current = sw ? sw.current === a.map : undefined;
  // In words: the map, and whether sessions report to it. Commit and checkout are on hover.
  const text = [map, current === true ? "current" : current === false ? "not current" : undefined].filter(Boolean).join(" · ");
  const title = [
    a.map ? `Map ${a.map}` : "A map with no name",
    a.port ? `on port ${a.port}` : "",
    sw
      ? current
        ? "\nThe current map: every session connected to “current” reports here"
        : sw.current
          ? `\nNot the current map: sessions connected to “current” report to ${sw.current} (npm run map -- use ${a.map} switches them here)`
          : `\nNo map is current: sessions connected to “current” report nowhere (npm run map -- use ${a.map})`
      : "",
    a.commit ? `\nCommit ${a.commit.replace(/\+$/, "")}${a.commit.endsWith("+") ? ", with changes not committed" : ""}` : "",
    a.checkout ? `\nCode from ${a.checkout}` : "",
  ].filter(Boolean).join(" ").replace(/ \n/g, "\n").trim();
  return { text, title, ...(current !== undefined ? { current } : {}) };
}

const FROM: Record<string, string> = {
  flag: "from --plugins, for this start",
  env: "from ARCHIPELAGO_PLUGINS, for this start",
  map: "remembered by the map (npm run map -- plugins)",
};

const clock = (iso: string) => new Date(iso).toLocaleTimeString();

/** What a loaded folder's row says of hot reload; nothing from a server that doesn't say. */
export function hotOf(hot: About["hot"], name: string, page?: HotState): { watch: string; on: boolean; lines: { text: string; bad: boolean }[] } | undefined {
  const f = hot?.folders[name];
  if (!hot || !f) return undefined;
  if (!hot.on) return { watch: "not watched, as hot reload is off: restart after an edit. Until then, a page you reload can run newer code than the server", on: false, lines: [] };
  const off = [["server", f.server.unwatched] as const, ["page", f.page.unwatched] as const].filter(([, why]) => why);
  const lines = ([["Server", f.server], ["This page", page]] as const).flatMap(([side, s]) => [
    ...(s?.reloaded ? [{ text: `${side}: reloaded ${s.reloaded.entries.join(", ")} at ${clock(s.reloaded.time)}`, bad: false }] : []),
    ...(s?.problems ?? []).map((p) => ({ text: `${side}: ${p}`, bad: true })),
  ]);
  if (!off.length) return { watch: "watched: reloads as you edit", on: true, lines };
  const same = off.length === 2 && off[0]![1] === off[1]![1];
  const why = same ? off[0]![1] : off.map(([side, w]) => `${side}: ${w}`).join("; ");
  return { watch: `not watched${off.length === 1 ? ` on the ${off[0]![0]} side` : ""}: ${off.length === 1 ? off[0]![1] : why}; restart to watch it`, on: false, lines };
}

/** The Plugins view's section: its heading's words and its rows, or nothing when no folder is named. */
export function foldersOf(a: About | undefined): { said: string; rows: { name?: string; dir: string; why?: string }[] } | undefined {
  const f = a?.folders;
  if (!f || (!f.loaded.length && !f.missing.length)) return undefined;
  const n = f.loaded.length;
  const said = [`${n} loaded${f.from ? `, ${FROM[f.from] ?? f.from}` : ""}`, f.missing.length ? `${f.missing.length} not loaded` : ""].filter(Boolean).join("; ");
  return { said, rows: [...f.loaded.map((l) => ({ name: l.name, dir: l.dir })), ...f.missing.map((m) => ({ dir: m.dir, why: m.why }))] };
}

const STYLE = sheet(`
.sv-folders .sv-row { display:flex; gap:var(--space-2); align-items:baseline; padding:var(--space-1) 0; flex-wrap:wrap; }
.sv-folders .sv-name { font-weight:var(--bold); min-width:8em; }
.sv-folders .sv-dir { color:var(--dim); font-family:var(--mono, monospace); font-size:var(--text-s); overflow-wrap:anywhere; }
.sv-folders .sv-why { color:var(--failed); overflow-wrap:anywhere; }
.sv-folders .sv-hot { color:var(--dim); font-size:var(--text-s); }
.sv-folders .sv-said { flex-basis:100%; font-size:var(--text-s); }
.sv-folders .sv-note { color:var(--dim); font-size:var(--text-s); margin:var(--space-1) 0 0; }
`);

const servingView: Plugin<{ hot?: PageHot } | undefined> = {
  id: "serving",
  about: "Shows which map, commit and checkout the page is talking to.",
  category: "data",
  inject: ["action.invoke", "slot.fill"],
  apply(ctx: Context, config) {
    addUi(ctx);
    const hot = config?.hot;
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    let asked: Promise<About | undefined> | undefined;
    const ask = () =>
      (asked ??= invoke
        .invoke({ action: ABOUT, input: {}, authority: { of: "human", basis: "the header says which server this is" }, reason: "show which server" })
        .then((out) => (out.ok ? (out.output as About) : undefined))
        .catch(() => undefined));

    /** Those showing what was asked: told to ask again. */
    const shown = new Set<() => void>();
    const again = () => {
      asked = undefined;
      for (const on of shown) on();
    };
    if (hot) ctx.effect(() => hot.watch(again));
    ctx.effect(() => {
      const back = () => document.visibilityState === "visible" && again();
      document.addEventListener("visibilitychange", back);
      return () => document.removeEventListener("visibilitychange", back);
    });

    const Line = () => {
      const l = lineOf(useAbout());
      return l ? html`<${TopItem} tone=${l.current ? "done" : "off"} title=${l.title}>${l.text}</${TopItem}>` : null;
    };

    /** Asked once, then again when the page comes back into view (the switch may have moved meanwhile) or something reloaded. */
    const useAbout = () => {
      const [about, setAbout] = useState<About | undefined>();
      useEffect(() => {
        let live = true;
        // A new object each time: this page's own reloads are read as it draws.
        const on = () => void ask().then((a) => live && setAbout(a && { ...a }));
        on();
        shown.add(on);
        return () => {
          live = false;
          shown.delete(on);
        };
      }, []);
      return about;
    };
    const Folders = () => {
      const about = useAbout();
      const f = foldersOf(about);
      if (!f) return null;
      const rows = f.rows.map((r) => ({ ...r, hot: r.name ? hotOf(about?.hot, r.name, hot?.folder(r.name)) : undefined }));
      return html`<section class="dk-list sv-folders">
        <h3>Plugin folders<span>${f.said}</span></h3>
        ${rows.map(
          (r) => html`<div class="sv-row" key=${r.dir} data-folder=${r.name ?? ""}>
            <span class=${r.why ? "sv-name sv-why" : "sv-name"}>${r.name ?? "not loaded"}</span>
            <span class="sv-dir">${r.dir}</span>
            ${r.why && html`<span class="sv-why">${r.why}</span>`}
            ${r.hot && html`<span class=${r.hot.on || !about?.hot?.on ? "sv-hot" : "sv-why"} data-watched=${String(r.hot.on)}>${r.hot.watch}</span>`}
            ${r.hot?.lines.map((l) => html`<span class=${l.bad ? "sv-said sv-why" : "sv-said sv-hot"} key=${l.text}>${l.text}</span>`)}
          </div>`,
        )}
        ${rows.some((r) => r.hot?.on) &&
        html`<p class="sv-note">The server and each open page reload on their own, so they can differ: for a moment, or until a problem shown here is fixed. Adding or removing a folder, or changing its archipelago.json, needs a restart.</p>`}
      </section>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = STYLE;
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "top", name: "serving", view: Line });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "docs.list", name: "plugin-folders", view: Folders });
  },
};

export default servingView;
