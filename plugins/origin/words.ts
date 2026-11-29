/** What the page says of an item's origin: what is known, and no more. Pure. */
import type { Origin } from "./index.ts";

const WHY: Record<NonNullable<Origin["why"]>, string> = {
  journal_limit: "Not looked for: too many changes have touched this item.",
  journal_missing: "The change that first made this isn't in the journal.",
  no_journal: "There is no journal to look in: the history plugin is off.",
};

/** What the answer isn't. A copy's change says when it came here, not where it was made. */
export const limit = (o: Origin): string =>
  o.state === "copied" ? "This is when it was copied here, not where it was first made or what it's based on." : "This is where it was made, not what it's based on.";

export function words(o: Origin): string {
  if (o.state === "unknown") return WHY[o.why ?? "journal_missing"];
  if (o.state === "call") return `Told in its run: the call is event ${o.call!.seq}.`;
  if (o.state === "copied") return "Copied from elsewhere. The original run wasn't saved with this copy.";
  if (o.state === "other") return `Made with ${o.made!.action}${o.run ? "" : ", outside any run"}.`;
  const { events, whole } = o.read!;
  if (!events) return "Told in a run with no saved events here.";
  return whole ? `Told in a run, but none of the run's ${events} saved events is its call.` : `Told in a run. Its call isn't in the run's first ${events} events, and the rest weren't read.`;
}
