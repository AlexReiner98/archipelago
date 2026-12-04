# Views that read calmly

How a view should look, and the check an agent runs before it calls a view
done. The parts are in [sdk/ui.ts](../sdk/ui.ts); the colours, type and
space are the style's tokens ([spec/style.md](../spec/style.md)).

## The rules

1. **One job per screen.** Say it in the heading and one short line under
   it. Anything that isn't that job goes in another tab, or goes.
2. **A list of things, one row each.** Status first, then what it is, then
   what was chosen for it, then the figure. A row opens to show its detail
   and its form. Only one row is open at a time.
3. **State in words, always in view.** Every item says where it stands
   ("Needs you", "Answered", "In the books") with a `Status` tag, never by
   colour alone. A count or a progress line says how far along the whole
   list is.
4. **What needs the person stands out; finished work steps back.** Only
   unfinished items get a tinted tag. Finished ones are plain text with a ✓.
   Items that need the person are listed first.
5. **Show what was chosen.** After an answer, the row says it in plain
   words ("50% business · studio supplies"), so nobody has to open it to
   find out.
6. **One primary button on the screen**: the next thing to do. Everything
   else is a plain button or a link.
7. **Forms are labelled rows**: the question on the left, the control on
   the right, an optional hint under it. Ask only what's needed now, and
   hide a question until an earlier answer makes it matter.
8. **Fewer lines and boxes.** Separate with space and one hairline between
   rows, not a border around everything. No new colours, sizes or
   spacings: only the tokens.
9. **Plain words, said once.** Sentence case, no jargon, no word the
   status already says. Empty, loading and error states each say what to
   do next.
10. **After an action, say what happened**, in a `Notice`, and move the
    person on (the next item opens).

## The parts

Use these before writing your own. If one doesn't fit, change it in
`sdk/ui.ts` for every view, rather than copying it into yours.

| Part | For |
|---|---|
| `Tabs` | The sections of a view, or the filters of a list, with counts |
| `Status` | Where an item stands: `todo`, `ready`, `done`, `bad`, `off` |
| `Row` | One item of a list, which opens |
| `Field`, `Choice` | A labelled question, and a few answers all in view |
| `Button` | `primary` once per screen |
| `Notice` | What came of the last action |
| `Progress`, `Foot` | How far along the list is; the bar with the one button that finishes it |

Call `addUi(ctx)` once in the plugin's `apply`.

## The check

Run this before saying a view is done. It works on a screenshot, not on
the code.

1. Open the view in the browser with made-up data in every state: none,
   some done, all done. Use a map of your own (`npm run map -- serve
   --map <name> --empty`).
2. Take a screenshot at 1280 × 800, in dark and in light.
3. Answer each question with yes or no, and write the answers down:
   - Can you tell in five seconds what this screen is for?
   - Can you tell, without opening anything, which items need the person
     and which are done?
   - For each done item, can you see what was chosen?
   - Is there exactly one primary button?
   - Is any word, figure or status said twice?
   - Is there a border, box, colour or size that isn't a token, or that
     doesn't separate two things?
   - Do the empty state and an error say what to do next?
   - Does it still read in the other scheme, and at 1024 wide?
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
  (the GOV.UK Design System's task list component,
  [design-system.service.gov.uk](https://design-system.service.gov.uk/components/)).
- **Fewer borders, de-emphasise the secondary**: Refactoring UI (Wathan and
  Schoger), and Anthropic's frontend-design skill ("borders only when they
  carry information").
- **A fixed set of parts and rules beats free critique**: DesignRepair
  (ICSE 2025) found about 89% of issues in AI-built pages, 87% of its
  reports real, by checking them against a design system; UICrit (UIST
  2024) improved model critique by 55% with concrete examples.
- **Check the rendered screen, not the code, and cap the rounds**:
  Anthropic's Claude Code best practices (screenshot, compare, two or three
  rounds); Duan et al. (CHI 2024) and later work, where a model's feedback
  on its own screen gets less accurate over rounds.
- **Make the rule hard to skip**: Vercel's "Teaching agents product design"
  (2026), where agents left an available skill unused 56% of the time, so
  what can be checked by a test is.
