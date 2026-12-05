/**
 * The words a view puts on the page, read from its source: the text of its
 * `html` templates (tags taken out, but titles, labels and placeholders
 * kept) and its string literals that read as prose (two words or more).
 * Comments and style sheets are skipped. Used by test/plain-words.test.ts,
 * which holds them to guide/ui.md rule 9.
 */

/** Marks where a template's expression was, and where a tag was cut. */
const GAP = "\u0001";

/** Each piece of prose in a source file, with its line. */
export function prose(src: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const lineAt = (at: number) => src.slice(0, at).split("\n").length;
  const keep = (raw: string, at: number, markup: boolean | "skip") => {
    if (markup === "skip") return;
    let t = raw;
    if (markup) {
      const attrs = [...t.matchAll(/\b(?:title|aria-label|placeholder|alt)=(?:"([^"]*)"|'([^']*)')/g)].map((m) => m[1] ?? m[2] ?? "");
      t = [t.replace(/<[^>]*>?/g, GAP), ...attrs].join(GAP);
    }
    for (const part of t.split(GAP)) {
      const p = part.replace(/\s+/g, " ").trim();
      if (/[A-Za-z]{2,}[,.:;!?]? +[A-Za-z(]{2,}/.test(p)) out.push({ line: lineAt(at), text: p });
    }
  };
  /** Reads a template literal from just after its backtick; returns the index after its closing one. */
  const template = (from: number, markup: boolean | "skip"): number => {
    let j = from;
    let all = "";
    while (j < src.length) {
      const c = src[j]!;
      if (c === "\\") { all += src.slice(j, j + 2); j += 2; continue; }
      if (c === "`") { keep(all, from, markup); return j + 1; }
      if (c === "$" && src[j + 1] === "{") {
        // In markup an expression may stand inside a tag, so it is a gap; in a plain string it is a word.
        all += markup ? GAP : " … ";
        j = code(j + 2, "}");
        continue;
      }
      all += c;
      j++;
    }
    return j;
  };
  /** Reads code until the closing character at depth zero; returns the index after it. */
  const code = (from: number, close: string): number => {
    let j = from;
    let depth = 0;
    while (j < src.length) {
      const c = src[j]!;
      if (c === "/" && src[j + 1] === "/") { j = src.indexOf("\n", j); if (j < 0) return src.length; continue; }
      if (c === "/" && src[j + 1] === "*") { j = src.indexOf("*/", j) + 2; if (j < 2) return src.length; continue; }
      if (c === '"' || c === "'") {
        let k = j + 1;
        while (k < src.length && src[k] !== c && src[k] !== "\n") k += src[k] === "\\" ? 2 : 1;
        keep(src.slice(j + 1, k), j, false);
        j = k + 1;
        continue;
      }
      if (c === "`") {
        const tag = src.slice(Math.max(0, j - 12), j);
        j = template(j + 1, /html$/.test(tag) ? true : /(sheet|css|CSS)\s*[(=]\s*$/.test(tag) ? "skip" : false);
        continue;
      }
      if (c === "{" || c === "(" || c === "[") depth++;
      if (c === "}" || c === ")" || c === "]") {
        if (depth === 0 && c === close) return j + 1;
        depth--;
      }
      j++;
    }
    return j;
  };
  let i = 0;
  while (i < src.length) i = code(i, "\0");
  return out;
}
