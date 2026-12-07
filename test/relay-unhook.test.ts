/**
 * The hooks connect wrote before #129, taken out once (relay/unhook.ts):
 * only ours, from the folders a map's ledger names and the user-level
 * settings, each file backed up first; a second pass changes nothing.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { connectedSettings, ours, unhook, unhookWords, withoutOurs } from "../relay/unhook.ts";

const root = mkdtempSync(join(tmpdir(), "archipelago-unhook-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// Commands as connect wrote them, on Windows and elsewhere.
const WIN = 'node "C:\\Users\\me\\code\\archipelago\\plugins\\claude-code\\hook.ts" http://127.0.0.1:5281/hook';
const BY_MAP = 'node "/home/me/archipelago/plugins/claude-code/hook.ts" --map live';
const SERVED = 'node "/home/me/.archipelago/hook.ts" https://maps.example.org/hook';
const HTTP = { type: "http", url: "http://127.0.0.1:5281/hook" };
const THEIRS = { type: "command", command: "npx prettier --write ." };

test("ours: our hook.ts by any path, the old adapter's /hook here; nothing else", () => {
  assert.equal(ours({ type: "command", command: WIN }), true);
  assert.equal(ours({ type: "command", command: BY_MAP }), true);
  assert.equal(ours({ type: "command", command: SERVED }), true);
  assert.equal(ours({ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/plugins/claude-code/hook.ts" http://127.0.0.1:5281/hook' }), true);
  assert.equal(ours(HTTP), true);
  assert.equal(ours({ type: "http", url: "http://localhost:5301/hook" }), true);
  assert.equal(ours(THEIRS), false);
  assert.equal(ours({ type: "command", command: "node /home/me/other/hook.ts" }), false, "someone else's hook.ts");
  assert.equal(ours({ type: "http", url: "https://hooks.example.org/hook" }), false, "an address elsewhere");
  assert.equal(ours({ type: "http", url: "http://127.0.0.1:5281/hooks/x" }), false);
  assert.equal(ours(null), false);
});

test("withoutOurs keeps every other hook, group, event and key, and drops what ours leave empty", () => {
  const settings = {
    permissions: { allow: ["Bash(npm test)"] },
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: WIN }] }],
      PreToolUse: [
        { matcher: "*", hooks: [HTTP] },
        { matcher: "Bash", hooks: [THEIRS, { type: "command", command: BY_MAP }] },
      ],
      Stop: [{ hooks: [THEIRS] }],
    },
    enabledMcpjsonServers: ["archipelago"],
  };
  const { settings: out, taken } = withoutOurs(settings);
  assert.deepEqual(out, {
    permissions: { allow: ["Bash(npm test)"] },
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [THEIRS] }],
      Stop: [{ hooks: [THEIRS] }],
    },
    enabledMcpjsonServers: ["archipelago"],
  });
  assert.deepEqual(taken.map((t) => t.event), ["SessionStart", "PreToolUse", "PreToolUse"]);
  assert.equal(settings.hooks.SessionStart.length, 1, "the input is not changed");
  // Only ours: `hooks` goes when nothing is left in it.
  assert.deepEqual(withoutOurs({ model: "x", hooks: { SessionStart: [{ hooks: [HTTP] }] } }).settings, { model: "x" });
  // Nothing of ours: the same object.
  const none = { hooks: { Stop: [{ hooks: [THEIRS] }] } };
  assert.equal(withoutOurs(none).settings, none);
});

test("unhook: the ledger's folders and the user's settings, backed up, and a second pass changes nothing", () => {
  const home = join(root, "home");
  const user = join(root, "user");
  const a = join(root, "proj-a");
  const b = join(root, "proj-b");
  const gone = join(root, "proj-gone");
  for (const f of [join(a, ".claude"), join(b, ".claude"), join(user, ".claude"), join(home, "maps", "live"), join(home, "maps", "old")]) mkdirSync(f, { recursive: true });
  // The ledgers as connect kept them: a settings file, an .mcp.json, a folder since removed.
  writeFileSync(join(home, "maps", "live", "connect.json"), JSON.stringify({ files: { [join(a, ".claude", "settings.local.json")]: { entries: [] }, [join(a, ".mcp.json")]: { entries: [] }, [join(gone, ".claude", "settings.local.json")]: { entries: [] } } }));
  writeFileSync(join(home, "maps", "old", "connect.json"), JSON.stringify({ files: { [join(b, ".claude", "settings.local.json")]: { entries: [] } } }));
  assert.deepEqual(connectedSettings(home), [join(a, ".claude", "settings.local.json"), join(b, ".claude", "settings.local.json"), join(gone, ".claude", "settings.local.json")].sort());

  const aText = `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: WIN }] }], UserPromptSubmit: [{ hooks: [HTTP] }] }, enabledMcpjsonServers: ["archipelago"] }, null, 2)}\n`.replace(/\n/g, "\r\n");
  writeFileSync(join(a, ".claude", "settings.local.json"), aText);
  const bText = `${JSON.stringify({ hooks: { Stop: [{ hooks: [THEIRS] }] } }, null, 2)}\n`;
  writeFileSync(join(b, ".claude", "settings.local.json"), bText);
  const uText = `${JSON.stringify({ theme: "dark", hooks: { SessionStart: [{ hooks: [{ type: "command", command: SERVED }, THEIRS] }] } }, null, 2)}\n`;
  writeFileSync(join(user, ".claude", "settings.json"), uText);

  const now = new Date("2026-12-07T12:00:00.000Z");
  const r = unhook({ home, user, now });
  assert.deepEqual(r.left, []);
  assert.deepEqual(r.changed.map((c) => [c.file, c.taken.length]), [[join(a, ".claude", "settings.local.json"), 2], [join(user, ".claude", "settings.json"), 1]]);
  assert.equal(readFileSync(join(a, ".claude", "settings.local.json"), "utf8"), '{\r\n  "enabledMcpjsonServers": [\r\n    "archipelago"\r\n  ]\r\n}\r\n', "its line ends kept");
  assert.deepEqual(JSON.parse(readFileSync(join(user, ".claude", "settings.json"), "utf8")), { theme: "dark", hooks: { SessionStart: [{ hooks: [THEIRS] }] } });
  assert.equal(readFileSync(join(b, ".claude", "settings.local.json"), "utf8"), bText, "nothing of ours: not touched");
  assert.equal(existsSync(join(gone, ".claude")), false, "a folder that is gone is not made");

  // Each changed file as it was, and where it came from.
  const dir = join(home, "backups", "unhook-2026-12-07T12-00-00-000Z");
  assert.deepEqual(readdirSync(dir).sort(), ["1-settings.local.json", "2-settings.json", "where.json"]);
  assert.equal(readFileSync(join(dir, "1-settings.local.json"), "utf8"), aText);
  assert.equal(readFileSync(join(dir, "2-settings.json"), "utf8"), uText);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "where.json"), "utf8")), { "1-settings.local.json": join(a, ".claude", "settings.local.json"), "2-settings.json": join(user, ".claude", "settings.json") });
  const words = unhookWords(r);
  assert.equal(words.length, 2);
  assert.match(words[0]!, /took 2 old Archipelago hooks \(SessionStart, UserPromptSubmit\) out of .*settings\.local\.json; the file before is /);

  // Again: nothing to take, no backup, no file written.
  const again = unhook({ home, user, now: new Date("2026-12-08T12:00:00.000Z") });
  assert.deepEqual(again, { changed: [], left: [] });
  assert.deepEqual(unhookWords(again), []);
  assert.equal(existsSync(join(home, "backups", "unhook-2026-12-08T12-00-00-000Z")), false);
});

test("unhook leaves a file it can't read as settings, and says so when it holds ours", () => {
  const home = join(root, "broken-home");
  const user = join(root, "broken-user");
  mkdirSync(join(user, ".claude"), { recursive: true });
  const text = `{ "hooks": { "SessionStart": [ ${JSON.stringify({ hooks: [{ type: "command", command: BY_MAP }] })} ] }, }`;
  writeFileSync(join(user, ".claude", "settings.json"), text);
  const r = unhook({ home, user });
  assert.deepEqual(r.changed, []);
  assert.equal(r.left.length, 1);
  assert.equal(readFileSync(join(user, ".claude", "settings.json"), "utf8"), text);
  assert.match(unhookWords(r)[0]!, /left .* as it is: it isn't JSON as it should be; take its Archipelago hooks out by hand/);
  // No maps folder, no user settings: nothing.
  assert.deepEqual(unhook({ home: join(root, "nobody"), user: join(root, "nobody") }), { changed: [], left: [] });
});
