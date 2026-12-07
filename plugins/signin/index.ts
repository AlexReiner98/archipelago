/**
 * Sign-in for a shared map: a person signs in through the host's identity
 * provider (OpenID Connect, oidc.ts) or with a passkey (passkey.ts), and the
 * bridge acts as them in every call (`bridge.signin`, plugins/bridge).
 *
 * Who someone is lives on the map: a person, an item of the actor base with
 * id `person:<email>`, and their account, a record of the flavour `account`
 * (`account:<email>`, its `email`), linked `account_of` to the person. They
 * come and go by two declared actions, each one change set, each undone like
 * any other: `signin.invite` and `signin.remove`. How they prove it is kept
 * apart, in this plugin's store (store.ts): sessions, passkeys, invite codes.
 *
 * A session stands only while its account does: each request checks the
 * account is current and its person active, so a removal (or an undone
 * invite) ends every session of theirs, and the bridge closes their streams
 * at once. A removal also takes away every `acts_for` that leads to them, so
 * no agent, a connected folder's runs included, keeps acting for them. Owners, named by email in config, may invite and remove, as may
 * the person at a machine's own page (`person:owner`) and plugins themselves;
 * an owner without an account is invited when the plugin loads.
 *
 * Injects bridge.signin, action.register, action.invoke, graph.read,
 * graph.watch and types.define. Tested in test/signin.test.ts.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ActionContext, ActionInvoke, ActionRegister } from "../../spec/action.ts";
import type { Fact } from "../../spec/changeset.ts";
import type { Actor, Caller, Id, Json } from "../../spec/common.ts";
import { Refused } from "../../spec/common.ts";
import type { GraphRead, GraphWatch, Item } from "../../spec/graph.ts";
import { LIMIT_MAX } from "../../spec/graph.ts";
import { LINKS } from "../../spec/share.ts";
import type { FlavourDef, LinkDef, TypesDefine } from "../../spec/types.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import type { Where } from "../../runtime/store.ts";
import { SIGNIN, type BridgeSignIn } from "../bridge/server.ts";
import { Oidc, type OidcConfig, type Started } from "./oidc.ts";
import { b64u, checkAsserted, checkMade, type Asserted, type Made, type Party } from "./passkey.ts";
import { invitePage, signInPage } from "./pages.ts";
import { secret, SignInStore } from "./store.ts";

export const ACCOUNT = "account";
export const ACCOUNT_OF = "account_of";
const ACTS_FOR = LINKS.actsFor;

export const ACCOUNT_DEF: FlavourDef = {
  name: ACCOUNT,
  base: "record",
  doc: "How a person signs in to this map: their email. Current while they may; gone when they were removed.",
  fields: { email: { kind: "text", doc: "The email they sign in with." } },
};
export const ACCOUNT_OF_DEF: LinkDef = { name: ACCOUNT_OF, doc: "An account, to the person who signs in with it.", from: ["record"], to: ["actor"] };

/** The local machine's person, at a page no one signs in to (app/tree.ts, the bridge's `actor`). */
export const OWNER_AT_MACHINE = "person:owner";

export interface SignInConfig {
  /** Where its store is: the map's database (`{ dir }` or `{ url }`); absent, in memory. */
  store?: Where;
  /** The host's identity provider. */
  oidc?: OidcConfig;
  /** Passkeys: the site's host name (`rpId`) and the page's origin, as the browser sees them. */
  passkey?: Party;
  /** The map's name, on the sign-in page and in a passkey. */
  title?: string;
  /** Owners, by email: they may invite and remove, and are invited when the plugin loads. */
  owners?: string[];
  /** Where a person goes once signed in. Default `/app/`. */
  home?: string;
  /** How long a session lasts, in days. Default 14. */
  days?: number;
  /** How long an invite link works, in days. Default 7. */
  inviteDays?: number;
  /** Cookies without `Secure`: only for a page served over plain http on one machine (tests). */
  insecure?: boolean;
  /** Told each invite link made for an owner at load, to hand them. Default: the server's log. */
  onInvite?: (email: string, link: string) => void;
}

const COOKIE = "archipelago_session";
const STARTED = "archipelago_signin";
const EMAIL = /^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9.-]{1,63}\.[a-z]{2,24}$/;
const DAY = 86_400_000;
const MINUTES_10 = 600_000;

export const personOf = (email: string): Id => `person:${email}`;
export const accountOf = (email: string): Id => `account:${email}`;
const linkOf = (email: string): Id => `${ACCOUNT_OF}:${email}`;
const emailOf = (id: Id): string => id.slice(id.indexOf(":") + 1);

/** An email as this map keys it, or why it isn't one. */
export function emailIn(raw: unknown): string {
  const e = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!EMAIL.test(e)) throw new Refused({ code: "signin.email", message: `Not an email this map can key: ${JSON.stringify(raw)}.`, by: { plugin: "signin" } });
  return e;
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 65_536) req.destroy(new Error("too big"));
      else chunks.push(c);
    });
    req.on("end", () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        ok(v && typeof v === "object" ? v : {});
      } catch (e) {
        fail(e);
      }
    });
    req.on("error", fail);
  });
}

const signin: Plugin<SignInConfig> = {
  id: "signin",
  about: "Lets people sign in to a shared map, and invites and removes them.",
  category: "system",
  inject: [SIGNIN, "action.register", "action.invoke", "graph.read", "graph.watch", "types.define"],
  async apply(ctx: Context, config: SignInConfig = {}) {
    if (!config.oidc && !config.passkey) throw new Error("signin: say how people sign in: oidc, passkey, or both");
    const owners = new Set((config.owners ?? []).map(emailIn));
    const graph = ctx.get<GraphRead>("graph.read");
    const bridge = ctx.get<BridgeSignIn>(SIGNIN);
    const define = ctx.get<TypesDefine>("types.define");
    define.flavour(ACCOUNT_DEF);
    define.link(ACCOUNT_OF_DEF);
    const store = await SignInStore.open(config.store);
    ctx.effect(() => () => store.close());
    const oidc = config.oidc ? new Oidc(config.oidc) : undefined;
    const home = config.home ?? "/app/";
    const days = config.days ?? 14;
    const title = config.title ?? "this map";
    const secure = config.insecure ? "" : "; Secure";
    const cookie = (name: string, value: string, maxAge: number) => `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;

    /** The person an account stands for, while it is current and they are active. */
    const standing = async (email: string): Promise<{ person: Item; account: Item } | undefined> => {
      const [person, account] = await graph.get([personOf(email), accountOf(email)]);
      if (!person || !account || account.fields.status !== "current" || person.fields.status !== "active") return undefined;
      return { person, account };
    };
    /** Ends every session of someone, and their streams at the bridge. */
    const out = async (email: string) => {
      await store.endAll(personOf(email));
      bridge.end(personOf(email));
    };

    // ---- Who may invite and remove: owners, the machine's own person, and plugins themselves.
    const manages = (caller: Caller): boolean => {
      const a = caller.actor;
      if (!a) return true;
      if (a.id === OWNER_AT_MACHINE) return true;
      return a.kind === "person" && a.id.startsWith("person:") && owners.has(emailOf(a.id));
    };
    const mustManage = (actx: ActionContext) => {
      if (!manages(actx.caller)) throw new Refused({ code: "signin.not_owner", message: "Only an owner of this map may invite or remove people.", by: { plugin: "signin" } });
    };

    const register = ctx.get<ActionRegister>("action.register");
    register.register({
      name: "signin.invite",
      title: "Invite someone to sign in to this map",
      doc: "Makes their person (person:<email>, or makes them active again) and their account, linked: one change set, undone like any. With passkeys, answers a link they open to make one; it is a secret, for them alone, and works once, for a week. Owners only.",
      input: { type: "object", properties: { email: { type: "string" }, name: { type: "string", description: "What to call them; default their email." } }, required: ["email"] },
      async run(input, actx) {
        mustManage(actx);
        const email = emailIn(input.email);
        const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : email;
        const [person, account] = await graph.get([personOf(email), accountOf(email)]);
        if (account) throw new Refused({ code: "signin.invited", message: `${email} is invited already.`, by: { plugin: "signin" } });
        const p = personOf(email);
        const a = accountOf(email);
        const l = linkOf(email);
        const facts: Fact[] = [];
        if (!person) facts.push(["+", p, "type", "actor"], ["+", p, "title", name], ["+", p, "kind", "person"], ["+", p, "status", "active"]);
        else if (person.fields.status !== "active") facts.push(...(person.fields.status !== undefined ? [["-", p, "status", person.fields.status] as Fact] : []), ["+", p, "status", "active"]);
        facts.push(["+", a, "type", ACCOUNT], ["+", a, "title", `${name} signs in`], ["+", a, "email", email], ["+", a, "status", "current"]);
        facts.push(["+", l, "type", ACCOUNT_OF], ["+", l, "from", a], ["+", l, "to", p]);
        actx.write(facts);
        const code = config.passkey ? await store.invite(a, (config.inviteDays ?? 7) * DAY) : undefined;
        return { person: p, account: a, ...(code ? { link: `signin/invite#${code}` } : {}) };
      },
    });
    register.register({
      name: "signin.remove",
      title: "Remove someone from this map",
      doc: "Takes away their account and its link, and every lending of their rights to an agent (acts_for), and makes their person inactive, in one change set: every session of theirs ends at once, and their connected folders' runs act for no one. Their person and what they made stay. Undone like any change, which lets them sign in again. Owners only; not yourself.",
      input: { type: "object", properties: { person: { type: "string", description: "person:<email>" } }, required: ["person"] },
      async run(input, actx) {
        mustManage(actx);
        const email = emailIn(String(input.person).replace(/^person:/, ""));
        if (actx.caller.actor?.id === personOf(email)) throw new Refused({ code: "signin.self", message: "You can't remove yourself: ask another owner.", by: { plugin: "signin" } });
        const [person, account, link] = await graph.get([personOf(email), accountOf(email), linkOf(email)]);
        if (!person || !account) throw new Refused({ code: "signin.not_invited", message: `${email} has no account on this map.`, by: { plugin: "signin" } });
        // The agents that act for them stop with them: their connected folders' runs among them. Undo gives them back.
        const lent = (await graph.links(person.id, { type: ACTS_FOR, dir: "in" }, { limit: LIMIT_MAX })).items;
        const facts: Fact[] = [];
        for (const it of [account, link, ...lent]) {
          if (!it) continue;
          facts.push(["-", it.id, "type", it.type]);
          for (const [k, v] of Object.entries(it.fields)) facts.push(["-", it.id, k, v]);
        }
        if (person.fields.status !== undefined) facts.push(["-", person.id, "status", person.fields.status]);
        facts.push(["+", person.id, "status", "inactive"]);
        actx.write(facts);
        return { person: person.id };
      },
    });
    register.register({
      name: "signin.me",
      title: "Who is signed in",
      doc: "Who this call is for, as sign-in knows them: their person, name and email, whether they are an owner, and what they see (`all`, or `shared`: only what is shared with them, on a map with owners); signed_in false when no one signed in made it. Writes nothing.",
      input: { type: "object", properties: {} },
      async run(_input, actx) {
        const a = actx.caller.actor;
        const email = a?.kind === "person" && a.id.startsWith("person:") ? emailOf(a.id) : undefined;
        const s = email && EMAIL.test(email) ? await standing(email) : undefined;
        if (!s) return { signed_in: false, ways: [...(oidc ? ["oidc"] : []), ...(config.passkey ? ["passkey"] : [])] };
        return { signed_in: true, person: s.person.id, name: String(s.person.fields.title ?? email), email: email!, owner: owners.has(email!), sees: owners.size && !owners.has(email!) ? "shared" : "all" };
      },
    });
    register.register({
      name: "signin.people",
      title: "Who may sign in",
      doc: "Each account on this map (at most 200): its person, name and email. Writes nothing.",
      input: { type: "object", properties: {} },
      async run() {
        const page = await graph.of(ACCOUNT, { limit: 200 });
        const emails = page.items.map((a) => String(a.fields.email ?? emailOf(a.id)));
        const people = emails.length ? await graph.get(emails.map(personOf)) : [];
        return {
          people: emails.map((email, i) => ({ person: personOf(email), name: String(people[i]?.fields.title ?? email), email, owner: owners.has(email) })),
          ...(page.next ? { more: true } : {}),
        };
      },
    });

    // A removal, or an undone invite, ends the person's sessions and streams at once, not at their next call.
    ctx.effect(() =>
      ctx.get<GraphWatch>("graph.watch").watch({ types: [ACCOUNT] }, (change) =>
        ctx.enter(() => {
          const emails = new Set(change.facts.filter(([op, id, field]) => op === "-" && field === "type" && id.startsWith("account:")).map(([, id]) => emailOf(id)));
          for (const email of emails) void out(email).catch((err) => ctx.runtime.report(ctx.fiber, err));
        }),
      ),
    );

    // ---- Sessions: who a request is.
    const signIn = async (res: ServerResponse, email: string): Promise<void> => {
      const token = await store.open({ person: personOf(email), account: accountOf(email) }, days * DAY);
      res.setHeader("set-cookie", [cookie(COOKIE, token, Math.floor((days * DAY) / 1000)), cookie(STARTED, "", 0)]);
    };
    const who = async (req: IncomingMessage): Promise<Actor | { error: string } | undefined> => {
      const token = cookies(req)[COOKIE];
      if (!token) return undefined;
      const s = await store.session(token);
      if (!s) return undefined;
      if (!(await standing(emailOf(s.person)))) {
        await out(emailOf(s.person));
        return undefined;
      }
      return { id: s.person, kind: "person" };
    };

    // ---- The pages and what they post.
    const send = (res: ServerResponse, status: number, value: unknown): void => void res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
    const page = (res: ServerResponse, html: string): void =>
      void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'" }).end(html);
    const back = (res: ServerResponse, to: string, error?: string): void => {
      if (error) return page(res, signInPage({ title, oidc: oidc?.config.label ?? (oidc ? "your account" : undefined), passkey: !!config.passkey, error }));
      res.writeHead(303, { location: to }).end();
    };
    const party = config.passkey;
    const handle = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
      const rest = path.slice("/signin".length);
      if (req.method === "GET" && (rest === "" || rest === "/")) {
        const me = await who(req);
        return page(res, signInPage({ title, oidc: oidc?.config.label ?? (oidc ? "your account" : undefined), passkey: !!party, ...(me && !("error" in me) ? { signedIn: emailOf(me.id), home } : {}) }));
      }
      if (req.method === "GET" && rest === "/me") {
        const me = await who(req);
        return send(res, 200, me && !("error" in me) ? { person: me.id } : { person: null });
      }
      if (req.method === "POST" && rest === "/out") {
        const token = cookies(req)[COOKIE];
        if (token) await store.end(token);
        res.setHeader("set-cookie", cookie(COOKIE, "", 0));
        return send(res, 200, { ok: true });
      }
      // OpenID Connect: off to the provider, and back with a code.
      if (oidc && req.method === "GET" && rest === "/oidc") {
        const { url, started } = await oidc.start();
        await store.hold(started, MINUTES_10, `oidc:${started.state}`);
        res.setHeader("set-cookie", cookie(STARTED, started.state, 600));
        return back(res, url);
      }
      if (oidc && req.method === "GET" && rest === "/oidc/back") {
        const q = new URL(req.url ?? "", "http://x").searchParams;
        const state = q.get("state") ?? "";
        if (q.get("error")) return back(res, "", `The identity provider said no: ${q.get("error_description") ?? q.get("error")}.`);
        if (!state || cookies(req)[STARTED] !== state) return back(res, "", "This sign-in was started in another browser, or long ago. Start again.");
        const started = await store.take<Started>(`oidc:${state}`);
        if (!started) return back(res, "", "This sign-in took too long. Start again.");
        const signed = await oidc.finish(q.get("code") ?? "", started);
        if ("error" in signed) return back(res, "", signed.error);
        const email = signed.email;
        if (!EMAIL.test(email)) return back(res, "", "Your email isn't one this map can key.");
        if (!(await standing(email))) return back(res, "", `${email} isn't invited to ${title}. Ask an owner to invite you.`);
        await signIn(res, email);
        return back(res, home);
      }
      // Passkeys: sign in with one, or make one from an invite.
      if (party && req.method === "POST" && rest === "/passkey/options") {
        const challenge = secret();
        const hold = await store.hold({ challenge }, MINUTES_10);
        return send(res, 200, { hold, challenge, rpId: party.rpId });
      }
      if (party && req.method === "POST" && rest === "/passkey/verify") {
        const msg = await body(req);
        const held = await store.take<{ challenge: string }>(String(msg.hold ?? ""));
        if (!held) return send(res, 200, { error: "This sign-in took too long. Try again." });
        const kept = await store.passkey(String(msg.id ?? ""));
        if (!kept) return send(res, 200, { error: "This passkey isn't one of this map's." });
        const checked = checkAsserted(msg as unknown as Asserted, kept, held.challenge, party);
        if ("error" in checked) return send(res, 200, checked);
        await store.counted(kept.id, checked.count);
        const email = emailOf(kept.account);
        if (!(await standing(email))) return send(res, 200, { error: `${email} may no longer sign in to ${title}.` });
        await signIn(res, email);
        return send(res, 200, { ok: true, home });
      }
      if (party && req.method === "GET" && rest === "/invite") return page(res, invitePage({ title }));
      if (party && req.method === "POST" && rest === "/invite/options") {
        const msg = await body(req);
        const account = await store.invited(String(msg.code ?? ""));
        const email = account ? emailOf(account) : undefined;
        const s = email ? await standing(email) : undefined;
        if (!s || !email) return send(res, 200, { error: "This invite link has been used, has expired, or was taken back. Ask for a new one." });
        const challenge = secret();
        const hold = await store.hold({ challenge, account }, MINUTES_10);
        return send(res, 200, { hold, challenge, rpId: party.rpId, rpName: title, user: b64u(Buffer.from(account!)), email, name: String(s.person.fields.title ?? email) });
      }
      if (party && req.method === "POST" && rest === "/invite/verify") {
        const msg = await body(req);
        const held = await store.take<{ challenge: string; account: string }>(String(msg.hold ?? ""));
        if (!held) return send(res, 200, { error: "This took too long. Open the link again." });
        const checked = checkMade(msg as unknown as Made, held.challenge, party);
        if ("error" in checked) return send(res, 200, checked);
        // Spent only now, when the passkey is good: a failed try leaves the link working.
        if ((await store.invited(String(msg.code ?? ""), true)) !== held.account) return send(res, 200, { error: "This invite link has been used or has expired. Ask for a new one." });
        await store.keep(held.account, checked);
        await signIn(res, emailOf(held.account));
        return send(res, 200, { ok: true, home });
      }
      send(res, 404, { error: "not found" });
    };
    bridge.use({ who, handle });

    // Owners named in config sign in without waiting to be invited: each without an account is, now.
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    for (const email of owners) {
      const [account] = await graph.get([accountOf(email)]);
      if (account) continue;
      const made = await invoke.invoke({ action: "signin.invite", input: { email }, authority: { of: "human", basis: `the map's config names ${email} an owner` }, reason: `${email} owns this map` });
      if (!made.ok) throw new Error(`signin: couldn't invite the owner ${email}: ${made.refused.message}`);
      const link = (made.output as { link?: string }).link;
      if (link) (config.onInvite ?? ((e, l) => console.log(`signin: ${e} makes a passkey at <this map's bridge>/${l}`)))(email, link);
    }
  },
};

export default signin;
