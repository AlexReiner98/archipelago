# Views that read calmly

How a view should look, and the check an agent runs before it calls a view
done: the one place for it. A plugin folder made with `plugins new` points
its agent here, and the core it runs on holds this file. The parts are in
[sdk/ui.ts](../sdk/ui.ts); colours, type and space are the style's tokens
([spec/style.md](../spec/style.md)), so a view follows any
[theme](../plugins/style/README.md#themes).

## Boring on purpose

Archipelago should look like software people already use, so nothing in it
surprises them. Before building a view, name where people have seen it
(a file list like Google Drive, settings like the system's, a table like a
spreadsheet, Undo in a toast like Gmail) and do it that way: the same
layout, words, icons and keys. A difference needs a reason a person would
give, or it goes. The rules below hold within that.

The `archipelago-ui` skill ([sdk/skills](../sdk/skills/archipelago-ui/SKILL.md))
walks an agent through this guide; a new plugin folder has it.

## The rules

1. **One job per screen**, said in the heading and a line under it.
2. **A list of things, one row each**, as a task list lays it out: what it
   is, what was chosen, its status, the figure. A row opens in place, with
   a downward arrow; several may be open (`useOpen`), but a row holding a
   form opens alone, as an edit panel does.
3. **State in words, always in view.** Every item says where it stands
   ("Needs you", "To book") with a `Status` tag, never by colour alone,
   in one word per state: the same in the tag, the filter and the
   progress line, which says how far along the whole list is.
4. **What needs the person stands out; finished work steps back.** Only
   unfinished items get a tinted tag. Finished ones are plain text with a
   tick. Items that need the person are listed first. Marks are the drawn
   ones in `sdk/ui.ts`, never characters such as ✓ or ●.
5. **Show what was chosen.** After an answer, the row says it in plain
   words ("50% business · studio supplies"), so nobody has to open it.
   What is still missing shows as a dash or an "Add tax" link
   (`ui-missing`), never as a guess. A half-written answer shows.
6. **One primary button**: the next thing to do. The rest are plain or links.
7. **Forms as on the web**: the label above its control, a hint under it.
   Ask only what's needed now, and hide a question until an earlier answer
   makes it matter. The button stays on; clicked too soon, it says why
   beside it (`Button` `why`). A hint says what an answer will do ("50% of $184.25 is $92.13 to the
   loan"). An answer half written is kept when the person looks elsewhere.
8. **Fewer lines and boxes.** A list sits in one panel, with one hairline
   between rows, not a border around each thing. No new colours, sizes or
   spacings: only the tokens.
9. **Plain words, said once, for someone new.** Short sentences, one idea
   each, in everyday words and sentence case. Say what it means for the
   person, not how the system works. No internal terms (journal, change
   set, fiber, slot, entry, runtime, edition, sealed, at rest, scrypt,
   DPAPI, MCP, hooks) unless the person must act on them, and then say
   what to do. Details go on hover or behind a click; no word the status
   already says. Empty, loading and error states say what to do next.
   `test/plain-words.test.ts` checks the terms.
10. **After an action, say what happened** in a `Toast` with **Undo**, as a
    mail app does. In a queue of items to work through, the next opens.
    Anything done can be taken back later, from the item itself, so no
    action asks "are you sure".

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
has the same parts as plain DOM: `/@box/ui.css` and `page`, `head`, `row`
and the rest from `/@box/ui.js` ([sdk/box-ui.ts](../sdk/box-ui.ts)).
`plugins check` notes a colour or font of a plugin's own (rule 8).

## The check

Run it before saying a view is done, on a screenshot, not on the code.

1. Open the view in the browser with made-up data in every state: none,
   some done, all done. Use a map of your own (`npm run map -- serve
   --map <name> --empty` in a clone; `plugins try` in a plugin folder).
2. Take a screenshot at 1600 × 900 and 560 wide, in dark and in light.
3. Answer each with yes or no, and write the answers down:
   - Does it look and work like the familiar product you named, with a
     person's reason for each difference?
   - Can you tell in five seconds what this screen is for?
   - Without opening anything, can you tell which items need the person?
   - For each done item, can you see what was chosen?
   - Is there exactly one primary button?
   - Is any word, figure or status said twice?
   - Would someone new understand every line in one read?
   - Is any border, box, colour or size not a token, or separating nothing?
   - Do the empty state and an error say what to do next?
   - Other scheme, wide, narrow: centred, nothing overflowing, the foot
     flush on the bottom with nothing under it?
4. Fix every no and look again. After three rounds, show the person the
   screenshot and what is still open: a person's look ends it.

## Where this comes from

- **Familiar first, status in words**: Nielsen's fourth and first
  heuristics ([NN/g](https://www.nngroup.com/articles/ten-usability-heuristics/));
  the GOV.UK task list, where only incomplete items get a coloured tag
  ([GOV.UK Design System](https://design-system.service.gov.uk/components/)).
- **Fewer borders, plain words, fixed parts**: Refactoring UI; the GOV.UK
  style guide; DesignRepair (ICSE 2025); UICrit (UIST 2024).
- **Check the rendered screen, cap the rounds**: Claude Code best
  practices; Duan et al. (CHI 2024), where a model's feedback on its own
  screen gets worse over rounds.
- **Hard to skip**: Vercel, "Teaching agents product design" (2026).
