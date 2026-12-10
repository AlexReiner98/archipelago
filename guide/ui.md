# Views that read calmly

How a view should look, and the check before it is done: the one place
for it, which a plugin folder's agent is pointed to. The parts are in
[sdk/ui.ts](../sdk/ui.ts); colours, type and space are the style's tokens
([spec/style.md](../spec/style.md)), so a view follows any
[theme](../plugins/style/README.md#themes). The `archipelago-ui` skill
([sdk/skills](../sdk/skills/archipelago-ui/SKILL.md)) walks an agent through it.

## Useful first

A screen earns its place by answering a question the person has, or doing
a job they came to do. If you can't say which in one sentence, it doesn't
ship. Archipelago's one unique thing is the plugin view: each problem gets
a screen of its own (books, a shop, a project), on a map that people and
agents change together. So:

- **A view per problem.** The screens people use daily come from plugins
  made for their problem, never from the core.
- **Plumbing goes in Settings.** What runs the map (plugins, roles,
  agents, history) is behind Settings at the foot of the side list. Help
  is beside it.
- **One main action per screen**, the next thing to do, so it is plain
  what comes next. Everything on the screen leads to it; when there is
  nothing to do, the screen says so in its place ("Nothing needs you").
- **Don't show how it's built**: no graph, ids or action names. That an
  agent is connected and working is one line, not a view.

## Boring on purpose

Everything around the plugin views looks like software people already
use. Before building a view, name where people have seen it (a file list
like Google Drive, settings like the system's, Undo in a toast like Gmail)
and do it that way: the same layout, words, icons and keys. A difference
needs a reason a person would give, or it goes.

## The rules

1. **One job per screen**, said in the heading and a line under it.
2. **A list of things, one row each**, as a task list lays it out: what it
   is, what was chosen, its status, the figure. A row opens in place, with
   a downward arrow; several may be open (`useOpen`), but a row holding a
   form opens alone, as an edit panel does.
3. **State in words, always in view.** Every item says where it stands
   ("Needs you", "To book") with a `Status` tag, never by colour alone,
   the same words in the tag, the filter and the progress line.
4. **What needs the person stands out, listed first; finished work steps
   back**, plain with a tick. Marks are the drawn ones in `sdk/ui.ts`,
   never characters such as ✓ or ●.
5. **Show what was chosen.** After an answer, the row says it in plain
   words ("50% business · studio supplies"), so nobody has to open it.
   What is still missing shows as a dash or an "Add tax" link
   (`ui-missing`), never as a guess.
6. **The main action is the one primary button**; the rest are plain or links.
7. **Forms as on the web**: the label above, a hint under it saying what
   the answer will do. Ask only what's needed now. The button stays on;
   clicked too soon, it says why (`Button` `why`). A half-written answer
   is kept when the person looks elsewhere.
8. **Fewer lines and boxes**: one panel per list, a hairline between rows.
   No new colours, sizes or spacings: only the tokens.
9. **Plain words, said once, for someone new.** Short sentences, one idea
   each, in everyday words and sentence case. Say what it means for the
   person, not how the system works. No internal terms (journal, change
   set, slot, runtime, edition, sealed, MCP, hooks) unless the person must
   act on them. Details go on hover; no word the status already says.
   Empty, loading and error states say what to do next.
   `test/plain-words.test.ts` checks the terms.
10. **After an action, say what happened** in a `Toast` with **Undo**, as a
    mail app does. Anything done can be taken back, so nothing asks "are
    you sure". In a queue of items to work through, the next opens.

## The parts

Use these; if one doesn't fit, change it in `sdk/ui.ts` for every view.

| Part | For |
|---|---|
| `Tabs` | The sections of a view (arrow keys move between them) |
| `Filter` | Which items of a list to show, with counts; a choice that scopes no list (a range of months) leaves its count out |
| `Status` | Where an item stands, a drawn mark and words: `todo`, `check`, `done`, `bad`, `off` |
| `Row`, `useOpen` | One item of a list, which opens; `flash` marks the one just changed; `wide` when no item has an answer; which rows are open |
| `Field`, `Choice` | A question with its label above (its control gets the label's id), and a few answers all in view |
| `Button` | `primary` once per screen; `link` for Undo and the like; `why` while it can't act yet |
| `Notice`, `Toast` | A message that belongs above the list, such as a sync problem; what just happened, at the bottom left, with Undo |
| `Head`, `Page` | What the screen is for, its heading and one short line under it; the whole view: it scrolls, centres a readable column, and keeps a `Foot` flush on the bottom edge and clear of buttons. Every view starts with one |
| `Progress`, `Foot`, `TOP`, `TopItem` | How far along the list is, as a plain bar with words; the sticky bar at the foot holding the button that finishes the list; where a fill of the top bar sits (start, mid, end), and a fact there: a mark and a few words, the rest on hover |

Call `addUi(ctx)` once in `apply`. A box ([shared maps](shared-maps.md))
has the same parts as plain DOM, from `/@box/ui.js` and `/@box/ui.css`
([sdk/box-ui.ts](../sdk/box-ui.ts)). `plugins check` notes a colour or font
of a plugin's own.

## The check

Run it before saying a view is done, on a screenshot, not on the code.

1. Open the view with made-up data in every state (none, some done, all
   done) on a map of your own (`plugins try`, or `npm run map -- serve`).
2. Screenshot it at 1600 × 900 and 560 wide, in dark and in light.
3. Answer each with yes or no, and write the answers down:
   - Which question does it answer, or which job does it do, in one sentence?
   - Does it look and work like the familiar product you named, with a
     person's reason for each difference?
   - Can you tell in five seconds what this screen is for?
   - Without opening anything, can you tell which items need the person?
   - For each done item, can you see what was chosen?
   - Is there exactly one main action, a primary button, and is it what
     a new person would do next?
   - Is any word, figure or status said twice?
   - Would someone new understand every line in one read?
   - Is any border, box, colour or size not a token, or separating nothing?
   - Do the empty state and an error say what to do next?
   - Other scheme, wide, narrow: centred, nothing overflowing, the foot
     flush on the bottom with nothing under it?
4. Fix every no and look again. After three rounds, show the person the
   screenshot and what is still open.

From: [Nielsen's heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/); the [GOV.UK task list](https://design-system.service.gov.uk/components/);
Refactoring UI; DesignRepair; UICrit; Duan et al. (CHI 2024); Vercel (2026).
