# books

Bookkeeping for a small company, kept on the map, for an owner who does it
themselves and hands the year end to an accountant. It is built to be hard to
get wrong: totals must tie out before anything is written, every entry points
back to its source document, and nothing is deleted, only reversed.

Its first piece is the **review of card and bank charges**: a statement is
read and checked against its own totals, each charge is answered (business or
not, and what for), and confirmed charges paid on the owner's own card become
entries in the **shareholder loan**, what the company owes the owner, with the
HST that can be claimed back split out.

Its second piece is **sales**: the invoices the company sends, each matched
to the bank deposit that paid it, so what clients owe is always known.

[index.ts](index.ts) (the server: its types and actions),
[parse.ts](parse.ts) (statement text in, transactions and totals out),
[review.ts](review.ts) (rules, shares, HST and flags, shared by both sides),
[view.ts](view.ts) (the page: the view Books), [sales.ts](sales.ts) (its
Sales tab). Tests:
`test/books.test.ts`, made-up statements only.

## Try it

`npm run dev` (or `npm run map -- serve --map books-try --empty` when port
5280 is taken), open the page, and choose **Books** from the view menu.

1. **Company**: the day the company was incorporated and the day its
   GST/HST registration took effect. They are map data, not code: change
   them and the flags change.
2. **Statements**: get the statement's text from its PDF with pypdf:

   ```
   python -c "import pypdf,sys; print('\n'.join(p.extract_text() for p in pypdf.PdfReader(sys.argv[1]).pages))" statement.pdf > statement.txt
   ```

   A bank statement PDF that is encrypted (RBC's are, with AES, which
   pypdf reads only with the `cryptography` package) can be read with
   xpdf's `pdftotext -table statement.pdf statement.txt` (Git for Windows
   ships it). Keep `-table`: it keeps each row's amount and balance on the
   row's own line.

   Pick the `.txt` (or paste it), say where the PDF is kept (a path in your
   records), and press **Check**. Its lines are added up and compared with
   the statement's own totals; only when they match to the cent can you
   **Import**.
3. **Review**: one row per vendor, those that need you first. Each row
   says where it stands (**Needs you**, **To book**, **In the books**),
   what was chosen for it (what is still missing marked, such as *tax?*)
   and what goes to the loan, and a line at the top says how far along the
   list is. Open a row to see its charges and answer them at once:
   business, not business, or partly (a percent; keys B, N, P); what for;
   what kind of cost; the tax the receipt shows, needed for a business
   charge made once the company is registered for HST. **Put in the
   books** saves the answer and books it in one change: the foot says what
   went to the loan, **Undo** takes it back, and the next vendor that needs
   you opens. Tick **Fill this in for … next charges** and it becomes the
   vendor's rule. Vendors a rule filled in completely wait under **To
   book**, and the foot books them all at once. A vendor in the books opens
   to **Take out of the books**: its entries are reversed and its answer
   kept, to change and book again.
4. **Sales**: one row per invoice, **Overdue** and **Not paid** first,
   then **Paid** and **Written off**; each says who it is for, what for, when
   it is due, and its total with the tax in it. **New invoice** adds one
   (who, what for, number, sent and due days, the amount before tax and the
   tax rate; no tax is offered for an invoice sent before the HST
   registration). Open one not paid to match it to a bank deposit not yet
   matched, the one that equals what is owing first: **Mark paid**. A
   deposit that differs needs a reason (a part payment), and the row then
   says what came in and what is still to come. A paid row lists its
   deposits, each with **Take back**. **Write off…** (with why) stops one
   counting as owed; **Bring back** undoes that.
5. **Shareholder loan**: the entries, what is owed, the HST to claim back,
   and the check that the entries tie out to the confirmed charges. **Reverse…**
   takes a wrong one back.

Real statements, amounts and names stay in the person's map (its data
folder) and their own records, never in this repository.

## Statements it reads

| Layout | Lines | Checked against |
|---|---|---|
| `cibc_visa` | `Jan 05 Jan 07 MERCHANT  CITY  ON`, then `Category 25.42`; for another currency, `5.65 USD @ 1.42**` just before that line (or after it). A payment has its amount on its own line. A mark before the name (cash back's `Ý`) is dropped. The period may give one year: `December 7 to January 6, 2026`. | "Purchases" (the charges), and "Other credits" |
| `rbc_chequing` | `05 Jan Description` … each transaction ends in its amount, the last of a day (or, as `pdftotext -table` gives it, every one) in the balance after it too. The table ends at "Closing balance". A period with "No activity" and zero totals is imported with no lines. | total deposits (`Total deposits & credits (n)`), total withdrawals (`Total cheques & debits (n)`), and opening + deposits − withdrawals = closing |

Which layout is told from the bank's name, or chosen. A card's charges are
paid by the owner (`paid_by: owner`, the shareholder loan); a bank
account's by the company. The year of a `Jan 05` comes from the statement
period. For RBC, which lines are deposits and which withdrawals is worked out
from the balances; words such as "deposit" or "fee" only break a tie, and a
day that still can't be settled is refused, never guessed.

When the lines don't add up, the import is refused and says by how much
("$0.01 too much", "$108.00 short"), and nothing is written. The same text
twice, or a period of the same account that overlaps one already in, is
refused too (two statements that share only their boundary day, as a
bank's do, don't overlap). The layouts are fitted to real statements read
these ways, and tested on made-up text in the same shape; a statement that
reads differently is refused, not mis-read, and the parser is the place to
fix it.

## What it adds

Six flavours of record, on trial (`spec/types.md`, "Fitting a new idea"):

| Type | What it is |
|---|---|
| `books_settings` | The company's dates: incorporated, HST registration, year end. One per map. |
| `books_statement` | A statement: account, period, who paid, its stated and parsed totals, where the document is, the text's SHA-256. |
| `books_charge` | One transaction, `part_of` its statement: day, amount (cents, positive is money out), the line it is on, and its review: `new`, `prefilled`, `answered`, `confirmed`, or `none` (a payment to the card, a deposit). |
| `books_rule` | A vendor's usual answer: a pattern found in the description, business yes/no/part/ask, what for, kind of cost, where receipts are, the tax its receipts show. |
| `books_entry` | A shareholder-loan entry, `about` its charge: owed (tax included), HST to claim, cost (owed − HST), flags. `kind` is owed or reversal. |
| `books_invoice` | A sales invoice: `client`, `what_for`, `number`, `sent_on` (also `as_of`), `due_on`, `amount` (cents before tax), `hst` (cents charged), `total`, `paid` (cents in so far), `paid_on`, `state` (`sent`, `paid`, `written_off`), and `why` for a write-off. |

A deposit (`books_charge` with `txn: deposit`) matched to an invoice has
`invoice` (its id), and `match_why` when it differs from what was owing.

Two kinds of link: `reverses`, from an entry to the one it takes back, and
`paid_by`, from an invoice to each deposit that paid it.

For a reader, such as a dashboard: `T.invoice` is the type's name, and
`invoiceOf(item)` gives an invoice's fields as numbers and words, with
`owing` (0 once written off); `invoiceStand(invoice, today)` says where it
stands for a person: `overdue`, `unpaid`, `paid` or `written_off`. Both are
exported from `index.ts` (and from `review.ts`, which has no server code).

Actions, each one change set that `history.undo` takes back:

| Action | Does |
|---|---|
| `books.setup` | Sets the company's dates. |
| `books.import` | Reads a statement's text, checks its totals, makes its charges, pre-filled from the vendor rules. `dry: true` checks only. |
| `books.answer` | Answers charges; `remember` keeps the answer as the vendor's rule. A business answer needs what it was for. `book: true` also puts them in the books in the same change, under `books.confirm`'s rules, so one undo takes both back. |
| `books.rule` | Makes, changes or retires a vendor rule (one per pattern). |
| `books.confirm` | Puts answered charges in the books: a loan entry for each business charge on the owner's card. A business charge made once the company is registered for HST needs the tax its receipt shows (0 when none). All or none. |
| `books.unbook` | Takes charges back out of the books: each one's entry is reversed (never deleted) and the charge goes back to answered, its answer kept. All or none. |
| `books.reverse` | Takes an entry back with a new one of opposite amounts, and sends its charge back to be answered again. |
| `books.invoice` | Makes a sales invoice, or with `id` changes one. Refused without who and what for, due before sent, or with HST on one sent before the HST registration. Its amounts can't change while a deposit is matched to it. `state: written_off` (with `why`) writes it off; `state: sent` brings it back. |
| `books.paid` | Matches an invoice to the deposit that paid it: a `paid_by` link, the deposit marked with its invoice, the amount added to the invoice's `paid`, and `paid` once all of it is in. Refused for a deposit matched already, a written-off or paid invoice, or a deposit that isn't what is owing unless `why` says why (a part payment). |
| `books.unpaid` | Takes a match back: the link goes, the deposit is free again, the invoice owing again. |

## Its rules

- **Ties out or isn't written.** An import whose lines don't match the
  statement's totals is refused. The loan view checks that the entries add up
  to the business share of every confirmed charge, and says so.
- **Every entry has its source.** Entry → charge (`about`) → statement
  (`part_of`) → the document's path and the line it is on.
- **Nothing is deleted.** A confirmed charge can't be answered again; its
  entry is reversed first, and the charge goes back to needing a person. A
  wrong invoice is written off, with why, not removed.
- **Every sale is matched to its money.** An invoice is paid only by a
  deposit on an imported bank statement, one deposit to one invoice, and an
  amount that doesn't agree is matched only with a reason.
- **HST is claimed only when it can be.** On or after the registration
  day, after incorporation, and only at the rate the receipt shows. Not
  known yet: nothing is claimed and the entry says to check the receipt.
- **Dates are the map's.** No date, rate or name is in the code.
- Not tax advice: the flags mark what the accountant decides
  (before incorporation, before HST registration).

## The plan

Later milestones, in order:

Done: **sales invoices**, matched to deposits (the Sales tab). Next for
sales: a deposit that pays several invoices at once, and HST collected in
the year-end summary.

1. **Monthly close.** A checklist for each month: statements imported,
   charges reviewed, the bank account reconciled to the cent against the
   statement's closing balance, receipts missing (from each rule's receipt
   source), loan repayments recorded.
2. **Double-entry ledger.** Each confirmed charge, deposit and loan entry
   as balanced debits and credits against a chart of accounts (bank,
   shareholder loan, HST receivable, revenue, expense accounts by kind),
   with a trial balance that must balance.
3. **Year-end export for the accountant.** General ledger, trial balance,
   shareholder-loan schedule (opening, added, repaid, closing) and an HST
   summary for the annual return (sales, HST collected, input tax credits),
   each line back to its source document.
4. **A beginner's guide.** In plain English, with a glossary: shareholder
   loan, input tax credit, reconciliation, accrual, trial balance, year end.
