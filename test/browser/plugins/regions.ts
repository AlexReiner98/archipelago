/** A frame for a fixture page: the regions `top`, `right`, `left` and `bottom`, each in a div of its own (test/box-browser.test.ts). */
import { h } from "preact";
import type { SlotFill, SlotRead } from "../../../spec/slot.ts";
import type { Context, Plugin } from "../../../runtime/core.ts";

const regions: Plugin = {
  id: "regions",
  inject: ["slot.fill", "slot.read"],
  apply(ctx: Context) {
    const { Slot } = ctx.get<SlotRead>("slot.read");
    ctx.get<SlotFill>("slot.fill").fill({ slot: "root", name: "regions", view: () => h("div", null, h("div", { id: "top" }, h(Slot, { name: "top" })), h("div", { id: "right" }, h(Slot, { name: "right" })), h("div", { id: "left" }, h(Slot, { name: "left" })), h("div", { id: "bottom" }, h(Slot, { name: "bottom" }))) });
  },
};

export default regions;
