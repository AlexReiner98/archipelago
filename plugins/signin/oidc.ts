/**
 * OpenID Connect, the code flow with PKCE: a person signs in at the host's
 * identity provider, which sends them back with a code; the server trades
 * it for an ID token at the provider's token endpoint, over TLS, and reads
 * who they are from it. The token comes straight from the provider, so its
 * TLS stands in for the token's signature (OpenID Connect Core 3.1.3.7); its
 * issuer, audience, expiry and nonce are checked.
 *
 * `fetch` is given, so a test plays the provider. Tested in
 * test/signin.test.ts.
 */
import { createHash, randomBytes } from "node:crypto";

/** The host's identity provider, as the map's config names it. */
export interface OidcConfig {
  /** The provider's issuer URL: its discovery document is under it. */
  issuer: string;
  clientId: string;
  /**
   * The client's secret, when the provider gives one. Read from the host's
   * environment (`ARCHIPELAGO_OIDC_SECRET`) when absent: never in the repository.
   */
  clientSecret?: string;
  /** Where the provider sends the person back: this map's `…/signin/oidc/back`, whole. */
  redirect: string;
  /** What the sign-in button says the provider is: "your company account". */
  label?: string;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
}

/** What the server keeps between sending a person to the provider and their return. */
export interface Started {
  state: string;
  nonce: string;
  verifier: string;
}

/** Who the provider says signed in. */
export interface Signed {
  email: string;
  name?: string;
  subject: string;
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const token = () => randomBytes(24).toString("base64url");

export class Oidc {
  private found?: Promise<Discovery>;
  readonly config: OidcConfig;
  private readonly fetch: Fetch;
  constructor(config: OidcConfig, fetch: Fetch = globalThis.fetch as unknown as Fetch) {
    this.config = config;
    this.fetch = fetch;
  }

  private discovery(): Promise<Discovery> {
    this.found ??= (async () => {
      const url = `${this.config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
      const r = await this.fetch(url);
      if (!r.ok) throw new Error(`sign-in: the identity provider's settings didn't load (${r.status} at ${url})`);
      const d = (await r.json()) as Discovery;
      if (!d.authorization_endpoint || !d.token_endpoint || !d.issuer) throw new Error("sign-in: the identity provider's settings name no endpoints");
      return d;
    })();
    this.found.catch(() => (this.found = undefined));
    return this.found;
  }

  /** Where to send a person to sign in, and what to keep until they're back. */
  async start(): Promise<{ url: string; started: Started }> {
    const d = await this.discovery();
    const started: Started = { state: token(), nonce: token(), verifier: token() + token() };
    const challenge = createHash("sha256").update(started.verifier).digest("base64url");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: this.config.redirect,
      scope: "openid email profile",
      state: started.state,
      nonce: started.nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    return { url: `${d.authorization_endpoint}?${q}`, started };
  }

  /** The person back with a code: who they are, or why not. */
  async finish(code: string, started: Started): Promise<Signed | { error: string }> {
    const d = await this.discovery();
    const secret = this.config.clientSecret ?? process.env.ARCHIPELAGO_OIDC_SECRET;
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.redirect,
      client_id: this.config.clientId,
      code_verifier: started.verifier,
      ...(secret ? { client_secret: secret } : {}),
    });
    const r = await this.fetch(d.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: body.toString() });
    if (!r.ok) return { error: `The identity provider refused the sign-in (${r.status}).` };
    const t = (await r.json()) as { id_token?: unknown };
    if (typeof t.id_token !== "string") return { error: "The identity provider sent no ID token." };
    let claims: Record<string, unknown>;
    try {
      claims = JSON.parse(Buffer.from(t.id_token.split(".")[1] ?? "", "base64url").toString("utf8"));
    } catch {
      return { error: "The identity provider's ID token can't be read." };
    }
    if (claims.iss !== d.issuer) return { error: "The ID token is from another issuer." };
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.config.clientId)) return { error: "The ID token is for another app." };
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) return { error: "The ID token has expired; sign in again." };
    if (claims.nonce !== started.nonce) return { error: "The ID token is for another sign-in; sign in again." };
    if (typeof claims.email !== "string" || !claims.email) return { error: "The identity provider gave no email, so this map can't tell who you are." };
    if (claims.email_verified === false) return { error: "The identity provider hasn't verified your email." };
    return { email: claims.email.toLowerCase(), subject: String(claims.sub ?? ""), ...(typeof claims.name === "string" ? { name: claims.name } : {}) };
  }
}
