/**
 * The reader of hidden lines (scripts/hidden.ts) that asks for a vault's
 * recovery secret: what it shows, and the line it answers.
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { hiddenReader } from "../scripts/hidden.ts";

test("on a terminal nothing typed is shown, Backspace takes back, Ctrl-C stops", async () => {
  const shown: string[] = [];
  const out = new PassThrough();
  out.on("data", (d: Buffer) => shown.push(d.toString()));
  const modes: boolean[] = [];
  const tty = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (on: boolean) => modes.push(on) });
  const ask = hiddenReader(tty, out);
  const first = ask("Secret: ");
  tty.write("plum harbour x");
  tty.write("\u007f");
  tty.write("lantern\r");
  assert.equal(await first, "plum harbour lantern");
  assert.deepEqual(modes, [true, false]);
  assert.equal(shown.join(""), "Secret: \n");
  const stopped = ask("Again: ");
  tty.write("abc\u0003");
  await assert.rejects(stopped, /stopped/);
});

test("piped lines are kept for the next ask, and a missing one is refused", async () => {
  const pipe = new PassThrough();
  const ask = hiddenReader(pipe, new PassThrough());
  pipe.end("one two three four\r\none two three four\n");
  assert.equal(await ask("Secret: "), "one two three four");
  assert.equal(await ask("Again: "), "one two three four");
  await assert.rejects(ask("More: "), /no line/);
});

test("tabs and non-ASCII are kept, special keys add nothing, and what chunks split is joined", async () => {
  const input = new PassThrough();
  const ask = hiddenReader(input, new PassThrough());
  const first = ask("Secret: ");
  // Left, Delete and Home around the letters; a whale typed, then taken back with the x.
  const bytes = Buffer.from("café\u001b[D\u001b[3~\u001bOH\tau lait \u{1f40b}x\u007f\u007f!\r");
  input.write(bytes.subarray(0, 4));
  input.write(bytes.subarray(4));
  assert.equal(await first, "café\tau lait !");
  const second = ask("Again: ");
  input.write("\nplum harbour lantern\n");
  assert.equal(await second, "plum harbour lantern");
});
