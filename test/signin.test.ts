/**
 * Sign-in (plugins/signin): an owner signs in through the host's identity
 * provider (a fake one here), invites a person, who makes a passkey from the
 * link and signs in with it; each call is theirs; removing them is one change
 * set that ends their sessions and streams; undoing it lets them back in.
 * The host's header still names people. Fixtures only: example.org people,
 * keys the test makes.
 */
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { Runtime, type Context, type Plugin } from "../runtime/core.ts";
import { Loader } from "../runtime/loader.ts";
import action from "../plugins/action/index.ts";
import actor from "../plugins/actor/index.ts";
import bridge, { KEYS } from "../plugins/bridge/server.ts";
import graph from "../plugins/graph/index.ts";
import history from "../plugins/history/index.ts";
import record from "../plugins/record/index.ts";
import schema from "../plugins/schema/index.ts";
import signin, { type SignInConfig } from "../plugins/signin/index.ts";
import { checkAsserted, checkMade } from "../plugins/signin/passkey.ts";
import { lineOf } from "../plugins/signin/view.ts";
import types from "../plugins/types/index.ts";
import share from "../plugins/share/index.ts";

const ISSUER = "https://id.example.org";
const RP = { rpId: "localhost", origin: "http://localhost:5280" };
const b64u = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

/** A passkey of the test's own: P-256, and what an authenticator would answer with it. */
function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = b64u(Buffer.from("pat-key-1"));
  let count = 0;
  const data = (flags: number, extra = Buffer.alloc(0)) => {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(count);
    return Buffer.concat([sha(RP.rpId), Buffer.from([flags]), c, extra]);
  };
  const client = (type: string, challenge: string, origin = RP.origin) => b64u(JSON.stringify({ type, challenge, origin }));
  return {
    make(challenge: string) {
      const rawId = Buffer.from(id, "base64url");
      const len = Buffer.alloc(2);
      len.writeUInt16BE(rawId.length);
      return {
        id,
        clientDataJSON: client("webauthn.create", challenge),
        authenticatorData: b64u(data(0x41, Buffer.concat([Buffer.alloc(16), len, rawId, Buffer.from([0xa0])]))),
        publicKey: b64u(publicKey.export({ type: "spki", format: "der" })),
        alg: -7,
      };
    },
    use(challenge: string, origin?: string) {
      count++;
      const clientDataJSON = client("webauthn.get", challenge, origin);
      const authenticatorData = data(0x01);
      const signature = sign("sha256", Buffer.concat([authenticatorData, sha(Buffer.from(clientDataJSON, "base64url"))]), { key: privateKey, dsaEncoding: "der" });
      return { id, clientDataJSON, authenticatorData: b64u(authenticatorData), signature: b64u(signature) };
    },
  };
}

test("a passkey is checked: its site, its challenge, its origin, its signature and its count", () => {
  const a = authenticator();
  const kept = checkMade(a.make("c1"), "c1", RP);
  assert.ok(!("error" in kept), JSON.stringify(kept));
  assert.match((checkMade(a.make("c1"), "c2", RP) as { error: string }).error, /another sign-in/);
  assert.match((checkMade(a.make("c1"), "c1", { ...RP, rpId: "elsewhere.example.org" }) as { error: string }).error, /another site/);
  const k = kept as Exclude<typeof kept, { error: string }>;
  const used = a.use("c3");
  assert.deepEqual(checkAsserted(used, k, "c3", RP), { count: 1 });
  assert.match((checkAsserted(a.use("c4", "https://evil.example.org"), k, "c4", RP) as { error: string }).error, /not on this map's page/);
  // The same answer again: its count doesn't move up.
  assert.match((checkAsserted(used, { ...k, count: 1 }, "c3", RP) as { error: string }).error, /count went back/);
  const forged = { ...a.use("c5"), signature: b64u(Buffer.alloc(70, 1)) };
  assert.match((checkAsserted(forged, k, "c5", RP) as { error: string }).error, /signature/);
});

/** The bridge's keys no plugin here provides. */
/** Pat's AI client, as an agent on the map: made here, as no plugin in this test makes one. */
const helper: Plugin = {
  id: "helper",
  inject: ["action.register"],
  apply(ctx: Context) {
    ctx.get<{ register(d: unknown): void }>("action.register").register({
      name: "helper.make",
      title: "Make Pat's AI client an agent",
      input: { type: "object" },
      async run(_input: unknown, call: { write(f: unknown[]): void }) {
        call.write([["+", "agent:pat-ai", "type", "actor"], ["+", "agent:pat-ai", "title", "Pat's AI client"], ["+", "agent:pat-ai", "kind", "agent"], ["+", "agent:pat-ai", "status", "active"]]);
        return null;
      },
    });
  },
};

const rest: Plugin = {
  id: "rest",
  apply(ctx: Context) {
    for (const k of ["agent.tree", "exchange.read", "exchange.watch", "exchange.person", "docs.read", "claim.read"]) ctx.provide(k, () => ({}));
  },
};

test("an owner signs in through the host, invites someone who signs in with a passkey; removing them ends their sessions, undoing it lets them back", async () => {
  // The host's identity provider: discovery, and a token endpoint that answers what the test tells it.
  let claims: Record<string, unknown> = {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u === `${ISSUER}/.well-known/openid-configuration`) return new Response(JSON.stringify({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token` }));
    if (u === `${ISSUER}/token`) {
      assert.match(String(init?.body), /code_verifier=/);
      return new Response(JSON.stringify({ id_token: `e30.${b64u(JSON.stringify(claims))}.sig` }));
    }
    return realFetch(url, init);
  }) as typeof fetch;

  const invited: { email: string; link: string }[] = [];
  const config: SignInConfig = {
    title: "Northwind",
    owners: ["olive@example.org"],
    oidc: { issuer: ISSUER, clientId: "northwind-map", redirect: "http://localhost:5280/bridge/signin/oidc/back", label: "Northwind" },
    passkey: RP,
    insecure: true,
    onInvite: (email, link) => invited.push({ email, link }),
  };
  const modules: Record<string, Plugin> = { graph, action, types, record, actor, schema, history, rest, share, helper, signin: signin as Plugin, bridge: bridge as Plugin };
  let port = 0;
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => errors.push(e);
  const loader = new Loader(rt, { base: "mem:/", import: async (u) => ({ default: modules[u.slice("mem:/".length, -3)] }) });
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const cookieOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0]!).filter((c) => !c.endsWith("=")).join("; ");
  const call = async (cookie: string, action: string, input: object, headers: Record<string, string> = {}) => {
    const r = await fetch(url("/call"), {
      method: "POST",
      headers: { ...(cookie ? { cookie } : {}), ...headers },
      body: JSON.stringify({ key: "action.invoke", method: "invoke", args: [{ action, input, authority: { of: "human", basis: "test" }, reason: "test" }] }),
    });
    return (await r.json()) as { value?: any; error?: string; signin?: string };
  };
  const post = async (path: string, body: object, cookie = "") => {
    const r = await fetch(url(path), { method: "POST", headers: cookie ? { cookie } : {}, body: JSON.stringify(body) });
    return { json: (await r.json()) as any, cookie: cookieOf(r) };
  };
  try {
    await loader.apply([
      ...["graph", "action", "types", "record", "actor", "schema", "history", "rest", "share"].map((id) => ({ id, plugin: `${id}.ts` })),
      { id: "helper", plugin: "helper.ts" },
      { id: "bridge", plugin: "bridge.ts", config: { port: 0, actor: { id: "person:owner", kind: "person" }, personHeader: "X-Archipelago-Person", onListen: (p: number) => (port = p) } },
      { id: "signin", plugin: "signin.ts", config },
    ]);
    await rt.settle();
    assert.deepEqual(errors, []);
    // The owner was invited as it loaded: a person and an account, linked.
    assert.equal(invited.length, 1);
    assert.equal(invited[0]!.email, "olive@example.org");

    // No one signed in: refused, with where to sign in.
    const nobody = await call("", "signin.me", {});
    assert.match(nobody.error ?? "", /Sign in first/);
    assert.equal(nobody.signin, "signin");
    const page = await (await fetch(url("/signin"))).text();
    assert.match(page, /Sign in with Northwind/);

    // Olive signs in at the host's provider and comes back with a code.
    const start = await fetch(url("/signin/oidc"), { redirect: "manual" });
    assert.equal(start.status, 303);
    const to = new URL(start.headers.get("location")!);
    assert.equal(to.origin + to.pathname, `${ISSUER}/authorize`);
    assert.equal(to.searchParams.get("code_challenge_method"), "S256");
    const state = to.searchParams.get("state")!;
    const startCookie = cookieOf(start);
    claims = { iss: ISSUER, aud: "northwind-map", exp: Date.now() / 1000 + 300, nonce: to.searchParams.get("nonce"), sub: "olive-1", email: "Olive@example.org", email_verified: true, name: "Olive" };
    // Back in another browser (no cookie of the start): refused.
    const elsewhere = await fetch(url(`/signin/oidc/back?code=c1&state=${state}`), { redirect: "manual" });
    assert.match(await elsewhere.text(), /another browser/);
    const backed = await fetch(url(`/signin/oidc/back?code=c1&state=${state}`), { redirect: "manual", headers: { cookie: startCookie } });
    assert.equal(backed.status, 303);
    assert.equal(backed.headers.get("location"), "/app/");
    const olive = cookieOf(backed);
    assert.match(olive, /archipelago_session=/);
    const me = await call(olive, "signin.me", {});
    assert.deepEqual(me.value.output, { signed_in: true, person: "person:olive@example.org", name: "olive@example.org", email: "olive@example.org", owner: true, sees: "all" });

    // Someone the provider vouches for but no one invited: refused.
    const s2 = await fetch(url("/signin/oidc"), { redirect: "manual" });
    const to2 = new URL(s2.headers.get("location")!);
    claims = { ...claims, nonce: to2.searchParams.get("nonce"), email: "mallory@example.org" };
    const stranger = await fetch(url(`/signin/oidc/back?code=c2&state=${to2.searchParams.get("state")}`), { redirect: "manual", headers: { cookie: cookieOf(s2) } });
    assert.match(await stranger.text(), /isn&#39;t invited/);

    // Olive invites Pat: one change set, made by Olive; a link to make a passkey.
    const inv = await call(olive, "signin.invite", { email: "pat@example.org", name: "Pat" });
    assert.ok(inv.value.ok, JSON.stringify(inv));
    assert.equal(inv.value.committed.header.actor.id, "person:olive@example.org");
    assert.deepEqual(inv.value.committed.facts.map((f: unknown[]) => f[1]).filter((v: string, i: number, a: string[]) => a.indexOf(v) === i), ["person:pat@example.org", "account:pat@example.org", "account_of:pat@example.org"]);
    const code = (inv.value.output.link as string).split("#")[1]!;

    // Pat opens the link and makes a passkey: signed in.
    const key = authenticator();
    const opt = (await post("/signin/invite/options", { code })).json;
    assert.equal(opt.email, "pat@example.org");
    const made = await post("/signin/invite/verify", { code, hold: opt.hold, ...key.make(opt.challenge) });
    assert.deepEqual(made.json, { ok: true, home: "/app/" });
    // The link is spent.
    assert.match((await post("/signin/invite/options", { code })).json.error, /used/);

    // Later, Pat signs in with the passkey.
    const o2 = (await post("/signin/passkey/options", {})).json;
    const signedIn = await post("/signin/passkey/verify", { hold: o2.hold, ...key.use(o2.challenge) });
    assert.ok(signedIn.json.ok, JSON.stringify(signedIn.json));
    const pat = signedIn.cookie;
    const patMe = (await call(pat, "signin.me", {})).value.output;
    assert.equal(patMe.person, "person:pat@example.org");
    // Pat isn't an owner of a map with owners: Pat sees only what is shared, and the top bar says so.
    assert.equal(patMe.sees, "shared");
    assert.equal(lineOf(patMe)!.text, "Signed in as Pat: you see what's shared with you");
    assert.equal(lineOf({ ...patMe, sees: "all" })!.text, "Signed in as Pat");
    // Pat isn't an owner: can't invite.
    assert.equal((await call(pat, "signin.invite", { email: "sam@example.org" })).value.refused.code, "signin.not_owner");
    // The host's header still names people, and wins over a session.
    assert.equal((await call("", "signin.me", {}, { "x-archipelago-person": "lee@example.org" })).value.output.signed_in, false);

    // Pat lends her AI client her rights: it acts for her.
    const agent = "agent:pat-ai";
    assert.ok((await call(pat, "helper.make", {})).value.ok);
    const lent = await call(pat, "share.act_for", { agent });
    assert.ok(lent.value.ok, JSON.stringify(lent));
    const lentTo = async () => {
      const r = await fetch(url("/call"), { method: "POST", headers: { cookie: olive }, body: JSON.stringify({ key: "graph.read", method: "links", args: [agent, { type: "acts_for", dir: "out" }] }) });
      return ((await r.json()) as { value: { items: { to: string }[] } }).value.items.map((l) => l.to);
    };
    assert.deepEqual(await lentTo(), ["person:pat@example.org"]);

    // Pat watches with a stream open; Olive removes Pat: one change set; Pat's session and stream end.
    const ac = new AbortController();
    const stream = await fetch(url("/events"), { headers: { cookie: pat }, signal: ac.signal });
    const reader = stream.body!.getReader();
    await reader.read();
    const removed = await call(olive, "signin.remove", { person: "person:pat@example.org" });
    assert.ok(removed.value.ok, JSON.stringify(removed));
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
    assert.match((await call(pat, "signin.me", {})).error ?? "", /Sign in first/);
    const o3 = (await post("/signin/passkey/options", {})).json;
    assert.match((await post("/signin/passkey/verify", { hold: o3.hold, ...key.use(o3.challenge) })).json.error, /may no longer sign in/);
    assert.equal((await call(olive, "signin.remove", { person: "person:olive@example.org" })).value.refused.code, "signin.self");
    // No agent acts for Pat now: her client acts for no one.
    assert.deepEqual(await lentTo(), []);

    // Undone, Pat may sign in again with the same passkey.
    const undo = await call(olive, "history.undo", { change: removed.value.change });
    assert.ok(undo.value.ok, JSON.stringify(undo));
    const o4 = (await post("/signin/passkey/verify", { hold: (await post("/signin/passkey/options", {})).json.hold, ...key.use("x") })).json;
    assert.match(o4.error, /another sign-in/, "a challenge not given is refused");
    const o5 = (await post("/signin/passkey/options", {})).json;
    const again = await post("/signin/passkey/verify", { hold: o5.hold, ...key.use(o5.challenge) });
    assert.ok(again.json.ok, JSON.stringify(again.json));
    assert.equal((await call(again.cookie, "signin.me", {})).value.output.person, "person:pat@example.org");
    // And her client acts for her again.
    assert.deepEqual(await lentTo(), ["person:pat@example.org"]);

    // Signing out ends the session.
    await post("/signin/out", {}, again.cookie);
    assert.match((await call(again.cookie, "signin.me", {})).error ?? "", /Sign in first/);
    assert.deepEqual(errors, []);
  } finally {
    globalThis.fetch = realFetch;
    await loader.apply([]);
  }
});
