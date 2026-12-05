// Cross-area checks: names shown for items, the block-data cache, and probes of what the stable API offers.
import * as mc from "@minecraft/server";
import * as ui from "@minecraft/server-ui";
import { test } from "./registry.js";
import { itemName } from "../lib/util.js";
import * as store from "../lib/store.js";
import { DATA } from "../generated/data.js";

test("cross_item_name", async (t) => {
  // ours: the key the converter gave its block or item (a block's own item is named by the block)
  for (const [id, key] of Object.entries(DATA.nameKeys)) t.eq(itemName(`nookworks:${id}`), { translate: key }, id);
  // turned planks and slabs are called what the plain ones are (Java: the vanilla block's name)
  t.eq(itemName("nookworks:turned_oak_planks"), { translate: "tile.planks.oak.name" });
  t.eq(itemName("nookworks:turned_cherry_slab"), { translate: "tile.cherry_slab.name" });
  t.eq(itemName("nookworks:turned_dawnwood_planks"), { translate: "block.nookworks.dawnwood_planks" });
  t.eq(itemName("nookworks:hung_sweet_berries"), { translate: "item.sweet_berries.name" });
  // vanilla: Bedrock's own key, not a made-up "item.minecraft.*" one
  t.check(/^tile\..*\.name$/.test(itemName("minecraft:stone").translate), "stone " + JSON.stringify(itemName("minecraft:stone")));
  t.check(/^item\..*\.name$/.test(itemName("minecraft:diamond").translate), "diamond " + JSON.stringify(itemName("minecraft:diamond")));
  t.eq(itemName("othermod:thing"), { text: "othermod:thing" });
});

test("cross_store_prune", async (t) => {
  for (let i = 0; i < 50; i++) store.getKey(`cross|empty${i}`);
  const d = store.getKey("cross|data", { v: 1 });
  t.check(store.prune(0) >= 50, "the empty answers are forgotten");
  t.check(store.getKey("cross|data") === d, "data kept (the same object, so a pending write still lands)");
  store.removeKey("cross|data");
  t.eq(store.getKey("cross|data"), undefined);
});

test("cross_store_big", async (t) => {
  // past one property's 32767 characters, and back to a short one (the parts left over go)
  const long = JSON.stringify(Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`${i},64,${-i}`, "minecraft:oak_planks"])));
  t.check(long.length > 70000, "long enough for three parts");
  try {
    store.setBig("cross|big", long);
    t.eq(store.getBig("cross|big"), long, "read back whole");
    store.setBig("cross|big", "{}");
    t.eq(store.getBig("cross|big"), "{}");
    t.eq(mc.world.getDynamicProperty("cross|big#1"), undefined, "old parts cleared");
    store.setBig("cross|big", "");
    t.eq(store.getBig("cross|big"), undefined);
  } finally {
    for (const k of ["cross|big", "cross|big#1", "cross|big#2", "cross|big#3"]) mc.world.setDynamicProperty(k, undefined);
  }
});

// ---- probes: printed to the log (.cache/bds_last.log), read by the review
const walk = (o) => {
  const names = new Set();
  for (let p = o; p && p !== Object.prototype && p !== Function.prototype; p = Object.getPrototypeOf(p))
    for (const n of Object.getOwnPropertyNames(p)) if (n !== "constructor") names.add(n);
  return [...names].sort();
};
test("cross_api_probe", async (t) => {
  const out = [];
  for (const [modName, mod] of [["server", mc], ["server-ui", ui]])
    for (const [k, v] of Object.entries(mod)) {
      if (typeof v === "function") out.push(`${modName}.${k}: ${[...walk(v.prototype ?? {}), ...Object.getOwnPropertyNames(v).filter((n) => !["length", "name", "prototype"].includes(n)).map((n) => "static." + n)].join(",")}`);
      else if (v && typeof v === "object") out.push(`${modName}.${k}: ${[...new Set([...Object.keys(v), ...walk(v)])].join(",")}`);
      else out.push(`${modName}.${k}: =${v}`);
    }
  for (const [k, v] of [["world.beforeEvents", mc.world.beforeEvents], ["world.afterEvents", mc.world.afterEvents], ["system.beforeEvents", mc.system.beforeEvents], ["system.afterEvents", mc.system.afterEvents]])
    out.push(`${k}: ${walk(v).join(",")}`);
  for (const line of out) console.warn(`[nookworks-test] API ${line}`);
  t.check(out.length > 100, "exports listed");
});

test("cross_dynprop_probe", async (t) => {
  const res = [];
  for (const n of [32767, 32768, 40000]) {
    try {
      mc.world.setDynamicProperty("cross|big", "x".repeat(n));
      res.push(`${n}:${mc.world.getDynamicProperty("cross|big")?.length}`);
    } catch (e) {
      res.push(`${n}:throws ${String(e).slice(0, 80)}`);
    }
  }
  mc.world.setDynamicProperty("cross|big", undefined);
  let key;
  try {
    key = new mc.ItemStack("nookworks:rope", 1).localizationKey;
  } catch (e) {
    key = "throws " + e;
  }
  console.warn(`[nookworks-test] PROBE dynprop ${res.join(" ")} | rope localizationKey=${key}`);
});
