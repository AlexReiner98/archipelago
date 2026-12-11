# connect

The first moments of a new map: what to do until the first run lands.
Home leads with one card, **Paste this into your AI**: the prompt and
**Copy prompt**, its one main action (Home's own button steps back while
the page key `connect.first` is set); Your agents shows it too while it
has none. The person pastes it into an AI tool
(Claude Code, Codex, Cursor, Gemini CLI).
The tool then does the rest itself, asking the person only where they
choose or approve:

1. **Connects itself to this map**, by the way that fits where the map is
   (`prompt` in [setup.ts](setup.ts)). First it checks for Node 22.18 or
   later and, when it is missing, installs it itself (`NODE`: winget,
   brew, nvm), since an AI tool doesn't need Node to run:
   - **on this computer**: `npx -y archipelago-sdk@latest connect --local`,
     from any folder, which gives every AI tool here the relay
     ([relay](../../relay/README.md)), at user level;
   - **behind a host that links computers** (config `host`):
     `npx -y archipelago-sdk@latest connect` (`--host <host>` for one other
     than app.archipelago.tools). The tool is told to tell the person a
     page opens where they approve this computer, and to let the command
     wait up to 10 minutes for it. A chat app (claude.ai, ChatGPT), which
     can't run it, tells the person to add the map's `/mcp` as a custom
     connector instead;
   - **any other map elsewhere**: the MCP entry by hand, at user level,
     with an `Authorization` header where the server takes a token. The
     card's button is then **Make a token** first, and the token goes into
     what is copied.
2. **Makes a first plugin**: asks what the person wants the map to do and
   which folder they keep code in, runs `npx -y archipelago-sdk@latest new
   <name>` there, follows the `AGENTS.md` it writes, and runs `check`,
   `test` and `try`.
3. **Puts it on the map**: on this computer, `npm run map -- plugins add
   <folder> --map <map>` (config `map`) and a restart; behind a host, a
   GitHub repository (asked first), added on the map: **Add a plugin** on
   Home, or Settings, then Plugins (`plugins.add`, which the agent may call
   itself once connected).
4. **Says to start a new session**, which sees the map's tools.

Nothing is written into any repository (#129): an AI client reaches a map
through MCP alone. The prompt is plain text, so a person can follow it by
hand as well.

When the first run begins, a line says so, live, and opens it in the
harness view.

```
no run ─▶ Field: Paste this into your AI   [Copy prompt]
                 <the prompt> · ○ waiting for your AI
first run begins ─▶ ◐ First run · <its name>  open ─▶ Harness, on that run
```

| File | Runs | What it is |
|---|---|---|
| [setup.ts](setup.ts) | both | The prompt, the lines it is built from (the MCP line, the local line, the link line) and what a client sends, from where the server is. Plain data |
| [here.ts](here.ts) | server | The `connection` type, kept so the folders connected through hooks before #129 stay readable. Nothing makes one now |
| [index.ts](index.ts) | server | `connect.setup`, and `connect.token` when a token action is named. Config below. Injects `action.register`, `types.define` |
| [view.ts](view.ts) | page | Fills Home's `views.first` and Your agents' `share-agents.empty` while `connect.first` is set, `over`, and `top` on a guest map. Injects `action.invoke`, `exchange.read`, `exchange.watch`, `here.declare`, `here.set`, `slot.fill` |

The prompt on the page scrolls in its box, with any token as dots; the copy is the whole text.

## What is sent

What a connected client sends and where is the card title's tooltip (`sends` in [setup.ts](setup.ts)): only its calls of the map's tools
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
| `host` | none | Behind a host that links computers to accounts (relay/accounts.ts): its address. The prompt connects with `npx -y archipelago-sdk@latest connect --host <host>`, and puts the plugin on the map through its Plugins view (`plugins.add`) |
| `map` | none | On this computer: the map's name, when it is served by one, for the prompt's `plugins add --map` |

[app/tree.ts](../../app/tree.ts) sets `mcp` from the page's port, `remote`
when a host is in front, `folder` from `--checkout`, and `map` from the
map it serves by name. A host in front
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
