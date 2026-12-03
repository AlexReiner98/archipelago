/** A frame for a fixture page: the region `right`, in a div of its own (test/box-browser.test.ts). */
import { h } from "preact";
import type { SlotFill, SlotRead } from "../../../spec/slot.ts";
import type { Context, Plugin } from "../../../runtime/core.ts";

const regions: Plugin = {
  id: "regions",
  inject: ["slot.fill", "slot.read"],
  apply(ctx: Context) {
    const { Slot } = ctx.get<SlotRead>("slot.read");
    ctx.get<SlotFill>("slot.fill").fill({ slot: "root", name: "regions", view: () => h("div", { id: "right" }, h(Slot, { name: "right" })) });
  },
};

export default regions;
