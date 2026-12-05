// Tests for tools and the rope's tied loads (docs/spec/tools.md): Wrench, Building Wand, hammers, felling helpers,
// Magnet, Oil Can / Fireproof Coating / Soap, tied loads, and the amethyst cluster under a hammer (misc.md D14).
import * as mc from "@minecraft/server";
import { world, system, BlockPermutation, ItemStack } from "@minecraft/server";
import { test } from "./registry.js";
import { sleep } from "./runner.js";
import { handlers } from "../lib/blocks.js";
import { turned, plankSwap, wrenchPlan, sideSetting, benchFacing } from "../features/wrench.js";
import { refresh } from "../features/connect.js";
import { plan, boxCells, fits, spread, undo, outlineOf, dotsOf, digDrops, WORK, COPPER, REFUSED } from "../features/wand.js";
import { hammerTargets, isHammer, isEarthmover, magnetStack, magnetActive, inSight, pull, nearerRival, bottleRefusal, bottleMob, letOut } from "../features/tools.js";
import { shelfPower, earthmoverRefusal, toEarthmover, enchantEarthmover, offerLevel, enchantRootbound } from "../features/tools.js";
import { connectedLeaves, anchored, places, replantOf, breakAll, isRootbound } from "../features/chain_breaking.js";
import { recover } from "../features/wrench.js";
import { breakOpen } from "../features/tied_loads.js";
import { isPost, LIGHTS, closest, touchAt, glowOf, lightsOf, relight, setLight, inTheSun, hangASecond, growVine, tendVine, takenDown, pointAt } from "../features/rope.js";
import { pickSpan, spanTakes, useSpan, hangsUnder } from "../features/rope.js";
import { isAsleep } from "../lib/blocks.js";
import { portsOf } from "../lib/fluids.js";
import { dataMapLookup } from "../lib/ids.js";
import { DATA } from "../generated/data.js";
import { setting, setSetting } from "../features/settings.js";
import { invs, containerOfBlock } from "../lib/invent.js";
import { oreKind, hardness, fullCubeType, replaceable } from "../features/toolkit.js";
import { washed, parts, setOiled, isOiled, scrub, flammable, coat, isCoated, guardCoats, coatSections } from "../features/items2.js";
import { getBig } from "../lib/store.js";
import { tie, tieCheck, loadAt, untie, isTied } from "../features/tied_loads.js";
import { breakByPlayer } from "../lib/blocks.js";

/** A stand-in player (BDS has none): creative unless told, holding `hand`. */
function fakePlayer(t, { at = t.at(0, 0, 0), sneak = false, hand, mode = mc.GameMode.Creative } = {}) {
  const eq = new Map();
  if (hand) eq.set(mc.EquipmentSlot.Mainhand, hand);
  const p = {
    typeId: "minecraft:player", id: "fake-tools-" + Math.floor(Math.random() * 1e9), isValid: true, isSneaking: sneak, bars: [],
    dimension: t.dim, location: { x: at.x + 0.5, y: at.y, z: at.z + 0.5 },
    getGameMode: () => mode,
    getComponent: (n) => (n === "minecraft:equippable" ? { getEquipment: (s) => eq.get(s), setEquipment: (s, v) => eq.set(s, v) } : undefined),
    getHeadLocation: () => ({ x: at.x + 0.5, y: at.y + 1.62, z: at.z + 0.5 }),
    getViewDirection: () => ({ x: 0, y: -1, z: 0 }),
    getBlockFromViewDirection: () => undefined,
    playSound() {},
    onScreenDisplay: { setActionBar: (m) => p.bars.push(JSON.stringify(m)) },
  };
  return p;
}
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

test("tools_wrench_turns", async (t) => {
  const f = t.set(0, 0, 0, "minecraft:furnace", { "minecraft:cardinal_direction": "north" });
  t.eq(turned(f, false)?.perm.getState("minecraft:cardinal_direction"), "east", "furnace: north -> east");
  t.eq(turned(f, true)?.perm.getState("minecraft:cardinal_direction"), "west", "furnace back: north -> west");
  const log = t.set(2, 0, 0, "minecraft:oak_log", { pillar_axis: "y" });
  t.eq(turned(log, false)?.perm.getState("pillar_axis"), "x", "log: y -> x");
  const hop = t.set(4, 0, 0, "minecraft:hopper", { facing_direction: 0 });
  t.eq(turned(hop, false)?.perm.getState("facing_direction"), 2, "hopper: down -> north (never up)");
  const st = t.set(6, 0, 0, "minecraft:oak_stairs", { weirdo_direction: 0 });
  t.eq(turned(st, false)?.perm.getState("weirdo_direction"), 2, "stairs: east -> south");
  t.set(8, 0, 0, "minecraft:wooden_door", { upper_block_bit: false });
  t.set(8, 1, 0, "minecraft:wooden_door", { upper_block_bit: true });
  t.eq(turned(t.block(8, 0, 0), false), null, "a door half is not turned");
  // a torch on a wall needs a wall where it turns to
  t.set(10, 0, 0, "minecraft:stone");
  const torch = t.set(10, 0, 1, "minecraft:torch", { torch_facing_direction: "south" });
  t.eq(turned(torch, false), "fail", "torch with no wall to the west");
});

test("tools_wrench_planks_gate_fence", async (t) => {
  const pl = t.set(0, 0, 0, "minecraft:oak_planks");
  t.eq(plankSwap(pl)?.type.id, "nookworks:turned_oak_planks", "planks -> turned");
  const tp = t.set(1, 0, 0, "nookworks:turned_oak_planks");
  t.eq(plankSwap(tp)?.type.id, "minecraft:oak_planks", "turned -> planks");
  const sl = t.set(2, 0, 0, "minecraft:oak_slab", { "minecraft:vertical_half": "top" });
  const ts = plankSwap(sl);
  t.eq([ts?.type.id, ts?.getState("nookworks:type")], ["nookworks:turned_oak_slab", "top"], "slab keeps its half");
  t.eq(plankSwap(t.set(3, 0, 0, "minecraft:stone")), null, "stone is no plank");
  // sneak: a gate lowered, and kept so when a neighbour changes
  const p = fakePlayer(t, { at: t.at(4, 0, 3), sneak: true, hand: new ItemStack("nookworks:wrench") });
  const g = t.set(4, 0, 0, "minecraft:fence_gate", { direction: 0 });
  const doIt = wrenchPlan(p, g, "Up", undefined);
  t.check(!!doIt, "a gate click is taken");
  doIt();
  t.eq(t.block(4, 0, 0).permutation.getState("in_wall_bit"), true, "gate lowered");
  // a fence's arm parted by a hit on it
  const fence = t.set(8, 0, 0, "minecraft:oak_fence");
  t.set(8, 0, -1, "minecraft:oak_fence");
  await sleep(2);
  const plan2 = wrenchPlan(p, t.block(8, 0, 0), "Up", { x: 0.5, y: 1, z: 0.05 });
  t.check(!!plan2, "a fence click is taken");
  const ok = plan2();
  console.warn(`[nookworks-test] INFO fence connection settable: ${ok} north=${t.block(8, 0, 0).permutation.getState("minecraft:connection_north")} mark=${sideSetting(t.block(8, 0, 0), "north")}`);
  t.eq(sideSetting(fence, "north") !== undefined, true, "the side is marked");
  t.eq(t.block(8, 0, 0).permutation.getState("minecraft:connection_north"), false, "fence arm parted");
  // a wall's side parted, and kept when a block is set beside it
  t.set(12, 0, 0, "minecraft:cobblestone_wall");
  t.set(12, 0, -1, "minecraft:cobblestone_wall");
  await sleep(2);
  const joined = t.block(12, 0, 0).permutation.getState("wall_connection_type_north");
  wrenchPlan(p, t.block(12, 0, 0), "Up", { x: 0.5, y: 1, z: 0.02 })();
  t.eq([joined !== "none", t.block(12, 0, 0).permutation.getState("wall_connection_type_north")], [true, "none"], "wall side parted");
});

test("tools_wand_spread_box", async (t) => {
  for (let x = 0; x < 3; x++) t.set(x, 0, 0, "minecraft:stone");
  const tgt = plan(t.dim, t.at(0, 0, 0), "up", t.block(0, 0, 0).permutation);
  t.eq(tgt.length, 3, "three squares above the row");
  t.eq([boxCells(t.at(0, 0, 0), t.at(2, 2, 2), "fill").length, boxCells(t.at(0, 0, 0), t.at(2, 2, 2), "hollow").length, boxCells(t.at(0, 0, 0), t.at(2, 2, 2), "frame").length], [27, 26, 20], "box cells");
  t.eq([fits({ x: 0, y: 0, z: 0 }, { x: 31, y: 3, z: 31 }), fits({ x: 0, y: 0, z: 0 }, { x: 32, y: 0, z: 0 }), fits({ x: 0, y: 0, z: 0 }, { x: 31, y: 4, z: 31 })], [true, false, false], "box limits");
  const wand = new ItemStack("nookworks:building_wand");
  const p = fakePlayer(t, { at: t.at(1, 0, 3), hand: wand });
  t.eq(spread(p, wand, t.block(0, 0, 0), "up"), 3, "creative spread places 3");
  t.eq([0, 1, 2].every((x) => t.block(x, 1, 0).typeId === "minecraft:stone"), true, "placed on top");
  t.eq(undo(p), 3, "undone");
  t.eq([0, 1, 2].every((x) => t.block(x, 1, 0).isAir), true, "taken back");
});

test("tools_hammer_targets", async (t) => {
  const hammer = new ItemStack("nookworks:stone_hammer");
  t.check(isHammer(hammer) && !isEarthmover(hammer), "a hammer");
  for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) t.set(x, 0, z, "minecraft:stone");
  t.set(0, 0, 0, "minecraft:obsidian");
  t.set(2, 0, 0, "minecraft:chest");
  t.set(0, 0, 2, "minecraft:dirt");
  const got = hammerTargets(t.dim, t.at(1, 0, 1), "minecraft:stone", "up", hammer);
  t.eq(got.length, 5, "no obsidian, chest or dirt");
  const em = new ItemStack("nookworks:stone_hammer_earthmover");
  t.check(isHammer(em) && isEarthmover(em), "Earthmover kind is a hammer");
  t.eq(hammerTargets(t.dim, t.at(1, 0, 1), "minecraft:stone", "up", em).length, 6, "Earthmover takes the dirt too");
  t.eq([oreKind("minecraft:deepslate_iron_ore"), oreKind("minecraft:lit_redstone_ore"), oreKind("minecraft:stone")], ["iron", "redstone", null], "ore kinds");
  t.eq([hardness("minecraft:obsidian"), hardness("minecraft:bedrock"), fullCubeType("minecraft:oak_fence"), fullCubeType("minecraft:stone")], [50, -1, false, true], "block facts");
});

test("tools_d14_cluster", async (t) => {
  for (const [tool, want] of [["nookworks:stone_hammer", 4], ["nookworks:velarium_pickaxe", 4]]) {
    t.clear();
    t.set(6, 0, 0, "minecraft:amethyst_cluster");
    const p = t.at(6, 0, 0);
    t.dim.runCommand(`loot spawn ${p.x} ${p.y + 1} ${p.z} mine ${p.x} ${p.y} ${p.z} ${tool}`);
    await sleep(2);
    let n = 0;
    for (const e of t.dim.getEntities({ location: p, maxDistance: 3, type: "minecraft:item" })) n += e.getComponent("minecraft:item").itemStack.amount;
    t.eq(n, want, `${tool} shards`);
  }
});

test("tools_leaves_rootbound", async (t) => {
  const logs = [];
  for (let y = 0; y < 4; y++) logs.push(t.set(10, y, 10, "minecraft:oak_log").location);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (dx || dz) t.set(10 + dx, 3, 10 + dz, "minecraft:oak_leaves", { persistent_bit: false });
  t.set(10, 4, 10, "minecraft:oak_leaves", { persistent_bit: false });
  t.set(12, 3, 10, "minecraft:oak_leaves", { persistent_bit: true });
  const leaves = connectedLeaves(t.dim, logs);
  t.eq(leaves.length, 9, "the crown's natural leaves");
  t.eq(anchored(t.dim, t.at(10, 4, 10)), true, "held by the log under it");
  for (const l of logs) t.dim.getBlock(l).setType("minecraft:air");
  t.eq(anchored(t.dim, t.at(10, 4, 10)), false, "no log left");
  const one = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }];
  t.eq(places(one, { x: 0, y: 0, z: 0 }, {}).length, 1, "one sapling for a 1-wide trunk");
  const four = [];
  for (const [x, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) four.push({ x, y: 0, z }, { x, y: 1, z });
  t.eq(places(four, { x: 0, y: 0, z: 0 }, {}).length, 4, "four for a 2x2");
  t.eq(places(one, { x: 0, y: 0, z: 0 }, { four_only: true }).length, 0, "dark oak only from four");
  t.check(/oak_sapling/.test(replantOf("minecraft:oak_leaves")?.sapling ?? ""), "oak leaves replant oak");
});

test("tools_magnet", async (t) => {
  const on = magnetStack("nookworks:magnet", true);
  t.eq([on.typeId, magnetActive(on), magnetActive(magnetStack("nookworks:magnet", false))], ["nookworks:magnet_on", true, false], "switched kinds");
  const p = fakePlayer(t, { at: t.at(2, 0, 2) });
  const it = t.dim.spawnItem(new ItemStack("minecraft:dirt"), { x: t.at(6, 0, 2).x + 0.5, y: t.at(6, 0, 2).y + 0.1, z: t.at(6, 0, 2).z + 0.5 });
  await sleep(14); // Java's pickup delay of a dropped item
  t.check(inSight(p, it), "in sight across open ground");
  const x0 = it.location.x;
  t.check(pull(p, 8) >= 1, "pulled");
  await sleep(3);
  t.check(it.location.x < x0 - 0.3, `drawn toward the player (${x0} -> ${it.location.x})`);
  // two magnets reaching one thing: it goes to the nearer player (Java rivals), not to whoever was ticked last
  const near = fakePlayer(t, { at: t.at(8, 0, 2) }), far = fakePlayer(t, { at: t.at(-8, 0, 2) });
  const both = t.dim.spawnItem(new ItemStack("minecraft:dirt"), { x: t.at(6, 0, 2).x + 0.5, y: t.at(6, 0, 2).y + 0.1, z: t.at(6, 0, 2).z + 0.5 });
  await sleep(2);
  t.eq([nearerRival([{ o: near, r: 8 }], p.location, both), nearerRival([{ o: far, r: 16 }], p.location, both), nearerRival([{ o: near, r: 1 }], p.location, both)],
    [true, false, false], "the nearer magnet that reaches it takes it");
  // a wall between
  for (let y = 0; y < 3; y++) t.set(4, y, 2, "minecraft:stone");
  const hid = t.dim.spawnItem(new ItemStack("minecraft:dirt"), { x: t.at(6, 0, 2).x + 0.5, y: t.at(6, 0, 2).y + 0.1, z: t.at(6, 0, 2).z + 0.5 });
  await sleep(2);
  t.check(!inSight(p, hid), "walled off");
});

test("tools_oil_coat_soap", async (t) => {
  t.eq([washed("minecraft:red_wool"), washed("minecraft:white_wool"), washed("minecraft:light_blue_stained_glass_pane"), washed("minecraft:red_concrete"), washed("minecraft:purple_terracotta")],
    ["minecraft:white_wool", null, "minecraft:glass_pane", null, "minecraft:hardened_clay"], "what washes");
  t.eq([flammable("minecraft:oak_planks"), flammable("minecraft:crimson_planks"), flammable("minecraft:red_wool"), flammable("minecraft:stone"), flammable("minecraft:flowering_azalea")], [true, false, true, false, true], "what burns");
  t.set(0, 0, 0, "minecraft:wooden_door", { upper_block_bit: false });
  t.set(0, 1, 0, "minecraft:wooden_door", { upper_block_bit: true });
  const ps = parts(t.block(0, 1, 0));
  t.eq(ps.length === 2 && same(ps[1], t.at(0, 0, 0)), true, "a door's other half");
  for (const q of parts(t.block(0, 0, 0))) setOiled(t.dim, q, true);
  t.check(isOiled(t.dim, t.at(0, 0, 0)) && isOiled(t.dim, t.at(0, 1, 0)), "both halves oiled");
  t.check(scrub(t.block(0, 1, 0)), "soap takes the oil");
  t.check(!isOiled(t.dim, t.at(0, 0, 0)) && !isOiled(t.dim, t.at(0, 1, 0)), "both halves clean");
  const wool = t.set(2, 0, 0, "minecraft:red_wool");
  t.check(scrub(wool) && t.block(2, 0, 0).typeId === "minecraft:white_wool", "red wool washed white");
  // a coat puts out fire beside it, and goes when the block does
  t.set(4, 0, 0, "minecraft:oak_planks");
  coat(t.dim, t.at(4, 0, 0), "minecraft:oak_planks");
  t.set(4, 1, 0, "minecraft:fire");
  await sleep(8);
  t.eq(t.block(4, 1, 0).typeId, "minecraft:air", "fire beside a coated block put out");
  t.set(4, 0, 0, "minecraft:stone");
  for (let i = 0; i < 200 && isCoated(t.dim, t.at(4, 0, 0)); i++) guardCoats(t.dim); // a few coats a pass, in turn
  t.check(!isCoated(t.dim, t.at(4, 0, 0)), "coat forgotten under another block");
  // many coats: kept past one world property's 32767 characters
  const far = (i) => ({ x: 30000000 + i, y: -64, z: 30000000 });
  try {
    for (let i = 0; i < 800; i++) coat(t.dim, far(i), "minecraft:oak_planks");
    const saved = JSON.parse(getBig(`fc|${t.dim.id}`));
    t.check(JSON.stringify(saved).length > 32767 && saved[`${far(799).x},-64,30000000`] === "minecraft:oak_planks", "all 800 saved");
  } finally {
    for (let i = 0; i < 800; i++) coat(t.dim, far(i), null);
  }
  t.check(coatSections(t.dim.id).every((s) => s.min.x < 30000000), "the sections made again once those are gone");
});

test("tools_tied_refusals", async (t) => {
  t.eq(tieCheck(t.set(0, 0, 0, "minecraft:oak_fence")).why, "not_whole", "a fence");
  t.eq(tieCheck(t.set(2, 0, 0, "minecraft:mob_spawner")).why, "not_carriable", "a spawner");
  t.eq(tieCheck(t.set(4, 0, 0, "minecraft:bedrock")).why, "not_carriable", "bedrock");
  t.set(6, 0, 0, "minecraft:stone");
  t.set(7, 0, 0, "minecraft:stone");
  t.eq(tieCheck(t.block(6, 0, 0)).why, "walled_in", "a full block beside it");
  t.set(9, 0, 0, "minecraft:stone");
  t.set(9, 1, 0, "minecraft:oak_slab");
  t.eq(tieCheck(t.block(9, 0, 0)).set?.length, 1, "a slab on top is no wall; the floor does not count");
  t.check(!!tieCheck(t.set(11, 0, 0, "nookworks:copper_tank")).set, "a carriable machine");
});

test("tools_tied_hoist_lower_fall", async (t) => {
  // a rope from a ceiling at y 4 down to y 1, a chest under it
  t.set(2, 4, 2, "minecraft:stone");
  for (let y = 1; y <= 3; y++) t.set(2, y, 2, "nookworks:rope");
  const chest = t.set(2, 0, 2, "minecraft:chest");
  chest.getComponent("minecraft:inventory").container.setItem(3, new ItemStack("minecraft:diamond", 5));
  const rec = tie(t.block(2, 0, 2), undefined);
  t.check(!!rec && isTied(t.block(2, 0, 2)), "tied");
  await sleep(1);
  t.eq(t.dim.getEntities({ type: "nookworks:rope_wrap", location: { x: t.at(2, 1, 2).x + 0.5, y: t.at(2, 1, 2).y, z: t.at(2, 1, 2).z + 0.5 }, maxDistance: 0.5 }).length, 1, "rope drawn round it");
  const rope = handlers.get("nookworks:rope");
  const bare = fakePlayer(t, { at: t.at(4, 0, 4) });
  // pull up: the end segment comes off, the chest comes up a row with its contents
  rope.interact({ block: t.block(2, 3, 2), player: bare });
  t.eq([t.block(2, 1, 2).typeId, t.block(2, 0, 2).typeId], ["minecraft:chest", "minecraft:air"], "hoisted a row");
  t.eq(t.block(2, 1, 2).getComponent("minecraft:inventory").container.getItem(3)?.amount, 5, "contents kept");
  t.check(!!loadAt(t.dim, t.at(2, 1, 2)) && !loadAt(t.dim, t.at(2, 0, 2)), "the load moved with it");
  // up against the top: one segment left
  rope.interact({ block: t.block(2, 2, 2), player: bare });
  t.eq(t.block(2, 2, 2).typeId, "minecraft:chest", "hoisted again");
  rope.interact({ block: t.block(2, 3, 2), player: bare });
  t.eq([t.block(2, 3, 2).typeId, t.block(2, 2, 2).typeId], ["nookworks:rope", "minecraft:chest"], "at the top: refused");
  t.check(bare.bars.some((b) => b.includes("tied_load.at_top")), "told so");
  // let down with Rope in hand: the chest goes down, a rope where it was
  const roper = fakePlayer(t, { at: t.at(4, 0, 4), hand: new ItemStack("nookworks:rope", 4) });
  rope.interact({ block: t.block(2, 3, 2), player: roper });
  t.eq([t.block(2, 2, 2).typeId, t.block(2, 1, 2).typeId], ["nookworks:rope", "minecraft:chest"], "let down a row");
  // cut loose: it falls to the floor and rests there, still tied
  t.block(2, 2, 2).setType("minecraft:air");
  t.block(2, 3, 2).setType("minecraft:air");
  await sleep(20);
  t.eq([t.block(2, 1, 2).typeId, t.block(2, 0, 2).typeId], ["minecraft:air", "minecraft:chest"], "fallen");
  const r2 = loadAt(t.dim, t.at(2, 0, 2));
  t.check(!!r2 && r2.resting, "resting, still tied");
  t.eq(t.block(2, 0, 2).getComponent("minecraft:inventory").container.getItem(3)?.amount, 5, "contents kept after the fall");
  // untied: no load left, no wrap
  untie(r2);
  await sleep(1);
  t.check(!isTied(t.block(2, 0, 2)), "untied");
  t.eq(t.dim.getEntities({ type: "nookworks:rope_wrap", location: t.at(2, 1, 2), maxDistance: 2 }).length, 0, "wrap gone");
  // a tied block broken: its rope drops
  t.set(6, 0, 2, "minecraft:stone");
  tie(t.block(6, 0, 2), undefined);
  breakByPlayer(t.block(6, 0, 2), undefined);
  await sleep(2);
  const ropes = t.dim.getEntities({ type: "minecraft:item", location: t.at(6, 0, 2), maxDistance: 2 }).filter((e) => e.getComponent("minecraft:item").itemStack.typeId === "nookworks:rope");
  t.eq(ropes.length, 1, "the rope dropped");
  t.check(!loadAt(t.dim, t.at(6, 0, 2)), "load gone with the block");
  t.check(replaceable(t.block(6, 0, 2)), "block broken");
});

test("tools_wand_outline", async (t) => {
  for (let x = 0; x < 3; x++) t.set(x, 0, 0, "minecraft:stone");
  const wand = new ItemStack("nookworks:building_wand");
  const p = fakePlayer(t, { at: t.at(1, 0, 3), hand: wand });
  const o = outlineOf(p, wand, t.block(0, 0, 0), "up");
  t.eq([o?.colour, o?.segs.length], [WORK, 8], "spread: brass rim of the three squares above (8 unit edges)");
  const dots = dotsOf(o.segs);
  t.eq([dots.length, dots.every((d) => Math.abs(d.y - (t.at(0, 2, 0).y + 0.02)) < 1e-6)], [32, true], "4 dots an edge, on top of the squares");
  const rw = new ItemStack("nookworks:reinforced_building_wand");
  rw.setDynamicProperty("mode", "fill");
  const one = outlineOf(p, rw, t.block(0, 0, 0), "up");
  t.eq([one.colour, one.segs.length, dotsOf(one.segs).length], [WORK, 20, 56], "box mode, no corner yet: the square a corner would take");
  rw.setDynamicProperty("box", JSON.stringify({ dim: t.dim.id, a: t.at(0, 1, 0), b: t.at(40, 1, 0), tpl: { type: "minecraft:stone", states: {} } }));
  const big = outlineOf(p, rw, t.block(0, 0, 0), "up");
  const bd = dotsOf(big.segs);
  t.eq([big.colour, bd.length <= 248], [REFUSED, true], "a box too big shows brick red, its dots capped");
  rw.setDynamicProperty("box", undefined);
  rw.setDynamicProperty("mode", "replace");
  t.eq(outlineOf(p, rw, t.block(0, 0, 0), "up"), null, "replace with nothing in the off hand: nothing shown");
  p.getComponent("minecraft:equippable").setEquipment(mc.EquipmentSlot.Offhand, new ItemStack("minecraft:oak_planks"));
  const r = outlineOf(p, rw, t.block(0, 0, 0), "up");
  t.eq([r?.colour, r?.segs.length], [REFUSED, 8], "replace refused (no pickaxe): the surface in brick red");
  t.check(COPPER !== REFUSED, "copper is its own colour");
});

test("tools_wand_replace_seeded", async (t) => {
  const g = t.set(0, 0, 0, "minecraft:gravel");
  const p = fakePlayer(t, { mode: mc.GameMode.Survival });
  const first = digDrops(p, g, { none: true });
  t.eq([first.length, ["minecraft:gravel", "minecraft:flint"].includes(first[0]?.typeId)], [1, true], "gravel or flint");
  let same = true;
  for (let i = 0; i < 6; i++) {
    const again = digDrops(p, t.block(0, 0, 0), { none: true });
    same &&= again.length === 1 && again[0].typeId === first[0].typeId && again[0].amount === first[0].amount;
  }
  t.check(same, "the same square rolls the same drops again");
  t.eq(t.dim.getEntities({ type: "minecraft:item", location: t.at(0, 0, 0), maxDistance: 2 }).length, 0, "no items left lying");
});

test("tools_wrench_bench_shelf", async (t) => {
  const lr = (x, z) => ["nookworks:left", "nookworks:right"].map((s) => t.block(x, 0, z).permutation.getState(s));
  const FD = "minecraft:cardinal_direction";
  t.set(0, 0, 0, "nookworks:oak_bench", { [FD]: "north" });
  t.set(1, 0, 0, "nookworks:oak_bench", { [FD]: "south" });
  t.set(3, 0, 0, "nookworks:oak_bench", { [FD]: "north" });
  t.set(4, 0, 0, "nookworks:oak_bench", { [FD]: "east" });
  for (const x of [0, 1, 3, 4]) refresh(t.block(x, 0, 0));
  t.eq([lr(0, 0), lr(1, 0)], [[true, false], [true, false]], "benches on one line join (left is clockwise of facing)");
  t.eq(lr(3, 0), [false, false], "a bench turned across does not join");
  const p = fakePlayer(t, { at: t.at(0, 0, -2), sneak: true, hand: new ItemStack("nookworks:wrench") });
  const part = wrenchPlan(p, t.block(0, 0, 0), "Up", { x: 0.9, y: 0.5, z: 0.5 });
  t.check(!!part, "a sneak click on the end by the other bench is taken");
  part();
  t.eq([lr(0, 0), lr(1, 0), sideSetting(t.block(0, 0, 0), "east"), sideSetting(t.block(1, 0, 0), "west")], [[false, false], [false, false], "off", "off"], "kept apart, marked on both");
  wrenchPlan(p, t.block(0, 0, 0), "Up", { x: 0.9, y: 0.5, z: 0.5 })();
  t.eq([lr(0, 0), sideSetting(t.block(0, 0, 0), "east")], [[true, false], undefined], "joined again");
  wrenchPlan(p, t.block(0, 0, 0), "Up", { x: 0.9, y: 0.5, z: 0.5 })();
  t.set(1, 0, 0, "minecraft:air");
  refresh(t.block(0, 0, 0));
  t.eq(sideSetting(t.block(0, 0, 0), "east"), undefined, "the mark goes with the bench beside it");
  // wall shelves join one facing the same way
  t.set(0, 0, 3, "nookworks:oak_wall_shelf", { [FD]: "south" });
  t.set(1, 0, 3, "nookworks:oak_wall_shelf", { [FD]: "south" });
  t.set(2, 0, 3, "nookworks:oak_wall_shelf", { [FD]: "north" });
  for (const x of [0, 1, 2]) refresh(t.block(x, 0, 3));
  t.eq([lr(0, 3), lr(1, 3), lr(2, 3)], [[false, true], [true, false], [false, false]], "shelves join only facing the same way");
  wrenchPlan(p, t.block(1, 0, 3), "South", { x: 0.1, y: 0.5, z: 0.5 })();
  t.eq([lr(0, 3), lr(1, 3)], [[false, false], [false, false]], "shelves kept apart");
  // set down not sneaking, a bench runs on from one beside it
  t.set(6, 0, 6, "nookworks:oak_bench", { [FD]: "north" });
  t.set(7, 0, 6, "nookworks:oak_bench", { [FD]: "south" });
  t.set(5, 0, 6, "nookworks:oak_bench", { [FD]: "north" });
  const nb = t.block(6, 0, 6);
  t.eq([benchFacing(nb, "north", null), benchFacing(nb, "north", "east"), benchFacing(nb, "east", null)], ["north", "south", "south"], "facing taken from a bench beside it");
});

test("tools_earthmover_table", async (t) => {
  const table = t.set(2, 0, 2, "minecraft:enchanting_table");
  for (let x = 0; x <= 4; x++) t.set(x, 0, 0, "minecraft:bookshelf");
  for (let x = 1; x <= 3; x++) t.set(x, 1, 0, "minecraft:bookshelf");
  t.eq(shelfPower(t.dim, table.location), 8, "eight shelves two out");
  t.set(2, 0, 1, "minecraft:stone");
  t.eq(shelfPower(t.dim, table.location), 5, "a block between hides three");
  const slots = [new ItemStack("minecraft:lapis_lazuli", 2)];
  const inv = { size: 1, getItem: (i) => slots[i], setItem: (i, s) => (slots[i] = s) };
  const p = fakePlayer(t, { at: t.at(2, 0, 4), sneak: true, hand: new ItemStack("nookworks:stone_hammer"), mode: mc.GameMode.Survival });
  const eq = p.getComponent;
  p.getComponent = (n) => (n === "minecraft:inventory" ? { container: inv } : eq(n));
  p.level = 20;
  p.addLevels = (n) => (p.level += n);
  t.eq(earthmoverRefusal(p, table)?.[0], "nookworks.bedrock.earthmover_shelves", "too few shelves");
  t.set(2, 0, 1, "minecraft:air");
  t.eq(earthmoverRefusal(p, table)?.[0], "nookworks.bedrock.earthmover_lapis", "too little lapis");
  slots[0] = new ItemStack("minecraft:lapis_lazuli", 5);
  p.level = 10;
  t.eq(earthmoverRefusal(p, table)?.[0], "nookworks.bedrock.earthmover_levels", "too low a level");
  p.level = 15;
  t.eq(earthmoverRefusal(p, table), ["nookworks.bedrock.earthmover_levels", 16], "8 shelves: the third offer asks level 16 (Java's least cost)");
  t.eq([offerLevel(8), offerLevel(12), offerLevel(15), offerLevel(20)], [16, 24, 30, 30], "twice the shelves, 15 counted at most");
  p.level = 20;
  t.eq(toEarthmover(new ItemStack("nookworks:stone_hammer")).typeId, "nookworks:stone_hammer_earthmover", "the Earthmover kind");
  t.check(enchantEarthmover(p, table), "made");
  const h = p.getComponent("minecraft:equippable").getEquipment(mc.EquipmentSlot.Mainhand);
  t.eq([isEarthmover(h), p.level, slots[0]?.amount], [true, 17, 2], "3 levels and 3 lapis taken");
  // Rootbound, the axe's: the same offer (Java: cost 15-65 too), its own words
  p.getComponent("minecraft:equippable").setEquipment(mc.EquipmentSlot.Mainhand, new ItemStack("minecraft:iron_axe"));
  t.eq(earthmoverRefusal(p, table, "rootbound"), ["nookworks.bedrock.rootbound_lapis", 3], "an axe: Rootbound's words");
  t.check(!enchantRootbound(p, table), "not without the lapis");
  slots[0] = new ItemStack("minecraft:lapis_lazuli", 5);
  t.check(enchantRootbound(p, table), "made Rootbound");
  const axe = p.getComponent("minecraft:equippable").getEquipment(mc.EquipmentSlot.Mainhand);
  t.eq([isRootbound(axe), p.level, slots[0]?.amount], [true, 14, 2], "marked; 3 levels and 3 lapis taken");
  t.check(!enchantRootbound(p, table), "not twice");
  p.getComponent("minecraft:equippable").setEquipment(mc.EquipmentSlot.Mainhand, new ItemStack("nookworks:stone_hammer"));
  t.check(!enchantRootbound(p, table), "a hammer is no axe");
});

/** A survival stand-in with an inventory (slot 0 in hand) for breakAll / recover. */
function invPlayer(t, slots, opts = {}) {
  const p = fakePlayer(t, { mode: mc.GameMode.Survival, ...opts });
  const inv = { size: slots.length, getItem: (i) => slots[i], setItem: (i, s) => (slots[i] = s), addItem: (s) => void slots.push(s) };
  const eq = p.getComponent;
  p.getComponent = (n) => (n === "minecraft:inventory" ? { container: inv } : eq(n));
  p.selectedSlotIndex = 0;
  p.runCommand = (c) => {
    try {
      t.dim.runCommand(c.replace(/ mainhand$/, ` ${slots[0]?.typeId ?? ""}`));
    } catch {}
  };
  return p;
}

test("tools_break_all_margin", async (t) => {
  const was = setting("protectTools");
  const hammer = (left) => {
    const s = new ItemStack("nookworks:stone_hammer");
    const d = s.getComponent("minecraft:durability");
    d.damage = d.maxDurability - left;
    return s;
  };
  const row = (z) => [0, 1, 2, 3].map((x) => t.set(x, 0, z, "minecraft:stone").location);
  try {
    // the block clicked took its point already (4 -> 3 left): Java keeps 2 for it with protectTools, 1 here
    setSetting("protectTools", true);
    let slots = [hammer(3)];
    t.eq(breakAll(invPlayer(t, slots), t.dim, row(0), { before: hammer(4) }), 2, "protectTools: two extra, as Java (4 left: 2 extra, the clicked one, 1 left)");
    t.eq(slots[0] && slots[0].getComponent("minecraft:durability").maxDurability - slots[0].getComponent("minecraft:durability").damage, 1, "one point left");
    setSetting("protectTools", false);
    slots = [hammer(3)];
    t.eq(breakAll(invPlayer(t, slots), t.dim, row(2), { before: hammer(4) }), 3, "unprotected: every point used, as Java's clicked block takes the last");
    t.eq(slots[0], undefined, "the hammer broke on the last extra block");
    // broken on the block clicked: nothing more is dug by a bare hand
    slots = [undefined];
    t.eq(breakAll(invPlayer(t, slots), t.dim, row(4), { before: hammer(1) }), 0, "a tool broken on the block clicked digs no more");
    t.check([0, 1, 2, 3].every((x) => t.block(x, 0, 4).typeId === "minecraft:stone"), "the row stands");
  } finally {
    setSetting("protectTools", was);
  }
});

test("tools_recover_creative", async (t) => {
  const id = "nookworks:crusher";
  t.set(1, 0, 1, id);
  await sleep(2);
  const b = t.block(1, 0, 1);
  if (invs.has(id)) containerOfBlock(b).setItem(0, new ItemStack("minecraft:cobblestone", 3));
  const slots = [new ItemStack("nookworks:wrench")];
  const p = invPlayer(t, slots, { at: t.at(1, 0, 3), mode: mc.GameMode.Creative });
  t.check(recover(p, b), "taken up");
  await sleep(2);
  const ids = slots.slice(1).map((s) => s?.typeId);
  t.check(ids.includes(id), `creative: the machine handed over with what it held (${ids.join(",")})`);
  t.check(!invs.has(id) || ids.includes("minecraft:cobblestone"), "its contents caught too");
  t.check(t.block(1, 0, 1).isAir, "gone from the world");
  t.check(!recover(p, t.block(1, 0, 1)), "an air block is not taken up again");
});

test("tools_tied_asleep_killed", async (t) => {
  // a tied tank is no holder: no pipe reaches it; untied, it is again
  const tank = t.set(1, 0, 1, "nookworks:copper_tank");
  await sleep(2);
  const before = portsOf(t.block(1, 0, 1), "up").length;
  const rec = tie(t.block(1, 0, 1), undefined);
  t.check(!!rec && isAsleep(t.block(1, 0, 1)), "a tied block is asleep");
  t.eq([before > 0, portsOf(t.block(1, 0, 1), "up").length], [true, 0], "no ports while tied");
  untie(rec);
  t.check(!isAsleep(t.block(1, 0, 1)) && portsOf(t.block(1, 0, 1), "up").length > 0, "ports again once untied");
  // killed (/kill): broken open where it stands, contents and all, no rope (Java TiedLoadEntity.remove)
  const chest = t.set(5, 0, 5, "minecraft:chest");
  chest.getComponent("minecraft:inventory").container.setItem(0, new ItemStack("minecraft:diamond", 4));
  t.check(!!tie(t.block(5, 0, 5), undefined), "chest tied");
  await sleep(2);
  const w = t.at(5, 1, 5);
  t.dim.runCommand(`kill @e[type=nookworks:rope_wrap,x=${w.x + 0.5},y=${w.y},z=${w.z + 0.5},r=0.6]`);
  await sleep(4);
  let viaCommand = t.block(5, 0, 5).typeId !== "minecraft:chest";
  if (!viaCommand) {
    console.warn("[nookworks-test] INFO /kill on the wrap did not break the load open; trying breakOpen directly");
    breakOpen(loadAt(t.dim, t.at(5, 0, 5)));
    await sleep(2);
  }
  const items = t.dim.getEntities({ type: "minecraft:item", location: t.at(5, 0, 5), maxDistance: 3 }).map((e) => e.getComponent("minecraft:item").itemStack);
  const n = (id) => items.filter((s) => s.typeId === id).reduce((a, s) => a + s.amount, 0);
  t.check(viaCommand, "/kill on the wrap breaks the load open");
  t.eq([t.block(5, 0, 5).typeId, n("minecraft:chest"), n("minecraft:diamond"), n("nookworks:rope")], ["minecraft:air", 1, 4, 0], "broken open: the chest and what it held, no rope");
  t.check(!loadAt(t.dim, t.at(5, 0, 5)), "forgotten");
});

test("tools_rope_posts_lights", async (t) => {
  t.check(isPost(t.set(0, 0, 0, "minecraft:oak_fence")) && isPost(t.set(1, 0, 0, "minecraft:iron_bars")), "fences and bars are posts");
  t.check(!isPost(t.set(2, 0, 0, "minecraft:cobblestone_wall")) && !isPost(t.set(3, 0, 0, "minecraft:fence_gate")), "walls and gates are not");
  t.check(isPost(t.set(4, 0, 0, "nookworks:oak_support", { "nookworks:shape": "bracket" })) && !isPost(t.set(5, 0, 0, "nookworks:oak_support", { "nookworks:shape": "post" })), "a support only as a bracket");
  const dry = DATA.dataMaps["item/drying"];
  t.eq([!!dataMapLookup(dry, "minecraft:cod"), dataMapLookup(dry, "minecraft:pufferfish")], [true, undefined], "a pufferfish does not dry (Java's removal)");
  t.eq([LIGHTS.test("minecraft:lantern"), LIGHTS.test("nookworks:filament_bulb"), LIGHTS.test("nookworks:unlit_lantern"), LIGHTS.test("minecraft:sea_lantern"), LIGHTS.test("nookworks:wind_chime")], [true, true, false, false, false], "what lights where it hangs");
});

test("tools_mob_bottle", async (t) => {
  const mid = (x, y, z) => ({ x: t.at(x, y, z).x + 0.5, y: t.at(x, y, z).y, z: t.at(x, y, z).z + 0.5 });
  const near = (type, x, z, r = 1.5) => t.dim.getEntities({ type, location: mid(x, 0, z), maxDistance: r });
  const p = fakePlayer(t, { at: t.at(0, 0, 0), mode: mc.GameMode.Survival });
  const cow = t.dim.spawnEntity("minecraft:cow", mid(2, 0, 2));
  t.eq(bottleRefusal(cow, p), "message.nookworks.mob_bottle.too_healthy", "a healthy cow is not taken");
  cow.getComponent("minecraft:health").setCurrentValue(4);
  t.eq(bottleRefusal(cow, p), null, "at half health it is");
  const stand = t.dim.spawnEntity("minecraft:armor_stand", mid(8, 0, 8));
  t.eq(bottleRefusal(stand, p), "message.nookworks.mob_bottle.not_capturable", "an armour stand is no mob (no spawn egg)");
  stand.remove();
  const fake = (typeId) => ({ typeId, isValid: true, getComponent: (c) => (c === "minecraft:health" ? { currentValue: 2, effectiveMax: 24 } : undefined) });
  t.eq([bottleRefusal(fake("minecraft:evocation_illager"), p), bottleRefusal(fake("minecraft:tropicalfish"), p)], [null, null], "Bedrock's own ids have their eggs (evoker, tropical fish)");
  // the same cow comes out (name, age, health); a dirt item beside it stays where it was, once
  cow.nameTag = "Daisy";
  cow.triggerEvent("minecraft:entity_born");
  t.dim.spawnItem(new ItemStack("minecraft:dirt", 3), mid(2, 0, 2));
  await sleep(3);
  const baby = !!cow.getComponent("minecraft:is_baby");
  const filled = bottleMob(cow);
  t.check(!!filled && !cow.isValid && !!filled.getDynamicProperty("saved"), "bottled, gone from the world, saved");
  if (!filled) return;
  const id = filled.getDynamicProperty("saved");
  t.eq([filled.getDynamicProperty("mob"), filled.getDynamicProperty("name")], ["minecraft:cow", "Daisy"], "kind and name on the bottle");
  t.check(letOut(filled, t.dim, t.at(6, 0, 2)), "let out");
  await sleep(2);
  const out = near("minecraft:cow", 6, 2);
  t.eq(out.length, 1, "one cow out");
  t.eq([out[0]?.nameTag, !!out[0]?.getComponent("minecraft:is_baby"), out[0]?.getComponent("minecraft:health")?.currentValue], ["Daisy", baby, 4], "the same cow: name, age, health");
  t.check(!world.structureManager.get(id), "its structure is gone once out");
  const dirt = t.dim.getEntities({ type: "minecraft:item", location: mid(4, 0, 4), maxDistance: 8 }).filter((e) => e.getComponent("minecraft:item").itemStack.typeId === "minecraft:dirt");
  t.eq(dirt.length, 1, "the dirt beside it did not go in (nor come out again)");
  // an older bottle (its kind alone) lets out a new one
  const old = new ItemStack("nookworks:mob_bottle", 1);
  old.setDynamicProperty("mob", "minecraft:pig");
  t.check(letOut(old, t.dim, t.at(2, 0, 6)), "an old bottle lets out");
  await sleep(1);
  t.eq(near("minecraft:pig", 2, 6).length, 1, "a pig");
  for (const e of [...near("minecraft:cow", 6, 2, 3), ...near("minecraft:pig", 2, 6, 3), ...dirt]) e.remove();
});

test("tools_wrench_duct_chimney", async (t) => {
  // a duct parted from a chimney beside it: both sides set, the chimney's collar gone (Java DuctBlock.toggleSide)
  t.set(1, 0, 1, "nookworks:duct");
  t.set(2, 0, 1, "nookworks:chimney");
  refresh(t.block(1, 0, 1));
  refresh(t.block(2, 0, 1));
  const st = (x, k) => t.block(x, 0, 1).permutation.getState(k);
  const now = () => [sideSetting(t.block(1, 0, 1), "east"), sideSetting(t.block(2, 0, 1), "west"), st(1, "nookworks:east"), st(2, "nookworks:west")];
  t.eq(now(), [undefined, undefined, true, true], "joined, a collar on the chimney");
  const p = fakePlayer(t, { at: t.at(1, 0, -2), sneak: true, hand: new ItemStack("nookworks:wrench") });
  wrenchPlan(p, t.block(1, 0, 1), "East", { x: 1, y: 0.5, z: 0.5 })();
  t.eq(now(), ["off", "off", false, false], "parted on both, no collar");
  wrenchPlan(p, t.block(2, 0, 1), "West", { x: 0, y: 0.5, z: 0.5 })();
  t.eq(now(), [undefined, undefined, true, true], "joined again from the chimney's side");
});

test("tools_chain_snap_rattle", async (t) => {
  // a chain whose post goes comes down with its chain and snaps (Java SpanMaterial.snapped)
  t.set(0, 0, 0, "minecraft:oak_fence");
  t.set(4, 0, 0, "minecraft:oak_fence");
  const tieAt = (x) => ({ x: t.at(x, 0, 0).x + 0.5, y: t.at(x, 0, 0).y + 13 / 16, z: t.at(x, 0, 0).z + 0.5 });
  const span = t.dim.spawnEntity("nookworks:chain_span", { x: t.at(2, 0, 0).x + 0.5, y: t.at(2, 0, 0).y + 0.8, z: t.at(2, 0, 0).z + 0.5 });
  span.setDynamicProperty("ends", JSON.stringify([tieAt(0), tieAt(4)]));
  span.setDynamicProperty("item", "nookworks:thin_chain");
  span.setDynamicProperty("cost", 4);
  t.set(4, 0, 0, "minecraft:air");
  await sleep(45);
  t.check(!span.isValid, "the span came down");
  const chains = t.dim.getEntities({ type: "minecraft:item", location: t.at(2, 0, 0), maxDistance: 4 }).filter((e) => e.getComponent("minecraft:item").itemStack.typeId === "nookworks:thin_chain");
  t.eq(chains.reduce((n, e) => n + e.getComponent("minecraft:item").itemStack.amount, 0), 4, "its chain dropped");
  for (const e of chains) e.remove();
  // the rattle's touch: something moving through the line, not standing in it; a shot by its path
  const [onP, , d] = closest({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 2, y: -1, z: 0.2 }, { x: 2, y: 1, z: 0.2 });
  t.eq([Math.round(onP.x * 100) / 100, Math.round(d * 100) / 100], [2, 0.2], "nearest points of two segments");
  const body = (z, v) => ({ location: { x: 2, y: -1, z }, getHeadLocation: () => ({ x: 2, y: 0.6, z }), getVelocity: () => v });
  t.check(!!touchAt({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, body(0.1, { x: 0, y: 0, z: 0.2 }), "body"), "walking through it");
  t.check(!touchAt({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, body(0.1, { x: 0, y: 0, z: 0 }), "body"), "standing in it");
  t.check(!touchAt({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, body(1, { x: 0, y: 0, z: 0.2 }), "body"), "passing a block away");
  const arrow = { location: { x: 2, y: 0, z: 1.5 }, getVelocity: () => ({ x: 0, y: 0, z: 3 }) };
  t.check(!!touchAt({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, arrow, "shot"), "an arrow shot through it between two ticks");
});

test("tools_hung_lights_vine_drying", async (t) => {
  // what lights where it hangs (Java glow): a bulb 13, a lantern 15, a soul lantern 10, none switched off or unlit
  t.eq([glowOf({ id: "nookworks:filament_bulb" }), glowOf({ id: "minecraft:lantern" }), glowOf({ id: "minecraft:soul_lantern" }), glowOf({ id: "nookworks:filament_bulb", lit: false }), glowOf({ id: "nookworks:unlit_lantern" })],
    [13, 15, 10, 0, 0], "the light of each hung thing");
  t.eq([glowOf({ id: "minecraft:glow_berries", vine: { n: 1, b: 0 } }), glowOf({ id: "minecraft:glow_berries", vine: { n: 1, b: 1 } })], [0, 14], "glow berries light only while the top piece bears");
  t.set(0, 0, 0, "minecraft:oak_fence");
  t.set(8, 0, 0, "minecraft:oak_fence");
  const tieAt = (x) => ({ x: t.at(x, 0, 0).x + 0.5, y: t.at(x, 5, 0).y + 0.75, z: t.at(x, 0, 0).z + 0.5 });
  const span = t.dim.spawnEntity("nookworks:rope_span", { x: t.at(4, 5, 0).x + 0.5, y: t.at(4, 5, 0).y + 0.8, z: t.at(4, 5, 0).z + 0.5 });
  span.setDynamicProperty("ends", JSON.stringify([tieAt(0), tieAt(8)]));
  span.setProperty("nookworks:length", 8);
  const save = (hung) => span.setDynamicProperty("hung", JSON.stringify(hung));
  const hungNow = () => JSON.parse(span.getDynamicProperty("hung"));
  const lightAt = (c) => t.dim.getBlock(c)?.typeId;
  // two lights in one cell: the brighter one's light; the other's when it goes out
  const bulb = { t: 0.5, id: "nookworks:filament_bulb", lit: true }, soul = { t: 0.52, id: "minecraft:soul_lantern", lit: true };
  save([bulb, soul]);
  const [[cell]] = lightsOf(span);
  t.eq(lightsOf(span).map(([c]) => JSON.stringify(c)), [JSON.stringify(cell), JSON.stringify(cell)], "both hang in one cell");
  relight(t.dim, cell);
  t.eq(lightAt(cell), "minecraft:light_block_13", "lit as the brighter of the two");
  bulb.lit = false;
  setLight(t.dim, cell, false); // as a post's signal does: switched first, saved after
  save([bulb, soul]);
  await sleep(2);
  t.eq(lightAt(cell), "minecraft:light_block_10", "the bulb off: the soul lantern's light");
  save([bulb]);
  relight(t.dim, cell);
  t.eq(lightAt(cell), "minecraft:air", "nothing lit there: no light");
  // a light block gone (a block set and taken away) comes back in a second
  bulb.lit = true;
  save([bulb]);
  hangASecond(t.dim, span, () => 1, () => false);
  t.eq(lightAt(cell), "minecraft:light_block_13", "lit again by the second's look");
  // a glow-berry vine: grows a piece down at its chance, its berries at 0.11, lighting 14; picked, fed, cut; taken down
  const vine = { t: 0.25, id: "minecraft:glow_berries", lit: true, vine: { n: 1, b: 0, age: 0 } };
  save([vine]);
  t.check(growVine(t.dim, span, vine, () => 0.05), "it grew a piece");
  t.eq(vine.vine, { n: 2, b: 2, age: 1 }, "the new piece bears (0.05 < 0.11)");
  save([vine]);
  const piece = lightsOf(span).find(([, g]) => g === 14)?.[0];
  t.check(!!piece, "a bearing grown piece lights");
  hangASecond(t.dim, span, () => 1, () => false);
  t.eq(lightAt(piece), "minecraft:light_block_14", "its light set down a block under the rope");
  t.eq(takenDown(vine).amount, 2, "taken down: the berries hung and one a bearing piece");
  const creative = { getGameMode: () => mc.GameMode.Creative };
  t.check(tendVine(creative, span, vine, undefined, 1), "an empty hand picks the grown piece's berries");
  t.check(!(vine.vine.b & 2), "that piece bare now");
  save([vine]);
  relight(t.dim, piece);
  t.eq(lightAt(piece), "minecraft:air", "picked: its light goes");
  const picked = t.dim.getEntities({ type: "minecraft:item", location: { x: piece.x + 0.5, y: piece.y + 0.5, z: piece.z + 0.5 }, maxDistance: 1.5 });
  t.check(picked.some((e) => e.getComponent("minecraft:item").itemStack.typeId === "minecraft:glow_berries"), "a berry dropped there");
  for (const e of picked) e.remove();
  t.check(!tendVine(creative, span, vine, undefined, 0), "an empty hand on a bare piece is no tending (it takes the vine down)");
  t.check(tendVine(creative, span, vine, new ItemStack("minecraft:bone_meal"), 0) && vine.vine.b & 1, "bone meal gives the top piece berries");
  t.check(!tendVine(creative, span, vine, new ItemStack("minecraft:shears"), 0), "shears do nothing but on the tip");
  t.check(tendVine(creative, span, vine, new ItemStack("minecraft:shears"), 1) && vine.vine.age === 25, "shears on the tip stop its growing");
  t.check(!growVine(t.dim, span, vine, () => 0), "age 25 grows no more");
  vine.vine.age = 0;
  const tip = pointAt(span, vine.t);
  t.set(Math.floor(tip.x) - t.base.x, Math.floor(tip.y - 2) - t.base.y, 0, "minecraft:stone");
  t.check(!growVine(t.dim, span, vine, () => 0), "no growing into a block");
  // drying only in the sun (Java inTheSun): not at night, under a roof, in another dimension
  const open = { id: "minecraft:overworld", getWeather: () => "Clear", getTopmostBlock: () => undefined };
  t.eq([inTheSun(open, { x: 0, y: 70, z: 0 }, 6000), inTheSun(open, { x: 0, y: 70, z: 0 }, 18000), inTheSun({ ...open, getWeather: () => "Rain" }, { x: 0, y: 70, z: 0 }, 6000),
    inTheSun({ ...open, id: "minecraft:nether" }, { x: 0, y: 70, z: 0 }, 6000), inTheSun({ ...open, getTopmostBlock: () => ({ y: 80, isAir: false, typeId: "minecraft:stone" }) }, { x: 0, y: 70, z: 0 }, 6000)],
    [true, false, false, false, false], "day and open sky, not night, rain, the Nether or a roof");
  const kelp = { t: 0.75, id: "minecraft:kelp", lit: true, dried: 0 };
  save([kelp]);
  hangASecond(t.dim, span, () => 1, () => false);
  t.eq(hungNow()[0].dried, 0, "in the shade it does not dry");
  hangASecond(t.dim, span, () => 1, () => true);
  t.eq(hungNow()[0].dried, 20, "a second in the sun counts");
  save([{ ...kelp, dried: 5980 }]);
  hangASecond(t.dim, span, () => 1, () => true);
  t.eq(hungNow()[0].id, "minecraft:dried_kelp", "dried: it becomes dried kelp where it hangs");
  span.remove();
});

test("tools_dug_dawnwood_drops", async (t) => {
  // a Dawnwood log has no scripted table (its Java table drops itself: Bedrock's own drop), so felling, vein mining,
  // the hammers and the wand's Replace dug it to nothing (drops.js dropDug)
  const near = (x, y, z, r) => t.dim.getEntities({ type: "minecraft:item", location: { x: t.at(x, y, z).x + 0.5, y: t.at(x, y, z).y + 0.5, z: t.at(x, y, z).z + 0.5 }, maxDistance: r });
  const count = (es, id) => es.map((e) => e.getComponent("minecraft:item").itemStack).filter((s) => s.typeId === id).reduce((n, s) => n + s.amount, 0);
  const logs = [1, 2, 3].map((y) => t.set(2, y, 2, "nookworks:dawnwood_log").location);
  const slots = [new ItemStack("minecraft:iron_axe")];
  t.eq(breakAll(invPlayer(t, slots), t.dim, logs, { before: new ItemStack("minecraft:iron_axe") }), 3, "three logs dug");
  await sleep(2);
  const felled = near(2, 2, 2, 3);
  t.eq(count(felled, "nookworks:dawnwood_log"), 3, "three logs dropped");
  for (const e of felled) e.remove();
  const p = fakePlayer(t, { mode: mc.GameMode.Survival });
  const dug = (x, id) => digDrops(p, t.set(x, 0, 8, id), { none: true }).map((s) => `${s.typeId} x${s.amount}`);
  t.eq(dug(6, "nookworks:dawnwood_log"), ["nookworks:dawnwood_log x1"], "Replace: the log itself");
  t.eq(dug(8, "nookworks:dawnwood_planks"), ["nookworks:dawnwood_planks x1"], "and the planks");
  t.eq(dug(10, "nookworks:dawnwood_wall_sign"), ["nookworks:dawnwood_sign x1"], "a wall sign: the standing sign (Bedrock's own table)");
  t.eq(dug(12, "minecraft:oak_log"), ["minecraft:oak_log x1"], "a vanilla log as before");
});

test("tools_span_pick_along", async (t) => {
  // a span is clicked along its length (Java RopeSpans.pick), not only by its box at the first post
  t.set(0, 1, 0, "minecraft:oak_fence");
  t.set(12, 1, 0, "minecraft:oak_fence");
  const tieAt = (x) => ({ x: t.at(x, 1, 0).x + 0.5, y: t.at(x, 1, 0).y + 0.75, z: t.at(x, 1, 0).z + 0.5 });
  const span = t.dim.spawnEntity("nookworks:rope_span", tieAt(0));
  span.setDynamicProperty("ends", JSON.stringify([tieAt(0), tieAt(12)]));
  span.setProperty("nookworks:length", 12);
  span.setDynamicProperty("hung", "[]");
  const look = (from, to, { mode = mc.GameMode.Survival, hit, hand } = {}) => {
    const p = fakePlayer(t, { mode, hand });
    const d = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z }, n = Math.hypot(d.x, d.y, d.z);
    p.getHeadLocation = () => from;
    p.getViewDirection = () => ({ x: d.x / n, y: d.y / n, z: d.z / n });
    p.getBlockFromViewDirection = () => hit;
    return p;
  };
  const on = tieAt(9); // three quarters along, by the far post
  const off = (dz) => ({ x: on.x, y: on.y, z: on.z - dz });
  const pk = pickSpan(look(off(3), on), [span]);
  t.check(!!pk && Math.abs(pk.t - 0.75) < 0.07 && !pk.hung, `the line picked 3/4 along (${pk?.t})`);
  t.eq(pickSpan(look(off(4.8), on), [span]), null, "4.8 away: beyond a survival player's reach (4.5)");
  t.check(!!pickSpan(look(off(4.8), on, { mode: mc.GameMode.Creative }), [span]), "a creative player's reaches (5)");
  t.eq(pickSpan(look(off(3), { ...on, y: on.y + 0.5 }), [span]), null, "half a block above it: nothing");
  const wall = { block: { location: { x: Math.floor(on.x), y: Math.floor(on.y), z: Math.floor(on.z) - 2 } }, faceLocation: { x: on.x % 1, y: on.y % 1, z: 1 } };
  t.eq(pickSpan(look(off(3), on, { hit: wall }), [span]), null, "a block nearer than the line takes the click");
  // something hung there by such a click; a bare hand takes it only where it hangs
  const lantern = new ItemStack("minecraft:lantern");
  t.check(spanTakes(lantern, pk) && !spanTakes(undefined, pk) && !spanTakes(new ItemStack("nookworks:thin_rope"), pk), "a lantern hangs on the line; a bare hand or a line does nothing there");
  t.check(useSpan(look(off(3), on, { hand: lantern }), span, lantern, pk.t), "hung");
  t.eq(JSON.parse(span.getDynamicProperty("hung")).map((h) => [h.id, Math.round(h.t * 100) / 100]), [["minecraft:lantern", Math.round(pk.t * 100) / 100]], "the lantern three quarters along");
  const at = pickSpan(look(off(3), pointAt(span, pk.t)), [span]);
  t.check(at?.hung?.id === "minecraft:lantern" && spanTakes(undefined, at), "a bare hand at the lantern takes it");
  const p = look(off(3), pointAt(span, pk.t));
  t.check(useSpan(p, span, undefined, at.t), "taken down");
  t.eq(JSON.parse(span.getDynamicProperty("hung")), [], "nothing hangs now");
  span.remove();
});

test("tools_thin_rope_under_post", async (t) => {
  // Java ThinRopeItem: a post's underside takes Thin Rope as a ceiling does; tied from its other sides
  const fence = t.set(0, 3, 0, "minecraft:oak_fence");
  const mid = { x: 0.5, y: 0, z: 0.5 };
  t.check(hangsUnder(fence, "nookworks:thin_rope", "Down", mid), "Thin Rope on a fence's underside hangs from it");
  t.check(!hangsUnder(fence, "nookworks:thin_rope", "North", mid) && !hangsUnder(fence, "nookworks:thin_chain", "Down", mid), "its side ties it; Thin Chain ties from below too");
  t.check(!hangsUnder(t.set(2, 3, 0, "minecraft:lightning_rod"), "nookworks:thin_rope", "Down", mid) && !hangsUnder(t.set(4, 3, 0, "nookworks:hook"), "nookworks:thin_rope", "Down", mid), "a rod or a hook is tied from below");
  const br = t.set(6, 3, 0, "nookworks:oak_support", { "nookworks:shape": "bracket" });
  t.check(!hangsUnder(br, "nookworks:thin_rope", "Down", { x: 0.5, y: 0.3, z: 0.5 }) && hangsUnder(br, "nookworks:thin_rope", "Down", { x: 0.5, y: 0.8, z: 0.5 }), "a bracket: under its beam, not its brace");
  // set down under the fence: its fitting on top, flush (Java ANCHORED, TIE 0); under a top slab it reaches up 8
  const h = handlers.get("nookworks:thin_rope");
  const p = fakePlayer(t, { at: t.at(10, 0, 4), mode: mc.GameMode.Survival });
  h.placedBy({ block: t.set(0, 2, 0, "nookworks:thin_rope"), player: p });
  const st = (x, y) => [t.block(x, y, 0).permutation.getState("nookworks:anchored"), t.block(x, y, 0).permutation.getState("nookworks:tie")];
  t.eq(st(0, 2), [true, 0], "under the fence: anchored, flush");
  t.set(8, 3, 0, "minecraft:oak_slab", { "minecraft:vertical_half": "top" });
  h.placedBy({ block: t.set(8, 2, 0, "nookworks:thin_rope"), player: p });
  t.eq(st(8, 2), [true, 8], "under a top slab: up 8");
  h.placedBy({ block: t.set(10, 1, 0, "nookworks:thin_rope"), player: p });
  t.eq(t.block(10, 1, 0).typeId, "minecraft:air", "nothing above to hang from: not set down");
  // the fence broken: the rope under it comes down a segment a tick, each dropped
  t.set(0, 1, 0, "nookworks:thin_rope");
  breakByPlayer(t.block(0, 3, 0), p);
  await sleep(5);
  t.eq([t.block(0, 2, 0).typeId, t.block(0, 1, 0).typeId], ["minecraft:air", "minecraft:air"], "both segments down");
  const ropes = t.dim.getEntities({ type: "minecraft:item", location: { x: t.at(0, 1, 0).x + 0.5, y: t.at(0, 1, 0).y + 0.5, z: t.at(0, 1, 0).z + 0.5 }, maxDistance: 3 })
    .map((e) => e.getComponent("minecraft:item").itemStack).filter((s) => s.typeId === "nookworks:thin_rope");
  t.eq(ropes.reduce((n, s) => n + s.amount, 0), 2, "two Thin Rope dropped");
});
