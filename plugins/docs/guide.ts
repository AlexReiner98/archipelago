/**
 * The Guide, page side: the docs a new person reads, drawn from the
 * repository's own Markdown as the running server holds it
 * (`docs.read.guide()` and `docs.read.chapter(path)`, files.ts). Never
 * typed apart from the files. It is a document: drawn by the document
 * plugin's reader (plugins/document/reader.ts), as the Document view is.
 *
 * - **Contents** on the left, one line each: the path in its order (from
 *   `guide/README.md`), the spec's contracts, then every plugin's README.
 *   Narrow, it is one picker.
 * - **A chapter**: its lead open, then each `##` section folded to its
 *   first lines; a click opens it. A link to another chapter opens it here,
 *   at its heading; a link out of the repository opens a tab.
 * - **Linked with Plugins, both ways:** a plugin's README opens its page in
 *   the Plugins view (`docs.plugin`), and a plugin's page there gets a section
 *   that opens its README here (a fill of `docs.page`).
 *
 * What it shows is `guide.open` (a `here` key): a chapter's path, with
 * `#anchor` for a heading in it. It reads only, invokes no action, and its
 * styles go when it unloads.
 */
import { h } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import htm from "htm";
import type { HereDeclare, HereRead, HereSet } from "../../spec/here.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { Chapter as Page, Fold, READER, Reader, type Part } from "../document/reader.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { chapter, external, plain, resolve, type Section } from "./markdown.ts";
import { Blocks, Text, type LinkView } from "./prose.ts";
import { KEY, type DocsRead, type GuideEntry, type PluginDoc } from "./read.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

/** The chapter open, and the heading in it: `path#anchor`. */
export const GUIDE = "guide.open";
/** The Plugins view's own key: the plugin whose page is open (view.ts). */
const PLUGIN = "docs.plugin";

/** A link's target as a chapter of the guide, or undefined when it isn't one. */
export function target(entries: GuideEntry[], from: string, href: string): { path: string; anchor?: string } | undefined {
  const to = resolve(from, href);
  if (!to) return undefined;
  const path = to.path === "" || to.path.endsWith("/") ? `${to.path}README.md` : to.path;
  const hit = entries.find((e) => e.path === path) ?? entries.find((e) => e.path === `${path}/README.md`);
  return hit ? { path: hit.path, ...(to.anchor ? { anchor: to.anchor } : {}) } : undefined;
}

/** The section an anchor is in: its own `##` heading, or a deeper heading inside it. */
export function sectionOf(sections: Section[], anchor: string | undefined): number {
  if (!anchor) return -1;
  return sections.findIndex((s) => s.head?.id === anchor || s.blocks.some((b) => b.t === "h" && b.id === anchor));
}

/** A section that fits in its fold (one short paragraph) starts open: folding it would hide nothing. */
export function short(section: Section): boolean {
  const [b, ...rest] = section.blocks;
  return !rest.length && b?.t === "p" && plain(b.text).length <= 280;
}


const guidePlugin: Plugin = {
  id: "guide",
  about: "The guide for newcomers: how Archipelago works, then each plugin.",
  category: "views",
  inject: [KEY, "slot.fill", "here.declare", "here.read", "here.set"],
  apply(ctx: Context) {
    const server = ctx.get<DocsRead>(KEY);
    const fill = ctx.get<SlotFill>("slot.fill");
    const here = ctx.get<HereRead>("here.read");
    const set = ctx.get<HereSet>("here.set");
    ctx.get<HereDeclare>("here.declare").declare({ key: GUIDE, scope: "page", doc: "The Guide's open chapter, a path from the repository's root, with #anchor for a heading in it." });

    /** Sets a `here` key; one nobody declared (its plugin isn't loaded) is let go. */
    const put = (key: string, value: string | undefined) => {
      try {
        set.set(key, value);
      } catch {
        // The tab still opens.
      }
    };
    const open = (path: string, anchor?: string) => put(GUIDE, anchor ? `${path}#${anchor}` : path);

    // The chapters, read once a page and again when the server's plugins change.
    let entries: GuideEntry[] = [];
    const listeners = new Set<() => void>();
    const load = async () => {
      entries = await server.guide().catch(() => entries);
      for (const on of [...listeners]) on();
    };
    void load();
    ctx.effect(() => server.watch(() => void load()) as () => void);
    const useEntries = () => {
      const [, tick] = useState(0);
      useEffect(() => {
        const on = () => tick((x) => x + 1);
        listeners.add(on);
        return () => void listeners.delete(on);
      }, []);
      return entries;
    };

    const useOpen = () => {
      const [v, setV] = useState<string | undefined>(here.get<string>(GUIDE));
      useEffect(() => here.watch(GUIDE, (c) => setV(typeof c.value === "string" ? c.value : undefined)) as () => void, []);
      return v;
    };

    /** A link in a chapter: to another chapter here, out to a tab, or a file of the repository named. */
    const linker = (all: GuideEntry[], from: string): LinkView => ({ href, children }) => {
      if (external(href)) return html`<a href=${href} target="_blank" rel="noopener noreferrer">${children}</a>`;
      const to = target(all, from, href);
      if (to) return html`<a href="#guide" onClick=${() => open(to.path, to.anchor)}>${children}</a>`;
      return html`<span title=${resolve(from, href)?.path ?? href}>${children}</span>`;
    };

    const Chapter = ({ entry, all, parts, anchor }: { entry: GuideEntry; all: GuideEntry[]; parts: Part[]; anchor?: string }) => {
      const [text, setText] = useState<string | undefined>(undefined);
      const [failed, setFailed] = useState(false);
      useEffect(() => {
        let live = true;
        setText(undefined), setFailed(false);
        server.chapter(entry.path).then((t) => live && setText(t), () => live && setFailed(true));
        return () => void (live = false);
      }, [entry.path]);
      const doc = useMemo(() => (text === undefined ? undefined : chapter(text)), [text]);
      const at = doc ? sectionOf(doc.sections, anchor) : -1;
      useEffect(() => {
        if (!doc) return;
        const el = anchor ? document.getElementById(`gd-${anchor}`) : undefined;
        if (el) el.scrollIntoView({ block: "start" });
        else document.querySelector(".rd-main")?.scrollTo(0, 0);
      }, [doc, anchor]);
      const Link = linker(all, entry.path);
      return html`<${Page} title=${doc?.title ?? entry.title} parts=${parts} open=${entry.path} onOpen=${open} href="#guide"
        meta=${html`<span>${entry.path}</span>${entry.plugin && html`<a href="#docs" onClick=${() => put(PLUGIN, entry.plugin)} title="The plugin as it runs, in the Plugins view">Its page in Plugins</a>`}`}>
        ${failed && html`<p class="rd-none">This chapter can't be read now.</p>`}
        ${doc?.sections.map((s, i) =>
          s.head
            ? html`<${Fold} key=${`${entry.path}#${s.head.id}`} id=${`gd-${s.head.id}`} head=${html`<${Text} text=${s.head.text} Link=${Link} />`} short=${short(s)} opened=${i === at}
                preview=${html`<${Blocks} blocks=${s.blocks.slice(0, 2)} Link=${Link} />`}><${Blocks} blocks=${s.blocks} Link=${Link} /></${Fold}>`
            : html`<${Blocks} key="lead" blocks=${s.blocks} Link=${Link} />`,
        )}
      </${Page}>`;
    };

    const View = () => {
      const all = useEntries();
      const value = useOpen();
      const [path, anchor] = (value ?? "").split("#", 2) as [string, string | undefined];
      const entry = all.find((e) => e.path === path) ?? all[0];
      const name = (e: GuideEntry, i: number) => (e.part === "path" ? `${i + 1}. ${e.title}` : e.part === "plugin" ? (e.plugin ?? e.title) : e.title);
      const parts: Part[] = (
        [
          ["The path", "path"],
          ["The spec", "spec"],
          ["Plugins", "plugin"],
        ] as const
      ).map(([title, part]) => ({ title, entries: all.filter((e) => e.part === part).map((e, i) => ({ key: e.path, label: name(e, i), hint: e.path })) }));
      return html`<${Reader} parts=${parts} open=${entry?.path} onOpen=${open} href="#guide">
        ${entry ? html`<${Chapter} entry=${entry} all=${all} parts=${parts} anchor=${entry.path === path ? anchor : undefined} />` : html`<p class="rd-none">The guide can't be read now.</p>`}
      </${Reader}>`;
    };

    /** On a plugin's page in the Plugins view: its README, here. */
    const Readme = ({ plugin }: { plugin: PluginDoc }) => {
      const all = useEntries();
      const e = all.find((x) => x.part === "plugin" && x.plugin === plugin.id);
      if (!e) return null;
      return html`<section class="dk-sec"><h4>Its README</h4><p><a href="#guide" onClick=${() => open(e.path)}>${e.path}</a>, in the Guide</p></section>`;
    };

    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = READER;
      document.head.append(style);
      return () => style.remove();
    });
    fill.fill({ slot: "docs.page", name: "readme", view: Readme as any });
    fill.fill({ slot: "center", name: "view", title: "Guide", view: View });
  },
};

export default guidePlugin;
