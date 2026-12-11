# action

Every change goes through a declared action, whether a person or an agent
makes it. A UI never writes directly; a tool an agent calls is an action;
a plugin changing data does it through an action too. Types:
[action.ts](action.ts).

## Capabilities

| Key | Gives |
|---|---|
| `action.register` | Declare an action |
| `action.list` | The declared actions and their schemas |
| `action.invoke` | Run one |
| `action.attest` (11) | Run one on a test's word, at the version of its inputs |
| `action.refusals` (13) | The record of refused calls |
| `action.guard` (20) | A check every call passes before its action runs |
| `action.hints` (22) | The hints each action was declared with: read-only, destructive |
| `action.may` (22) | Whether the caller may run each named action, before its input is given |

An `action.input` refusal says how to fix the input (11): see below.

## Declaring one

```ts
// the verdict plugin injects action.register and exchange.read
ctx["action.register"].register({
  name: "verdict.judge",
  title: "Record whether each node held in a run",
  input: { type: "object", properties: { run: { type: "string" } }, required: ["run"] },
  async run({ run }, call) {
    const events = await ctx["exchange.read"].events(run, { limit: 500 });
    call.write([["+", "e_v1", "type", "verdict"], ["+", "e_v1", "run", run]]);
    return { judged: events.items.length };
  },
});
```

- `name` starts with the plugin's id. A second registration of a taken name
  is refused, never silently replaced. Actions have no versions: one whose
  input or output must change incompatibly gets a new name, and the old one
  is retired.
- The call context grants nothing. What the action reads, its plugin
  injected.
- `input` and `output` are JSON Schema, so the same declaration gives a
  UI its form and an agent its tool.
- Hints (edition 22), optional: `readOnly` (it changes nothing) and
  `destructive` (it may change or retire what is there, rather than only
  add), as MCP's tool annotations say them, so a client can ask the person
  before a destructive `do` ([memory](memory.md)). An action declares them
  beside its other fields, typed with `hinted` (`HintedActionDef`), and
  `action.hints` reads them back: as declared, `{}` when unsaid, null for
  no such action. `ActionDef` and `action.list` stay as edition 1 accepted
  them, since an accepted type never widens. Through the
  [bridge](../plugins/bridge/README.md) too, for an action of a plugin at a
  distance. Hints, not checks: what the action does is still its own to
  say. There is no hint that hides an action from agents: whether one may
  run it is a question of rights, which the person's already decide
  (guards, `action.may`). Optional, so every action declared before is
  unaffected.

```ts
ctx["action.register"].register(hinted({ name: "books.pay", title: "Pay an invoice", input, destructive: true, run }));
```
- `register` returns a disposer; the action goes when its plugin unloads.

## Calling one

```ts
ctx["action.invoke"].invoke({ action, input, authority, reason })
  → { ok: true, output, change? } | { ok: false, refused }
```

- Everything an action writes with `ctx.write`, including through actions
  it `call`s, becomes **one** change set, applied when the outermost action
  returns, all or nothing. Its header names the actor and run (from the
  calling context), the authority and reason (from the call), the
  outermost action, and the plugin that registered it (from its context).
- The set goes down the graph's write chain (schema, history, store). A
  refusal anywhere comes back as `{ ok: false, refused }`, saying what
  would pass.
- An action that writes nothing makes no change set. Reading is fine.
- There are no holds. The call applies or is refused, and anything applied
  can be undone.

## A refusal says how to fix it

Edition 11. An input that doesn't fit the action's declared `input` is
refused with code `action.input`, and its `detail` is an `InputRefusal`:

```ts
{ fix: [{ path: "/title", expected: "a string", example: "42" }],
  input: { type: "work", title: "42" } }
```

- `path` is a JSON Pointer into the input (`""` the input itself,
  `/links/0/to`); `expected` says in words what the schema wants there
  (`a string`, `one of todo, done`, `not here: it takes …`); `example` is
  a value that would pass there, null for a key that should go.
- `input` is the input given with every fix applied: what a caller can
  send instead, once any `<placeholder>` is a real value.
- The message says the same in a line. An agent corrects its next call
  from it without guessing at the schema.

## Undo

`history.undo` is the one name the spec reserves. The history plugin
provides it: given a change set id, it writes that set's inverse as a new
change set with `undoes` set. See [changeset](changeset.md).

Edition 15, proposed, reserves `history.forget` beside it: the one change
that can't be undone, which destroys an item's key so the log can't say
what it held ([vault](vault.md)).

## Who is calling

A caller never says who it is. The action plugin reads it from the calling
context (`Caller` in common.ts): the plugin is the context's own, and the
actor and run are metadata that interception set where the person or
agent came in. Sign-in intercepts a person's page with them as actor; the
Claude Code adapter makes one child context per run with the agent and the
run. A plugin can't pass itself off as another or put words in a person's
mouth through the call. Only the authority and the reason vary call by
call, so only they are said.

The authority is the caller's word, and a plugin may hold an action to a
person's (`of: "human"`), refusing an agent's. Over MCP every call is an
agent's ([memory](memory.md)), but one (edition 29, proposed): an app a
person drives, which a host in front says they linked to act as them. Its
calls are the person's: `of: "human"`, for them (`CallerFor.for`), with the
session's agent as actor, the app named in the basis
(`<person> used <app>, which they linked to act as them`) and in the run's
fact `app`. So a people-only action takes them, and the change set says
both who decided and through which app. The app marks a call an agent's
(an agent working through it) with the request header
`x-archipelago-authority: agent`, and then it is the agent's, as any
other session's. The adapter takes the app only from that host (the Claude
Code adapter's `appHeader`), only with the person it names, and binds the
session to it; nothing a client says makes its own token a person's.

## On a test's word

Edition 11. Some changes are neither a person's word nor an agent's
judgement: a check's result, written by the plugin that runs it. A plugin that
injects `action.attest` runs an action on a test's word:

```ts
ctx["action.attest"].invoke({ action, input, attest: { test, version }, reason })
```

- `test` is the id of the item that is the test; it must be on the graph.
  `version` is the version of the test's inputs its result is for, one
  word (a hash of them, say).
- The change set's actor is the test (`test:<id>`, of kind `agent`: no
  person decided it), and its authority is `of: "agent"` with basis
  `test <id> at <version>`. The header keeps its shape, so everything that
  reads change sets reads these; `attested(header)` gives the test and
  version back, and undefined for anyone else's change.
- Otherwise it is `action.invoke`: one change set, applied or refused
  whole, and undone like any other.

## The record of refusals

Edition 13, proposed. Every call `action.invoke` or `action.attest`
answers `{ ok: false }` is recorded, whoever refused it: the action
itself, an input that didn't fit, or a stage of the write chain (the
schema, or a check a plugin added). A rule that refuses leaves a trace a
person can read later, not only words the caller saw once.

```ts
ctx["action.refusals"].list({ by: "acme" }, { limit: 50 })
  → { items: RefusalRecord[], next? }
ctx["action.refusals"].watch({ action: "items.set" }, (record) => …)
```

- A `RefusalRecord` says when, the action called, who called (the
  plugin, and the actor and run where its context has them), the
  authority and reason given, and the `Refusal` as the caller got it,
  whose `by` names who refused. Never the input or the facts.
- `list` is newest first, at most `LIMIT_MAX` a page; a cursor goes on to
  older records whatever was recorded since. `action` narrows to the
  action called, `by` to the plugin that refused.
- The provider keeps the newest, up to a limit of its own; reading leaves
  no record.
- Where sight is enforced (spec [share](share.md), edition 18, proposed),
  a reader who doesn't see the whole map (`graph.sight`) is given, by
  `list` and `watch`, only the records of calls made as them: a refusal's
  words may name and describe items they can't see. An owner is given
  every record.

## Guards (edition 20)

`action.guard` adds a check that every call passes before its action runs:
after its input is checked, before anything is written. Only the outermost
action of a call is guarded; the actions it calls are its own doing. A
guard says no by throwing `Refused`, and the call is answered `{ ok: false }`
and recorded in `action.refusals`, as any refusal is. A guard is the
plugin's, and goes when it unloads.

```ts
ctx["action.guard"].guard(async ({ action, title, input, caller }) => {
  if (action === "books.pay" && !mayPay(caller)) throw new Refused({ code: "books.denied", message: `“${title}” needs an approver.`, by: { plugin: "books" } });
});
```

The share plugin guards with what roles grant (spec [share](share.md),
"Acting").

## May (edition 22)

`action.may` says, for each action named, whether the caller may run it
before its input is given: for an agent choosing an action (`recall`,
[memory](memory.md)), or a menu that leaves out what isn't yours. A guard
answers it with a second function given to `guard`, called with the
action, its title and the caller, and no input:

- `undefined`: it doesn't hold that action from the caller;
- `{ may: true, where }`: only where and when `where` says, in words
  ("on any invoice, when amount under 10,000");
- `{ may: false, why }`: not theirs, in the words its refusal would give.

The answer is no if one guard says no, else yes with every `where` that
narrows it; a guard that throws is a no, in its refusal's words. Null for
a name no action has now; at most `LIMIT_MAX` names. A yes says only that
no guard holds it: the input, the types, the rules and what the caller
may change on each item are checked when it runs. A guard given no second
function says nothing, as before.

```ts
ctx["action.guard"].guard(check, ({ action, title, caller }) =>
  action === "books.pay" && !mayPay(caller) ? { may: false, why: `“${title}” needs an approver.` } : undefined);
```
