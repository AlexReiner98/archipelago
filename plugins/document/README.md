# document

The Document view: a part of the map read as a document, the Guide's way.
For someone who wants to read a plan, not walk a graph: each section an
item with its note, what is part of it beneath, work as a checklist.

A document and the Guide are read alike (5 Dec 2026): both are drawn by
[reader.ts](reader.ts), the Guide with the repository's own Markdown
(plugins/docs), this view with the map.

| File | Runs | What it is |
|---|---|---|
| [outline.ts](outline.ts) | both | What goes where, in what order: pure, rows and links in, an outline out |
| [marks.ts](marks.ts) | page | Each item's mark, by the spec's rule (spec/style.md): shape from the base, side from the status |
| [reader.ts](reader.ts) | page | How a document is read: contents on the left, one chapter at a time, its sections folded, previous and next. The Guide draws with it too |
| [index.ts](index.ts) | page | The view `Document` in `center`. Injects `find.index`, `here.*`, `slot.fill` |

## What it reads

- **The sections** are a view's `document.sections` (item ids, in order),
  a `here` key this plugin declares; without them, the items its query
  (`find.query`) finds that are part of none of the others.
- **Under each item,** what is `part_of` it, at any depth, each once.
  Siblings keep the order found, except that one comes after what it
  `depends_on`.
- **Read once.** A part whose title is a heading of its holder's note
  (the note's `## Week 1 — set up` and the part "Launch — Week 1 — set
  up") was split out of that note: the note reads it, in its own
  order, and the part is left out. A title cut at 60 characters still
  matches the heading it begins.
- **What holds now.** A closed item that is not work (a superseded
  record) is left out, with what is under it. Work stays, done or not.
- **Work is one line:** its title, or, where the title is its note's first
  paragraph cut short, that paragraph whole. The rest of its note is on its
  page.

## How it reads

- **Contents** on the left, one line per section; at 640 px or less, one
  picker. The section open is `document.open` (a `here` key this plugin
  declares: an item id), else the first.
- **One section at a time:** its title, a link to its page and its count
  of parts, its note, then its parts. Work is a checklist; every other part
  is folded to its first lines, as the Guide's sections are (one with no
  parts and a short note starts open), and a click opens it.
- **Previous and next** at the foot go through the sections in order.
- **Printed,** it is the whole document, every section and part open.

## A view of it

A view item (plugins/views) with `center: "document/document"` and, in its
`here`, `document.sections`. A note's pictures (images in Markdown,
plugins/item/README.md) draw at the column's width with their caption, and
print with it, each kept on one page. A title opens its item (`here.item`).
