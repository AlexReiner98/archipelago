# signin

Sign-in for a shared map. A person signs in through the host's identity
provider ([OpenID Connect](oidc.ts), the code flow with PKCE) or with a
[passkey](passkey.ts), and the [bridge](../bridge/README.md) then makes each
of their calls as them: `person:<their email>`, down to the database
(`caller.as`, [spec/agent.md](../../spec/agent.md), "Who a call is for").

Off unless a host turns it on: `serverTree({ signin: { ... } })`
([app/tree.ts](../../app/tree.ts)) adds it, its store in the map's database.
Without it no one signs in, and the person at the page is the owner, as
before. A host that already signs people in can keep naming them with the
bridge's `personHeader`; the header wins over a session.

## Who is on the map

Who someone is lives on the map, so it is journaled and undone like any
change:

- their **person**, an item of the actor base, id `person:<email>`;
- their **account**, a record of the flavour `account` (`account:<email>`,
  its `email`), linked `account_of` to the person.

| Action | Does |
|---|---|
| `signin.invite { email, name? }` | Makes the person (or makes them active again), the account and its link: one change set. With passkeys, answers `link`, `signin/invite#<code>` under the bridge: a secret, for them alone, good once, for a week |
| `signin.remove { person }` | Takes away the account and its link, and every `acts_for` that leads to them, and makes the person inactive: one change set. Every session of theirs ends at once, and the bridge closes their streams; no agent acts for them, so their connected folders' runs act for no one. Undone, it all comes back. Not yourself |
| `signin.me {}` | Who the call is for: person, name, email, owner, and `sees`: `all`, or `shared` for someone who isn't an owner of a map with owners; or `signed_in: false` |
| `signin.people {}` | Each account (at most 200) |

Owners (`owners`, by email) may invite and remove, as may the person at a
machine's own page (`person:owner`) and plugins themselves. An owner with no
account is invited as the plugin loads: with passkeys, their link goes to
`onInvite` (default the server's log).

Undoing a removal lets them sign in again with what they had; undoing an
invite takes their account away, and their sessions with it.

## How they prove it

Kept apart from the map, in the plugin's store ([store.ts](store.ts),
schema `signin`): sessions, passkeys (public keys only), invite codes and
sign-ins under way. A session's token and an invite's code are kept as
their SHA-256. The cookie (`archipelago_session`) is HttpOnly, SameSite=Lax,
Secure (`insecure: true` drops that, for plain http on one machine), 14 days
(`days`).

Each request checks the session's account is current and its person
active, so nothing a removed person sends is made as them.

## The pages

The bridge serves them under `/signin` (`/bridge/signin` behind a host),
from [pages.ts](pages.ts): the sign-in page (the provider's button first, a
passkey besides), the page an invite link opens (make a passkey), and,
signed in, who you are with Sign out. A page no one on this browser has
signed in to is sent there by the bridge client (`/caps` says `signin`).

| Path | |
|---|---|
| `GET /signin` | The sign-in page, or who you are |
| `GET /signin/oidc`, `GET /signin/oidc/back` | Off to the provider, and back with a code (state checked against a cookie, nonce against the token) |
| `POST /signin/passkey/options`, `/passkey/verify` | Sign in with a passkey (discoverable: no email typed) |
| `GET /signin/invite`, `POST /invite/options`, `/invite/verify` | Make a passkey from an invite link; the code is spent only once the passkey is good |
| `POST /signin/out` | Sign out |
| `GET /signin/me` | `{ person }` or `{ person: null }` |

In the page's top bar ([view.ts](view.ts)): "Signed in as Pat", ticked,
and to someone who sees only what is shared with them, "Signed in as Pat:
you see what's shared with you"; a click opens the sign-in page. Nothing
on a map no one signs in to.

## Config

| Key | |
|---|---|
| `oidc` | `{ issuer, clientId, clientSecret?, redirect, label? }`: `redirect` is this map's `…/bridge/signin/oidc/back`, whole. The secret comes from the host's environment (`ARCHIPELAGO_OIDC_SECRET`), never the repository |
| `passkey` | `{ rpId, origin }`: the site's host name, and the page's origin |
| `owners` | Emails |
| `title` | The map's name on the pages |
| `home` | Where a signed-in person goes, `/app/` |
| `days`, `inviteDays`, `insecure`, `onInvite`, `store` | |

Tested in `test/signin.test.ts`: an owner through a fake provider, an
invite, a passkey made and used with keys the test makes, a removal that
ends a session and a stream, its undo, and the host's header.
