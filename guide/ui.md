# Views that read calmly

How a view should look, and the check an agent runs before it calls a view
done. The parts are in [sdk/ui.ts](../sdk/ui.ts); the colours, type and
space are the style's tokens ([spec/style.md](../spec/style.md)), so a
view follows any [theme](../plugins/style/README.md#themes), which may change its colours, rounding, depth and what is behind it.

## The rules

1. **One job per screen.** Say it in the heading and one short line under
   it. Anything that isn't that job goes in another tab, or goes.
2. **A list of things, one row each.** Status first, then what it is, then
   what was chosen for it, then the figure. A row opens to show its detail
   and its form. Only one row is open at a time.
3. **State in words, always in view.** Every item says where it stands
   ("Needs you", "To book", "In the books") with a `Status` tag, never by
   colour alone. One word per state, the same in the tag, the filter and
   the progress line. A count or a progress line says how far along the whole
   list is.
4. **What needs the person stands out; finished work steps back.** Only
   unfinished items get a tinted tag. Finished ones are plain text with a
   tick. Items that need the person are listed first. Marks are the drawn
   ones in `sdk/ui.ts`, never characters such as ✓ or ●.
5. **Show what was chosen.** After an answer, the row says it in plain
   words ("50% business · studio supplies"), so nobody has to open it to
   find out. Mark what is still missing ("tax?") with `ui-missing`, the
   look of a tag that needs the person, not of a link, so it doesn't read
   as a fact. While an answer is being written, the row shows it.
6. **One primary button on the screen**: the next thing to do. Everything
   else is a plain button or a link.
7. **Forms are labelled rows**: the question on the left, the control on
   the right, an optional hint under it. Ask only what's needed now, and
   hide a question until an earlier answer makes it matter. The button
   stays off until the answer can be saved, with the reason beside it; a
   hint says what an answer will do ("50% of $184.25 is $92.13 to the
   loan"). An answer half written is kept when the person looks elsewhere.
8. **Fewer lines and boxes.** A list sits in one panel, with one hairline
   between rows, not a border around each thing. No new colours, sizes or
   spacings: only the tokens.
9. **Plain words, said once, for someone new.** Short sentences, one idea
   each, in everyday words and sentence case. Say what it means for the
   person, not how the system works. No internal terms (journal, change
   set, fiber, slot, entry, runtime, edition, sealed, at rest, scrypt,
   DPAPI, MCP, hooks) unless the person must act on them, and then say
   what to do. Details go on hover or behind a click, never in the line.
   No word the status already says. Empty, loading and error states each
   say what to do next. `test/plain-words.test.ts` checks the terms.
10. **After an action, say what happened, where the person is looking**:
    in the `Foot`, with **Undo**, and move the person on: the next item
    opens in view, with the focus in it. Anything done can also be taken
    back later, from the item itself. An action that can be undone needs no "are you sure" step.

## The parts

Use these before writing your own. If one doesn't fit, change it in
`sdk/ui.ts` for every view, rather than copying it into yours.

| Part | For |
|---|---|
| `Tabs` | The sections of a view (arrow keys move between them) |
| `Filter` | Which items of a list to show, with counts; a choice that scopes no list (a range of months) leaves its count out |
| `Status` | Where an item stands, a drawn mark and words: `todo`, `check`, `done`, `bad`, `off` |
| `Row` | One item of a list, which opens; `flash` marks the one just changed; `wide` when no item has an answer |
| `Field`, `Choice` | A labelled question (its control gets the label's id), and a few answers all in view |
| `Button` | `primary` once per screen; `link` for Undo and the like |
| `Notice` | A message that belongs above the list, such as a sync problem |
| `Head`, `Page` | What the screen is for, its heading and one short line under it; the whole view: it scrolls, centres a readable column, and keeps a `Foot` flush on the bottom edge and clear of buttons. Every view starts with one |
| `Progress`, `Gauge`, `Foot`, `TOP`, `TopItem` | How far along the list is, in two stages, as a bar or a ring; the bar that says what came of the last action and holds the button that finishes the list; where a fill of the top bar sits (start, mid, end), and a fact there: a mark and a few words, the rest on hover |

Call `addUi(ctx)` once in `apply`. A box has them as plain DOM ([`/@box/ui.js`, `/@box/ui.css`](../plugins/box/README.md)).

## The check

Run this before saying a view is done. It works on a screenshot, not on
the code.

1. Open the view in the browser with made-up data in every state: none,
   some done, all done. Use a map of your own (`npm run map -- serve
   --map <name> --empty`).
2. Take a screenshot at 1600 × 900 and 560 wide, in dark and in light.
3. Answer each question with yes or no, and write the answers down:
   - Can you tell in five seconds what this screen is for?
   - Can you tell, without opening anything, which items need the person
     and which are done?
   - For each done item, can you see what was chosen?
   - Is there exactly one primary button?
   - Is any word, figure or status said twice?
   - Would someone new understand every line in one read?
   - Is there a border, box, colour or size that isn't a token, or that
     doesn't separate two things?
   - Do the empty state and an error say what to do next?
   - Other scheme, wide, narrow: centred, nothing overflowing, the foot
     flush on the bottom with nothing under it?
4. Fix every no and take the screenshot again. Stop after three rounds,
   and show the person the screenshot with what is still open: a model's
   critique of its own screen gets worse after a round or two, so a
   person's look ends it.

## Where this comes from

- **Status visible, unfinished items stand out**: Nielsen's first
  heuristic, visibility of system status
  ([NN/g](https://www.nngroup.com/articles/ten-usability-heuristics/));
  the GOV.UK task list, where only incomplete items get a coloured tag and
  completed ones are plain text, after research found people missed the
  incomplete ones among many tags
  ([GOV.UK Design System](https://design-system.service.gov.uk/components/)).
- **Fewer borders**: Refactoring UI (Wathan and Schoger), and Anthropic's
  frontend-design skill ("borders only when they carry information").
- **A fixed set of parts and rules beats free critique**: DesignRepair
  (ICSE 2025) checked AI-built pages against a design system; UICrit
  (UIST 2024) improved model critique with concrete examples.
- **Plain words**: the GOV.UK style guide (short sentences, common words).
- **Check the rendered screen, and cap the rounds**: Anthropic's Claude
  Code best practices; Duan et al. (CHI 2024), where a model's feedback on
  its own screen gets less accurate over rounds.
- **Make the rule hard to skip**: Vercel's "Teaching agents product design"
  (2026), where agents left an available skill unused 56% of the time, so
  what can be checked by a test is.
