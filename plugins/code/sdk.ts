/**
 * The code tool's description: what it does, and a TypeScript declaration of
 * the tools a script can call, made from their schemas each time it is asked
 * for. Pure.
 *
 * Names and schemas come from other plugins, so none of their text is used
 * as it is. A name has to fit `NAME`, and everything else that is written
 * out is a quoted string, a number or a fixed word. Their descriptions are
 * left out: each tool says its own in the tool list.
 */
import type { Json } from "../../spec/common.ts";
import type { Limits } from "./executor.ts";
import type { ToolDef } from "../mcp/host.ts";

/** A description at most, in characters: a client may cut a longer one. The types are made simpler until it fits. */
export const DESCRIPTION_MAX = 2000;
/** The names a tool can have here. */
export const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
/** How deep a type is written out, and how many members or choices it lists: past these it is Json. */
const DEEP = 8;
const WIDE = 20;

type Schema = { [key: string]: Json };
const isSchema = (v: unknown): v is Schema => v !== null && typeof v === "object" && !Array.isArray(v);
const ANY = "{ [key: string]: Json }";

/** A string, number, boolean or null as a TypeScript literal. Only printable ASCII is left as it is. */
export function literal(v: string | number | boolean | null): string {
  return JSON.stringify(v).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const member = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : literal(name));
const simple = (v: unknown): v is string | number | boolean | null => v === null || ["string", "number", "boolean"].includes(typeof v);
const union = (parts: string[]) => {
  const all = [...new Set(parts)];
  return all.length === 1 ? all[0]! : `(${all.join(" | ")})`;
};

/** A JSON Schema as a TypeScript type. What it doesn't know is Json. */
export function typeOf(schema: unknown, deep = DEEP): string {
  if (!isSchema(schema) || deep === 0) return "Json";
  const own = (key: string): Json | undefined => (Object.hasOwn(schema, key) ? schema[key] : undefined);
  const type = own("type");
  const choices = own("enum");
  if (Object.hasOwn(schema, "const") && simple(schema.const)) return literal(schema.const);
  if (Array.isArray(choices) && choices.length && choices.length <= WIDE && choices.every(simple)) return union(choices.map(literal));
  const any = own("anyOf") ?? own("oneOf");
  if (Array.isArray(any) && any.length && any.length <= WIDE) return union(any.map((s) => typeOf(s, deep - 1)));
  if (Array.isArray(type)) return type.length && type.length <= WIDE ? union(type.map((t) => typeOf({ ...schema, type: t }, deep - 1))) : "Json";
  if (type === "string" || type === "boolean" || type === "null") return type;
  if (type === "number" || type === "integer") return "number";
  if (type === "array") return `${typeOf(own("items"), deep - 1)}[]`;
  if (type !== "object") return "Json";
  const properties = own("properties");
  const names = isSchema(properties) ? Object.keys(properties) : [];
  const more = own("additionalProperties");
  if (!names.length) return isSchema(more) ? `{ [key: string]: ${typeOf(more, deep - 1)} }` : ANY;
  if (names.length > WIDE) return ANY;
  const required = own("required");
  const need = new Set(Array.isArray(required) ? required : []);
  const fixed = `{ ${names.map((n) => `${member(n)}${need.has(n) ? "" : "?"}: ${typeOf((properties as Schema)[n], deep - 1)}`).join("; ")} }`;
  // Other members, when the schema says there are some: an item's own fields, beside its id.
  return more === true || isSchema(more) ? `(${fixed} & { [key: string]: ${typeOf(more, deep - 1)} })` : fixed;
}

/** The declaration of `tools`. `args` or `out` false: every tool's input, or output, is written simply. */
export function declaration(tools: readonly ToolDef[], { args = true, out = true } = {}): string {
  const lines = tools
    .filter((t) => NAME.test(t.name))
    .map((t) => `  ${member(t.name)}(args: ${args ? typeOf(t.inputSchema) : ANY}): Promise<${out && t.outputSchema ? typeOf(t.outputSchema) : "Json"}>;`);
  return `declare const tools: {\n${lines.join("\n")}\n};`;
}

/** What the agent is told of the tool, and how to write a script for it. */
export function describe(tools: readonly ToolDef[], limits: Limits): string {
  const about = [
    "Runs one script that makes many calls to the team's shared memory and returns only what you need. Use it for work across many items: several searches, a search and then each item's links, or many items remembered or retired at once. For one search or one item, call the tool itself.",
    "The script is the body of an async function, in plain JavaScript: use await and return, but no types, import or export. Call tools.name(args) (or tools[\"a-name\"](args)): it gives the tool's answer as parsed JSON, and throws if the call fails or is refused. Return a JSON value. Anything it logs is dropped.",
    `At most ${limits.calls} calls (${limits.together === 1 ? "one at a time" : `${limits.together} at once`}), ${limits.time / 1000} s, and ${limits.output} bytes returned. Each call is recorded as if you had made it yourself.`,
  ].join("\n");
  if (!tools.some((t) => NAME.test(t.name))) return `${about}\nNone of the tools it can call is served now.`;
  const made = [{}, { out: false }, { out: false, args: false }].map((o) => `${about}\nJson is any JSON value.\n${declaration(tools, o)}`);
  return made.find((d) => d.length <= DESCRIPTION_MAX) ?? made.at(-1)!;
}
