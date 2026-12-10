# Working on my-plugin

For an AI agent (Claude Code reads this through [CLAUDE.md](CLAUDE.md)),
and a fair guide for a person. [README.md](README.md) says what the plugin
is.

## Checking a change

```
archipelago plugins check .   # its imports and its types; it also notes any colour or font of its own
archipelago plugins test .    # its tests, on a map in memory
archipelago plugins try .     # on an empty map of its own; Ctrl+C stops it
archipelago plugins try . --seed some # with made-up data from try.ts (some, many)
```

A change is done when `check` and `test` pass and you have looked at the
view in `try`. The parts are in the core's `sdk/ui.ts`; the path of the
core is in `.archipelago/tsconfig.json`.

## The view: the map's parts and tokens, never styles of its own

The view is [view.ts](view.ts). It looks like the rest of the map through
the map's parts, `archipelago/sdk/ui.ts`: call `addUi(ctx)` once in
`apply`, then build from `Page`, `Head`, `Tabs`, `Filter`, `Field`,
`Choice`, `Button`, `Status`, `Row` (with `useOpen`), `Notice`,
`Progress`, `Toast` and `Foot`. Write no colour, font, size or spacing of your own: only the
tokens. `plugins check` notes anything else.

Before any work on the view, read the UI guide: be boring on purpose (do
it the way people already know), its rules, the parts, the check to run on
a screenshot before a view is done. It is
the core's `guide/ui.md` (the core's path is in
`.archipelago/tsconfig.json`), and online at
https://github.com/AlexReiner98/archipelago/blob/main/guide/ui.md. Where
anything here or in a skill differs, the guide wins.

For design work on the view (a new screen, a review, a polish pass), use
the `archipelago-ui` skill in [.claude/skills](.claude/skills/archipelago-ui/SKILL.md):
Claude Code finds it there, and any other tool can read it. It is derived
from impeccable by Paul Bakaus, under Apache 2.0 (its NOTICE.md says
what changed).

## The rest

- Every change to the map goes through the plugin's declared action
  (`my-plugin.water`); the view never writes to the map itself.
- Its code comes with its tests, in `test/`: input in, what it records or
  answers out.
- Every read of the map is bounded: ids given, or a page with a limit.
- Commit nothing private: no tokens, no local paths, no one's own data.
