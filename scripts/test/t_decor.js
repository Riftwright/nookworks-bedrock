// Decor tests (docs/spec/decor.md, tools.md §3, misc.md D7 D10): the logic under the clicks.
import { test } from "./registry.js";
import { ItemStack, world, system, BlockPermutation } from "@minecraft/server";
import * as mc from "@minecraft/server";

test("decor_probe_api", async (t) => {
  const out = [];
  const tryIt = (label, fn) => {
    try {
      out.push(`${label}=${JSON.stringify(fn())}`);
    } catch (e) {
      out.push(`${label}!${e}`);
    }
  };
  tryIt("weather", () => t.dim.getWeather?.());
  tryIt("topmost", () => t.dim.getTopmostBlock?.({ x: t.base.x, z: t.base.z })?.typeId);
  tryIt("absTime", () => typeof world.getAbsoluteTime);
  tryIt("rawLore", () => {
    const s = new ItemStack("nookworks:cut_flower_poppy", 1);
    s.setLore([{ rawtext: [{ translate: "tooltip.nookworks.cut_flower.cut_1" }] }, "§r§1§0§5"]);
    return [s.getLore(), typeof s.getRawLore, s.getRawLore?.()];
  });
  tryIt("loreStacks", () => {
    const a = new ItemStack("nookworks:cut_flower_poppy", 1);
    a.setLore(["§r§1"]);
    return [a.isStackableWith(new ItemStack("nookworks:cut_flower_poppy", 1)), a.isStackableWith(a.clone())];
  });
  tryIt("potionComp", () => {
    const s = new ItemStack("minecraft:potion", 1);
    const c = s.getComponent("minecraft:potion");
    return [!!c, c?.potionEffectType?.id, c?.potionLiquidType?.id];
  });
  tryIt("Potions", () => [typeof mc.Potions, typeof ItemStack.createPotion]);
  tryIt("flowers", () => {
    const ids = ["dandelion", "poppy", "blue_orchid", "allium", "azure_bluet", "red_tulip", "oxeye_daisy", "cornflower",
      "lily_of_the_valley", "wither_rose", "torchflower", "open_eyeblossom", "closed_eyeblossom", "golden_dandelion",
      "sunflower", "lilac", "peony", "rose_bush", "pitcher_plant", "azalea_leaves_flowered", "cherry_leaves",
      "flowering_azalea", "mangrove_propagule", "pink_petals", "wildflowers", "chorus_flower", "spore_blossom",
      "cactus_flower", "yellow_flower", "red_flower", "double_plant"];
    return ids.map((i) => {
      try {
        return `${i}:${JSON.stringify(BlockPermutation.resolve("minecraft:" + i).getAllStates())}`;
      } catch {
        return `${i}:NO`;
      }
    });
  });
  tryIt("waterlog", () => {
    const b = t.set(0, 1, 0, "nookworks:gas_lamp");
    return [typeof b.isWaterlogged, typeof b.setWaterlogged];
  });
  tryIt("viewDir", () => typeof mc.Player.prototype.getViewDirection);
  tryIt("ray", () => typeof t.dim.getBlockFromRay);
  tryIt("potions", () => [Object.getOwnPropertyNames(mc.Potions), mc.Potions.getAllDeliveryTypes?.().map((x) => x.id),
    mc.Potions.getAllEffectTypes?.().slice(0, 4).map((x) => x.id)]);
  tryIt("potionResolve", () => {
    const s = mc.Potions.resolve("minecraft:healing", "ThrownSplash");
    const c = s.getComponent("minecraft:potion");
    return [s.typeId, c?.potionEffectType?.id, c?.potionLiquidType?.id];
  });
  tryIt("flowerIds", () => ["poppy", "red_flower", "dandelion", "sunflower", "azalea_leaves_flowered", "pink_petals"].map((i) => {
    t.set(0, 0, 1, "minecraft:grass_block");
    const b = t.set(0, 1, 1, "minecraft:" + i);
    return `${i}>${b.typeId}:${JSON.stringify(b.permutation.getAllStates())}`;
  }));
  tryIt("weatherEv", () => [typeof world.afterEvents.weatherChange, typeof t.dim.getSkyLightLevel, typeof t.dim.getLightLevel]);
  tryIt("breakBefore", () => typeof world.beforeEvents.playerBreakBlock);
  tryIt("rideable", () => {
    const e = t.dim.spawnEntity("nookworks:seat", { x: t.base.x + 0.5, y: t.base.y + 3, z: t.base.z + 0.5 });
    const r = e.getComponent("minecraft:rideable");
    const out = [!!r, typeof r?.addRider, typeof r?.getRiders, typeof r?.ejectRiders];
    e.remove();
    return out;
  });
  tryIt("tags", () => ["oak_leaves", "web", "white_wool", "vine", "cherry_leaves", "azalea_leaves_flowered", "pumpkin", "beehive"].map((i) => {
    try {
      const b = t.set(2, 1, 1, "minecraft:" + i);
      return `${i}>${b.typeId}:${b.getTags().join(",")}`;
    } catch (e) {
      return `${i}!${e}`;
    }
  }));
  tryIt("enchSlot", () => {
    const s = new ItemStack("nookworks:wool_shears", 1);
    const c = s.getComponent("minecraft:enchantable");
    return [!!c, !!s.getComponent("minecraft:durability"), s.getTags()];
  });
  console.warn("[nookworks-test] PROBE decor " + out.join(" | "));
});

// ---- the logic under the clicks
import * as V from "../features/vases.js";
import * as F from "../features/flowers.js";
import * as D from "../features/decor.js";
import * as S from "../features/seats.js";
import * as C from "../features/crops.js";
import * as store from "../lib/store.js";
import { handlers } from "../lib/blocks.js";
const sleepT = (n) => new Promise((r) => system.runTimeout(r, n));

test("decor_vase_slots", async (t) => {
  const P = "nookworks:cut_flower_poppy";
  const s = [null, null];
  t.eq(V.put(s, 0, { id: P }, 90, 1000, "dry"), null, "nothing stood there");
  t.check(!V.withered(s[0], 1000 + V.LIFE - 1, "dry"), "fresh a day");
  t.check(V.withered(s[0], 1000 + V.LIFE, "dry"), "wilted after a day dry");
  t.check(!V.withered(s[0], 1000 + V.LIFE * 5, "water"), "water keeps it");
  t.eq(V.shownOf(s[0], 1000 + V.LIFE, "dry").id, "nookworks:dead_twig", "a twig shown");
  // taken out of a dry vessel half a day on: half a day left, to the minute
  const half = V.take([{ ...s[0] }], 0, 1000 + 12000, "dry");
  t.eq(half.fresh, 12000, "half its day left");
  // in water it gets its day back
  t.eq(V.take([{ ...s[0] }], 0, 1000 + 99999, "water").fresh, V.LIFE, "a day again");
  // put into spoiling (a potion, oil): a twig at once
  const sp = [null];
  V.put(sp, 0, { id: P }, 0, 0, "spoils");
  t.eq(sp[0].id, "nookworks:dead_twig", "spoils at once");
  // rewater: dry for 6000, then water: fresh again from then
  const r = [null];
  V.put(r, 0, { id: P }, 0, 0, "dry");
  V.rewater(r, 0, 6000, "dry", "water");
  t.eq([r[0].fresh, r[0].since], [V.LIFE, 6000], "watered");
  V.rewater(r, 0, 7000, "water", "dry");
  t.eq([r[0].fresh, r[0].since], [V.LIFE, 7000], "emptied: a day from now");
  // stems cut back twice at most
  t.check(V.cutBack(r, 0) && V.cutBack(r, 0) && !V.cutBack(r, 0), "two cuts");
  t.eq(r[0].stem, 2, "stem 2");
  // the same flower: stem counts, freshness not
  t.check(V.same({ id: P, stem: 1, fresh: 3 }, { id: P, stem: 1, fresh: 9 }) && !V.same({ id: P, stem: 1 }, { id: P, stem: 0 }), "same");
  // wonder: another kind, stem and turn kept
  const w = [{ id: P, stem: 1, fresh: 5, turn: 33, since: 0 }];
  t.check(V.wonder(w, 0, 500, () => 0.5), "a wonder");
  t.check(w[0].id !== P && V.isCut(w[0].id) && w[0].stem === 1 && w[0].turn === 33 && w[0].fresh === V.LIFE, "wondered " + JSON.stringify(w[0]));
  t.check(V.allFlowers().length >= 30, "flowers " + V.allFlowers().length);
});

test("decor_vase_lore", async (t) => {
  const v = { id: "nookworks:cut_flower_peony", stem: 1, fresh: 6000 };
  const e = V.entryOf(V.stackOf(v));
  t.eq([e.id, e.stem, e.fresh], [v.id, 1, 6000], "kept on the item");
  const plain = V.stackOf({ id: v.id, stem: 0, fresh: V.LIFE });
  t.check(plain.isStackableWith(new ItemStack(v.id, 1)), "a fresh whole one stacks with new ones");
  t.eq(V.entryOf(new ItemStack(v.id, 1)).fresh, V.LIFE, "new is fresh");
});

test("decor_vase_pick", async (t) => {
  const spots = V.AT.slice(0, 4);
  t.eq(V.pick({ x: 4, y: 1, z: 12 }, spots, 4.5, [null, null, null, null]), 2, "nearest bottle");
  t.eq(V.pick({ x: 12, y: 1, z: 4 }, spots, 4.5, [null, null, null, null]), 1, "nearest bottle 2");
  // spots of tableware turn with the block
  t.eq(V.tablewareSpots("nookworks:mug", 1, "east"), [[8, 8]], "one in the middle");
  t.eq(V.tablewareSpots("nookworks:wine_glass", 2, "south"), [[10.5, 8.5], [5.5, 7.5]], "turned");
});

test("decor_bottles", async (t) => {
  const floor = t.set(0, 0, 0, "minecraft:stone");
  const at = V.placeFor(floor, "Up");
  t.check(at && at.isAir, "room on top");
  t.check(V.setDown(at, null, new ItemStack("minecraft:glass_bottle", 1)), "set down");
  const b = t.block(0, 1, 0);
  t.eq(b.typeId, "nookworks:placed_bottles", "a block of bottles");
  t.eq([b.permutation.getState("nookworks:bottles"), b.permutation.getState("nookworks:filled_0")], [1, false], "one empty");
  V.setDown(b, null, new ItemStack("minecraft:honey_bottle", 1));
  V.setDown(t.block(0, 1, 0), null, new ItemStack("minecraft:experience_bottle", 1));
  const b2 = t.block(0, 1, 0);
  t.eq([b2.permutation.getState("nookworks:bottles"), b2.permutation.getState("nookworks:filled_1"), b2.permutation.getState("nookworks:lit")], [3, true, true], "three, honey filled, experience glows");
  const v = V.vesselOf(b2);
  t.eq([v.water(0), v.water(1), v.water(2)], ["dry", "spoils", "wonder"], "waters");
  // a flower in the glass bottle: drawn
  V.put(v.vases, 0, { id: "nookworks:cut_flower_poppy" }, 0, V.now(), v.water(0));
  V.refresh(v);
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:flower_0"), true, "flower state");
  await sleepT(2);
  const drawn = t.dim.getEntities({ type: V.FLOWER_ENTITY, location: t.block(0, 1, 0).center(), maxDistance: 1 });
  t.eq(drawn.length, 1, "one flower drawn");
  t.eq([typeof drawn[0]?.getProperty("nookworks:look"), typeof drawn[0]?.getProperty("nookworks:lean_x")], ["number", "number"], "drawn with its look and lean");
  t.check(V.placeFor(t.block(0, 1, 0), "North") !== null, "a fourth fits");
  // a potion is kept with its kind
  const rec = V.bottleRecord(new ItemStack("minecraft:potion", 1));
  t.eq(V.bottleWater(rec), "water", "a water bottle waters");
  const back = V.bottleStack({ id: "minecraft:splash_potion", potion: "minecraft:healing" });
  t.eq([back.typeId, back.getComponent("minecraft:potion")?.potionEffectType?.id], ["minecraft:splash_potion", "minecraft:healing"], "a potion given back as it was");
  // all taken: gone
  const w = V.vesselOf(t.block(0, 1, 0));
  w.bottles = [];
  w.vases = [];
  w.count = 0;
  V.refresh(w);
  t.check(t.block(0, 1, 0).isAir, "none left: no block");
  await sleepT(1);
  t.eq(t.dim.getEntities({ type: V.FLOWER_ENTITY, location: t.block(0, 1, 0).center(), maxDistance: 1 }).length, 0, "no flower left drawn");
});

test("decor_tableware", async (t) => {
  t.set(0, 0, 0, "minecraft:stone");
  const g = t.set(0, 1, 0, "nookworks:wine_glass", { "nookworks:count": 2 });
  let v = V.vesselOf(g);
  t.eq([v.count, v.rim, v.water(0)], [2, 7, "dry"], "two dry glasses");
  g.setPermutation(g.permutation.withState("nookworks:drink_1", "water"));
  v = V.vesselOf(t.block(0, 1, 0));
  t.eq(v.water(1), "water", "water in the second");
  t.eq(V.vesselOf(t.set(2, 1, 0, "nookworks:mug")).rim, 5, "a mug's rim");
});

test("decor_oil_lamp", async (t) => {
  t.set(0, 0, 0, "minecraft:stone");
  const l = t.set(0, 1, 0, "nookworks:oil_lamp", { "nookworks:oil": 2 });
  t.check(D.oilLampPour(l), "two halves more");
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:oil"), 4, "full");
  t.check(!D.oilLampPour(t.block(0, 1, 0)), "no room");
  t.check(D.oilLampLight(t.block(0, 1, 0)), "lit");
  D.oilLampBurn(t.block(0, 1, 0), 5990);
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:oil"), 4, "not yet a half");
  D.oilLampBurn(t.block(0, 1, 0), 10);
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:oil"), 3, "a half burnt");
  D.oilLampBurn(t.block(0, 1, 0), 18000);
  t.eq([t.block(0, 1, 0).permutation.getState("nookworks:oil"), t.block(0, 1, 0).permutation.getState("nookworks:lit")], [0, false], "dry and out");
  t.check(!D.oilLampLight(t.block(0, 1, 0)), "a dry wick does not light");
  const s = D.oilLampItem(3, 4);
  t.eq(D.oilOfItem(s), { oil: 3, burnt: 4 }, "the item keeps its oil");
});

test("decor_gas_lamp", async (t) => {
  t.set(0, 0, 0, "minecraft:stone");
  const g = t.set(0, 1, 0, "nookworks:gas_lamp");
  t.eq(g.permutation.getState("nookworks:lit"), true, "set down lit");
  D.gasLampToggle(t.block(0, 1, 0));
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:lit"), false, "a click puts it out");
  D.gasLampSignal(t.block(0, 1, 0));
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:lit"), false, "no change, no switch");
  t.set(1, 1, 0, "minecraft:redstone_block");
  await sleepT(2);
  D.gasLampSignal(t.block(0, 1, 0));
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:lit"), true, "a signal coming lights it");
  t.set(1, 1, 0, "minecraft:air");
  await sleepT(2);
  D.gasLampSignal(t.block(0, 1, 0));
  t.eq(t.block(0, 1, 0).permutation.getState("nookworks:lit"), false, "a signal going puts it out");
  t.eq([D.chimeChance(true, false, false), D.chimeChance(true, true, false), D.chimeChance(true, true, true), D.chimeChance(false, false, false)],
    [1 / 300, 1 / 120, 1 / 50, 1 / 1200], "chime chances");
});

test("decor_cut_flowers", async (t) => {
  t.set(0, 0, 0, "minecraft:grass_block");
  const p = t.set(0, 1, 0, "minecraft:poppy");
  t.eq(F.flowerOf(p), "poppy", "a poppy");
  t.eq(F.left(p), 1, "one to give");
  t.check(F.cut(p, "Up"), "cut");
  await sleepT(1);
  t.check(t.block(0, 1, 0).isAir, "the last cut takes it");
  const got = t.dim.getEntities({ type: "minecraft:item", location: t.block(0, 1, 0).center(), maxDistance: 2 })
    .map((e) => e.getComponent("minecraft:item").itemStack.typeId);
  t.eq(got, ["nookworks:cut_flower_poppy"], "a cut poppy and nothing else");
  // a rose bush gives four, from either half, and grows them back
  t.set(2, 0, 0, "minecraft:grass_block");
  const lower = t.set(2, 1, 0, "minecraft:rose_bush");
  const upper = t.set(2, 2, 0, "minecraft:rose_bush", { upper_block_bit: true });
  t.eq([F.flowerOf(lower), F.flowerOf(F.rootOf(upper)), F.left(upper)], ["rose_bush", "rose_bush", 4], "a rose bush " + upper.typeId);
  F.cut(t.block(2, 2, 0), "North");
  F.cut(t.block(2, 1, 0), "North");
  F.cut(t.block(2, 1, 0), "North");
  t.eq(F.left(t.block(2, 1, 0)), 1, "one left");
  t.check(F.everCut(t.block(2, 2, 0)), "cut from");
  F.keep(t.block(2, 1, 0), { kind: "rose_bush", left: 1, at: V.now() - 2 * F.REGROW - 100 });
  t.eq(F.left(t.block(2, 1, 0)), 3, "two grown back");
  t.eq(F.grown({ kind: "x", left: 1, at: 0 }, 4, 2 * F.REGROW + 100), { kind: "x", left: 3, at: 2 * F.REGROW }, "what grew toward the next kept");
  F.keep(t.block(2, 1, 0), { kind: "rose_bush", left: 1, at: V.now() });
  F.cut(t.block(2, 1, 0), "North");
  await sleepT(2);
  t.check(t.block(2, 1, 0).isAir && t.block(2, 2, 0).isAir, "both halves gone");
  t.eq(t.dim.getEntities({ type: "minecraft:item", location: t.block(2, 1, 0).center(), maxDistance: 1.5 })
    .filter((e) => e.getComponent("minecraft:item").itemStack.typeId === "minecraft:rose_bush").length, 0, "no bush dropped");
  // a bed gives one a cluster
  t.set(4, 0, 0, "minecraft:grass_block");
  const bed = t.set(4, 1, 0, "minecraft:pink_petals", { growth: 2 });
  t.eq(F.left(bed), 3, "three clusters");
  F.cut(bed, "Up");
  t.eq(t.block(4, 1, 0).permutation.getState("growth"), 1, "one fewer");
  // leaves give two and stay
  const leaves = t.set(6, 3, 0, "minecraft:cherry_leaves");
  t.check(F.cut(leaves, "Down") && F.cut(t.block(6, 3, 0), "Down") && !F.cut(t.block(6, 3, 0), "Down"), "two sprigs");
  t.eq(t.block(6, 3, 0).typeId, "minecraft:cherry_leaves", "still leaves");
  t.eq([F.bonus(0, () => 0), F.bonus(2, () => 0), F.bonus(3, () => 0.5)], [1, 3, 0], "wool more");
  F.keep(t.block(6, 3, 0), null);
});

test("decor_seats_planters", async (t) => {
  t.eq([S.usualHeight("nookworks:oak_chair"), S.usualHeight("nookworks:oak_stool"), S.usualHeight("nookworks:oak_bench")], [0.42, 0.295, 0.295], "heights");
  t.eq(S.seatHeight(0.42, Infinity, 0), 0.42, "open above");
  t.check(Math.abs(S.seatHeight(0.42, 1.5, 0) - 0.28) < 1e-9, "under a top slab: 0.28");
  t.eq(S.seatHeight(0.42, 1, 0), -1, "under a block: no");
  t.set(0, 6, 0, "minecraft:stone");
  const pl = t.set(0, 5, 0, "nookworks:hanging_planter_green");
  t.check(C.growPlanter(pl) && C.growPlanter(t.block(0, 5, 0)) && C.growPlanter(t.block(0, 5, 0)) && !C.growPlanter(t.block(0, 5, 0)), "three strands");
  t.eq([t.block(0, 4, 0).permutation.getState("nookworks:tip"), t.block(0, 2, 0).permutation.getState("nookworks:tip")], [false, true], "the tip at the end");
  t.block(0, 5, 0).setPermutation(t.block(0, 5, 0).permutation.withState("nookworks:trimmed", true));
  t.block(0, 2, 0).setType("minecraft:air");
  for (let i = 0; i < 50; i++) handlers.get("nookworks:hanging_planter_green").randomTick({ block: t.block(0, 5, 0) });
  t.check(t.block(0, 2, 0).isAir, "trimmed: grows no further");
  t.set(0, 6, 0, "minecraft:air");
  t.tick(0, 5, 0);
  await sleepT(2);
  t.check(t.block(0, 5, 0).isAir && t.block(0, 4, 0).isAir && t.block(0, 3, 0).isAir, "nothing holds it: it falls, strands too");
});

import { standBook, endOfRow } from "../features/decor2.js";
test("decor_book_rows", async (t) => {
  for (let x = -3; x <= 1; x++) t.set(x, 0, 0, "minecraft:stone");
  const end = t.set(0, 1, 0, "nookworks:bookend", { "minecraft:cardinal_direction": "north", "nookworks:hinge": "left" });
  for (let i = 0; i < 6; i++) t.check(standBook(t.block(0, 1, 0), null, new ItemStack("minecraft:book", 1)), "book " + i);
  t.eq(t.block(-1, 1, 0).typeId, "nookworks:book_row", "the sixth goes on into a row");
  t.eq(endOfRow(end).location.x, t.at(-1, 1, 0).x, "the row's end");
  t.eq(store.get(t.block(-1, 1, 0)).books.length, 1, "one in the row");
});

test("decor_shears_equipment", async (t) => {
  const horse = t.dim.spawnEntity("minecraft:horse", t.at(2, 1, 2));
  for (const ev of ["minecraft:on_tame", "minecraft:on_tamed"]) {
    try {
      horse.triggerEvent(ev);
    } catch {}
  }
  try {
    horse.getComponent("minecraft:tamemount")?.tame(true);
  } catch {}
  await sleepT(2);
  const c = horse.getComponent("minecraft:inventory")?.container;
  t.check(!!c, "a tame horse has its inventory");
  c.setItem(0, new ItemStack("minecraft:saddle", 1));
  c.setItem(1, new ItemStack("minecraft:iron_horse_armor", 1));
  await sleepT(2);
  let off = F.equipmentOff(horse);
  t.eq([off?.slot, off?.stack.typeId], [1, "minecraft:iron_horse_armor"], "the armour first");
  F.takeOff(horse, off);
  off = F.equipmentOff(horse);
  t.eq([off?.slot, off?.stack.typeId], [0, "minecraft:saddle"], "then the saddle");
  F.takeOff(horse, off);
  await sleepT(2);
  t.check(!horse.getComponent("minecraft:is_saddled") && F.equipmentOff(horse) === null, "bare");
  const pig = t.dim.spawnEntity("minecraft:pig", t.at(5, 1, 2));
  t.eq(F.equipmentOff(pig), null, "a pig with no saddle");
  pig.triggerEvent("minecraft:on_saddled");
  await sleepT(1);
  off = F.equipmentOff(pig);
  t.eq(off?.event, "minecraft:on_unsaddled", "a saddled pig");
  F.takeOff(pig, off);
  await sleepT(1);
  t.check(!pig.getComponent("minecraft:is_saddled"), "its saddle off");
  const drops = t.dim.getEntities({ type: "minecraft:item", location: t.at(3, 2, 2), maxDistance: 6 }).map((e) => e.getComponent("minecraft:item").itemStack.typeId).sort();
  t.eq(drops, ["minecraft:iron_horse_armor", "minecraft:saddle", "minecraft:saddle"], "dropped where they were");
});

import * as Vent from "../features/ventilation.js";
test("decor_ventilation", async (t) => {
  const fire = (x, y, z) => t.set(x, y, z, "minecraft:campfire", { extinguished: false });
  const key = (p) => [p.x, p.y, p.z].map((n) => Math.round(n * 100) / 100);
  const intake = (x, y, z) => Vent.intakeAt(t.block(x, y, z));
  // a hood over a campfire: drawn off out of its collar
  fire(0, 1, 0);
  t.set(0, 3, 0, "nookworks:range_hood");
  let i = intake(0, 3, 0);
  t.eq(Vent.drawing(t.dim, i).map(key), [key(t.at(0, 1, 0))], "the hood takes the fire under it");
  t.eq(Vent.findOutlets(t.dim, i).map(key), [key({ x: t.base.x + 0.5, y: t.base.y + 4.2, z: t.base.z + 0.5 })], "out of its collar");
  t.set(0, 2, 0, "minecraft:stone");
  t.eq(Vent.drawing(t.dim, i), [], "a block between");
  // a chimney stood on a campfire smokes out of its pot; on a furnace it takes nothing
  fire(3, 1, 0);
  t.set(3, 2, 0, "nookworks:chimney");
  t.set(3, 3, 0, "nookworks:chimney");
  i = intake(3, 2, 0);
  t.check(!!i && Vent.drawing(t.dim, i).length === 1, "a chimney's foot on the fire");
  t.eq(Vent.findOutlets(t.dim, i).map(key), [key({ x: t.base.x + 3.5, y: t.base.y + 4.05, z: t.base.z + 0.5 })], "out of the top of the stack");
  t.eq(intake(3, 3, 0), null, "not its upper part");
  t.set(6, 1, 0, "minecraft:lit_furnace");
  t.set(6, 2, 0, "nookworks:chimney");
  t.eq(intake(6, 2, 0), null, "a furnace has no hole on top");
  // a flue with nothing under it takes a fire up to three down
  fire(9, 1, 0);
  t.set(9, 3, 0, "nookworks:brick_flue");
  i = intake(9, 3, 0);
  t.check(!!i && Vent.drawing(t.dim, i).length === 1, "a flue over a fire");
  t.eq(Vent.findOutlets(t.dim, i).map(key), [key({ x: t.base.x + 9.5, y: t.base.y + 4.05, z: t.base.z + 0.5 })], "out of the flue's top");
  // a hood with ducts: out of the duct's open end
  fire(0, 1, 4);
  t.set(0, 3, 4, "nookworks:range_hood");
  t.set(0, 4, 4, "nookworks:duct", { "nookworks:east": true });
  t.set(1, 4, 4, "nookworks:duct", { "nookworks:west": true });
  t.eq(Vent.findOutlets(t.dim, intake(0, 3, 4)).map(key), [key({ x: t.base.x + 2.05, y: t.base.y + 4.5, z: t.base.z + 4.5 })], "along the ducts");
  // a fan takes what smokes in front of it, out of its back
  const fan = t.set(5, 2, 8, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "south" });
  fan.setPermutation(fan.permutation.withState("nookworks:on", true).withState("nookworks:switched", true));
  fire(5, 1, 11);
  fire(8, 1, 6);
  i = intake(5, 2, 8);
  t.eq(Vent.drawing(t.dim, i).map(key), [key(t.at(5, 1, 11))], "in front only");
  t.eq(Vent.findOutlets(t.dim, i).map(key), [key({ x: t.base.x + 5.5, y: t.base.y + 2.5, z: t.base.z + 7.8 })], "out of its back");
  t.set(5, 2, 8, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "south", "nookworks:on": false });
  t.eq(intake(5, 2, 8), null, "not while it is off");
});

import * as Posters from "../features/posters.js";
import { DATA } from "../generated/data.js";
test("decor_poster_frames", async (t) => {
  const info = Object.values(DATA.posterIndex)[0];
  const ent = t.dim.spawnEntity(info.entity, { x: t.base.x + 2.5, y: t.base.y + 1, z: t.base.z + 2.5 });
  ent.setDynamicProperty("item", "nookworks:poster_" + Object.keys(DATA.posterIndex)[0]);
  const frame = (id) => new ItemStack(id, 1);
  t.eq(Posters.framePlan(ent, null, undefined, false), null, "an empty hand, standing: not for frames");
  Posters.framePlan(ent, null, frame("minecraft:frame"), false)();
  await sleepT(1); // a property set shows the next tick
  t.eq([ent.getProperty("nookworks:frame"), Posters.frameOf(ent)], [1, "minecraft:frame"], "framed in birch");
  t.eq(Posters.framePlan(ent, null, frame("minecraft:frame"), false), null, "the same frame again does nothing");
  Posters.framePlan(ent, null, frame("nookworks:brass_glow_item_frame"), false)();
  await sleepT(1);
  t.eq(ent.getProperty("nookworks:frame"), 6, "a glowing brass frame in its place");
  const loc = ent.location;
  const items = () => t.dim.getEntities({ type: "minecraft:item", location: loc, maxDistance: 3 }).map((e) => e.getComponent("minecraft:item").itemStack.typeId).sort();
  t.eq(items(), ["minecraft:frame"], "the old one dropped");
  Posters.framePlan(ent, null, undefined, true)();
  await sleepT(1);
  t.eq([ent.getProperty("nookworks:frame"), Posters.frameOf(ent)], [0, null], "sneaking, an empty hand takes it off");
  Posters.setFrame(ent, "nookworks:dark_oak_item_frame");
  Posters.takeDown(ent, null);
  t.eq(items().filter((i) => i !== "minecraft:frame").map((i) => i.startsWith("nookworks:poster_") ? "poster" : i), ["nookworks:dark_oak_item_frame", "poster"], "taken down: the frame comes too");
});

test("decor_book_pile", async (t) => {
  t.set(0, 0, 0, "minecraft:stone");
  const b = t.set(0, 1, 0, "nookworks:placed_books", { "nookworks:books": 3 });
  t.eq(b.permutation.getState("nookworks:books"), 3, "a pile of three shows three");
  store.set(b, { books: [{ id: "minecraft:book", n: 1 }, { id: "minecraft:enchanted_book", n: 1 }, { id: "minecraft:book", n: 1 }] });
  t.tick(0, 1, 0);
  t.eq(t.block(0, 1, 0).typeId, "nookworks:placed_books", "on its floor it stays");
  t.set(0, 0, 0, "minecraft:air");
  t.tick(0, 1, 0);
  await sleepT(2);
  t.check(t.block(0, 1, 0).isAir, "its floor gone, it falls");
  const items = t.dim.getEntities({ type: "minecraft:item", location: t.block(0, 1, 0).center(), maxDistance: 3 }).map((e) => e.getComponent("minecraft:item").itemStack.typeId).sort();
  t.eq(items, ["minecraft:book", "minecraft:book", "minecraft:enchanted_book"], "its books as items");
});

import * as Stall from "../features/trader_stall.js";
test("decor_trader_stall", async (t) => {
  const trader = t.dim.spawnEntity("minecraft:wandering_trader", t.at(3, 1, 3));
  t.eq(Stall.offerOf(trader, () => 0.99), { item: "nookworks:glazed_flower_pot", count: 1, price: 3, left: 5 }, "one of the goods, for an emerald and its extra cost, five times");
  t.eq(Stall.offerOf(trader, () => 0).item, "nookworks:glazed_flower_pot", "kept once picked");
  for (const g of Stall.GOODS) new ItemStack(g.item, g.count);
});

// ---- ventilation (review: Java ventilation/* and VentilationClient)
import * as K from "../features/kitchen_pot.js";
const ventKey = (p) => [p.x, p.y, p.z].map((n) => Math.round(n * 100) / 100);
/** A side parted with the Wrench, kept as wrench.js keeps it. */
const ventPart = (b, side) => {
  const d = store.get(b, () => ({}));
  d.wj = { s: { [side]: "off" } };
  store.save(b);
};
const ventFan = (t, x, y, z, on = true) => {
  const b = t.set(x, y, z, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "south" });
  b.setPermutation(b.permutation.withState("nookworks:on", on).withState("nookworks:switched", on));
  return b;
};
const ventCookingPot = (t, x, z) => {
  t.set(x, 0, z, "minecraft:magma");
  const pot = t.set(x, 1, z, "nookworks:iron_pot");
  const d = K.potData(pot);
  K.addLiquid(d, "water", 1000, false);
  K.addIngredient(d, { id: "nookworks:white_rice", n: 1 }, false);
  store.save(pot);
  return pot;
};

test("decor_vent_parted", async (t) => {
  // a duct on a hood, a chimney beside it: up the chimney; parted with the Wrench (on either side), out of the duct's top
  t.set(0, 1, 0, "minecraft:campfire", { extinguished: false });
  t.set(0, 3, 0, "nookworks:range_hood");
  t.set(0, 4, 0, "nookworks:duct");
  t.set(1, 4, 0, "nookworks:chimney");
  t.set(1, 5, 0, "nookworks:chimney");
  const i = Vent.intakeAt(t.block(0, 3, 0));
  const top = ventKey({ x: t.base.x + 1.5, y: t.base.y + 6.05, z: t.base.z + 0.5 });
  const end = ventKey({ x: t.base.x + 0.5, y: t.base.y + 5.05, z: t.base.z + 0.5 });
  try {
    t.eq(Vent.findOutlets(t.dim, i).map(ventKey), [top], "up the chimney beside the duct");
    ventPart(t.block(0, 4, 0), "east");
    t.eq(Vent.findOutlets(t.dim, i).map(ventKey), [end], "the duct parted from it: out of its open top");
    store.remove(t.block(0, 4, 0));
    ventPart(t.block(1, 4, 0), "west");
    t.eq(Vent.findOutlets(t.dim, i).map(ventKey), [end], "the chimney parted from it");
    store.remove(t.block(1, 4, 0));
    ventPart(t.block(0, 4, 0), "down");
    t.eq(Vent.findOutlets(t.dim, i), [], "the duct parted from the hood: drawn off to nowhere");
  } finally {
    store.remove(t.block(0, 4, 0));
    store.remove(t.block(1, 4, 0));
  }
});

test("decor_vent_joins", async (t) => {
  // a duct joins a fan's back only, a flue's top and bottom only, the collar of a hood under it
  ventFan(t, 0, 1, 0);
  const duct = t.set(5, 5, 5, "nookworks:duct");
  t.check(Vent.ductJoins(duct, "south", t.block(0, 1, 0)), "the fan's back (it faces south)");
  t.check(!Vent.ductJoins(duct, "west", t.block(0, 1, 0)), "not the fan's side");
  t.set(3, 1, 0, "nookworks:brick_flue");
  t.check(Vent.ductJoins(duct, "down", t.block(3, 1, 0)) && !Vent.ductJoins(duct, "west", t.block(3, 1, 0)), "a flue's top, not its side");
  t.set(6, 1, 0, "nookworks:range_hood");
  t.check(Vent.ductJoins(duct, "down", t.block(6, 1, 0)) && !Vent.ductJoins(duct, "west", t.block(6, 1, 0)), "a hood's collar, not its side");
  t.set(9, 1, 0, "nookworks:chimney");
  t.check(Vent.ductJoins(duct, "west", t.block(9, 1, 0)) && Vent.ductJoins(duct, "down", t.block(9, 1, 0)), "a chimney on any side");
});

test("decor_vent_smoking", async (t) => {
  // a pot on the heat smokes while it cooks a dish (Java's COOKING), not with water alone
  t.set(0, 0, 0, "minecraft:magma");
  const pot = t.set(0, 1, 0, "nookworks:iron_pot");
  const d = K.potData(pot);
  K.addLiquid(d, "water", 1000, false);
  store.save(pot);
  try {
    t.check(!Vent.smoking(t.block(0, 1, 0)), "water alone: not cooking");
    K.addIngredient(d, { id: "nookworks:white_rice", n: 1 }, false);
    store.save(pot);
    t.check(Vent.smoking(t.block(0, 1, 0)), "rice in it: cooking");
    // a grill on a hopper over the heat smokes while something on it is not yet done (Java GrillBlock.cooking)
    t.set(3, 0, 0, "minecraft:magma");
    t.set(3, 1, 0, "minecraft:hopper");
    const grill = t.set(3, 2, 0, "nookworks:grill");
    const g = K.grillData(grill);
    store.save(grill);
    t.check(!Vent.smoking(t.block(3, 2, 0)), "an empty grill");
    K.grillPut(g, { id: "minecraft:beef", n: 1 });
    t.check(Vent.smoking(t.block(3, 2, 0)), "beef on it");
    g.slots[0].done = true;
    t.check(!Vent.smoking(t.block(3, 2, 0)), "done: no more smoke");
  } finally {
    store.remove(t.block(0, 1, 0));
    store.remove(t.block(3, 2, 0));
  }
});

test("decor_vent_puffs", async (t) => {
  const me = [t.at(5, 1, 5)];
  // a flue over a campfire: the campfire's own column goes up it, no puff of ours; over fire, Java's drawn smoke
  t.set(0, 1, 0, "minecraft:campfire", { extinguished: false });
  t.set(0, 3, 0, "nookworks:brick_flue");
  let d = Vent.look(t.block(0, 3, 0), me);
  t.eq([d.sources.length, d.puffs.length], [1, 0], "a campfire under a flue");
  t.set(3, 0, 0, "minecraft:netherrack");
  t.set(3, 1, 0, "minecraft:fire");
  t.set(3, 3, 0, "nookworks:brick_flue");
  d = Vent.look(t.block(3, 3, 0), me);
  t.eq(d.puffs.map(ventKey), [ventKey(t.at(3, 1, 0))], "fire under a flue");
  // a hood over a campfire: puffs of ours (within 32 of a player); over a cooking pot: the pot sends its own
  t.set(6, 1, 0, "minecraft:campfire", { extinguished: false });
  t.set(6, 3, 0, "nookworks:range_hood");
  t.eq(Vent.look(t.block(6, 3, 0), me).puffs.length, 1, "a campfire under a hood");
  t.eq(Vent.look(t.block(6, 3, 0), [t.at(6, 1, 40)]).puffs, [], "no one within 32");
  const pot = ventCookingPot(t, 9, 0);
  try {
    t.set(9, 3, 0, "nookworks:range_hood");
    d = Vent.look(t.block(9, 3, 0), me);
    t.eq([d.sources.length, d.puffs.length], [1, 0], "a pot under a hood draws its own smoke");
  } finally {
    store.remove(pot);
  }
});

test("decor_vent_intake_for", async (t) => {
  // smoke a script makes (Java Ventilation.intakeFor): into a hood up to 3 over it, a ceiling between stopping it
  t.set(0, 3, 0, "nookworks:range_hood");
  t.eq(Vent.intakeFor(t.block(0, 1, 0))?.pos, t.at(0, 3, 0), "the hood over it");
  t.set(3, 2, 0, "minecraft:stone");
  t.set(3, 3, 0, "nookworks:range_hood");
  t.eq(Vent.intakeFor(t.block(3, 1, 0)), null, "a ceiling between");
  // else the nearest running fan it is in front of (the fans face south)
  ventFan(t, 8, 1, 4);
  ventFan(t, 8, 1, 2);
  ventFan(t, 8, 1, 7);
  t.eq(Vent.intakeFor(t.block(8, 1, 6))?.pos, t.at(8, 1, 4), "the nearer of the two before it, not the one behind");
  ventFan(t, 8, 1, 4, false);
  t.eq(Vent.intakeFor(t.block(9, 1, 6))?.pos, t.at(8, 1, 2), "one switched off draws nothing");
});

test("decor_vent_world_bottom", async (t) => {
  // a fan by the bottom of the world still looks round it (its box reaching past the bottom)
  const y = t.dim.heightRange.min + 1 - t.base.y;
  const was = [0, 1, 2].map((z) => t.block(0, y, z).permutation);
  try {
    ventFan(t, 0, y, 0);
    t.set(0, y, 1, "minecraft:air");
    t.set(0, y, 2, "minecraft:campfire", { extinguished: false });
    t.eq(Vent.drawing(t.dim, Vent.intakeAt(t.block(0, y, 0))).map(ventKey), [ventKey(t.at(0, y, 2))], "the campfire before it");
  } finally {
    was.forEach((p, z) => t.block(0, y, z).setPermutation(p));
  }
});

test("decor_vent_speed", async (t) => {
  // Java's drawnTowards: min(0.14, 0.03 + 0.025 x distance) blocks a tick, towards the mouth
  t.eq(ventKey(Vent.drawnTowards({ x: 0, y: 2, z: 0 }, { x: 0, y: 0, z: 0 })), [0, 0.08, 0], "two blocks off");
  t.eq(ventKey(Vent.drawnTowards({ x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })), [0.14, 0, 0], "far off: at most 0.14");
});

test("decor_vent_fan_switch", async (t) => {
  // Java VentFanBlock: on = switched || powered || driven; a click throws the switch, a signal runs it whatever it says
  const h = handlers.get("nookworks:ventilation_fan");
  const fan = () => ["on", "switched", "powered"].map((s) => t.block(0, 1, 0).permutation.getState(`nookworks:${s}`));
  t.set(0, 1, 0, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "south" });
  t.eq(fan(), [false, false, false], "set down off");
  h.interact({ block: t.block(0, 1, 0) });
  t.eq(fan(), [true, true, false], "a click: on");
  t.set(1, 1, 0, "minecraft:redstone_block");
  await sleepT(2);
  h.tick({ block: t.block(0, 1, 0) });
  h.interact({ block: t.block(0, 1, 0) });
  t.eq(fan(), [true, false, true], "switched off, still run by the signal");
  t.set(1, 1, 0, "minecraft:air");
  await sleepT(2);
  h.tick({ block: t.block(0, 1, 0) });
  t.eq(fan(), [false, false, false], "the signal gone: off");
  // one set down by a structure, switched on, stays on
  t.set(3, 1, 0, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "south", "nookworks:switched": true, "nookworks:on": true });
  t.eq(t.block(3, 1, 0).permutation.getState("nookworks:on"), true, "its switch kept");
});

// ---- posters and frames, seats, the trader's stall (the deep review against Java)
const pstPoster = (w, h) => Object.entries(DATA.posterIndex).find(([, i]) => i.w === w && i.h === h);
const pstWall = (t, z, x0, x1, y0, y1) => {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) t.set(x, y, z, "minecraft:stone");
};
const pstRel = (t, l) => l && [l.x - t.base.x, l.y - t.base.y, l.z - t.base.z].map((n) => Math.round(n * 100) / 100);
const pstItems = (t, loc) => t.dim.getEntities({ type: "minecraft:item", location: loc, maxDistance: 4 })
  .map((e) => e.getComponent("minecraft:item").itemStack.typeId).map((i) => (i.startsWith("nookworks:poster_") ? "poster" : i)).sort();
/** Hangs a poster w x h as a player would (its item kept for its drop). */
const pstHang = (t, x, y, z, face, w, h) => {
  const [name, info] = pstPoster(w, h);
  const ent = Posters.hangPoster(t.block(x, y, z), face, info);
  ent?.setDynamicProperty("item", "nookworks:poster_" + name);
  return ent;
};

test("decor_pst_probe", async (t) => {
  const out = [];
  for (const [k, f] of Object.entries({
    gameRules: () => typeof world.gameRules?.doEntityDrops, explosion: () => typeof t.dim.createExplosion,
    shot: () => typeof world.afterEvents.projectileHitEntity?.subscribe, trigger: () => typeof world.afterEvents.dataDrivenEntityTrigger?.subscribe,
  })) {
    try {
      out.push(`${k}=${f()}`);
    } catch (e) {
      out.push(`${k}!${e}`);
    }
  }
  console.warn("[nookworks-test] PROBE decor_pst " + out.join(" | "));
});

test("decor_pst_hang_place", async (t) => {
  // Java PosterEntity#calculateBoundingBox: in front of the face clicked; an even size half a block to the viewer's
  // right (getCounterClockWise) and up, so one three or four high reaches a block below the one clicked
  pstWall(t, 5, 0, 9, 0, 6);
  const at = (face, w, h) => pstRel(t, Posters.hangAt(t.block(3, 2, 5), face, w, h));
  t.eq(at("North", 2, 2), [3, 2, 4.97], "2x2 on a north face: half a block west, up from the block clicked");
  t.eq(at("South", 3, 4), [3.5, 1, 6.03], "3x4 on a south face: centred, from a block below");
  t.eq(at("East", 4, 2), [4.03, 2, 5], "4x2 on an east face: half a block north");
  t.eq(at("West", 1, 1), [2.97, 2, 5.5], "1x1 on a west face");
  const a = pstHang(t, 3, 2, 5, "North", 2, 2);
  t.check(a, "hung");
  t.eq([pstRel(t, a.location), Posters.faceOf(a)], [[3, 2, 4.97], "North"], "where it hangs, and on which face");
  t.eq(pstHang(t, 4, 2, 5, "North", 2, 2), null, "over the first: no (canCoexist)");
  t.check(pstHang(t, 5, 2, 5, "North", 2, 2), "beside it: yes");
  t.check(pstHang(t, 3, 2, 5, "South", 2, 2), "on the other side of the wall: yes");
  t.set(1, 3, 5, "minecraft:air");
  t.eq(pstHang(t, 1, 2, 5, "North", 2, 2), null, "a gap in the wall behind it, off the block clicked: no");
  t.set(8, 2, 4, "minecraft:stone");
  t.eq(pstHang(t, 8, 2, 5, "North", 2, 2), null, "a block where it would hang: no");
  t.eq(pstHang(t, 3, 6, 5, "North", 2, 2), null, "over the top of the wall: no");
  t.check(pstHang(t, 3, 5, 5, "North", 3, 3), "3x3 from a block below the one clicked");
});

test("decor_pst_wall_check", async (t) => {
  pstWall(t, 5, 0, 4, 0, 4);
  const ent = pstHang(t, 2, 2, 5, "North", 3, 3);
  t.check(ent, "hung");
  Posters.checkWall(ent);
  t.check(ent.isValid, "its wall whole: it stays");
  const loc = ent.location;
  t.set(3, 3, 5, "minecraft:air");
  Posters.checkWall(ent);
  t.check(!ent.isValid, "a block gone from behind it (not the one clicked): it falls");
  t.eq(pstItems(t, loc), ["poster"], "as its item");
  t.set(3, 3, 5, "minecraft:stone");
  const b = pstHang(t, 2, 2, 5, "North", 3, 3);
  t.set(1, 1, 4, "minecraft:stone");
  Posters.checkWall(b);
  t.check(!b.isValid, "a block put where it hangs: it falls");
});

test("decor_pst_frame_twice", async (t) => {
  pstWall(t, 5, 0, 4, 0, 4);
  const ent = pstHang(t, 2, 2, 5, "North", 1, 1);
  Posters.setFrame(ent, "minecraft:frame");
  const swap = () => Posters.framePlan(ent, null, new ItemStack("nookworks:dark_oak_item_frame", 1), false);
  const p1 = swap(), p2 = swap(); // two clicks before either is done
  p1();
  p2();
  const loc = ent.location;
  t.eq(pstItems(t, loc), ["minecraft:frame"], "the old frame dropped once");
  const q1 = Posters.framePlan(ent, null, undefined, true), q2 = Posters.framePlan(ent, null, undefined, true);
  q1();
  q2();
  t.eq(Posters.frameOf(ent), null, "taken off");
  Posters.setFrame(ent, "nookworks:dark_oak_item_frame");
  Posters.takeDown(ent, null);
  t.eq(pstItems(t, loc), ["minecraft:frame", "nookworks:dark_oak_item_frame", "poster"], "taken down: the poster and its frame");
});

test("decor_pst_drops_rule", async (t) => {
  pstWall(t, 5, 0, 4, 0, 4);
  const ent = pstHang(t, 2, 2, 5, "North", 1, 1);
  Posters.setFrame(ent, "minecraft:glow_frame");
  const loc = ent.location, was = world.gameRules.doEntityDrops;
  try {
    world.gameRules.doEntityDrops = false;
    Posters.takeDown(ent, null);
    t.check(!ent.isValid, "gone");
    t.eq(pstItems(t, loc), [], "entity drops off: nothing dropped (Java's dropItem)");
  } finally {
    world.gameRules.doEntityDrops = was;
  }
});

test("decor_pst_explosion", async (t) => {
  pstWall(t, 5, 0, 4, 0, 4);
  const ent = pstHang(t, 2, 2, 5, "North", 1, 1);
  const loc = ent.location;
  await sleepT(2);
  t.dim.createExplosion(t.at(2.5, 2.5, 3.5), 2, { breaksBlocks: false });
  await sleepT(3);
  t.check(!ent.isValid, "blown down (Java's hurtServer: any damage)");
  t.eq(pstItems(t, loc), ["poster"], "as its item");
});

test("decor_pst_uses_click", async (t) => {
  // Java: the block's own use comes before the poster's, unless sneaking
  const ids = ["minecraft:chest", "minecraft:wooden_door", "minecraft:iron_door", "minecraft:lever", "minecraft:stone", "minecraft:oak_planks", "nookworks:oak_chair"];
  t.eq(ids.map(Posters.usesClick), [true, true, false, true, false, false, true], "what keeps the click");
});

test("decor_pst_seat_ceiling", async (t) => {
  // Java's findCeilingFrom: the lowest point of the first shape over the chair, within three blocks
  const chair = t.set(2, 0, 2, "nookworks:oak_chair");
  const ceil = () => S.ceilingOver(t.block(2, 0, 2)) - t.base.y;
  t.eq(ceil(), Infinity, "open above");
  t.set(2, 1, 2, "minecraft:trapdoor", { upside_down_bit: true, open_bit: false });
  t.eq(ceil(), 1 + 13 / 16, "a shut top trapdoor: its underside");
  t.eq(S.seatHeight(S.usualHeight(chair.typeId), S.ceilingOver(chair), chair.location.y), 0.42, "sat as usual under it");
  t.set(2, 1, 2, "minecraft:trapdoor", { upside_down_bit: false, open_bit: false });
  t.eq(ceil(), 1, "a shut bottom trapdoor");
  t.set(2, 1, 2, "minecraft:trapdoor", { upside_down_bit: true, open_bit: true });
  t.eq(ceil(), 1, "an open trapdoor: from the bottom of the block");
  t.set(2, 1, 2, "nookworks:dawnwood_slab", { "nookworks:type": "top" });
  t.eq(ceil(), 1.5, "our top slab");
  t.set(2, 1, 2, "minecraft:air");
  t.set(2, 3, 2, "minecraft:stone");
  t.eq(ceil(), 3, "three up");
});

test("decor_pst_get_up", async (t) => {
  // Java's getDismountLocationForPassenger: front, clockwise, counterclockwise, back; a floor under 1 (a slab) will do
  const up = () => pstRel(t, S.getUpAt(t.block(5, 0, 5)));
  t.set(5, 0, 5, "nookworks:oak_chair", { "minecraft:cardinal_direction": "east" });
  t.eq(up(), [6.5, 0, 5.5], "in front of it");
  t.set(6, 0, 5, "nookworks:dawnwood_slab", { "nookworks:type": "bottom" });
  t.eq(up(), [6.5, 0.5, 5.5], "on a slab in front");
  t.set(6, 2, 5, "minecraft:stone");
  t.eq(up(), [5.5, 0, 6.5], "no head room over the slab: to the right (south)");
  t.set(6, 0, 5, "minecraft:air");
  t.set(6, -1, 5, "nookworks:dawnwood_slab", { "nookworks:type": "bottom" });
  t.eq(up(), [6.5, -0.5, 5.5], "a slab for floor: on it");
  t.set(5, 0, 5, "minecraft:air");
  t.eq(up(), [5.5, 0, 4.5], "the chair gone: north, as Java");
});

test("decor_pst_trader", async (t) => {
  t.check(Math.abs(Stall.STOCKED - 2 / 17) < 1e-12, "Java: two of seventeen uncommon trades");
  let n = 0;
  for (let i = 0; i < 20000; i++) if (Stall.rollOf(String(-4294967295 - i * 3)) < Stall.STOCKED) n++;
  t.check(Math.abs(n / 20000 - 2 / 17) < 0.01, `about 2 in 17 traders have the goods: ${n / 20000}`);
  t.eq(Stall.rollOf("-4294967290"), Stall.rollOf("-4294967290"), "the same each time for one trader");
  const trader = t.dim.spawnEntity("minecraft:wandering_trader", t.at(3, 0, 3));
  t.eq(Stall.tradeXp(trader, () => 0.99), 6, "six at most");
  t.eq(t.dim.getEntities({ type: "minecraft:xp_orb", location: trader.location, maxDistance: 3 }).length, 6, "as orbs at the trader");
  t.eq(Stall.tradeXp(trader, () => 0), 3, "three at least");
  trader.setDynamicProperty("nw_offer", JSON.stringify({ item: "nookworks:dice", count: 1, price: 3, left: 5 }));
  t.check(Stall.stocks(trader), "one who has picked his goods keeps them");
});

// ---- crops, hanging planters, dawnwood (review: Java crop/*, FertileSoilBlock, HangingPlanterBlock, ModWoods)
import { breakByPlayer as cropBreak } from "../lib/blocks.js";
import * as Dawn from "../features/decor2.js";
const CROP_SOIL = "nookworks:nourished_soil", CROP_LEAVES = "nookworks:dawnwood_leaves";
/** A stand-in for a player: a game mode and what is in hand. */
function cropPlayer(inHand, mode = mc.GameMode.Survival) {
  const p = {
    id: "crop_test", hand: inHand, typeId: "minecraft:player", isSneaking: false,
    getGameMode: () => mode,
    getRotation: () => ({ x: 0, y: 0 }),
    getComponent: (n) => (n === "minecraft:equippable" ? { getEquipment: () => p.hand, setEquipment: (_, s) => (p.hand = s) } : n === "minecraft:health" ? {} : undefined),
  };
  p.dimension = world.getDimension("overworld");
  p.location = { x: 20000, y: -40, z: 20000 };
  return p;
}
const cropItems = (t, x, y, z, id, r = 1.5) =>
  t.dim.getEntities({ type: "minecraft:item", location: { x: t.base.x + x + 0.5, y: t.base.y + y + 0.5, z: t.base.z + z + 0.5 }, maxDistance: r })
    .map((e) => e.getComponent("minecraft:item").itemStack)
    .filter((s) => !id || s.typeId === id);
const cropCount = (stacks) => stacks.reduce((n, s) => n + s.amount, 0);
const cropAge = (b) => b.permutation.getState("nookworks:age");

test("decor_crop_loot", async (t) => {
  const { roll } = await import("../lib/loot.js");
  const count = (key, states, ctx = {}) => roll(DATA.blockLoot[key], { states, ...ctx }).reduce((s, o) => s + o.n, 0);
  const corn = new Set();
  for (let i = 0; i < 300; i++) corn.add(count("corn", { age: 5, half: "lower" }));
  t.eq([...corn].sort(), [2, 3, 4], "ripe corn: 2 to 4 ears, both ends drawn (4 never came)");
  t.eq(count("corn", { age: 5, half: "upper" }) + count("corn", { age: 4, half: "lower" }), 0, "its top, or unripe: nothing");
  let leaves = 0, sticks = 0;
  for (let i = 0; i < 2000; i++)
    for (const o of roll(DATA.blockLoot.dawnwood_leaves, {})) {
      if (o.id === CROP_LEAVES) leaves += o.n;
      if (o.id === "minecraft:stick") sticks += o.n;
    }
  t.check(leaves === 0 && sticks > 0, `leaves decaying drop no leaves (${leaves}; a named predicate was taken as true), sticks now and then (${sticks})`);
  t.check(roll(DATA.blockLoot.dawnwood_leaves, { tool: new ItemStack("minecraft:shears", 1) }).some((o) => o.id === CROP_LEAVES), "sheared: the leaves");
  t.eq([!!DATA.blockLoot.sunflower_crop, !!DATA.blockLoot.end_sprout, !!DATA.blockLoot.dawnwood_sapling], [false, false, false], "plain drops left to Bedrock's own tables (so a popped plant drops them)");
  let young = 0, ripe = 0;
  for (let i = 0; i < 20; i++) {
    young += count("onions", { age: 0 });
    ripe += count("onions", { age: 7 });
  }
  t.check(young === 0 && ripe >= 20, `onions: the first in Bedrock's table, a ripe one's extra rolled here (young ${young}, ripe ${ripe})`);
});

test("decor_crop_onions", async (t) => {
  t.set(0, 0, 0, "minecraft:farmland", { moisturized_amount: 7 });
  t.set(0, 1, 0, "nookworks:onions");
  t.eq(C.growthSpeed(t.block(0, 1, 0)), 4, "alone on wet farmland: 1 + 3");
  t.set(1, 0, 0, "minecraft:farmland");
  t.eq(C.growthSpeed(t.block(0, 1, 0)), 4.25, "dry farmland beside: a quarter");
  t.set(1, 0, 1, "minecraft:farmland");
  t.set(1, 1, 1, "nookworks:onions");
  t.eq(C.growthSpeed(t.block(0, 1, 0)), 2.25, "the same crop slantwise: halved");
  const h = handlers.get("nookworks:onions");
  const p = cropPlayer(new ItemStack("minecraft:bone_meal", 64));
  const steps = new Set();
  for (let i = 0; i < 40; i++) {
    t.set(0, 1, 0, "nookworks:onions");
    h.interact({ block: t.block(0, 1, 0), player: p });
    steps.add(cropAge(t.block(0, 1, 0)));
  }
  t.eq([...steps].sort(), [2, 3, 4, 5], "bone meal: 2 to 5 stages (it gave 1 or 2)");
  t.eq(p.hand.amount, 24, "one bone meal each");
  t.set(0, 1, 0, "nookworks:onions");
  const visitor = cropPlayer(new ItemStack("nookworks:oil_cake", 1), mc.GameMode.Adventure);
  h.interact({ block: t.block(0, 1, 0), player: visitor });
  t.eq([cropAge(t.block(0, 1, 0)), visitor.hand.amount], [0, 1], "not in adventure mode");
});

test("decor_crop_blooming", async (t) => {
  t.set(0, 0, 0, "minecraft:farmland");
  t.set(0, 1, 0, "nookworks:sunflower_crop");
  const h = handlers.get("nookworks:sunflower_crop");
  const p = cropPlayer(new ItemStack("minecraft:bone_meal", 8));
  h.interact({ block: t.block(0, 1, 0), player: p });
  t.eq(cropAge(t.block(0, 1, 0)), 1, "a stage a bone meal");
  h.interact({ block: t.block(0, 1, 0), player: p });
  t.set(0, 2, 0, "minecraft:stone");
  h.interact({ block: t.block(0, 1, 0), player: p });
  t.eq([t.block(0, 1, 0).typeId, cropAge(t.block(0, 1, 0)), p.hand.amount], ["nookworks:sunflower_crop", 2, 6], "a bud with no room takes no bone meal");
  t.set(0, 2, 0, "minecraft:air");
  h.interact({ block: t.block(0, 1, 0), player: p });
  t.eq([t.block(0, 1, 0).typeId, t.block(0, 2, 0).permutation.getState("upper_block_bit"), t.block(0, 0, 0).typeId], ["minecraft:sunflower", true, "minecraft:farmland"], "opens into both halves of a sunflower, on the farmland");
  t.set(2, 0, 0, CROP_SOIL, { "nookworks:tilled": true });
  t.set(2, 1, 0, "nookworks:sunflower_crop", { "nookworks:age": 2 });
  h.interact({ block: t.block(2, 1, 0), player: p });
  await sleepT(3);
  t.eq([t.block(2, 1, 0).typeId, t.block(2, 0, 0).typeId], ["minecraft:sunflower", "minecraft:dirt"], "on Nourished Soil: given dirt (Bedrock's sunflower won't stand on it), and stays");
});

test("decor_crop_end_seed", async (t) => {
  t.set(0, 0, 0, "minecraft:farmland");
  const pool = C.endSeedPool(t.set(0, 1, 0, "nookworks:end_sprout", { "nookworks:age": 2 }));
  t.eq(pool.length, 26, "the data map's plants, tall ones too with room");
  t.set(0, 2, 0, "minecraft:stone");
  t.eq(C.endSeedPool(t.block(0, 1, 0)).length, 19, "no room above: the short ones");
  t.set(0, 2, 0, "minecraft:air");
  const cells = [];
  [["minecraft:farmland", {}], [CROP_SOIL, { "nookworks:tilled": true }]].forEach(([g, gs], gi) =>
    pool.forEach((e, i) => {
      const x = (i % 10) * 2, z = gi * 6 + Math.floor(i / 10) * 2;
      t.set(x, 0, z, g, gs);
      t.check(C.openInto(t.set(x, 1, z, "nookworks:end_sprout", { "nookworks:age": 2 }), e), `${e.id} opens`);
      cells.push({ x, z, e, g });
    })
  );
  await sleepT(3);
  const wrong = [];
  for (const { x, z, e, g } of cells) {
    const plant = t.block(x, 1, z), ground = t.block(x, 0, z).typeId;
    const keeps = g === "minecraft:farmland" ? e.id !== "minecraft:bamboo" : ["minecraft:bamboo", "minecraft:pink_petals", "minecraft:wildflowers", "nookworks:corn"].includes(e.id);
    if (plant.typeId !== e.id) wrong.push(`${e.id} on ${g}: ${plant.typeId}`);
    else if (ground !== (keeps ? g : "minecraft:dirt")) wrong.push(`${e.id} on ${g}: ground ${ground}`);
    else if (/^minecraft:(sunflower|lilac|rose_bush|peony|large_fern|pitcher_plant)$|^nookworks:corn$/.test(e.id) && t.block(x, 2, z).typeId !== e.id) wrong.push(`${e.id}: no top`);
  }
  t.eq(wrong, [], "each opens and stays, the ground kept where it takes it");
  t.eq(t.block(0, 1, 6 + 2 * 2).typeId === "minecraft:sweet_berry_bush" ? t.block(0, 1, 6 + 2 * 2).permutation.getState("growth") : 2, 2, "the bush bearing");
  const p = cropPlayer(new ItemStack("minecraft:bone_meal", 1));
  t.set(18, 0, 18, "minecraft:farmland");
  handlers.get("nookworks:end_sprout").interact({ block: t.set(18, 1, 18, "nookworks:end_sprout", { "nookworks:age": 2 }), player: p });
  t.check(t.block(18, 1, 18).typeId !== "nookworks:end_sprout" && !p.hand, "bone meal on the bud opens it");
});

test("decor_crop_corn", async (t) => {
  const CORN = "nookworks:corn";
  const p = cropPlayer(new ItemStack("minecraft:bone_meal", 4));
  t.set(0, 0, 0, "minecraft:farmland", { moisturized_amount: 7 });
  t.set(0, 1, 0, CORN, { "nookworks:age": 2, "nookworks:half": "lower" });
  t.set(0, 2, 0, "minecraft:stone");
  handlers.get(CORN).interact({ block: t.block(0, 1, 0), player: p });
  t.eq([cropAge(t.block(0, 1, 0)), p.hand.amount], [2, 4], "no room for its top: no growing, no bone meal used");
  t.set(0, 2, 0, "minecraft:air");
  handlers.get(CORN).interact({ block: t.block(0, 1, 0), player: p });
  t.eq([cropAge(t.block(0, 1, 0)), t.block(0, 2, 0).permutation.getState("nookworks:half"), cropAge(t.block(0, 2, 0))], [3, "upper", 3], "a stage, and its top");
  handlers.get(CORN).interact({ block: t.block(0, 2, 0), player: p });
  t.eq([cropAge(t.block(0, 1, 0)), cropAge(t.block(0, 2, 0))], [4, 4], "bone meal on the top grows the plant");
  // ripe, broken either way: one roll of its table (broken from below it had dropped 2-4 more besides)
  const got = [];
  for (const [x, top] of [[4, false], [6, true], [8, false], [10, true], [12, false], [14, true]]) {
    t.set(x, 0, 4, "minecraft:farmland");
    t.set(x, 1, 4, CORN, { "nookworks:age": 5, "nookworks:half": "lower" });
    t.set(x, 2, 4, CORN, { "nookworks:age": 5, "nookworks:half": "upper" });
    cropBreak(t.block(x, top ? 2 : 1, 4), cropPlayer(undefined));
  }
  await sleepT(3);
  for (const x of [4, 6, 8, 10, 12, 14]) got.push(cropCount(cropItems(t, x, 1, 4, CORN, 1.2)));
  t.check(got.every((n) => n >= 2 && n <= 4), `2-4 ears a plant: ${got}`);
  t.check([4, 6, 8, 10, 12, 14].every((x) => t.block(x, 1, 4).isAir && t.block(x, 2, 4).isAir), "both halves gone");
  // its ground gone: it comes away with its loot
  t.set(16, 0, 8, "minecraft:stone");
  t.set(16, 1, 8, CORN, { "nookworks:age": 5, "nookworks:half": "lower" });
  t.set(16, 2, 8, CORN, { "nookworks:age": 5, "nookworks:half": "upper" });
  handlers.get(CORN).randomTick({ block: t.block(16, 1, 8) });
  await sleepT(3);
  t.check(t.block(16, 1, 8).isAir && t.block(16, 2, 8).isAir && cropCount(cropItems(t, 16, 1, 8, CORN, 1.2)) >= 2, "off farmland: it comes away, ears and all");
});

test("decor_crop_rice", async (t) => {
  const RICE = "nookworks:rice", PAN = "nookworks:rice_panicles";
  t.set(0, 0, 0, "minecraft:dirt");
  t.set(0, 1, 0, "minecraft:water");
  t.check(C.riceSpot(t.block(0, 1, 0)), "standing water on dirt, open above: yes");
  t.set(0, 2, 0, "minecraft:water");
  t.check(!C.riceSpot(t.block(0, 1, 0)), "water over it: no");
  t.set(0, 2, 0, "minecraft:air");
  t.set(0, 0, 0, "minecraft:stone");
  t.check(!C.riceSpot(t.block(0, 1, 0)), "on stone: no");
  t.set(2, 0, 0, "minecraft:dirt");
  t.check(!C.riceSpot(t.block(2, 1, 0)), "no water: no");
  t.set(4, 0, 0, "minecraft:mud");
  t.set(4, 1, 0, RICE, { "nookworks:age": 2 });
  const steps = [];
  for (let i = 0; i < 6; i++) {
    steps.push(C.growRice(t.block(4, 1, 0)));
  }
  t.eq([steps, cropAge(t.block(4, 1, 0)), t.block(4, 2, 0).typeId, cropAge(t.block(4, 2, 0))], [[true, true, true, true, true, false], 3, PAN, 3], "a stage, heading up, the heads ripening, then nothing");
  // drowned: it comes away with its loot, the heads too, and leaves its water
  t.set(6, 0, 0, "minecraft:dirt");
  t.set(6, 1, 0, RICE, { "nookworks:age": 3 });
  t.set(6, 2, 0, PAN, { "nookworks:age": 3 });
  t.set(6, 3, 0, "minecraft:stone");
  t.set(6, 2, 0, "minecraft:water");
  handlers.get(RICE).randomTick({ block: t.block(6, 1, 0) });
  await sleepT(2);
  t.check(/water/.test(t.block(6, 1, 0).typeId) && cropCount(cropItems(t, 6, 1, 0, "nookworks:brown_rice", 1.5)) >= 1, "drowned: a grain, and water where it stood");
  const p = cropPlayer(new ItemStack("nookworks:rice_bran", 2));
  t.set(8, 0, 0, "minecraft:dirt");
  t.set(8, 1, 0, RICE, { "nookworks:age": 3 });
  t.set(8, 2, 0, PAN, { "nookworks:age": 1 });
  handlers.get(RICE).interact({ block: t.block(8, 1, 0), player: p });
  t.eq([cropAge(t.block(8, 2, 0)), p.hand.amount], [2, 1], "Rice Bran on the plant ripens its heads");
});

test("decor_crop_soil", async (t) => {
  try {
    t.dim.setWeather(mc.WeatherType.Clear);
  } catch {}
  t.set(0, 0, 0, CROP_SOIL, { "nookworks:richness": 0 });
  C.spend(t.block(0, 0, 0));
  t.set(2, 0, 0, CROP_SOIL, { "nookworks:richness": 0, "nookworks:tilled": true, "nookworks:moisture": 5 });
  C.spend(t.block(2, 0, 0));
  t.set(4, 0, 0, CROP_SOIL, { "nookworks:richness": 2 });
  C.spend(t.block(4, 0, 0));
  t.eq([t.block(0, 0, 0).typeId, t.block(2, 0, 0).typeId, t.block(2, 0, 0).permutation.getState("moisturized_amount"), t.block(4, 0, 0).permutation.getState("nookworks:richness")],
    ["minecraft:dirt", "minecraft:farmland", 5, 1], "spent: dirt, or farmland as wet as it was; else a step less");
  const h = handlers.get(CROP_SOIL);
  t.eq(BlockPermutation.resolve(CROP_SOIL).getState("nookworks:richness"), 3, "set down, it is full (it was spent)");
  t.set(6, 0, 0, CROP_SOIL, { "nookworks:tilled": true });
  t.set(8, 0, 0, CROP_SOIL, { "nookworks:tilled": true });
  t.set(8, 1, 0, "nookworks:onions", { "nookworks:age": 7 });
  h.randomTick({ block: t.block(6, 0, 0) });
  h.randomTick({ block: t.block(8, 0, 0) });
  t.eq([t.block(6, 0, 0).permutation.getState("nookworks:tilled"), t.block(8, 0, 0).permutation.getState("nookworks:tilled")], [false, true], "dry: untilled, unless a crop keeps it");
  // wet and tilled, it gives the plant on it extra ticks; dry, none
  t.set(10, 0, 0, CROP_SOIL, { "nookworks:tilled": true, "nookworks:moisture": 7 });
  t.set(10, 1, 0, "nookworks:onions");
  t.set(12, 0, 0, CROP_SOIL, { "nookworks:tilled": true });
  t.set(12, 1, 0, "nookworks:onions");
  for (let i = 0; i < 30; i++) {
    C.boost(t.block(10, 0, 0));
    C.boost(t.block(12, 0, 0));
  }
  t.eq([cropAge(t.block(10, 1, 0)), cropAge(t.block(12, 1, 0))], [7, 0], "boosted while wet only");
  // the item keeps its richness
  t.eq([C.richnessOf(C.soilItem(1)), C.richnessOf(new ItemStack(CROP_SOIL, 1))], [1, 3], "richness in the item");
  t.set(14, 0, 0, CROP_SOIL, { "nookworks:richness": 1 });
  cropBreak(t.block(14, 0, 0), cropPlayer(undefined));
  await sleepT(2);
  const drops = cropItems(t, 14, 0, 0, CROP_SOIL);
  t.eq(drops.map((s) => C.richnessOf(s)), [1], "broken: one, with its richness (it came back fresh)");
  // trodden
  t.set(16, 0, 0, CROP_SOIL, { "nookworks:tilled": true });
  h.fallOn({ block: t.block(16, 0, 0), entity: { typeId: "minecraft:chicken", getComponent: (n) => (n === "minecraft:health" ? {} : undefined) }, distance: 3 });
  t.eq(t.block(16, 0, 0).typeId, CROP_SOIL, "a chicken is too light");
  h.fallOn({ block: t.block(16, 0, 0), entity: cropPlayer(undefined), distance: 3 });
  t.eq(t.block(16, 0, 0).typeId, "minecraft:dirt", "a player jumping on it: dirt");
  // the hoe
  const hoe = cropPlayer(new ItemStack("minecraft:iron_hoe", 1));
  t.set(18, 0, 0, CROP_SOIL);
  h.interact({ block: t.block(18, 0, 0), player: hoe, face: "Down" });
  t.eq(t.block(18, 0, 0).permutation.getState("nookworks:tilled"), false, "not from below");
  h.interact({ block: t.block(18, 0, 0), player: hoe, face: "Up" });
  t.eq([t.block(18, 0, 0).permutation.getState("nookworks:tilled"), hoe.hand.getComponent("minecraft:durability").damage], [true, 1], "tilled; the hoe worn");
});

test("decor_crop_dawnwood", async (t) => {
  t.set(2, 0, 2, "minecraft:grass_block");
  t.set(2, 1, 2, "nookworks:dawnwood_sapling");
  t.set(4, 5, 2, "minecraft:stone");
  t.check(!Dawn.growDawnwood(t.block(2, 1, 2), () => 0), "something in its way: no tree");
  t.eq(t.block(2, 1, 2).typeId, "nookworks:dawnwood_sapling", "the sapling stays");
  t.set(4, 5, 2, "minecraft:air");
  t.check(Dawn.growDawnwood(t.block(2, 1, 2), () => 0), "grown");
  let logs = 0, leaves = 0;
  for (let y = 1; y <= 12; y++)
    for (let x = 0; x <= 4; x++)
      for (let z = 0; z <= 4; z++) {
        const id = t.block(x, y, z).typeId;
        if (id === "nookworks:dawnwood_log") logs++;
        if (id === CROP_LEAVES) leaves++;
      }
  t.eq([logs, leaves, t.block(2, 0, 2).typeId, t.block(2, 9, 2).typeId], [8, 53, "minecraft:dirt", CROP_LEAVES], "a trunk of 8 and spruce foliage over it; the grass under it dirt");
  // two stages
  t.set(10, 0, 10, "minecraft:dirt");
  t.set(10, 1, 10, "nookworks:dawnwood_sapling");
  Dawn.advanceSapling(t.block(10, 1, 10));
  t.eq([t.block(10, 1, 10).typeId, t.block(10, 1, 10).permutation.getState("nookworks:stage")], ["nookworks:dawnwood_sapling", 1], "the first stage");
  // leaves: a log six steps away through leaves keeps them; seven, they go; set down by a player, never
  for (let x = 7; x <= 20; x++) t.set(x, 1, 18, x === 7 ? "nookworks:dawnwood_log" : CROP_LEAVES);
  t.set(20, 1, 16, CROP_LEAVES, { "nookworks:persistent": true });
  const lv = handlers.get(CROP_LEAVES);
  lv.randomTick({ block: t.block(14, 1, 18) });
  lv.randomTick({ block: t.block(13, 1, 18) });
  lv.randomTick({ block: t.block(20, 1, 16) });
  t.eq([t.block(14, 1, 18).typeId, t.block(13, 1, 18).typeId, t.block(20, 1, 16).typeId], ["minecraft:air", CROP_LEAVES, CROP_LEAVES], "decay by distance; persistent ones stay");
  t.set(18, 1, 14, CROP_LEAVES);
  store.set(t.block(18, 1, 14), { placed: true });
  lv.randomTick({ block: t.block(18, 1, 14) });
  t.eq(t.block(18, 1, 14).permutation.getState("nookworks:persistent"), true, "an old world's placed leaves become persistent");
});

test("decor_crop_planter_tend", async (t) => {
  t.set(0, 6, 0, "minecraft:stone");
  t.set(0, 5, 0, "nookworks:hanging_planter_pink");
  const h = handlers.get("nookworks:hanging_planter_pink");
  const visitor = cropPlayer(new ItemStack("nookworks:wool_shears", 1), mc.GameMode.Adventure);
  h.interact({ block: t.block(0, 5, 0), player: visitor });
  t.eq(t.block(0, 5, 0).permutation.getState("nookworks:trimmed"), false, "not in adventure mode");
  const p = cropPlayer(new ItemStack("nookworks:wool_shears", 1));
  h.interact({ block: t.block(0, 5, 0), player: p });
  t.eq([t.block(0, 5, 0).permutation.getState("nookworks:trimmed"), p.hand.getComponent("minecraft:durability").damage], [true, 1], "trimmed; the shears worn");
  const bm = cropPlayer(new ItemStack("minecraft:bone_meal", 2));
  h.interact({ block: t.block(0, 5, 0), player: bm });
  handlers.get("nookworks:hanging_planter_pink_trail").interact({ block: t.block(0, 4, 0), player: bm });
  t.eq([t.block(0, 4, 0).typeId, t.block(0, 3, 0).typeId, bm.hand], ["nookworks:hanging_planter_pink_trail", "nookworks:hanging_planter_pink_trail", undefined], "bone meal grows it trimmed, on it or its strands");
});

test("decor_crop_sign", async (t) => {
  const sign = t.set(0, 1, 0, "nookworks:dawnwood_sign");
  t.dim.spawnEntity("nookworks:text", { x: t.base.x + 0.5, y: t.base.y + 1.3, z: t.base.z + 0.5 }).nameTag = "hi";
  const h = handlers.get("nookworks:dawnwood_sign");
  const p = cropPlayer(new ItemStack("minecraft:red_dye", 2));
  h.interact({ block: t.block(0, 1, 0), player: p });
  const text = () => t.dim.getEntities({ type: "nookworks:text", location: t.block(0, 1, 0).center(), maxDistance: 0.8 })[0]?.nameTag;
  t.eq([text(), p.hand.amount], ["§chi", 1], "a dye colours the words");
  p.hand = new ItemStack("minecraft:honeycomb", 1);
  h.interact({ block: t.block(0, 1, 0), player: p });
  p.hand = new ItemStack("minecraft:blue_dye", 1);
  h.interact({ block: t.block(0, 1, 0), player: p });
  t.eq([text(), p.hand.amount], ["§chi", 1], "waxed: no more changes");
  store.remove(sign);
});

// ---- review fixes (docs/spec/review_decor.md)
test("decor_tableware_drops_once", async (t) => {
  // the glasses and pebbles are their Java tables' (as many as stood there): a handler dropped them a second time
  t.set(0, 0, 0, "nookworks:mug", { "nookworks:count": 2 });
  t.set(4, 0, 0, "nookworks:wine_glass", { "nookworks:count": 3 });
  t.set(8, 0, 0, "nookworks:pebbles", { "nookworks:pebbles": 3 });
  await sleepT(2);
  for (const x of [0, 4, 8]) cropBreak(t.block(x, 0, 0), undefined);
  await sleepT(5);
  t.eq([cropCount(cropItems(t, 0, 0, 0, "nookworks:mug")), cropCount(cropItems(t, 4, 0, 0, "nookworks:wine_glass")), cropCount(cropItems(t, 8, 0, 0, "nookworks:pebbles"))],
    [2, 3, 3], "each as many as stood there");
});

test("decor_oil_lamp_drop_keeps_oil", async (t) => {
  // Java's table copies oil and burnt onto the lamp dropped (it had dropped a plain one beside the one with oil)
  const l = t.set(0, 0, 0, "nookworks:oil_lamp", { "nookworks:oil": 3 });
  store.set(l, { burnt: 2 });
  cropBreak(t.block(0, 0, 0), undefined);
  await sleepT(3);
  const got = cropItems(t, 0, 0, 0, "nookworks:oil_lamp");
  t.eq([cropCount(got), D.oilOfItem(got[0])], [1, { oil: 3, burnt: 2 }], "one lamp, its oil kept");
  // blown up: the table's plain lamp (drops.js) is swapped a tick later
  const b = t.set(6, 0, 0, "nookworks:oil_lamp", { "nookworks:oil": 1 });
  t.dim.spawnItem(new ItemStack("nookworks:oil_lamp", 1), b.center());
  handlers.get("nookworks:oil_lamp").broken({ block: b, dim: t.dim, perm: b.permutation, explosion: true, typeId: "nookworks:oil_lamp" });
  await sleepT(3);
  const blown = cropItems(t, 6, 0, 0, "nookworks:oil_lamp");
  t.eq([cropCount(blown), D.oilOfItem(blown[0])?.oil], [1, 1], "blown up: one lamp, its oil kept");
});

test("decor_standing_mirror_room", async (t) => {
  // Java getStateForPlacement: no room for its top, it isn't set down
  const h = handlers.get("nookworks:standing_mirror");
  const p = cropPlayer(undefined, mc.GameMode.Creative);
  t.set(0, 1, 0, "minecraft:stone");
  h.placedBy({ block: t.set(0, 0, 0, "nookworks:standing_mirror"), player: p });
  t.eq(t.block(0, 0, 0).typeId, "minecraft:air", "no room: not set down");
  h.placedBy({ block: t.set(2, 0, 0, "nookworks:standing_mirror"), player: p });
  t.eq([t.block(2, 0, 0).permutation.getState("nookworks:half"), t.block(2, 1, 0).permutation.getState("nookworks:half")], ["lower", "upper"], "room: both halves");
});

test("decor_standing_mirror_floor", async (t) => {
  // Java ChevalMirrorBlock.canSurvive / updateShape: its floor gone, the mirror comes down with one drop
  const h = handlers.get("nookworks:standing_mirror");
  const p = cropPlayer(undefined, mc.GameMode.Survival);
  const floor = t.set(0, 0, 0, "minecraft:dirt");
  h.placedBy({ block: t.set(0, 1, 0, "nookworks:standing_mirror"), player: p });
  t.check(!Dawn.mirrorFloorGone(t.dim, t.at(0, 0, 0)), "its floor there: it stands");
  cropBreak(floor, p);
  await sleepT(3);
  t.eq([t.block(0, 1, 0).typeId, t.block(0, 2, 0).typeId], ["minecraft:air", "minecraft:air"], "the floor broken: both halves gone");
  t.eq(cropCount(cropItems(t, 0, 1, 0, "nookworks:standing_mirror", 2.5)), 1, "one mirror dropped");
  // a block broken beside it is no floor of its
  t.set(4, 0, 0, "minecraft:dirt");
  h.placedBy({ block: t.set(4, 1, 0, "nookworks:standing_mirror"), player: p });
  cropBreak(t.set(5, 0, 0, "minecraft:dirt"), p);
  await sleepT(3);
  t.eq(t.block(4, 1, 0).typeId, "nookworks:standing_mirror", "a block beside it broken: it stands");
});

test("decor_hive_bees_angered", async (t) => {
  // Java BeehiveBlock.useItemOn: shorn with no campfire's smoke under it, the bees round the hive go for a player
  const hive = t.set(4, 5, 4, "minecraft:beehive");
  t.check(!F.smokeyAt(t.dim, hive.location), "no campfire: no smoke");
  t.set(4, 1, 4, "minecraft:campfire");
  t.check(F.smokeyAt(t.dim, hive.location), "a lit campfire four below");
  t.set(4, 1, 4, "minecraft:campfire", { extinguished: true });
  t.check(!F.smokeyAt(t.dim, hive.location), "put out: none");
  t.set(4, 1, 4, "minecraft:campfire");
  t.set(4, 3, 4, "minecraft:stone");
  t.check(!F.smokeyAt(t.dim, hive.location), "a block between: none");
  t.set(4, 2, 4, "minecraft:soul_campfire");
  t.check(F.smokeyAt(t.dim, hive.location), "a soul campfire right under that block");
  for (const y of [1, 2, 3]) t.set(4, y, 4, "minecraft:air");
  t.set(4, -1, 4, "minecraft:campfire");
  t.check(!F.smokeyAt(t.dim, hive.location), "six below: too far");
  const bee = t.dim.spawnEntity("minecraft:bee", { x: hive.location.x + 3.5, y: hive.location.y + 0.5, z: hive.location.z + 0.5 });
  t.eq(F.angerNearbyBees(t.dim, hive.location, []), 0, "no player there: none sent");
  t.eq(F.angerNearbyBees(t.dim, hive.location, [{}]), 1, "the bee by it sent at the player");
  bee.remove();
  // the honeycomb as before
  t.set(4, 5, 4, "minecraft:beehive", { honey_level: 5 });
  t.check(F.shearHive(t.block(4, 5, 4)), "shorn");
  t.eq(t.block(4, 5, 4).permutation.getState("honey_level"), 0, "emptied");
  t.eq(cropCount(cropItems(t, 4, 5, 4, "minecraft:honeycomb")), 3, "three honeycomb");
});

test("decor_glazed_eyeblossom", async (t) => {
  // Java GlazedPots: a potted eyeblossom opens at night and shuts by day, on a random tick (it never turned)
  t.set(0, 0, 0, "nookworks:glazed_potted_closed_eyeblossom");
  // (the Overworld's day timeline: eyeblossom_open true at 12600, false at 23401)
  t.check(!Dawn.eyeblossomTurn(t.block(0, 0, 0), 12599), "dusk not yet: stays shut");
  t.check(Dawn.eyeblossomTurn(t.block(0, 0, 0), 12600), "night: opens");
  t.eq(t.block(0, 0, 0).typeId, "nookworks:glazed_potted_open_eyeblossom", "open");
  t.check(!Dawn.eyeblossomTurn(t.block(0, 0, 0), 23400), "still night");
  t.check(Dawn.eyeblossomTurn(t.block(0, 0, 0), 23401), "morning: shuts");
  t.eq(t.block(0, 0, 0).typeId, "nookworks:glazed_potted_closed_eyeblossom", "shut");
});

test("decor_sheet_weathering", async (t) => {
  // Java ChangeOverTimeBlock: none while a less weathered copper block is within 4 (taxicab), else
  // ((more + 1) / (more + same + 1))^2, x0.75 while fresh (it had weathered at a flat rate)
  t.eq(["nookworks:corrugated_sheet", "nookworks:exposed_scrap_bale", "nookworks:waxed_weathered_corrugated_sheet", "minecraft:copper_block",
    "minecraft:exposed_copper", "minecraft:oxidized_cut_copper", "minecraft:waxed_copper_block", "minecraft:copper_ore", "minecraft:copper_torch",
    "minecraft:stone", "nookworks:red_corrugated_sheet"].map((id) => Dawn.copperAge(id)), [0, 1, -1, 0, 1, 3, -1, -1, -1, -1, -1], "copper ages");
  const odds = (x, z) => Math.round(Dawn.weatherOdds(t.block(x, 0, z)) * 1e6) / 1e6;
  t.set(5, 0, 5, "nookworks:corrugated_sheet");
  t.eq(odds(5, 5), 0.75, "alone, fresh: x0.75");
  t.set(7, 0, 5, "nookworks:exposed_corrugated_sheet");
  t.eq(odds(5, 5), 0.75, "one more weathered: (2/2)^2");
  t.set(5, 0, 7, "nookworks:corrugated_sheet");
  t.eq(odds(5, 5), Math.round((2 / 3) ** 2 * 0.75 * 1e6) / 1e6, "and one as weathered: (2/3)^2");
  t.eq(odds(7, 5), 0, "a less weathered one within 4: none");
  t.set(15, 0, 15, "nookworks:exposed_corrugated_sheet");
  t.set(15, 0, 20, "minecraft:copper_block");
  t.eq(odds(15, 15), 1, "five away: not counted");
  t.set(15, 0, 19, "minecraft:copper_block");
  t.eq(odds(15, 15), 0, "four away: counted");
  t.set(18, 0, 2, "nookworks:waxed_corrugated_sheet");
  t.eq(odds(18, 2), 0, "waxed: never");
});

test("decor_book_row_sneaking", async (t) => {
  // sneaking with a book at a bookend, it still stands in the row (Java BookendBlock), not laid flat on top
  t.set(0, 0, 0, "nookworks:bookend", { "minecraft:cardinal_direction": "north", "nookworks:hinge": "left" });
  const tap = (p) => {
    p.isSneaking = true;
    const e = { isFirstEvent: true, player: p, itemStack: p.hand, block: t.block(0, 0, 0), blockFace: "Up", cancel: false };
    Dawn.bookTap(e);
    return e.cancel;
  };
  t.check(!tap(cropPlayer(new ItemStack("minecraft:book", 1), mc.GameMode.Adventure)), "not in adventure mode");
  const p = cropPlayer(new ItemStack("minecraft:book", 2));
  t.check(tap(p), "the click is the row's");
  await sleepT(2);
  t.eq([store.get(t.block(0, 0, 0))?.books?.length, p.hand?.amount, t.block(0, 1, 0).typeId], [1, 1, "minecraft:air"], "stood in the row, none laid on top");
});

test("decor_trimmed_vines_many", async (t) => {
  // one world property holds 32767 characters (some 430 cut vines): past that they're kept in parts
  const size = () => Object.keys(JSON.parse(store.getBig("trimmedVines") ?? "{}")).length;
  const before = size();
  let n = 0;
  // all in one tick: the 100-tick tidy forgets cuts with no vine there, and must not run in between
  for (let x = -2; x <= 20; x++) for (let z = -2; z <= 20; z++) n += F.trimVine(t.block(x, 12, z)) ? 1 : 0;
  t.eq([n, size() - before, typeof world.getDynamicProperty("trimmedVines#1")], [529, 529, "string"], "all kept, in parts");
  await sleepT(110);
  t.check(size() <= before, "no vines there: forgotten again");
});

test("decor_glazed_pot_take", async (t) => {
  // Java FlowerPotBlock: another plant in hand does nothing to a full pot; any other hand takes its plant out (it had
  // needed an empty one)
  const full = handlers.get("nookworks:glazed_potted_poppy"), empty = handlers.get("nookworks:glazed_flower_pot");
  t.set(0, 0, 0, "nookworks:glazed_potted_poppy");
  full.interact({ block: t.block(0, 0, 0), player: cropPlayer(new ItemStack("minecraft:dandelion", 1)) });
  t.eq(t.block(0, 0, 0).typeId, "nookworks:glazed_potted_poppy", "a plant in hand: no change");
  full.interact({ block: t.block(0, 0, 0), player: cropPlayer(new ItemStack("minecraft:stick", 1)) });
  t.eq(t.block(0, 0, 0).typeId, "nookworks:glazed_flower_pot", "a stick in hand: taken out");
  const p = cropPlayer(new ItemStack("minecraft:dandelion", 2));
  empty.interact({ block: t.block(0, 0, 0), player: p });
  t.eq([t.block(0, 0, 0).typeId, p.hand.amount], ["nookworks:glazed_potted_dandelion", 1], "and a plant goes in");
});
