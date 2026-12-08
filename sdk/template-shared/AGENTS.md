# Working on my-plugin

For an AI agent (Claude Code reads this through [CLAUDE.md](CLAUDE.md)),
and a fair guide for a person. [README.md](README.md) says what the plugin
is and how it runs on a team's map.

## Checking a change

```
npm run check    # its imports and its types; it also notes any colour or font of its own
npm test         # its tests, on a map in memory
npm run try      # on an empty map of its own; open the address it prints, Ctrl+C stops it
```

A change is done when `check` and `test` pass and you have looked at the
view in `try`. The core this runs on is at `npx archipelago-sdk where`:
read its `sdk/box-ui.ts` and `sdk/ui.ts` for the parts.

## The view: the map's parts and tokens, never styles of its own

The view lives in [box/](box/plants.html), in a sandboxed frame. It looks
like the rest of the map only through what the map serves it:

- `<link rel="stylesheet" href="/@box/ui.css">`: the parts' sheet, the
  map's typeface, and the page's colours as CSS variables.
- `import { page, head, field, button, status, list, row, notice, progress, foot } from "/@box/ui.js"`:
  the parts, the same markup as the map's own views.

Rules:

- Build every screen from those parts. Don't write a CSS file, a `style`
  attribute or a colour, font, size or spacing of your own. If something
  must be styled, use only the tokens: `var(--fg)`, `var(--dim)`,
  `var(--pick)`, `var(--line)`, `var(--space-4)`, `var(--text-m)`,
  `var(--font)` and the like. `npm run check` notes anything else.
- Follow the map's rules for a view, in short: one job per screen, said in
  the `head` and one line under it; a list is one `row` each, status
  first; state in words with a `status` (`todo` needs the person, `done`
  steps back), never by colour alone; one `primary` button on the screen;
  after an action, say what happened in the `foot`, with Undo; empty,
  loading and error states each say what to do next. The whole guide, with
  the check to run on a screenshot:
  https://github.com/AlexReiner98/archipelago/blob/main/guide/ui.md

## Design brief

Stark and calm. The view is a tool someone opens to do one thing, then
leaves.

- **Quiet by default.** Dim text and hairlines carry the structure; the
  accent colour is spent only on what needs the person now and on the one
  primary button.
- **Words over decoration.** Plain, short sentences in sentence case. No
  icons that aren't the parts' marks, no illustrations, no emoji.
- **Nothing moves unless it means something.** No animation for its own
  sake.
- **Fewer boxes.** One panel for a list, one hairline between rows. No
  cards, shadows or borders of your own.
- **The map's look, whatever the theme.** It must read in light and dark,
  wide and narrow, because the page's tokens change under it.

## UI work with the impeccable skill

For design work on the view (a new screen, a redesign, a critique, a
polish pass), use the **impeccable** skill, by Paul Bakaus (Apache 2.0,
https://github.com/pbakaus/impeccable). It isn't part of this folder:
install it yourself, as its README says.

- In Claude Code: `/plugin marketplace add pbakaus/impeccable`, then open
  `/plugin` and install Impeccable.
- For any coding tool, from this folder: `npx impeccable install` (it asks
  for which tools, and whether for this project or for all; it also asks
  about telemetry).

Then run `/impeccable init` (`$impeccable init` on Codex) and give it the
design brief above as the product's context. Its commands, such as
`/impeccable critique`, `/impeccable audit` and `/impeccable polish`,
work within the rules here: the parts and tokens win over anything it
suggests, and the brief over its defaults. Don't copy impeccable's files
into this folder.

## The rest

- Every change to the map goes through the plugin's declared action
  (`my-plugin.water`); the view never writes to the map itself.
- Its code comes with its tests, in `test/`: input in, what it records or
  answers out.
- Every read of the map is bounded: ids given, or a page with a limit.
- Commit nothing private: no tokens, no local paths, no one's own data.
