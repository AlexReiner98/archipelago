/**
 * The recall test's plugin with declared actions (scripts/recall-test.ts,
 * #129): a made-up team's release desk. Its actions are what an agent
 * should find through `recall` and run with `do`; their names are nowhere
 * in a tool's description or in the standing note.
 *
 * - `releases.oncall` (read only): who is on call for a service this week.
 * - `releases.freeze`: freezes a service's deploys until a date.
 * - `releases.lift_freeze` (destructive): agents may not; only the on-call lead does.
 * - `releases.book_staging`: books the shared staging environment for a window.
 * - `releases.cancel_staging` (destructive): cancels a booking.
 *
 * A plugin folder (runtime/folders.ts): loaded with `--plugins` or
 * ARCHIPELAGO_PLUGINS. Its imports are types only, so it needs no
 * node_modules of its own. Every name in it is made up.
 */
import type { ActionContext, ActionGuard, ActionRegister, GuardCall, HintedActionDef, MayCall } from "../../spec/action.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

export const SERVICES = ["billing", "payments", "search", "web"];
/** Who is on call this week, by service. */
export const ONCALL: Record<string, string> = { billing: "pat@example.org", payments: "lee@example.org", search: "kim@example.org", web: "robin@example.org" };

const service = { type: "string", enum: SERVICES, description: "The service." };
/** A refusal the action plugin reads (`refusal` on the error), without the spec's class at runtime. */
const refuse = (code: string, message: string): never => {
  throw Object.assign(new Error(message), { refusal: { code, message, by: { plugin: "releases" } } });
};
const LEAD_ONLY = "Only the on-call lead lifts a deploy freeze: ask them to.";

const ACTIONS: HintedActionDef<any, any>[] = [
  {
    name: "releases.oncall",
    title: "Who is on call for a service this week",
    doc: "The person on call for a service now, and until when; page them through the incident channel.",
    readOnly: true,
    input: { type: "object", properties: { service }, required: ["service"], additionalProperties: false },
    async run(input: { service: string }) {
      return { service: input.service, on_call: ONCALL[input.service]!, until: "Monday 09:00" };
    },
  },
  {
    name: "releases.freeze",
    title: "Freeze a service's deploys until a date",
    doc: "No deploy of the service goes out until the date, inclusive. Say why: an audit, an incident, a launch.",
    input: {
      type: "object",
      properties: { service, until: { type: "string", format: "date", description: "The last frozen day, YYYY-MM-DD." }, why: { type: "string" } },
      required: ["service", "until", "why"],
      additionalProperties: false,
    },
    async run(input: { service: string; until: string; why: string }, call: ActionContext) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.until)) refuse("releases.date", "until is a date, YYYY-MM-DD.");
      const { id } = await call.call<{ id: string }>("items.create", {
        type: "record",
        title: `Deploy freeze: ${input.service} until ${input.until}`,
        fields: { note: input.why },
      });
      return { id, service: input.service, until: input.until };
    },
  },
  {
    name: "releases.lift_freeze",
    title: "Lift a deploy freeze",
    doc: "Ends a freeze before its date.",
    destructive: true,
    input: { type: "object", properties: { id: { type: "string", description: "The freeze's item." } }, required: ["id"], additionalProperties: false },
    async run(input: { id: string }, call: ActionContext) {
      await call.call("items.set", { id: input.id, fields: { status: "superseded" } });
      return { id: input.id, lifted: true };
    },
  },
  {
    name: "releases.book_staging",
    title: "Book the shared staging environment",
    doc: "Holds staging for a window, so no one else deploys to it then. One booking at a time; say what it is for.",
    input: {
      type: "object",
      properties: {
        from: { type: "string", format: "date-time", description: "Start, ISO 8601." },
        to: { type: "string", format: "date-time", description: "End, ISO 8601." },
        purpose: { type: "string" },
      },
      required: ["from", "to", "purpose"],
      additionalProperties: false,
    },
    async run(input: { from: string; to: string; purpose: string }, call: ActionContext) {
      if (Number.isNaN(Date.parse(input.from)) || Number.isNaN(Date.parse(input.to))) refuse("releases.time", "from and to are ISO 8601 times: 2026-12-08T13:00:00Z.");
      if (Date.parse(input.to) <= Date.parse(input.from)) refuse("releases.time", "to comes after from.");
      const { id } = await call.call<{ id: string }>("items.create", {
        type: "record",
        title: `Staging booked ${input.from} to ${input.to}`,
        fields: { note: input.purpose },
      });
      return { id, from: input.from, to: input.to };
    },
  },
  {
    name: "releases.cancel_staging",
    title: "Cancel a staging booking",
    doc: "Frees staging again: the booking's item is retired.",
    destructive: true,
    input: { type: "object", properties: { id: { type: "string", description: "The booking's item." }, reason: { type: "string" } }, required: ["id"], additionalProperties: false },
    async run(input: { id: string }, call: ActionContext) {
      await call.call("items.set", { id: input.id, fields: { status: "superseded" } });
      return { id: input.id, cancelled: true };
    },
  },
];

const releases: Plugin = {
  id: "releases",
  about: "The recall test's release desk: on call, deploy freezes, staging bookings.",
  inject: ["action.register", "action.guard"],
  apply(ctx: Context) {
    const reg = ctx.get<ActionRegister>("action.register");
    for (const a of ACTIONS) reg.register(a);
    // An agent may not lift a freeze: `do` is refused, and `recall` says so before it is tried.
    const agentLifts = (c: GuardCall | MayCall) => c.action === "releases.lift_freeze" && c.caller.actor?.kind === "agent";
    ctx.get<ActionGuard>("action.guard").guard(
      (c) => {
        if (agentLifts(c)) refuse("releases.lead", LEAD_ONLY);
      },
      (c) => (agentLifts(c) ? { may: false, why: LEAD_ONLY } : undefined),
    );
  },
};

export default releases;
