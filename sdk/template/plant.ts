/** What both sides of the plugin know. */

/** The type of item a plant is. */
export const PLANT = "my_plugin_plant";

/** After this many days without water, a plant needs it. */
export const DAYS = 7;

/** Whether a plant last watered then needs water now. */
export const thirsty = (wateredAt: unknown, now = Date.now()): boolean => {
  const at = Date.parse(String(wateredAt));
  return !Number.isFinite(at) || now - at > DAYS * 86_400_000;
};

/** When a plant was last watered, in words: "today", "yesterday", "3 days ago". */
export const ago = (wateredAt: unknown, now = Date.now()): string => {
  const at = Date.parse(String(wateredAt));
  if (!Number.isFinite(at)) return "never";
  const days = Math.floor((now - at) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};
