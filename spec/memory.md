# memory

The four tools any AI client reaches a map through: `recall`, `remember`,
`forget` and `do`. Edition 22, proposed
([#129](https://github.com/AlexReiner98/archipelago/issues/129)). Types:
[memory.ts](memory.ts).

The map is shared memory that a team and its agents keep. An agent in any
client that speaks MCP (Claude Code, Codex, Cursor, ChatGPT, Grok,
claude.ai) gets the same four tools and one short standing note, and
nothing else is pushed to it: what it needs, it pulls. A map's own actions
are pulled too: `recall` finds them by words and `do` runs one, so the
tool list stays at four however many plugins the map runs.

A format, not a capability: nothing is injected, as with
[plugins](plugins.md). Whatever serves a map's MCP tools serves these four
under these names, takes these inputs, and answers with this JSON in the
result's text. The [mcp](../plugins/mcp/README.md) plugin serves them, and
no other tool of its own: the six it served before went with #129.

## The standing note

Given once, at `initialize` (MCP's `instructions`), to every client, and
again with its first tool's answer, since a script reads no
instructions. At most `INSTRUCTIONS_MAX` (600) characters. It says what the
map is (a team's shared memory), when to recall (before starting on a task
that may have history), when to remember (what others will need, and
what the person says the map lacks or has wrong, before finishing), to
forget what is wrong, and never to store secrets, and that the map has
actions, found by recall (`type:action` lists them), to do when the task
asks for one. It says nothing of runs, places or how the map is built, and
names no action. Its words were tuned on the recall test
([plugins/mcp](../plugins/mcp/README.md), "The recall test").

## The tools

| Tool | Input | Answers |
|---|---|---|
| `recall` | `{ find?, ids?, limit?, cursor? }` | `Recalled`: `{ count, items, next?, missing?, unknown? }` |
| `remember` | `{ title, text, about?, replaces?, type? }` | `Remembered`: `{ id, change, replaced? }` |
| `forget` | `{ id, reason }` | `Forgot`: `{ id, title, status, change }` |
| `do` | `{ action, input?, reason? }` | `Done`: `{ action, output, change? }` |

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

**Actions.** With words, `recall` also answers the declared actions they
match (`actions`, each an `ActionFound`): its name (`action`), `title`,
`doc`, `input` (its JSON Schema, what `do`'s `input` must fit), its hints
`readOnly` and `destructive` when it declares them ([action](action.md),
so a client can ask the person before a destructive `do`) and `may`,
whether this session's agent may run it, as `action.may` answers the
agent ([action](action.md)): `{ may: true }`, `{ may: true, where }` when
only some items or a condition allow it, in words ("on any invoice, when
amount under 10,000"), or `{ may: false, why }` in the words its refusal
would give. Words match an action's title, then its name (`books.approve`
reads as "books approve"), then its doc; most words first. A joined word
is found written apart or as one: `on-call` matches "on call" and
`oncall`. At most
`ACTIONS_SHOWN` (5), on the first page only, with `more_actions` when more
match. `type:action` asks for actions only: every action the words match,
or with no words every action, by name, a page at a time (`count`,
`next`), and `items` empty. A `may` of yes says no guard holds the action
from the agent; the item-level rights, types and rules are checked when it
runs.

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

### do

Runs one declared action by name, as the session's agent, through the
run's own `action.invoke`: the change set's actor is the agent, its
authority the agent's, asked for in the run (but in an app's session:
"An app that acts as its person", below). Every check a person's call
passes, this one passes too: the input against the action's schema, the
guards (roles' grants, [share](share.md)), the types, the rules and what
the agent may see and change. Nothing is skipped because an agent asked,
and nothing more is allowed. Whatever the action writes is one change set,
undone with `history.undo` (which `do` can run too, where the agent may).

- `action`: the name, as `recall` gives it.
- `input`: an object fitting its input schema; default `{}`. A client that
  sends it as JSON text has it read.
- `reason`: why, in one line, kept as the change set's reason; default the
  action's title.

It answers the action's own `output`, and `change` when it wrote one. A
refusal is the tool's error, in words: `Not done (<code>): <message>`. For
an input that doesn't fit, it ends with the input fixed (`Send instead:
…`); for an action not declared now, it says to recall what you want to
do. No run known: nothing is done.

## An app that acts as its person

Edition 29, proposed. Every tool's call is the session's agent's, on its
own judgement, with one exception: an app a person drives (a design
tool's add-in, say), which they linked to the host in front of the map
saying it acts as them. That host names the app on each request it passes
on (the Claude Code adapter's `appHeader`), with the person (`personHeader`).
Then each call of the session (`do`, `remember`, `forget`, and what they
read) is the person's:

- authority `of: "human"`, basis `<person> used <app>, which they linked to
  act as them`;
- for the person (`for`): their sight and rights apply, and the change set
  names them, with the session's agent as its actor;
- the run has the fact `app`, the app's name as the person approved it, and
  its calls are recorded `by: "person"`.

A request with the header `x-archipelago-authority: agent` marks its calls
an agent's (an agent working through the app): they are the session's
agent's, as in any other session. Any other value is refused (400): the
header only ever lowers. A session opened as an app's is bound to it: a
request without the app, or naming another, finds no such session, so a
token that isn't the app's never takes up its say-so. The mark is the app's
honesty, not a lock: whoever holds the app's token acts as its person, so
an app keeps it where only it reads it.

## Hints, and code mode

Each tool is listed with MCP's `annotations`: `recall` read-only;
`remember` not read-only and not destructive (it adds); `forget`
destructive (it retires what is there) and idempotent; `do` destructive
and open-world (an action may change anything it declares, and reach
outside the map, [effect](effect.md)). A client can then run `recall`
without asking and ask the person before the others.

A map on the person's own machine can also serve the `code` tool
([code](../plugins/code/README.md)), off by default: one script calls the
three tools many times, for work across many items. It calls them as the
same tools, so each call is recorded and each write is its own change set.
The four tools stay the surface every client sees.

## Where it shows

A memory call is shown in plain words wherever a run's tool calls are: "recalled 3 items about deploys",
"remembered: Deploys go out on Tuesday", "forgot: The old port", "did
books.approve". What `remember`, `forget` and `do` change is in Activity
like any change set, under its reason.

## Why four tools

Hooks exist in one client; MCP in all of them, so since #129 a map is
reached through MCP alone. The earlier tools (`hear`,
`act`, `get`, `query`, `tell`, `run`, gone since) taught the harness to the agent:
places, actions, runs. These say only what memory needs: find what is
known, keep what is learnt, retire what is wrong; and `do` (7 Dec 2026),
so an agent can act on what a team knows and apps can be built on it.
`act` named every action in its description, which grew with each plugin;
`do` names none, and an agent finds the action it needs the way it finds
anything, by recalling it. Whether agents call
`recall` unprompted is the risk #129 names; `scripts/recall-test.ts`
measures it ([mcp](../plugins/mcp/README.md), "The recall test").
