/**
 * Linking this computer to an account on a host, by device code (issue #129):
 * the person approves it in the browser they are signed in to, and the host
 * hands back one token for this computer that reaches every map the account
 * can open. Nothing is pasted, and no variable is set.
 *
 *   POST <host>/link/start  { client }      → { device_code, user_code, verification_uri, verification_uri_complete, interval, expires_in }
 *   POST <host>/link/token  { device_code } → 400 { error: authorization_pending | slow_down | expired_token | access_denied }
 *                                           → 200 { token, account: { name }, maps: [{ name, title, mcp }] }
 *   GET  <host>/me/maps  (Bearer)           → { maps: [...] }
 *
 * The account is kept in `<home>/accounts/<host>.json`, readable by its owner
 * only (registry.ts reads it). Revoking the computer on the host's account
 * page ends the token there; `archipelago disconnect --forget` removes it here.
 */
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { accounts, accountsDir, homeOf, type Account, type AccountMap } from "../plugins/claude-code/registry.ts";

export const HOST = "https://app.archipelago.tools";

/** How the person runs this command, for the lines it says: `archipelago` in a clone, `npx archipelago-sdk` from the SDK package (ARCHIPELAGO_CMD). */
export const CMD = process.env.ARCHIPELAGO_CMD || "archipelago";

/** The host's origin, or why it isn't one. */
export function originOf(url: string): string | { why: string } {
  try {
    const u = new URL(url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return { why: `${url}: a host is reached over https (http only on this computer)` };
    return u.origin;
  } catch {
    return { why: `${url} is not an address` };
  }
}

/** An account's file: named after its host, `app.archipelago.tools.json`, `127.0.0.1_8080.json`. */
export const accountFile = (url: string, home = homeOf()) => join(accountsDir(home), `${new URL(url).host.replace(/[^a-z0-9.-]/gi, "_")}.json`);

/** Keeps an account: written whole, then renamed into place, readable by its owner only. */
export function saveAccount(a: Account, home = homeOf()): string {
  mkdirSync(accountsDir(home), { recursive: true });
  const file = accountFile(a.url, home);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(a, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  try {
    chmodSync(file, 0o600);
  } catch {}
  return file;
}

export function forgetAccount(url: string, home = homeOf()): boolean {
  const had = accounts(home).some((a) => a.url === url);
  rmSync(accountFile(url, home), { force: true });
  return had;
}

const mapsOf = (j: unknown): AccountMap[] =>
  Array.isArray(j) ? j.filter((m): m is AccountMap => !!m && typeof m.name === "string" && typeof m.mcp === "string").map((m) => ({ name: m.name, mcp: m.mcp, ...(typeof m.title === "string" ? { title: m.title } : {}) })) : [];

export interface Started {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  interval: number;
  expires_in: number;
}

/** Asks the host for a code; the person approves it at `verification_uri`. */
export async function startLink(origin: string, client = hostname(), f: typeof fetch = fetch): Promise<Started | { why: string }> {
  try {
    const res = await f(`${origin}/link/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client: client.slice(0, 64) }) });
    if (!res.ok) return { why: `${origin} answered ${res.status} to /link/start: it may not link computers yet` };
    const j = (await res.json()) as Started;
    if (typeof j.device_code !== "string" || typeof j.user_code !== "string" || typeof j.verification_uri !== "string") return { why: `${origin} gave no code` };
    return { ...j, interval: Math.max(1, Number(j.interval) || 5), expires_in: Number(j.expires_in) || 600 };
  } catch (e) {
    return { why: `${origin} can't be reached: ${(e as Error).message}` };
  }
}

/** Waits for the person to approve, as often as the host allows; the account once approved. */
export async function waitLink(
  origin: string,
  s: Started,
  opts: { f?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<Account | { why: string }> {
  const { f = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = opts;
  let interval = s.interval;
  const until = now() + s.expires_in * 1000;
  while (now() < until) {
    await sleep(interval * 1000);
    let res: Response;
    try {
      res = await f(`${origin}/link/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ device_code: s.device_code }) });
    } catch {
      continue;
    }
    const j = (await res.json().catch(() => ({}))) as { error?: string; token?: string; account?: { name?: string }; maps?: unknown };
    if (res.ok && typeof j.token === "string") {
      return { url: origin, account: j.account?.name ?? "", token: j.token, maps: mapsOf(j.maps), linked: new Date(now()).toISOString() };
    }
    if (j.error === "authorization_pending") continue;
    if (j.error === "slow_down") {
      interval += 5;
      continue;
    }
    if (j.error === "access_denied") return { why: "the link was denied in the browser" };
    if (j.error === "expired_token") break;
    return { why: `${origin} answered ${res.status}${j.error ? ` (${j.error})` : ""}` };
  }
  return { why: `the code expired before it was approved: run ${CMD} connect again` };
}

/** The account's maps as the host gives them now, kept in its file; or why not. */
export async function refreshMaps(a: Account, home = homeOf(), f: typeof fetch = fetch): Promise<Account | { why: string }> {
  try {
    const res = await f(`${a.url}/me/maps`, { headers: { authorization: `Bearer ${a.token}` } });
    if (res.status === 401 || res.status === 403) return { why: `${a.url} no longer takes this computer's token (revoked?): ${CMD} connect links it again` };
    if (!res.ok) return { why: `${a.url} answered ${res.status} to /me/maps` };
    const next = { ...a, maps: mapsOf(((await res.json()) as { maps?: unknown }).maps) };
    saveAccount(next, home);
    return next;
  } catch (e) {
    return { why: `${a.url} can't be reached: ${(e as Error).message}` };
  }
}
