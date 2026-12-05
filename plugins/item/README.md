# item

Page side: one page per item, in the region `right` while Map or Landscape
shows, for the item `here.item` names. It looks and undoes; nobody adds,
links or edits items by hand. Agents change the map through the items
actions, and the page follows live.

From the top:

Drawn with the shared parts and their rules ([guide/ui.md](../../guide/ui.md)).

- **Head:** the item's title, whole (up to three lines), and Close. Under it
  where it stands, a `Status` in words (`standing`: done steps back with a
  tick, gone is off, the rest open), and its kind in plain words
  (`kindWords`: `books_statement` reads "statement"; the type's name on hover).
- **Fields as labelled rows:** the field's name on the left, its value on
  the right, in its type's order; a yes reads "yes", a no is left out, a
  long value is cut short with the whole in its tooltip. An `id` field
  opens the item it names. When the sheet is narrow, the name sits over
  the value.
- **The note**, in the map's dialect (Markdown): the first block leads,
  the rest of the lead folds under "more", and each heading is a section,
  folded. Lists, quotes, tables, code, **bold**, *emphasis*, web links,
  and item ids drawn by name with their mark, one click away.
- **Pictures:** an image in Markdown, `![alt]` and its url in brackets
  (`/files/shot.png`), draws the image at the note's
  width, its alt as caption and tooltip. Only a URL on the page's own
  origin loads: the server serves its data's `files/` folder at
  `/files/` (raster images only; app/server.ts). Any other URL is shown as
  a link and never fetched, so a note cannot make the page call out; a
  `data:` or other scheme is its alt as text. `own(url, origin)` in
  note.ts is the rule.
- **Tied to:** neighbours by kind of link, what it points at (→) and then
  what points at it (←), six at a time per kind. A click opens one.
- **More:** above the history, the slot `item.more` (merge many), where
  another plugin tells about the item shown; each fill reads `here.item`
  itself. What takes reading starts folded and is read when opened (where
  an item came from: [origin](../origin/README.md)).
- **History:** folded under its head until opened (a click on "History" and its fold mark),
  and read only then: the change sets that touched it (its fields, or a link to
  or from it), newest first, ten at a time: who, when, why, and what
  changed (`status todo → doing`, `linked → part of …`). Each has an
  undo, which writes its inverse as a new change; a refusal (a field has
  moved since) shows under it. An undone change is struck through.
- **At its foot:** "Draw its parts" and "Draw what it's tied to" set the
  query to draw it with its parts or its neighbours. Under them the slot
  `item.actions` (merge many), where another plugin offers what to do with
  the item shown (merge, forget); each fill reads `here.item` and shows
  nothing for an item it has nothing for. Then its id.

| File | What it is |
|---|---|
| [index.ts](index.ts) | The plugin: the page, filled in `right` beside Map and Landscape |
| [parts.ts](parts.ts) | The page's parts: note, marks, neighbours, history |
| [note.ts](note.ts) | The note read as lead, sections and inline spans. Pure |
| [read.ts](read.ts) | Marks, neighbours, a change's lines about the item, how long ago. Pure |
| [sheet.ts](sheet.ts) | Its sheet, style tokens only |

Injects `find.index`, `here.read`, `here.set`, `slot.fill` and
`action.invoke` (`history.list { item }` and `history.undo`, as the
person at the page). Without the history plugin there is no history to show.
