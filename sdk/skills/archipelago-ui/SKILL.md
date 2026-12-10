---
name: archipelago-ui
description: Use for any work on an Archipelago view (a plugin's page or box): building a screen, reviewing one, or a polish, layout, copy, simplification or hardening pass. It keeps a view useful first and boring on purpose, looking and working like software people already know, built only from the map's parts and tokens.
license: Apache-2.0 (see LICENSE and NOTICE.md)
---

<!-- Changed for Archipelago, Dec 2026, from impeccable by Paul Bakaus (Apache 2.0): a new entry point for Archipelago's views; see NOTICE.md. -->

# Archipelago views

An Archipelago view is useful first: it answers a question the person
has, or does a job they came to do, and you can say which in one sentence.
If you can't, the screen doesn't ship. The plugin view, a screen made for
one problem, is the product; the rest stays small and out of the way.
Each screen has one main action, the next thing to do, as its one
primary button, so a person never wonders what comes next.

And it surprises no one. If a feature has been done before, it looks and
works the way it has been done before. Plain and familiar beats clever and
distinct, every time.

## First, read the guide

Read `guide/ui.md` before any work. It is the one place for the rules,
the parts and the check, and it wins over anything in this skill. Where it
is:

- in the Archipelago clone: `guide/ui.md`;
- in a plugin folder: in the core it runs on, whose path is in
  `.archipelago/tsconfig.json` (or `npx archipelago-sdk where`).

Then, before you build or change a screen, name where people have seen it
before (a file list, a settings page, a table, an inbox, a task list) and
do it that way. Every difference from it needs a reason a person would
give.

## What you build with

- On the map's page: the parts in `sdk/ui.ts` (`Page`, `Head`, `Row`,
  `Field`, `Button`, `Status`, `Foot` and the rest).
- In a box: `/@box/ui.css` and the parts in `/@box/ui.js`.
- Colour, type, size and space only from the tokens (`spec/style.md`).
  `plugins check` notes anything else.

If a part doesn't fit, change it for every view in `sdk/ui.ts`, not in
your own.

## Playbooks

Load the one the task needs from `reference/`:

| Playbook | For |
|---|---|
| [operate](reference/operate.md) | What a familiar app screen is: type, colour, layout, components, motion. Read it for any new screen |
| [craft-floor](reference/craft-floor.md) | The quality floor and what to refuse. Read it before any edit |
| [audit](reference/audit.md) | A technical check: accessibility, performance, theming, responsive, drift. Reports, doesn't fix |
| [layout](reference/layout.md) | Reading order, grouping, rhythm, density |
| [distill](reference/distill.md) | Remove what doesn't earn its place |
| [quieter](reference/quieter.md) | Less noise: colour, weight, decoration, motion |
| [clarify](reference/clarify.md) | The words: labels, errors, empty states |
| [harden](reference/harden.md) | Long text, errors, slow networks, odd input |
| [adapt](reference/adapt.md) | Narrow and wide screens, touch |
| [polish](reference/polish.md) | The last pass before calling a view done |

A critique is the guide's check (each state's data from `plugins try <dir> --seed <state>`): screenshots in every state, wide and
narrow, dark and light, and its questions answered in writing.

## Done means

`plugins check` and the tests pass, and the guide's check has no "no"
left, or after three rounds the person has seen the screenshots and what
is still open. That check covers:

- **Every state**, not just the full one: empty, loading, an error, some
  done, all done, and too many (500 rows), each saying what to do next.
- **Speed as people feel it**: a click shows its effect within 0.1 s, a
  view opens within 1 s, and anything longer shows progress in words.
- **The task test**: a fresh agent, given one task and only screenshots
  and clicks, finds the main action on its first try. Write down its
  steps; if it hunts, the view changes, not the agent's instructions.
  Before a release, five people try the main task.
