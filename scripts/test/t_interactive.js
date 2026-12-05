// Lists the blocks whose scripts take a tap (an `interact` handler), minus those reached only with certain items
// (lib/blocks.js onItemTap): tools/bds.py writes it to tools/interactive_blocks.txt for the converter.
import { test } from "./registry.js";
import { handlers, itemTaps } from "../lib/blocks.js";
test("interactive_list", async () => {
  const names = [...handlers].filter(([t, h]) => h.interact && !itemTaps.has(t) && t.startsWith("nookworks:")).map(([t]) => t.slice(10));
  console.warn(`[nookworks-test] INTERACTIVE ${names.sort().join(" ")}`);
});
