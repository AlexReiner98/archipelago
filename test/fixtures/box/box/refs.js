// A box that declares `links` (spec/box.md, edition 30): a link it shows opens in a new tab when the person clicks it.
import { call } from "/@box/frame.js";
import { showLink } from "./link.js";

await showLink("refs");
await call("graph.read", "get", [["linked", "refs"]]);
