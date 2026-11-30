/**
 * The code tool's executor (plugins/code/process.ts), with real processes:
 * scripts that work, what the process stops, each limit, messages that are
 * forged or too big, and unloading.
 *
 * Nothing here waits for a set time. A script's own time starts once its
 * process has, and has a long limit except where the time limit is tested,
 * with a script that never ends. The executor answers only when the process
 * is gone, so an answer also means nothing is left running.
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { Json } from "../spec/common.ts";
import { Runtime } from "../runtime/core.ts";
import { DEPTH, EXECUTOR, type Ended, type Executor, type Job, type Limits, type Reply } from "../plugins/code/executor.ts";
import { LIMITS } from "../plugins/code/index.ts";
import proc, { argv, environment, read } from "../plugins/code/process.ts";

const ROOMY: Limits = { ...LIMITS, time: 60_000 };
const ok = (value: Json): Reply => ({ ok: true, value });

/** The executor, and a run of it with a fake `call`. */
async function setup() {
  const rt = new Runtime();
  const errors: unknown[] = [];
  rt.onError = (_f, e) => void errors.push(e);
  const fiber = rt.root.plugin(proc);
  let executor!: Executor;
  rt.root.plugin({ id: "user", inject: [EXECUTOR], apply: (ctx) => void (executor = ctx.get<Executor>(EXECUTOR)) });
  await rt.settle();
  const calls: [string, Json][] = [];
  return {
    calls,
    errors,
    run: (source: string, limits: Partial<Limits> = {}, answer: (tool: string, args: any) => Reply | Promise<Reply> = (_t, args) => ok(args), signal = new AbortController().signal): Promise<Ended> =>
      executor.run({ source, tools: ["query", "get"], limits: { ...ROOMY, ...limits }, signal, call: async (tool, args) => (calls.push([tool, args]), answer(tool, args)) } satisfies Job),
    stop: async () => (await fiber.dispose(), await rt.settle()),
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a script uses one call's result in the next, makes calls at the same time, and can catch a refused one", async () => {
  const s = await setup();
  const how = await s.run(
    `// What is open, then each one whole.
    const { items } = await tools.query({ find: "é \\n is:open" });
    const all = await Promise.all(items.map((i) => tools.get({ ids: [i] })));
    const refused = await tools.get({ ids: [] }).catch((e) => e.message);
    console.log("this goes nowhere");
    return { all, refused, none: await tools.query() } // the end`,
    {},
    (tool, args) => (tool === "query" ? ok({ items: ["a", "b", "c"] }) : args.ids.length ? ok(args.ids[0].toUpperCase()) : { ok: false, error: "get: no ids" }),
  );
  assert.deepEqual(how, { state: "done", value: { all: ["A", "B", "C"], refused: "get: no ids", none: { items: ["a", "b", "c"] } } });
  assert.deepEqual(s.calls, [["query", { find: "é \n is:open" }], ["get", { ids: ["a"] }], ["get", { ids: ["b"] }], ["get", { ids: ["c"] }], ["get", { ids: [] }], ["query", {}]]);

  // All of them are sent before any is answered.
  const gates: (() => void)[] = [];
  const together = await s.run("return (await Promise.all([1, 2, 3].map((n) => tools.get({ n })))).length", {}, async () => {
    await new Promise<void>((go) => {
      gates.push(go);
      if (gates.length === 3) gates.forEach((g) => g());
    });
    return ok(1);
  });
  assert.deepEqual(together, { state: "done", value: 3 });
  await s.stop();
});

test("an error says what it is, and on which line when it is known", async () => {
  const s = await setup();
  const cases: [string, RegExp][] = [
    ["const a = 1;\n\nthrow new TypeError('no ' + a)", /^TypeError: no 1 \(line 3\)$/],
    ["const a: number = 1", /^SyntaxError: /],
    ["tools.get({}); await new Promise(() => {})", /^Error: get: refused/],
    ["throw { toString() { throw 1 } }", /can't be shown/],
    ["return 1n", /BigInt/],
    ["process.exit(3)", /ended before the script did \(code 3\)/],
  ];
  for (const [source, want] of cases) {
    const how = await s.run(source, {}, () => ({ ok: false, error: "get: refused" }));
    assert.equal(how.state, "error", source);
    assert.match((how as { error: string }).error, want, source);
  }
  await s.stop();
});

test("a script with nothing to return gives null, and one that can't be given what it asks for is told so", async () => {
  const s = await setup();
  assert.deepEqual(await s.run("tools.get"), { state: "done", value: null });
  const how = await s.run(
    `const why = [];
    for (const bad of [null, 3, [1], "x"]) await tools.get(bad).catch((e) => why.push(e.message));
    await tools.get({ a: "x".repeat(500) }).catch((e) => why.push(e.message));
    return { why, tools: Object.keys(tools), act: typeof tools.act, proto: typeof tools.toString };`,
    { message: 200 },
  );
  assert.deepEqual(how, {
    state: "done",
    value: { why: [...Array(4).fill("get takes one object"), "get: its arguments are too big (a call is at most 200 bytes)"], tools: ["query", "get"], act: "undefined", proto: "undefined" },
  });
  assert.deepEqual(s.calls, []);
  await s.stop();
});

test("the process has an empty environment, and can't use files, SQLite, other processes or threads", async () => {
  const file = fileURLToPath(new URL("../package.json", import.meta.url));
  const s = await setup();
  const how = await s.run(
    `const use = (name) => process.getBuiltinModule("node:" + name);
    const tried = async (f) => { try { await f(); return "allowed"; } catch (e) { return e.code || "refused"; } };
    const file = ${JSON.stringify(file)};
    return {
      env: Object.entries(process.env).filter(([, v]) => v).map(([k]) => k.toUpperCase()),
      argv: process.argv.length,
      read: await tried(() => use("fs").readFileSync(file)),
      readLater: await tried(() => use("fs").promises.readFile(file)),
      write: await tried(() => use("fs").writeFileSync(file + ".never", "")),
      load: await tried(() => use("module").createRequire(file)("./package.json")),
      spawn: await tried(() => use("child_process").spawnSync(process.execPath, ["-v"])),
      thread: await tried(() => new (use("worker_threads").Worker)("", { eval: true })),
      sqlite: use("sqlite") === undefined,
      importSqlite: await tried(() => import("node:sqlite")),
      home: process.cwd() === use("path").parse(process.execPath).root,
    };`,
  );
  assert.equal(how.state, "done", JSON.stringify(how));
  const { env, importSqlite, ...rest } = (how as { value: any }).value;
  assert.deepEqual(env.filter((k: string) => k !== "SYSTEMROOT" && k !== "__CF_USER_TEXT_ENCODING"), []);
  assert.notEqual(importSqlite, "allowed");
  assert.deepEqual(rest, { argv: 1, read: "ERR_ACCESS_DENIED", readLater: "ERR_ACCESS_DENIED", write: "ERR_ACCESS_DENIED", load: "ERR_ACCESS_DENIED", spawn: "ERR_ACCESS_DENIED", thread: "ERR_ACCESS_DENIED", sqlite: true, home: true });
  await s.stop();

  assert.deepEqual(environment("linux", { PATH: "/usr/bin", HOME: "/home/me" }), {});
  const win = environment("win32", { SYSTEMROOT: "C:\\Windows", PATH: "C:\\x", USERNAME: "me" });
  assert.deepEqual([win.SYSTEMROOT, win.PATH, win.USERNAME], ["C:\\Windows", "", ""]);
  assert.ok(!argv(LIMITS).some((a) => a.startsWith("--allow")));
});

test("a script that never ends, or waits on a call that never does, is stopped at its time limit", async () => {
  const s = await setup();
  const loop = await s.run("while (true) {}", { time: 100 });
  assert.deepEqual(loop, { state: "limit", limit: "time", error: "The script ran longer than 100 ms." });
  const stuck = await s.run("await tools.get({})", { time: 100 }, () => new Promise(() => {}));
  assert.equal((stuck as { limit?: string }).limit, "time");
  await s.stop();
});

test("a script is stopped at its memory and output limits", async () => {
  const s = await setup();
  const memory = await s.run("const all = []; while (true) all.push({ n: all.length });", { memory: 20 });
  assert.deepEqual(memory, { state: "limit", limit: "memory", error: "The script used more than 20 MB of memory." });
  // Exactly at the limit is fine; a byte more, counted in bytes and not characters, isn't.
  assert.deepEqual(await s.run(`return "x".repeat(98)`, { output: 100 }), { state: "done", value: "x".repeat(98) });
  for (const source of [`return "x".repeat(99)`, `return "é".repeat(50)`]) {
    assert.deepEqual(await s.run(source, { output: 100 }), { state: "limit", limit: "output", error: "The script returned more than 100 bytes. Return less." });
  }
  await s.stop();
});

test("read: only the messages the process should send, exactly", () => {
  for (const good of [{ ready: true }, { over: true }, { done: null }, { error: "x" }, { id: 1, tool: "get", args: {} }]) assert.deepEqual(read(JSON.stringify(good)), good);
  let deep = "1";
  for (let i = 0; i <= DEPTH; i++) deep = `[${deep}]`;
  const bad = [
    "", "x", "1", "null", "[]", "{}", '{"ready":1}', '{"error":1}', '{"done":1,"error":"x"}', '{"ready":true,"done":1}',
    '{"id":1,"tool":"get"}', '{"id":"1","tool":"get","args":{}}', '{"id":1.5,"tool":"get","args":{}}', '{"id":1,"tool":2,"args":{}}',
    '{"id":1,"tool":"get","args":[]}', '{"id":1,"tool":"get","args":null}', '{"id":1,"tool":"get","args":{},"run":"r"}', '{"id":1,"tool":"get","args":{},"actor":{"id":"x"}}',
    `{"id":1,"tool":"${"x".repeat(101)}","args":{}}`, `{"done":${deep}}`, `{"id":1,"tool":"get","args":{"a":${deep}}}`,
    `{"done":${"[".repeat(20_000)}${"]".repeat(20_000)}}`,
  ];
  for (const line of bad) assert.equal(read(line), undefined, line.slice(0, 80));
  assert.equal((read(JSON.stringify({ error: "x".repeat(9000) })) as { error: string }).error.length, 2100);
});

test("a forged message ends the script, and never reaches a call", async () => {
  const s = await setup();
  const write = (text: string) => `process.stdout.write(${JSON.stringify(text)}); await new Promise(() => {})`;
  for (const line of ["not json\n", '{"ready":true}\n', '{"id":1,"tool":"get","args":{},"run":"other"}\n', '{"id":7,"tool":"get","args":{}}\n']) {
    const how = await s.run(write(line));
    assert.equal(how.state, "error", line);
    assert.match((how as { error: string }).error, /isn't a message/, line);
  }
  assert.deepEqual(s.calls, []);
  await s.stop();
});

test("a forged call is only a call: its name goes to the parent to check, and its id works once", async () => {
  const s = await setup();
  const call = '{"id":1,"tool":"act","args":{"action":"items.create"}}\n';
  const how = await s.run(`process.stdout.write(${JSON.stringify(call + call)}); await new Promise(() => {})`, {}, () => ({ ok: false, error: "no" }));
  assert.equal(how.state, "error");
  assert.match((how as { error: string }).error, /isn't a message/);
  assert.deepEqual(s.calls, [["act", { action: "items.create" }]]);
  await s.stop();
});

test("a message that is too big ends the script: a call, a result, or a line that never ends", async () => {
  const s = await setup();
  const limits = { message: 200, output: 400 };
  const forged = async (text: string) => {
    const how = await s.run(`process.stdout.write(${text}); await new Promise(() => {})`, limits);
    return how.state === "limit" ? how.limit : how;
  };
  assert.equal(await forged(`'{"id":1,"tool":"get","args":{"a":"' + "x".repeat(300) + '"}}\\n'`), "message");
  assert.equal(await forged(`'{"done":"' + "x".repeat(420) + '"}\\n'`), "output");
  assert.equal(await forged(`"x".repeat(5000000)`), "message");
  assert.equal(await forged(`"x".repeat(5000000) + "\\n"`), "message");
  assert.deepEqual(s.calls, []);
  await s.stop();
});

test("unloading kills a looping script and waits until its process is gone, and so does its signal", async () => {
  const s = await setup();
  let pid = 0;
  const looping = (signal?: AbortSignal) => {
    let began!: () => void;
    const started = new Promise<void>((go) => void (began = go));
    const how = s.run("await tools.get({ pid: process.pid }); while (true) {}", {}, (_t, args) => ((pid = args.pid), began(), ok(1)), signal);
    return { how, started };
  };
  const one = new AbortController();
  const first = looping(one.signal);
  await first.started;
  assert.ok(alive(pid));
  one.abort();
  assert.deepEqual(await first.how, { state: "stopped", error: "The script was stopped." });
  assert.equal(alive(pid), false);
  assert.equal((await s.run("return 1", {}, undefined, one.signal)).state, "stopped");

  const second = looping();
  await second.started;
  assert.ok(alive(pid));
  await s.stop();
  assert.equal(alive(pid), false);
  assert.equal((await second.how).state, "error");
  assert.deepEqual(s.errors, []);
});
