/**
 * The map's six kinds of link (spec/types.md). A grouping is a link,
 * never a field. `supersedes` is held acyclic, so a chain of replacements
 * can't loop.
 */
import type { LinkDef, TypesAcyclic, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

export const LINKS: LinkDef[] = [
  { name: "part_of", doc: "A piece of something larger." },
  { name: "depends_on", doc: "Can't finish until the other has." },
  { name: "waits_on", doc: "Someone has to act first.", to: ["actor"], fields: { for: { kind: "text", doc: "What for." } } },
  { name: "bears_on", doc: "Evidence or an option for a question.", to: ["question"] },
  { name: "about", doc: "Tells about the other." },
  { name: "supersedes", doc: "Replaces the other, which no longer stands.", from: ["record"], to: ["record"] },
];

const links: Plugin = {
  id: "links",
  about: "The kinds of link between items: part of, depends on, waits on, bears on, about, supersedes.",
  category: "kinds",
  inject: ["types.define", "types.acyclic"],
  apply(ctx: Context) {
    const define = ctx.get<TypesDefine>("types.define");
    for (const l of LINKS) define.link(l);
    ctx.get<TypesAcyclic>("types.acyclic").hold("supersedes");
  },
};

export default links;
