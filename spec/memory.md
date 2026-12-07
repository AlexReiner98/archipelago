# memory

The three tools any AI client reaches a map through: `recall`, `remember`
and `forget`. Edition 22, proposed
([#129](https://github.com/AlexReiner98/archipelago/issues/129)). Types:
[memory.ts](memory.ts).

The map is shared memory that a team and its agents keep. An agent in any
client that speaks MCP (Claude Code, Codex, Cursor, ChatGPT, Grok,
claude.ai) gets the same three tools and one short standing note, and
nothing else is pushed to it: what it needs, it pulls.

A format, not a capability: nothing is injected, as with
[plugins](plugins.md). Whatever serves a map's MCP tools serves these three
under these names, takes these inputs, and answers with this JSON in the
result's text. The [mcp](../plugins/mcp/README.md) plugin serves them, and
no other tool of its own: the six it served before went with #129.

## The standing note

Given once, at `initialize` (MCP's `instructions`), to every client, and
again with its first tool's answer, since a script reads no
instructions. At most `INSTRUCTIONS_MAX` (600) characters. It says what the
map is (a team's shared memory), when to recall (before starting on a task
that may have history), when to remember (a decision and why, a fact, a
convention, a correction), to forget what is wrong, and never to store
secrets. It says nothing of runs, places or how the map is built.

## The tools

| Tool | Input | Answers |
|---|---|---|
| `recall` | `{ find?, ids?, limit?, cursor? }` | `Recalled`: `{ count, items, next?, missing?, unknown? }` |
| `remember` | `{ title, text, about?, replaces?, type? }` | `Remembered`: `{ id, change, replaced? }` |
| `forget` | `{ id, reason }` | `Forgot`: `{ id, title, status, change }` |

### recall

Writes nothing. Two ways in:

- **By words.** `find` is a few words about the task. An item is found when
  its title or text holds any of them (a plural's `s` and words such as
  `the` are dropped); those that hold the most come first, a word in the
  title before one in the text, then the newest. The find line's terms
  narrow it: `type:`, `status:`, `is:open`, `is:closed`, `in:`, `near:`,
  `as_of:` ([find](../plugins/find/README.md)). No `find` and no `ids`: the
  newest items.
- **By id.** `ids` reads those items. With `find`, `ids` wins.

Forgotten items (status `superseded`, `retired` or `dropped`) are left out
unless `find` names a status (`is:` or `status:`). The harness's own nodes
(tool descriptions, refusals' words) are never recalled.

Each item is a `Memory`: its id, type, title, `text` (a node's `words`,
else its `note`, cut at `TEXT_SHOWN`), status, and its nearest links, at
most `NEAR_MAX` (5), each with the item at the other end; `more_links`
when there are more. What the caller can't read is not answered: not as an
item, and not as a link's end.

Bounded: `limit` defaults to `RECALL_LIMIT` (20), at most `LIMIT_MAX`
([graph](graph.md)). When there is more, `next` is a cursor: give it back as
`cursor` for the next page. A cursor is opaque. `count` is the first field,
so a line cut short still says how many came back. When nothing is found by
words, `unknown` lists the words no title or text holds; ids no item has
are `missing`.

### remember

One item made, through the declared action `mcp.remember`, so it is one
change set with the caller as actor and `Remembered: <title>` as its
reason, and `history.undo` with its `change` takes it all back.

- `title`, one line (at most `TITLE_MAX`, 200), and `text`, the whole of
  it (at most `TEXT_MAX`, 8000), kept as the item's `note`.
- `type`: a base or a flavour the map has; default `record`. Not a node or
  an actor.
- `about`: ids of items it concerns, at most `ABOUT_MAX` (20), each linked
  `about`.
- `replaces`: an item it corrects. That one is given its gone status (as
  `forget` does), and the new item is linked to it with `supersedes` when
  both are records, else `about`.

Refused in words, writing nothing: no title or text, either too long, a
type the map hasn't, an id that is no item, an item already retired, and
anything that looks like a secret (a private key, a provider's key or
token, `password=` and the like): others read the map, so the refusal says
to remember where the secret is kept instead.

### forget

The item retired through the declared action `mcp.forget`: given the first
of `superseded`, `retired`, `dropped` its base has (`GONE`), else its
base's last closed status. Not a hard delete, and not `history.forget`
(which destroys content for good, [vault](vault.md)): the item stays in
history, is no longer recalled, and undo brings it back. `reason` is
required and kept in the change set's reason. Refused in words: no reason,
no such item, a link, an item already gone.

## Hints, and code mode

Each tool is listed with MCP's `annotations`: `recall` read-only;
`remember` not read-only and not destructive (it adds); `forget`
destructive (it retires what is there) and idempotent. A client can then
run `recall` without asking and ask the person before the others.

A map on the person's own machine can also serve the `code` tool
([code](../plugins/code/README.md)), off by default: one script calls the
three tools many times, for work across many items. It calls them as the
same tools, so each call is recorded and each write is its own change set.
The three tools stay the surface every client sees.

## Where it shows

A memory call is shown in plain words wherever a run's tool calls are
([trail](../plugins/trail/README.md)): "recalled 3 items about deploys",
"remembered: Deploys go out on Tuesday", "forgot: The old port". What
`remember` and `forget` change is in Activity like any change set, under
its reason.

## Why three tools

Hooks exist in one client; MCP in all of them, so since #129 a map is
reached through MCP alone. The earlier tools (`hear`,
`act`, `get`, `query`, `tell`, `run`, gone since) taught the harness to the agent:
places, actions, runs. These say only what memory needs: find what is
known, keep what is learnt, retire what is wrong. Whether agents call
`recall` unprompted is the risk #129 names; `scripts/recall-test.ts`
measures it ([mcp](../plugins/mcp/README.md), "The recall test").
