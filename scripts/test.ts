/**
 * `npm test`: every test file, as many at once as the machine has cores,
 * and never fewer than 4. Node's own default is one fewer than the cores,
 * so a 2-core runner would run the files one after another, though most of
 * a file's time is spent waiting on processes and ports, not on a core.
 *
 *   npm test                      every file in test/
 *   npm test -- --test-only ...   anything more goes to node --test
 */
import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";

const at = Math.max(4, availableParallelism());
const r = spawnSync(process.execPath, ["--test", `--test-concurrency=${at}`, "--test-timeout=150000", "test/*.test.ts", ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
