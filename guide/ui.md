# Views that read calmly

How a view should look, and the check before it is done. The parts are in
[sdk/ui.ts](../sdk/ui.ts), colours, type and space the [tokens](../spec/style.md),
so a view follows any [theme](../plugins/style/README.md#themes). The
[`archipelago-ui` skill](../sdk/skills/archipelago-ui/SKILL.md) walks an agent through it.

## Useful first

A screen earns its place by answering a question the person has, or doing
a job they came to do. If you can't say which in one sentence, it doesn't
ship. Archipelago's one unique thing is the plugin view: each problem gets
a screen of its own (books, a shop, a project), on a map that people and
agents change together. So:

- **A view per problem.** The screens people use daily come from plugins
  made for their problem, never from the core. Home shows each as a card:
  fill `views.card` with where it stands ([how](../plugins/views/README.md)).
- **Plumbing goes in Settings** (plugins, roles, agents, history), beside
  Help. Adding a plugin is on Home too (a new view is what Home is for).
- **One main action per screen**, the next thing to do, so it is plain
  what comes next. Everything on the screen leads to it; when there is
  nothing to do, the screen says so in its place ("Nothing needs you").
  When the next thing is no button's (ask for overdue gear back), say it
  in words above the list, and keep the view's usual job the primary.
- **Don't show how it's built**: no graph, ids or action names. An agent
  at work is one line, not a view.

## Boring on purpose

Everything looks like software people already use. Before building a
view, name where people have seen it (a file list like Google Drive, Undo
in a toast like Gmail) and do it that way: the same layout, words, icons
and keys. A difference needs a reason a person would give, or it goes.

## The rules

1. **One job per screen**, said in the heading and a line under it.
2. **A list of things, one row each**, as a task list lays it out: what it
   is, what was chosen, its status, the figure. A row opens in place; many
   may be open (`useOpen`), but one holding a form opens alone.
3. **State in words, always in view.** Every item says where it stands
   ("Needs you", "To book") with a `Status` tag, never by colour alone,
   the same words in the tag, the filter and the progress line.
4. **What needs the person stands out, listed first; finished work steps
   back**, plain with a tick. Marks are drawn (`sdk/ui.ts`), never ✓ or ●.
5. **Show what was chosen.** After an answer, the row says it in plain
   words ("50% business · studio supplies"), so nobody has to open it.
   What is still missing shows as a dash or an "Add tax" link
   (`ui-missing`), never as a guess.
6. **The main action is the one primary button**; the rest are plain or links.
7. **Forms as on the web**: the label above, a hint under it saying what
   the answer will do. Ask only what's needed now. The button stays on;
   clicked too soon, it says why (`Button` `why`). A half-written answer
   is kept when the person looks elsewhere (`useDraft`).
8. **Fewer lines and boxes**: one panel per list, a hairline between rows.
   No new colours, sizes or spacings: only the tokens.
9. **Plain words, said once, for someone new.** Short sentences in
   everyday words and sentence case, saying what it means for the person.
   No internal terms (journal, change set, slot, runtime, MCP) unless the
   person must act on them. Details on hover. `test/plain-words.test.ts` checks.
10. **After an action, say what happened** in a `Toast` with **Undo**, as a
    mail app does. Anything done can be taken back, so nothing asks "are
    you sure". In a queue of items to work through, the next opens.
11. **Quick as people feel it**: a click shows its effect within 0.1 s
    (draw the change, then save: `useAhead`), a view opens within 1 s, and anything
    longer shows progress in words. Reads stay bounded; typing never
    reads the map on each key.

## The parts

Use these; if one doesn't fit, change it in `sdk/ui.ts` for every view. Narrow, they wrap a title rather than cut it, and put a row's status and right side under its text (`test/ui-widths.test.ts`, 300 to 1600 px).

| Part | For |
|---|---|
| `Tabs` | The sections of a view, on one line that scrolls when narrow (arrow keys move between them) |
| `Filter` | Which items of a list to show, with counts; a choice that scopes no list (a range of months) leaves its count out |
| `Status` | Where an item stands, a drawn mark and words. The tone is what it asks of the person: `todo` needs them (overdue), `check` to look over, `done` settled (on the shelf), `off` with someone else (lent out), `bad` wrong |
| `Row`, `useOpen` | One item of a list, which opens; `flash` marks the one just changed; `wide` when no item has an answer; which rows are open |
| `Field`, `Choice`, `Form` | A question with its label above (its control gets the label's id); a few answers all in view; a form that stands on its own, not in a row |
| `Button`, `Actions` | `primary` once per screen; `link` for Undo and the like; `why` while it can't act yet; a row of them (`top` above a list) |
| `Notice`, `Toast` | A message that belongs above the list, such as a sync problem, with what to do about it inside (`action`); what just happened, at the bottom left, with Undo |
| `Head`, `Page` | What the screen is for, its heading and one short line under it; the whole view: it scrolls, centres a readable column, and keeps a `Foot` flush on the bottom edge and clear of buttons. Every view starts with one |
| `Progress`, `Foot`, `TOP`, `TopItem` | How far along the list is, as a plain bar with words; the sticky bar at the foot holding the button that finishes the list; where a fill of the top bar sits (start, mid, end), and a fact there: a mark and a few words, the rest on hover |

Call `addUi(ctx)` once in `apply`; a [box](shared-maps.md) has them as plain DOM ([sdk/box-ui.ts](../sdk/box-ui.ts)).

## The check

Run it before saying a view is done, on a screenshot, not on the code.

1. Open it with made-up data on a map of your own, in every state: empty,
   loading, an error, some done, all done, and too many (500 rows).
   `plugins try <dir> --seed <state>` fills one from the folder's `try.ts`
   ([SDK](../sdk/README.md#made-up-data)). Loading shows with the network
   slowed (devtools); an error with the server stopped, or a refused action.
2. Screenshot each at 1600 × 900 and at 560, 400 and 300 wide, dark and
   light, in the browser your agent drives (its pane, Playwright), once its words show.
3. Answer each with yes or no, and write the answers down:
   - Which question does it answer, or which job does it do, in one sentence?
   - Does it look and work like the familiar product you named, with a
     person's reason for each difference?
   - Can you tell in five seconds what this screen is for?
   - Without opening anything, can you tell which items need the person?
   - For each done item, can you see what was chosen?
   - Is there exactly one main action, a primary button, and is it what
     a new person would do next?
   - Would someone new understand every line in one read, each said once?
   - Is any border, box, colour or size not a token, or separating nothing?
   - Does every state, empty and error too, say what to do next?
   - Does any click take longer than 0.1 s to show, or the view 1 s?
   - Other scheme, wide, 300 wide: centred, titles whole, nothing sideways, foot flush?
4. The task test: give an agent that has never seen the view one task
   ("undo the last invoice"), with only screenshots and clicks. Write
   down its steps. It finds the main action first try, or the view
   changes. Before a release, five people try its main task.
5. Fix every no and look again. After three rounds, show the person.

From: [Nielsen](https://www.nngroup.com/articles/ten-usability-heuristics/); [GOV.UK](https://design-system.service.gov.uk/components/); Refactoring UI; DesignRepair; UICrit; Duan et al. (CHI 2024); Vercel (2026).
