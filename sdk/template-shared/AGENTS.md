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
`/@box/ui.css` (the parts' sheet, the typeface and the colours as CSS
variables) and the parts in `/@box/ui.js`. Write no CSS file, `style`
attribute, colour, font, size or spacing of your own: only the tokens.
`npm run check` notes anything else.

Before any work on the view, read the UI guide: be boring on purpose (do
it the way people already know), its rules, the parts, the check to run on
a screenshot before a view is done. It is
the core's `guide/ui.md` (the core is at `npx archipelago-sdk where`), and
online at
https://github.com/AlexReiner98/archipelago/blob/main/guide/ui.md. Where
anything here or in a skill differs, the guide wins.

For design work on the view (a new screen, a review, a polish pass), use
the `archipelago-ui` skill in [.claude/skills](.claude/skills/archipelago-ui/SKILL.md):
Claude Code finds it there, and any other tool can read it. It is derived
from impeccable by Paul Bakaus, under Apache 2.0 (its NOTICE.md says
what changed).

## Putting it on the team's map

Ask the person before you create a GitHub repository. Push this folder to
one named `my-plugin`: the map names the plugin after its repository.
Then it goes on the map in one of two ways:

- **The person:** on the map, **Add a plugin** on Home (or **Settings**,
  then **Plugins**), paste the repository's address, **Add**. Tell them
  exactly that.
- **You, if you are connected to the map** (its tools `recall` and `do`):
  `do` the action `plugins.add` with `{ "from": "https://github.com/<owner>/my-plugin" }`,
  after asking them. After a push it updates by itself within about ten
  minutes; `plugins.reload` with `{ "name": "my-plugin" }` takes it at once.

A private repository's card then says "Waiting on you": only the person can
press **Give access on GitHub**, once. Its card says how it is going
(Installing, Running, Failed with why).

## The rest

- Every change to the map goes through the plugin's declared action
  (`my-plugin.water`); the view never writes to the map itself.
- Its code comes with its tests, in `test/`: input in, what it records or
  answers out.
- Every read of the map is bounded: ids given, or a page with a limit.
- Commit nothing private: no tokens, no local paths, no one's own data.
