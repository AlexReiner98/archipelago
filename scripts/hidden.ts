/**
 * Asks for a line on the terminal without showing it: a recovery secret
 * (scripts/vault.ts). On a terminal the input is read in raw mode, so
 * nothing typed is echoed, not even its length; Backspace takes a
 * character back, Enter ends the line, Ctrl-C stops, and arrow and other
 * special keys add nothing. Piped input is read the same way, a line at a
 * time, without raw mode.
 */
import type { Readable, Writable } from "node:stream";

type In = Readable & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };

/** What arrow, Home, Delete and function keys send. */
const KEYS = /\x1b(?:\[[0-9;]*[ -/]*[@-~]|O.)?/g;

/** A reader of hidden lines from `input`, prompting on `output`; what one line held beyond its end is kept for the next. */
export function hiddenReader(input: In, output: Writable): (prompt: string) => Promise<string> {
  // A character split across two chunks is joined before it is read.
  input.setEncoding("utf8");
  let rest = "";
  // The last line ended with \r: a \n that follows belongs to it, even from a later chunk.
  let afterReturn = false;
  return (prompt) =>
    new Promise<string>((done, fail) => {
      output.write(prompt);
      const raw = Boolean(input.isTTY && input.setRawMode);
      let line = "";
      const finish = (err?: Error) => {
        input.off("data", take);
        input.off("end", ended);
        if (raw) input.setRawMode!(false);
        input.pause();
        output.write("\n");
        if (err) fail(err);
        else done(line);
      };
      const take = (chunk: string): boolean => {
        if (!chunk) return false;
        const text = (afterReturn && chunk[0] === "\n" ? chunk.slice(1) : chunk).replace(KEYS, "");
        afterReturn = false;
        for (let i = 0; i < text.length; i++) {
          const c = text[i]!;
          if (c === "\r" || c === "\n") {
            afterReturn = c === "\r";
            rest = text.slice(i + 1);
            finish();
            return true;
          }
          if (c === "\u0003") {
            rest = "";
            finish(new Error("stopped"));
            return true;
          }
          if (c === "\u0008" || c === "\u007f") line = [...line].slice(0, -1).join("");
          else if (c >= " " || c === "\t") line += c;
        }
        return false;
      };
      const ended = () => finish(line ? undefined : new Error("no line was given"));
      const kept = rest;
      rest = "";
      if (take(kept)) return;
      if (input.readableEnded) return ended();
      if (raw) input.setRawMode!(true);
      input.on("data", take);
      input.on("end", ended);
      input.resume();
    });
}
