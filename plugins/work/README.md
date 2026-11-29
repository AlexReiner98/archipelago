# work, question, record, actor, links

The map's four bases and six links ([spec/types.md](../../spec/types.md)),
a plugin for each base and one for the links, so any one can be turned off
or replaced. Each base injects `types.define` and `types.mark`; `links`
injects `types.define` and `types.acyclic`.

| Plugin | Base | Open | Closed | Fields it adds |
|---|---|---|---|---|
| work | work | todo, doing | done, dropped | kind, priority, due, seen_working, to_see, tokens_estimated, tokens_used |
| question | question | open | decided, dropped | kind, options, outcome, rationale, decided_on |
| record | record | current | superseded | kind, value, unit, as_of, valid_to, published |
| actor | actor | active | inactive | kind (person, agent) |

`links` defines `part_of`, `depends_on`, `waits_on` (to an actor, with
`for`), `bears_on` (to a question), `about` and `supersedes` (record to
record, from the new one to the one it replaces). It holds `supersedes`
acyclic, so a chain of replacements can't loop. The link and the status are
separate: `mcp.tell`'s `replaces` writes both; by hand, link it
(`items.link`) and set the old record `superseded` (`items.set`).

The fields are the ones Focus uses today; its other types land as these
bases plus a field or a flavour (task → work, decision → question,
finding → record with `kind: finding`). Waiting is a `waits_on` link, not a
status.
