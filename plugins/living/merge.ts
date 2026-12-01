/**
 * A three-way merge of text by lines: edits to different lines of the same
 * base are both kept, and edits that overlap or touch are a conflict, marked
 * as git marks one, unless they are the same edit. Pure.
 */

/** Lines `from` to `to` of the base, replaced by `lines`. */
interface Edit {
  from: number;
  to: number;
  lines: string[];
}

/** The most cells a comparison fills; past it, what differs counts as one edit. */
const CELLS = 4_000_000;

/** What turns `base` into `next`, in order. */
export function editsOf(base: string[], next: string[]): Edit[] {
  let head = 0;
  while (head < base.length && head < next.length && base[head] === next[head]) head++;
  let tail = 0;
  while (tail < base.length - head && tail < next.length - head && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const n = base.length - head - tail;
  const m = next.length - head - tail;
  if (!n && !m) return [];
  if (!n || !m || (n + 1) * (m + 1) > CELLS) return [{ from: head, to: head + n, lines: next.slice(head, head + m) }];
  // The longest common run of lines, in order, from each point on.
  const w = m + 1;
  const longest = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      longest[i * w + j] = base[head + i] === next[head + j] ? longest[(i + 1) * w + j + 1]! + 1 : Math.max(longest[(i + 1) * w + j]!, longest[i * w + j + 1]!);
  const out: Edit[] = [];
  let edit: Edit | undefined;
  for (let i = 0, j = 0; i < n || j < m; ) {
    if (i < n && j < m && base[head + i] === next[head + j]) {
      edit = undefined;
      i++;
      j++;
      continue;
    }
    if (!edit) out.push((edit = { from: head + i, to: head + i, lines: [] }));
    if (j >= m || (i < n && longest[(i + 1) * w + j]! >= longest[i * w + j + 1]!)) edit.to = head + ++i;
    else edit.lines.push(next[head + j++]!);
  }
  return out;
}

/** The base's lines `from` to `to` with the edits in them made. */
function made(base: string[], from: number, to: number, edits: Edit[]): string[] {
  const out: string[] = [];
  let at = from;
  for (const e of edits) {
    out.push(...base.slice(at, e.from), ...e.lines);
    at = e.to;
  }
  return [...out, ...base.slice(at, to)];
}

export interface Merged {
  text: string;
  /** Whether some of both edits overlap: the text then holds both, marked. */
  conflict: boolean;
}

/** `mine` and `theirs`, both made from `base`, as one. */
export function merge3(base: string, mine: string, theirs: string): Merged {
  if (mine === theirs || theirs === base) return { text: mine, conflict: false };
  if (mine === base) return { text: theirs, conflict: false };
  const b = base.split("\n");
  const a = editsOf(b, mine.split("\n"));
  const c = editsOf(b, theirs.split("\n"));
  const out: string[] = [];
  let conflict = false;
  let at = 0;
  let i = 0;
  let j = 0;
  while (i < a.length || j < c.length) {
    const first = !c[j] || (a[i] && a[i]!.from <= c[j]!.from) ? a[i]! : c[j]!;
    const from = first.from;
    let to = first.to;
    const ours: Edit[] = [];
    const others: Edit[] = [];
    // Every edit that overlaps or touches what is gathered so far.
    for (let grew = true; grew; ) {
      grew = false;
      while (i < a.length && a[i]!.from <= to) (to = Math.max(to, a[i]!.to)), ours.push(a[i++]!), (grew = true);
      while (j < c.length && c[j]!.from <= to) (to = Math.max(to, c[j]!.to)), others.push(c[j++]!), (grew = true);
    }
    out.push(...b.slice(at, from));
    const x = made(b, from, to, ours);
    const y = made(b, from, to, others);
    if (!others.length || x.join("\n") === y.join("\n")) out.push(...x);
    else if (!ours.length) out.push(...y);
    else {
      conflict = true;
      out.push("<<<<<<< yours", ...x, "=======", ...y, ">>>>>>> the map's");
    }
    at = to;
  }
  return { text: [...out, ...b.slice(at)].join("\n"), conflict };
}

/** Whole sets of files merged. A file only one side has changed, added or removed is that side's. */
export function mergeFiles(base: Record<string, string>, mine: Record<string, string>, theirs: Record<string, string>): { files: Record<string, string>; merged: string[]; conflicts: string[] } {
  const files: Record<string, string> = {};
  const merged: string[] = [];
  const conflicts: string[] = [];
  for (const path of [...new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])].sort()) {
    const b = base[path];
    const m = mine[path];
    const t = theirs[path];
    let text: string | undefined;
    if (m === t || t === b) text = m;
    else if (m === b) text = t;
    else {
      const r = merge3(b ?? "", m ?? "", t ?? "");
      // Removed by one and changed by the other: never settled by itself.
      const clash = r.conflict || m === undefined || t === undefined || b === undefined;
      text = clash && !r.conflict ? ["<<<<<<< yours", m ?? "(removed)", "=======", t ?? "(removed)", ">>>>>>> the map's", ""].join("\n") : r.text;
      (clash ? conflicts : merged).push(path);
    }
    if (text !== undefined) files[path] = text;
  }
  return { files, merged, conflicts };
}
