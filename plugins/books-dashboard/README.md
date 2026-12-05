# books-dashboard

How the business is doing, in charts from its [books](../books/README.md),
for the owner and the firm's advisors, and a conversation about any
figure. A companion to Books: it reads Books' items and writes none of
them. Its own items are what people say about the figures.

[figures.ts](figures.ts) (items in, figures out, shared by both sides),
[chart.ts](chart.ts) (the charts), [view.ts](view.ts) (the page: the view
Business), [index.ts](index.ts) (the server: the conversations' types and
actions). Tests: `test/books-dashboard.test.ts`, made-up books only.

## Try it

`npm run map -- serve --map <name> --empty`, import a statement or two in
**Books**, then choose **Business** from the view menu.

## What it shows

Every chart reads Books' items in bounded pages. A range above them (this
year, from the company's year end; the last 12 months; everything) scopes
them all.

| Chart | Reads | Shows |
|---|---|---|
| Cash in the bank (the headline) | `books_statement` of the company's accounts (`paid_by: company`) | The closing balance of each account's statement ending in a month, added across accounts. A month with no statement is a gap, never guessed |
| Money in and out of the bank | `books_charge` on the company's accounts | Deposits and withdrawals by month, side by side. A month a statement is missing for says so |
| Costs each month, by kind, biggest vendors | `books_charge` in the books (`review: confirmed`), business yes or part, money out | The company's share less the tax it gets back, as Books' own rules work it out (`entryFor`). Kinds and vendors ranked, largest first; past seven, the rest is one bar |
| Owed to you | `books_entry` | What the company owes the owner at each month's end: every amount up to it, reversals included |
| Tax to claim back | `books_entry` in the range | The HST in them |

Above the charts it says how many charges in the range still need an
answer in Books (the figures may change), and which months a statement is
missing for (those months look smaller than they were).

Hover or focus a mark for its figure. A click (or Enter) opens what is
behind it under its row: the items, largest first, each one click from the
map, and the conversations about it. Every chart is also a table ("Show
as a table"), so no figure lives only in a tooltip.

The charts are drawn with the style's tokens only: one series in `pick`,
a second in `accent-2`, the grid in `line`, words in `fg` and `dim`. So
they follow every theme, by day and by night. The default style's pair
passes the palette check in light. In dark it passes on separation and
contrast, but both sit a little brighter than the check's band (L 0.72
and 0.75 against 0.70): that is the style's to change, for every chart.

## Talking about a figure

Two flavours of record, on trial (`spec/types.md`, "Fitting a new idea"):

| Type | Base | What it is |
|---|---|---|
| `books_talk` | question | A question about one figure: `figure` is its key (`out:2026-03`, `kind:Software`), `shown` what it read when asked, `asked` the question whole, `by` who asked. Linked `about` the items behind the figure (at most 50). Open until settled, then decided with its `outcome` |
| `books_note` | record | A reply, `part_of` its talk: `text`, `by` |

| Action | Does |
|---|---|
| `books-dashboard.ask` | Starts a conversation about a figure |
| `books-dashboard.reply` | Replies. A reply to a settled conversation opens it again |
| `books-dashboard.settle` | Settles it, with what was settled in a line |

Each is one change, which `history.undo` takes back. Nothing is deleted.
Every open page hears the map change, so a reply shows to everyone at
once. The **Conversations** tab lists them all, open ones first.

## Advisors

The dashboard has no accounts of its own. A firm's advisors see it as
members of a shared map (the host signs them in, and the bridge acts as
each person, [bridge](../bridge/README.md)), so the map names who asked
and who replied. They see the whole map: keep the business's books on a
map of their own. Decided 5 Dec 2026, on the map's plan.

## Not yet

- Sales: Books records only money out and bank deposits. Invoices come
  next, then profit, what clients owe and HST owing.
- Who is looking at the dashboard now.
- Clients and projects, time, bills ahead, owner pay, a budget to compare
  against: on the map's plan, in that order.
