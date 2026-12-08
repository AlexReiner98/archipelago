/**
 * The hooks connect wrote before #129, taken out once: a session started in a
 * folder that still had them would run `plugins/claude-code/hook.ts`, which is
 * gone, or post to an adapter's `/hook`, which no longer answers.
 *
 * Where they can be:
 * - each folder a map connected (its connect ledger, `connect.json` in the
 *   map's folder, `<home>/maps/<map>/`): `<folder>/.claude/settings.local.json`;
 * - the user-level Claude Code settings, `~/.claude/settings.json`, where the
 *   served script's one-line setup merged them (`~/.archipelago/hook.ts`).
 *
 * Only an entry that is ours goes: a `command` hook that runs our hook.ts
 * (`plugins/claude-code/hook.ts` or `.archipelago/hook.ts`), or an `http`
 * hook posting to `/hook` on this computer (127.0.0.1, localhost, ::1), the
 * old adapter's address. A group left with no hook goes, an event left with
 * no group, and `hooks` left empty. Everything else in the file stays as it
 * is. A file that changes is first copied to
 * `<home>/backups/unhook-<time>/`, beside a `where.json` that names where
 * each copy came from. A file with nothing of ours is not touched, so running
 * it again changes nothing.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One hook taken out: its event, and its command or address. */
export interface Taken {
  event: string;
  what: string;
}

export interface Unhooked {
  file: string;
  taken: Taken[];
  backup: string;
}

export interface UnhookResult {
  /** The files changed, each with what was taken out and its backup. */
  changed: Unhooked[];
  /** A file that holds ours but couldn't be read as settings, left as it is. */
  left: { file: string; why: string }[];
}

type Hook = { type?: unknown; command?: unknown; url?: unknown };
type Group = { hooks?: unknown };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Whether a hook is one connect wrote: it runs our hook.ts, or posts to the old adapter's `/hook` here. */
export function ours(h: unknown): boolean {
  if (!h || typeof h !== "object") return false;
  const { type, command, url } = h as Hook;
  if (typeof command === "string" && (type === "command" || type === undefined)) {
    const c = command.replace(/\\/g, "/");
    return /plugins\/claude-code\/hook\.ts\b/.test(c) || /\.archipelago\/hook\.ts\b/.test(c);
  }
  if (type === "http" && typeof url === "string") {
    try {
      const u = new URL(url);
      return LOOPBACK.has(u.hostname) && u.pathname === "/hook";
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Settings without our hooks: a copy, and what was taken. The same object
 * when nothing was, so a caller can tell nothing changed.
 */
export function withoutOurs(settings: Record<string, unknown>): { settings: Record<string, unknown>; taken: Taken[] } {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return { settings, taken: [] };
  const taken: Taken[] = [];
  const kept: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) {
      kept[event] = groups;
      continue;
    }
    const left: unknown[] = [];
    for (const g of groups) {
      const list = g && typeof g === "object" ? (g as Group).hooks : undefined;
      if (!Array.isArray(list)) {
        left.push(g);
        continue;
      }
      const stay = list.filter((h) => {
        if (!ours(h)) return true;
        const { command, url } = h as Hook;
        taken.push({ event, what: String(command ?? url) });
        return false;
      });
      if (stay.length === list.length) left.push(g);
      else if (stay.length) left.push({ ...(g as object), hooks: stay });
    }
    if (left.length) kept[event] = left;
  }
  if (!taken.length) return { settings, taken };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (k !== "hooks") out[k] = v;
    else if (Object.keys(kept).length) out[k] = kept;
  }
  return { settings: out, taken };
}

/** The settings files of the folders the maps under `home` connected, from their ledgers. */
export function connectedSettings(home: string): string[] {
  const maps = join(home, "maps");
  let names: string[];
  try {
    names = readdirSync(maps);
  } catch {
    return [];
  }
  const files = new Set<string>();
  for (const name of names) {
    let ledger: Record<string, unknown>;
    try {
      // As the connect writer kept it (plugins/project-files, before #129): `{ files: { <path>: ... } }`.
      ledger = (JSON.parse(readFileSync(join(maps, name, "connect.json"), "utf8")) as { files?: Record<string, unknown> }).files ?? {};
    } catch {
      continue;
    }
    for (const f of Object.keys(ledger)) if (/[\\/]\.claude[\\/]settings\.local\.json$/.test(f)) files.add(f);
  }
  return [...files].sort();
}

const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, "-");

/**
 * Takes our hooks out of every connected folder's settings and the user-level
 * settings (`user`: the home folder whose `.claude/settings.json` it reads).
 */
export function unhook({ home, user, now = new Date() }: { home: string; user: string; now?: Date }): UnhookResult {
  const files = [...connectedSettings(home), join(user, ".claude", "settings.json")];
  const result: UnhookResult = { changed: [], left: [] };
  const dir = join(home, "backups", `unhook-${stamp(now)}`);
  const where: Record<string, string> = {};
  for (const file of files) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    let settings: unknown;
    try {
      settings = JSON.parse(text);
    } catch {
      if (/hook\.ts|\/hook\b/.test(text)) result.left.push({ file, why: "it isn't JSON as it should be" });
      continue;
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) continue;
    const { settings: next, taken } = withoutOurs(settings as Record<string, unknown>);
    if (!taken.length) continue;
    mkdirSync(dir, { recursive: true });
    const backup = join(dir, `${Object.keys(where).length + 1}-${file.replace(/^.*[\\/]/, "")}`);
    copyFileSync(file, backup);
    where[backup.replace(/^.*[\\/]/, "")] = file;
    writeFileSync(join(dir, "where.json"), `${JSON.stringify(where, null, 2)}\n`);
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`.replace(/\n/g, eol));
    renameSync(`${file}.tmp`, file);
    result.changed.push({ file, taken, backup });
  }
  return result;
}

/** What it did, in a few lines; none when it did nothing. */
export function unhookWords(r: UnhookResult): string[] {
  const lines: string[] = [];
  for (const c of r.changed) {
    const events = [...new Set(c.taken.map((t) => t.event))];
    lines.push(`  took ${c.taken.length} old Archipelago hook${c.taken.length === 1 ? "" : "s"} (${events.join(", ")}) out of ${c.file}; the file before is ${c.backup}`);
  }
  for (const l of r.left) lines.push(`  left ${l.file} as it is: ${l.why}; take its Archipelago hooks out by hand`);
  return lines;
}
