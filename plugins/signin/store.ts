/**
 * What sign-in keeps outside the map, in its own store (runtime/store.ts,
 * schema `signin`): sessions, passkeys, invite codes and sign-ins under way.
 * Never a secret in the clear: a session's token and an invite's code are
 * kept as their SHA-256, so a copy of the store signs no one in. Who someone
 * is stays on the map (their person and account items); this is only how
 * they prove it.
 */
import { createHash, randomBytes } from "node:crypto";
import { migrate, openStore, type Sql, type Where } from "../../runtime/store.ts";
import type { Kept } from "./passkey.ts";

const MIGRATIONS = [
  `CREATE TABLE {t:sessions} (token text PRIMARY KEY, person text NOT NULL, account text NOT NULL, expires bigint NOT NULL);
   CREATE INDEX ON {t:sessions} (person);
   CREATE TABLE {t:passkeys} (id text PRIMARY KEY, account text NOT NULL, key text NOT NULL, alg integer NOT NULL, count bigint NOT NULL, made bigint NOT NULL);
   CREATE INDEX ON {t:passkeys} (account);
   CREATE TABLE {t:invites} (code text PRIMARY KEY, account text NOT NULL, expires bigint NOT NULL);
   CREATE TABLE {t:pending} (id text PRIMARY KEY, value jsonb NOT NULL, expires bigint NOT NULL);`,
];

/** A new secret: what the person's browser or link holds. */
export const secret = (): string => randomBytes(32).toString("base64url");
/** What is kept of a secret. */
export const hashOf = (s: string): string => createHash("sha256").update(s).digest("base64url");

export interface Session {
  person: string;
  account: string;
}

export class SignInStore {
  private readonly sql: Sql;
  private constructor(sql: Sql) {
    this.sql = sql;
  }

  static async open(where: Where = {}): Promise<SignInStore> {
    const sql = await openStore("signin", where);
    await migrate(sql, MIGRATIONS);
    return new SignInStore(sql);
  }

  close(): Promise<void> {
    return this.sql.close();
  }

  private t(name: string) {
    return this.sql.t(name);
  }

  /** A new session for a person: its token, for the cookie. */
  async open(s: Session, ms: number): Promise<string> {
    const token = secret();
    await this.sql.query(`INSERT INTO ${this.t("sessions")} (token, person, account, expires) VALUES ($1, $2, $3, $4)`, [hashOf(token), s.person, s.account, Date.now() + ms]);
    return token;
  }

  /** The session a token is, while it lasts. */
  async session(token: string): Promise<Session | undefined> {
    const [row] = await this.sql.query<{ person: string; account: string; expires: string }>(`SELECT person, account, expires FROM ${this.t("sessions")} WHERE token = $1`, [hashOf(token)]);
    if (!row) return undefined;
    if (Number(row.expires) < Date.now()) {
      await this.end(token);
      return undefined;
    }
    return { person: row.person, account: row.account };
  }

  async end(token: string): Promise<void> {
    await this.sql.query(`DELETE FROM ${this.t("sessions")} WHERE token = $1`, [hashOf(token)]);
  }

  /** Ends every session of a person; answers how many. */
  async endAll(person: string): Promise<number> {
    const rows = await this.sql.query(`DELETE FROM ${this.t("sessions")} WHERE person = $1 RETURNING token`, [person]);
    return rows.length;
  }

  async keep(account: string, k: Kept): Promise<void> {
    await this.sql.query(`INSERT INTO ${this.t("passkeys")} (id, account, key, alg, count, made) VALUES ($1, $2, $3, $4, $5, $6)`, [k.id, account, k.key, k.alg, k.count, Date.now()]);
  }

  async passkey(id: string): Promise<(Kept & { account: string }) | undefined> {
    const [row] = await this.sql.query<{ id: string; account: string; key: string; alg: number; count: string }>(`SELECT id, account, key, alg, count FROM ${this.t("passkeys")} WHERE id = $1`, [id]);
    return row ? { id: row.id, account: row.account, key: row.key, alg: Number(row.alg), count: Number(row.count) } : undefined;
  }

  async counted(id: string, count: number): Promise<void> {
    await this.sql.query(`UPDATE ${this.t("passkeys")} SET count = $2 WHERE id = $1`, [id, count]);
  }

  /** A new invite code for an account, for `ms`: the code, for the link. */
  async invite(account: string, ms: number): Promise<string> {
    const code = secret();
    await this.sql.query(`INSERT INTO ${this.t("invites")} (code, account, expires) VALUES ($1, $2, $3)`, [hashOf(code), account, Date.now() + ms]);
    return code;
  }

  /** The account an invite code is for, while it lasts. `use` spends it. */
  async invited(code: string, use = false): Promise<string | undefined> {
    const h = hashOf(code);
    const [row] = use
      ? await this.sql.query<{ account: string; expires: string }>(`DELETE FROM ${this.t("invites")} WHERE code = $1 RETURNING account, expires`, [h])
      : await this.sql.query<{ account: string; expires: string }>(`SELECT account, expires FROM ${this.t("invites")} WHERE code = $1`, [h]);
    return row && Number(row.expires) >= Date.now() ? row.account : undefined;
  }

  /** Keeps what a sign-in under way needs until it comes back: answers its id. */
  async hold(value: unknown, ms: number, id = secret()): Promise<string> {
    await this.sql.query(`DELETE FROM ${this.t("pending")} WHERE expires < $1`, [Date.now()]);
    await this.sql.query(`INSERT INTO ${this.t("pending")} (id, value, expires) VALUES ($1, $2, $3)`, [id, JSON.stringify(value), Date.now() + ms]);
    return id;
  }

  /** Takes back what was held, once. */
  async take<T>(id: string): Promise<T | undefined> {
    const [row] = await this.sql.query<{ value: T; expires: string }>(`DELETE FROM ${this.t("pending")} WHERE id = $1 RETURNING value, expires`, [id]);
    return row && Number(row.expires) >= Date.now() ? row.value : undefined;
  }
}
