# connect

The first moments of a new map: what to do until the first run lands.
Field's empty state shows one card, **Connect your AI tools**, with what to
copy for this server. Nothing is written into any folder (#129): an AI
client reaches a map through MCP alone.

- **A map on this computer** shows one line to run once in the checkout,
  `npm run map -- connect --local` (`LOCAL` in [setup.ts](setup.ts)). It
  gives every AI tool here the relay ([relay](../../relay/README.md)), at
  user level, which reaches the maps served on this computer.
- **A map behind a host that links computers** (config `host`) leads with
  `npx archipelago-sdk connect --host <host>` (no `--host` for
  app.archipelago.tools; `linkLine` in [setup.ts](setup.ts)): run once on
  the person's computer, with only Node, and approved in the browser, it gives every AI tool there the relay and
  reaches every map their account may open. The MCP line below is the way
  by hand, for one tool, with **Make a token** beside it.
- **Any other map elsewhere** (behind a host, or one that takes a token)
  shows its MCP line instead, `claude mcp add --scope user --transport http
  archipelago <mcp>`, with an `Authorization` header and a **Make a token**
  where the server takes a token.

When the first run begins, a line says so, live, and opens it in the
harness view.

```
no run ─▶ Field: ○ Nothing on the map yet
            Connect your AI tools   <the line> (copy) · ○ waiting
first run begins ─▶ ◐ First run · <its name>  open ─▶ Harness, on that run
```

| File | Runs | What it is |
|---|---|---|
| [setup.ts](setup.ts) | both | The MCP line, the local line, and what a client sends, from where the server is. Plain data |
| [here.ts](here.ts) | server | The `connection` type, kept so the folders connected through hooks before #129 stay readable. Nothing makes one now |
| [index.ts](index.ts) | server | `connect.setup`, and `connect.token` when a token action is named. Config below. Injects `action.register`, `types.define` |
| [view.ts](view.ts) | page | Fills Field's `field.empty`, `over`, and `top` on a guest map. Injects `action.invoke`, `exchange.read`, `exchange.watch`, `here.set`, `slot.fill` |

Each line on the page is cut to fit; the copy is the whole text.

## What is sent

Before anyone connects, the page says what a connected client sends and
where (`sends` in [setup.ts](setup.ts)): only its calls of the map's tools
(`recall`, `remember`, `forget`, `do`) and what it put in them, to this map, on
this computer or at its host. Never the person's files, prompts or its
other work. Undo takes back what it remembered, not what it was told. The
client runs outside the map, not as a plugin, so no plugin declares what it
sends ([spec/effect.md](../../spec/effect.md)).

Making a token, with `connect.token` or from the page, is declared as
something that can't be undone. The host makes the token, and nothing here
can take it back.

## Tokens

A server that takes a token names, in config, the action that makes one
(`token`). The page then shows "Make a token": `connect.token` calls that
action for the person asking and hands the token back once. Only a person
may: an agent or a plugin is refused, so a token is shown only to whoever it
is for. Nothing here keeps it; the page puts it into what is copied and
shows it as dots. With no token action, nothing asks for one.

## Config (server)

| Key | Default | |
|---|---|---|
| `mcp` | `http://127.0.0.1:5181/mcp` | The adapter's `/mcp`, as a client reaches it |
| `token` | none | The action that makes a token, or a path on the page's origin: the page posts `{name}` there with its cookie and gets `{name, token}` (a host's gateway that keeps tokens) |
| `name` | `archipelago` | The MCP server's name in the MCP line |
| `save` | none | On a guest map: where the guest goes to keep it. The page then shows "Save this map", filled, at the end of `top` |
| `signin` | none | On a guest map: where someone with an account signs in instead |
| `account` | none | On a map behind a host's sign-in: the person's account page, where they sign out. The page then shows "Account" at the end of `top` |
| `folder` | the checkout the server runs from | Where the local line is run. The live server runs from a worktree of its own, so `live:start` sets it to the checkout live was set up from (`--checkout`, `ARCHIPELAGO_CHECKOUT`) |
| `remote` | false | Behind a host: no checkout of the person's is here, so the page shows the MCP line only |
| `host` | none | Behind a host that links computers to accounts (relay/accounts.ts): its address. The page leads with `npx archipelago-sdk connect --host <host>`, the MCP line second, by hand |

[app/tree.ts](../../app/tree.ts) sets `mcp` from the page's port, `remote`
when a host is in front, and `folder` from `--checkout`. A host in front
sets its own address and token action.

## Whom a client acts for

A client's MCP session is a run whose agent the adapter names
([claude-code](../claude-code/README.md), "A session's agent"): on this
computer with no person named, the client's own name; through a host, the
person's, `<client>:<person>`, which acts for no one until lent rights
(spec [share](../../spec/share.md), "Agents"). Connected folders, whose
runs acted for whoever connected them, went with the hooks (#129). Their
`connection` items and the `acts_for` lendings made with them stay on the
map, and `share.revoke` still takes a lending away. The hooks they wrote into
each folder's `.claude/settings.local.json` are taken out once by
`archipelago connect` and `archipelago go` ([relay](../../relay/README.md),
"Old hooks"), read from the connect ledger (connect.json) each map kept.

## The first run

The page reads whether the map has a run (`exchange.runs`, one). While it
has none, the connect step shows. The first `begin` it sees then is the
first run: it is named by its title, else its folder, and the line in
`over` stays until it is opened or closed.
