/** Used by both halves: a page that shows two different labels would be running two versions. */
export const LABEL = "Tally";
export const STEP = 1;

/** The item the count is kept on, in its note. */
export const ITEM = "tally_count";

export interface Now {
  label: string;
  count: number;
}

/** `tally.now`, which the server half serves to the page. */
export interface TallyNow {
  read(): Promise<Now>;
  watch(on: (now: Now) => void): () => unknown;
}
