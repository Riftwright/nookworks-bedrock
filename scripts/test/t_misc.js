// Misc: settings, moments (advancements), sounds plumbing, travel, Lode Pearl, Hub Stone, Nested Timer, Dice.
import * as mc from "@minecraft/server";
import { test } from "./registry.js";
import { sleep } from "./runner.js";
import { setting, setSetting, activates } from "../features/settings.js";
import { moment, hasMoment, visibleMoments, MOMENTS, momentOwner, setOwner, settleMoments } from "../lib/moments.js";
import { soundPrefs, setSoundPrefs, machineSound, WORK_CHANCE } from "../lib/sound.js";
import { boundPearl, target, send, standingSpot, ensureName, nameOf } from "../features/lode_pearl.js";
import { hubPower, timerData, timerBeat, setTimer, timerFront, timerHeld, rollDie, isRolling } from "../features/redstone.js";
import { setStates, state } from "../lib/util.js";
import { setTwoHigh, frameCells, framed, arriveAtDoor, setDown, DOOR_PLACER, MIRROR_PLACER, standable, mayFall, recordDoor, doorsData, scaled, choices, throwDie, rolled, ifNumber, ifOffset, placeOf, OW, NETHER, END, IF, setOpen } from "../features/travel.js";
import { switchLines, postPowered } from "../features/rope_signals.js";
import { dishesBeside, satAt } from "../features/full_table.js";
import { plateData } from "../features/kitchen_serve.js";
import { keepIn, keptIn, keepMore } from "../lib/fluids.js";
import * as store from "../lib/store.js";
import { isOperator } from "../features/settings.js";
import { blastDrops, groundGoing, statesOf } from "../features/drops.js";
import { breakByPlayer, handlers } from "../lib/blocks.js";
import { roll } from "../lib/loot.js";
import { DATA } from "../generated/data.js";
import { ownerOf } from "../lib/moments.js";

/** Items of `id` lying within `r` of the middle of the block at (x, y, z) of the test plot. */
function itemsAt(t, x, y, z, id, r = 1.4) {
  let n = 0;
  for (const e of t.dim.getEntities({ type: "minecraft:item", location: t.at(x + 0.5, y + 0.5, z + 0.5), maxDistance: r })) {
    const s = e.getComponent("minecraft:item")?.itemStack;
    if (s?.typeId === id) n += s.amount;
  }
  return n;
}

/** A stand-in player for code that only reads tags, a name and a few calls (no simulated players in stable). */
export function fakePlayer(name = "Tester") {
  const tags = new Set();
  const props = new Map();
  return {
    typeId: "minecraft:player", isValid: true, name, id: "fake-" + name, isSneaking: false, sounds: [], bars: [],
    hasTag: (t) => tags.has(t),
    addTag: (t) => (tags.has(t) ? false : (tags.add(t), true)),
    getTags: () => [...tags],
    getDynamicProperty: (k) => props.get(k),
    setDynamicProperty: (k, v) => props.set(k, v),
    playSound(id, o) {
      this.sounds.push(id);
    },
    onScreenDisplay: { setActionBar() {} },
  };
}

test("misc_settings_defaults", async (t) => {
  const keep = mc.world.getDynamicProperty("settings");
  const act = setting("hammerActivation");
  try {
    for (const [k, v] of [["campfiresPlacedUnlit", false], ["instantLeafDecay", false], ["rawFoodSickness", true], ["storageBreakStackLimit", 256],
      ["energyCableReach", 512], ["timberActivation", "not_sneaking"], ["timber.maxBlocks", 256], ["veinMax", 64], ["sifterTicks", 20]])
      t.eq(typeof setting(k), typeof v, k);
    t.eq(setting("campfiresUnlit"), setting("campfiresPlacedUnlit"), "old name reads the new key");
    setSetting("hammerActivation", "not_sneaking");
    t.eq(activates("hammer", { isSneaking: false }), true, "not sneaking: on");
    t.eq(activates("hammer", { isSneaking: true }), false, "sneaking: off");
    setSetting("hammerActivation", "sneaking");
    t.eq(activates("hammer", { isSneaking: true }), true, "only sneaking");
    setSetting("hammerActivation", "always");
    t.eq(activates("hammer", { isSneaking: true }) && activates("hammer", {}), true, "always");
    console.warn(`[nookworks-test] INFO permission api: commandPermissionLevel=${"commandPermissionLevel" in mc.Player.prototype} playerPermissionLevel=${"playerPermissionLevel" in mc.Player.prototype} isOp=${"isOp" in mc.Player.prototype}`);
  } finally {
    setSetting("hammerActivation", act);
    mc.world.setDynamicProperty("settings", keep);
  }
});

test("misc_moments_award", async (t) => {
  const p = fakePlayer();
  t.eq(moment(p, "seat"), true, "first award");
  t.eq(moment(p, "seat"), false, "only once");
  t.check(hasMoment(p, "seat") && p.hasTag("nw_moment_seat"), "kept as a tag");
  t.check(p.sounds.includes("random.toast"), "toast sound");
  t.eq(moment(p, "nope"), false, "unknown id");
  // goals sound as goals
  moment(p, "generator");
  t.check(p.sounds.includes("random.levelup"), "goal sound");
  // the root makes no noise
  const q = fakePlayer("Quiet");
  moment(q, "root");
  t.eq(q.sounds.length, 0, "root silent");
});

test("misc_moments_visibility", async (t) => {
  const done = new Set();
  const vis = () => visibleMoments((id) => done.has(id));
  t.eq(vis().size, 0, "nothing before the root");
  done.add("root");
  const v = vis();
  t.check(v.has("seat") && v.has("generator") && v.has("dried_fish") && v.has("experience") && v.has("cinnabar"), "children and grandchildren show");
  t.check(!v.has("mercury"), "three down stays hidden");
  t.check(!v.has("hammer") && !v.has("food_poisoning"), "hidden ones hidden");
  done.add("hammer");
  t.check(vis().has("hammer"), "hidden one shows once earned");
  done.add("velarium_gear");
  const w = vis();
  t.check(w.has("tempered") && w.has("mercury") && w.has("cinnabar"), "an earned descendant shows the line to it");
  t.eq(MOMENTS.length, 22, "root + 21");
});

test("misc_moments_owner", async (t) => {
  const b = t.set(1, 1, 1, "minecraft:stone");
  const p = fakePlayer("Owner");
  setOwner(b, p);
  // away: kept for the next join
  t.eq(momentOwner(b, "motor"), false, "owner away");
  settleMoments(p);
  t.check(hasMoment(p, "motor"), "given at join");
});

test("misc_api_probe", async (t) => {
  const D = mc.Dimension.prototype, P = mc.Player.prototype, E = mc.Entity.prototype;
  const has = (o, k) => (k in o ? "y" : "n");
  let lore = "n";
  try {
    const s = new mc.ItemStack("minecraft:stick", 1);
    s.setLore([{ translate: "item.stick.name" }]);
    lore = "y";
  } catch (e) {
    lore = "n:" + e;
  }
  let biome = "n";
  try {
    biome = JSON.stringify(mc.world.getDimension("overworld").getBiome({ x: 0, y: 64, z: 0 })?.id);
  } catch (e) {
    biome = "n:" + e;
  }
  console.warn(`[nookworks-test] INFO api: getBiome=${has(D, "getBiome")}(${biome}) getTopmostBlock=${has(D, "getTopmostBlock")} heightRange=${has(D, "heightRange")} ` +
    `getSpawnPoint=${has(P, "getSpawnPoint")} tryTeleport=${has(E, "tryTeleport")} runJob=${has(mc.system, "runJob")} tickingAreaManager=${has(mc.world, "tickingAreaManager")} ` +
    `projectileHitBlock=${has(mc.world.afterEvents, "projectileHitBlock")} loreRaw=${lore} getRedstonePower=${has(mc.Block.prototype, "getRedstonePower")} ` +
    `isValid=${has(mc.Block.prototype, "isValid")} containsBlock=${has(D, "containsBlock")} getBlockBelow=${has(D, "getBlockBelow")} spawnParticle=${has(D, "spawnParticle")} ` +
    `startItemCooldown=${has(P, "startItemCooldown")} getItemCooldown=${has(P, "getItemCooldown")} isLoaded=${has(D, "isChunkLoaded")}/${has(mc.Block.prototype, "isValid")} ` +
    `fallDistance=${has(E, "fallDistance")} clearVelocity=${has(E, "clearVelocity")} dimensionLocation=${typeof mc.world.getDefaultSpawnLocation}`);
  t.check(true, "probe");
});

test("misc_lode_pearl", async (t) => {
  const p = fakePlayer("Pearl");
  p.dimension = t.dim;
  p.location = t.at(10, 0, 10);
  p.teleport = (loc, o) => (p.moved = { loc, dim: o?.dimension?.id });
  p.clearVelocity = () => {};
  const L = t.set(2, 0, 2, "minecraft:lodestone");
  const tg = { dim: t.dim.id, x: L.location.x, y: L.location.y, z: L.location.z };
  const pearl = boundPearl(tg);
  t.eq(target(pearl), tg, "bound to it");
  t.eq(await send(p, pearl), "home", "taken home");
  t.eq(p.moved?.loc, { x: tg.x + 0.5, y: tg.y + 1, z: tg.z + 0.5 }, "on top of it");
  t.check(hasMoment(p, "lode_pearl"), "Homeward");
  // something on top: beside it, as a respawn anchor sets you down
  t.set(2, 1, 2, "minecraft:stone");
  t.eq(standingSpot(t.dim, L.location), { x: tg.x + 0.5, y: tg.y, z: tg.z - 1 + 0.5 }, "beside it");
  // a cobweb over it is no place to stand either (Java Elevators.harmful)
  t.set(2, 1, 2, "minecraft:air");
  t.set(2, 2, 2, "minecraft:web");
  t.check(standingSpot(t.dim, L.location)?.y === tg.y, "not into a cobweb");
  // walled in all round
  const a = t.at(1, -1, 1), b = t.at(3, 2, 3);
  t.dim.runCommand(`fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} stone`);
  t.set(2, 0, 2, "minecraft:lodestone");
  t.eq(await send(p, pearl), "no_room", "no room");
  // gone
  t.set(2, 0, 2, "minecraft:stone");
  t.eq(await send(p, pearl), "no_lodestone", "lodestone gone");
  t.eq(await send(p, new mc.ItemStack("nookworks:lode_pearl", 1)), "unbound", "unbound");
  // names: after where it stands, the next one there numbered
  const L1 = t.set(6, 0, 6, "minecraft:lodestone"), L2 = t.set(8, 0, 6, "minecraft:lodestone");
  const n1 = ensureName(L1), n2 = ensureName(L2);
  t.check(n1 && !n1.with, "first: the place's own name " + JSON.stringify(n1));
  t.eq(n2.translate, "lodestone.nookworks.numbered", "second: numbered");
  t.eq(nameOf({ dim: t.dim.id, ...L2.location }), n2, "read back");
});

test("misc_power_probe", async (t) => {
  // what Block.getRedstonePower() reads, beside a redstone block and beside a lever
  t.set(1, 0, 1, "minecraft:redstone_block");
  t.set(2, 0, 1, "minecraft:stone");
  t.set(1, 0, 2, "minecraft:redstone_wire");
  t.set(0, 0, 1, "nookworks:hub_stone");
  t.set(1, 0, 0, "minecraft:redstone_lamp");
  t.set(1, 1, 1, "minecraft:unpowered_repeater");
  t.set(5, 0, 1, "minecraft:lever", { lever_direction: "up_north_south", open_bit: true });
  t.set(6, 0, 1, "minecraft:stone");
  t.set(5, 0, 2, "nookworks:hub_stone");
  await sleep(3);
  const r = (x, y, z) => {
    try {
      return `${t.block(x, y, z).typeId.replace("minecraft:", "")}=${t.block(x, y, z).getRedstonePower()}`;
    } catch (e) {
      return "err " + e;
    }
  };
  console.warn(`[nookworks-test] INFO power: ${r(1, 0, 1)} ${r(2, 0, 1)} ${r(1, 0, 2)} ${r(0, 0, 1)} ${r(1, 0, 0)} ${r(1, 1, 1)} | ${r(5, 0, 1)} ${r(6, 0, 1)} ${r(5, 0, 2)}`);
});

test("misc_timer_front", async (t) => {
  // set down by a player looking north: it faces them (south), the pulse goes out north, away from them
  const T = t.set(5, 0, 5, "nookworks:nested_timer", { "minecraft:cardinal_direction": "south" });
  t.set(5, 0, 4, "minecraft:redstone_wire");
  t.set(5, 0, 6, "minecraft:redstone_wire");
  t.eq(timerFront(T), "north", "front");
  setStates(T, { powered: true });
  await sleep(2);
  const n = t.block(5, 0, 4).getRedstonePower(), s = t.block(5, 0, 6).getRedstonePower();
  console.warn(`[nookworks-test] INFO timer out: north ${n} south ${s}`);
  t.check(n > 0 && !s, `out of its front only: north ${n} south ${s}`);
});

test("misc_timer_count", async (t) => {
  const T = t.set(7, 0, 7, "nookworks:nested_timer", { "minecraft:cardinal_direction": "south" });
  setTimer(T, 100, 3, 20); // every 5 s, three pulses 1 s apart
  const beats = (n) => {
    const got = [];
    for (let i = 1; i <= n; i++) {
      setStates(T, { powered: false });
      timerBeat(T);
      if (state(T, "powered")) got.push(i);
    }
    return got;
  };
  t.eq(beats(20), [10, 12, 14, 20], "a round of three, then the next");
  t.eq(state(T, "interval"), 3, "meter: three bars at 5 s");
  // a signal into its side holds it: the count runs on, nothing goes out, a round started held stays quiet
  t.set(8, 0, 7, "minecraft:redstone_block");
  await sleep(1);
  console.warn(`[nookworks-test] INFO redstone block power ${t.block(8, 0, 7).getRedstonePower()}`);
  t.check(timerHeld(T), "held by the side");
  timerData(T).elapsed = 0;
  t.eq(beats(10), [], "held: nothing");
  t.set(8, 0, 7, "minecraft:air");
  t.eq(beats(10), [10], "let go: the next round on the beat");
  // into its front is no hold (its own output)
  t.set(7, 0, 6, "minecraft:redstone_block");
  t.check(!timerHeld(T), "front: no hold");
  // a shorter interval keeps the count inside the round
  setTimer(T, 20, 1, 20);
  t.check(timerData(T).elapsed < 20, "count clipped");
});

test("misc_hub_stone", async (t) => {
  t.set(10, 0, 10, "minecraft:redstone_block");
  const H1 = t.set(11, 0, 10, "nookworks:hub_stone");
  const H2 = t.set(12, 0, 10, "nookworks:hub_stone");
  await sleep(2); // a block set by script gives its power a tick later
  t.tick(11, 0, 10);
  t.tick(12, 0, 10);
  t.eq([state(H1, "power"), state(H2, "power")], [15, 14], "a line counts down");
  // dust passes on one less
  t.set(10, 0, 13, "minecraft:redstone_block");
  t.set(11, 0, 13, "minecraft:redstone_wire");
  const H3 = t.set(12, 0, 13, "nookworks:hub_stone");
  await sleep(2);
  t.tick(12, 0, 13);
  t.eq(state(H3, "power"), 14, "dust 15: 14");
  // and lets go when the source does (dust and stone do not keep each other lit)
  t.set(10, 0, 13, "minecraft:air");
  for (let i = 0; i < 20 && state(t.block(12, 0, 13), "power") > 0; i++) {
    await sleep(2);
    t.tick(12, 0, 13);
  }
  t.eq(state(t.block(12, 0, 13), "power"), 0, "dust line lets go");
  // a plain block beside it does not hold it lit either
  t.set(10, 0, 10, "minecraft:air");
  t.set(11, 1, 10, "minecraft:stone");
  for (let i = 0; i < 20 && (state(t.block(11, 0, 10), "power") || state(t.block(12, 0, 10), "power")); i++) {
    t.tick(11, 0, 10);
    t.tick(12, 0, 10);
    await sleep(1);
  }
  t.eq([state(t.block(11, 0, 10), "power"), state(t.block(12, 0, 10), "power")], [0, 0], "line lets go");
});

test("misc_dice", async (t) => {
  const D = t.set(14, 0, 14, "nookworks:dice");
  let rested = 0;
  t.check(rollDie(D, true, (v) => (rested = v)), "rolls");
  t.check(isRolling(D) && !rollDie(D, false), "a rolling die keeps rolling");
  await sleep(40);
  t.check(!isRolling(D), "at rest");
  t.check(rested >= 1 && rested <= 6 && state(t.block(14, 0, 14), "value") === rested, "shows the face it rests on: " + rested);
  // a rising signal rolls it
  t.set(15, 0, 14, "minecraft:redstone_block");
  await sleep(2);
  t.tick(14, 0, 14);
  t.check(isRolling(t.block(14, 0, 14)), "signal rolls it");
  await sleep(40);
});

test("misc_sound_prefs", async (t) => {
  const p = fakePlayer("Ears");
  t.eq(soundPrefs(p), { volume: 1, often: 1, stop: true }, "defaults");
  setSoundPrefs(p, { volume: 0.5, often: 3, stop: false });
  t.eq(soundPrefs(p), { volume: 0.5, often: 2, stop: false }, "clamped and kept");
  t.check(WORK_CHANCE > 0.015 && WORK_CHANCE < 0.02, "about one phrase in 28 s per machine");
  const b = t.set(2, 1, 2, "minecraft:stone");
  machineSound(b, "block.crusher.run"); // nobody near: no error
});

// ---- travel: the world's door and If records are kept aside while these run
const TRAVEL_KEYS = ["doors", "doorPlaces", "homeDoor", "ifWorld"];
async function asideTravel(fn) {
  const kept = TRAVEL_KEYS.map((k) => mc.world.getDynamicProperty(k));
  for (const k of TRAVEL_KEYS) mc.world.setDynamicProperty(k, undefined);
  try {
    await fn();
  } finally {
    TRAVEL_KEYS.forEach((k, i) => mc.world.setDynamicProperty(k, kept[i]));
  }
}

test("misc_door_frame", async (t) => {
  const lower = t.at(5, 0, 5);
  setTwoHigh(t.dim, lower, "nookworks:daemon_door", { "minecraft:cardinal_direction": "north", "nookworks:open": true });
  t.eq(frameCells(lower, "north").length, 10, "ten blocks round its doorway");
  t.check(!framed(t.dim, lower, "north"), "standing free: no gate");
  for (const p of frameCells(lower, "north")) t.dim.getBlock(p).setType("minecraft:stone_bricks");
  t.check(framed(t.dim, lower, "north"), "in a wall: a gate");
  t.dim.getBlock(frameCells(lower, "north")[1]).setType("minecraft:oak_slab");
  t.check(!framed(t.dim, lower, "north"), "a slab is no full block");
  // arriving: in front, facing away; lava a block under the front sends one out behind
  const a = arriveAtDoor(t.dim, lower);
  t.eq([a.loc.x - t.at(0, 0, 0).x, a.loc.z - t.at(0, 0, 0).z, a.yaw], [5.5, 4.5, 180], "out in front, facing away");
  t.set(5, -1, 4, "minecraft:lava");
  const b = arriveAtDoor(t.dim, lower);
  t.eq([b.loc.z - t.at(0, 0, 0).z, b.yaw], [6.5, 0], "lava under the front: out behind");
});

test("misc_door_set_down", async (t) => {
  await asideTravel(async () => {
    const base = t.at(9, 0, 9);
    const at = await setDown(t.dim, base, false, DOOR_PLACER);
    t.check(at, "a spot");
    const b = t.dim.getBlock(at);
    t.check(b.typeId === "nookworks:daemon_door" && state(b, "half") === "lower" && state(b, "open"), "an open door, lower half there");
    const front = state(b, "minecraft:cardinal_direction");
    t.check(framed(t.dim, at, front), "set into a frame");
    t.check(standable(t.dim, { x: at.x + { north: 0, south: 0, east: 1, west: -1 }[front], y: at.y, z: at.z + { north: -1, south: 1, east: 0, west: 0 }[front] }), "room in front");
    t.check(Math.abs(at.x - base.x) + Math.abs(at.z - base.z) <= 2 && at.y === base.y, "near the base: " + JSON.stringify([at.x - base.x, at.y - base.y, at.z - base.z]));
    const at2 = await setDown(t.dim, base, false, MIRROR_PLACER);
    t.check(at2 && Math.max(Math.abs(at2.x - at.x), Math.abs(at2.z - at.z)) > 2, "never within two blocks of another door");
    // gravel over a hollow is no floor
    t.set(15, -1, 15, "minecraft:gravel");
    t.set(15, -2, 15, "minecraft:air");
    t.check(mayFall(t.dim, t.at(15, -1, 15)) && !standable(t.dim, t.at(15, 0, 15)), "gravel over a hollow");
    t.set(15, -2, 15, "minecraft:stone");
  });
});

test("misc_door_records", async (t) => {
  await asideTravel(async () => {
    recordDoor(OW, { x: 1, y: 2, z: 3 });
    recordDoor(NETHER, { x: 4, y: 5, z: 6 });
    const d = doorsData();
    t.eq([d.home, d.had], [OW, [OW, NETHER]], "the first door is home");
    t.eq(scaled(OW, NETHER, { x: 800, y: 64, z: -160 }), { x: 100, y: 64, z: -20 }, "an eighth in the Nether");
    t.eq(scaled(NETHER, OW, { x: 100, y: 64, z: -20 }), { x: 800, y: 64, z: -160 }, "eight back");
    const log = { v: [IF, END, OW, NETHER, "x:custom"], last: {}, to: null };
    t.eq(choices(log, OW), [NETHER, END, "x:custom"], "not here; the If only once rolled");
  });
});

test("misc_if_dice", async (t) => {
  await asideTravel(async () => {
    const lower = t.at(3, 0, 12);
    setTwoHigh(t.dim, lower, "nookworks:if_mirror", { "minecraft:cardinal_direction": "south" });
    const p = fakePlayer("Thrower");
    for (const f of [3, 5, 2, 6, 1]) throwDie(t.dim.getBlock(lower), p, f);
    t.check(!rolled(), "five throws: not yet");
    throwDie(t.dim.getBlock(lower), p, 4);
    t.check(rolled() && ifNumber() === "352614", "six throws: the If No. 352614");
    throwDie(t.dim.getBlock(lower), p, 1);
    t.eq(ifNumber(), "352614", "no more throws once rolled");
    const o = ifOffset();
    t.check(placeOf(OW, { x: o.x + 50, y: 64, z: o.z - 50 }) === IF && placeOf(OW, { x: 0, y: 64, z: 0 }) === OW, "the If: far out in the overworld");
    t.eq(scaled(OW, IF, { x: 10, y: 70, z: -5 }), { x: o.x + 10, y: 70, z: o.z - 5 }, "the If is the overworld's double");
    t.eq(choices({ v: [IF, OW], last: {}, to: null }, OW), [IF], "the If a choice once rolled");
  });
});

test("misc_cluster_shards", async (t) => {
  // Java 1.10: amethyst clusters give 4 shards to the Velarium Pickaxe and hammers, 2 by hand (Bedrock's own loot, by is_pickaxe)
  const got = [];
  for (const tool of ["", "minecraft:diamond_pickaxe", "nookworks:velarium_pickaxe", "nookworks:iron_hammer"]) {
    t.set(17, 0, 3, "minecraft:amethyst_cluster");
    const c = t.at(17, 0, 3), s = t.at(17, 2, 3);
    try {
      t.dim.runCommand(`loot spawn ${s.x} ${s.y} ${s.z} mine ${c.x} ${c.y} ${c.z} ${tool}`.trim());
    } catch (e) {
      got.push(`${tool || "hand"}=err`);
      continue;
    }
    await sleep(1);
    let n = 0;
    for (const e of t.dim.getEntities({ location: { x: s.x + 0.5, y: s.y, z: s.z + 0.5 }, maxDistance: 3, type: "minecraft:item" })) {
      const st = e.getComponent("minecraft:item")?.itemStack;
      if (st?.typeId === "minecraft:amethyst_shard") n += st.amount;
      e.remove();
    }
    got.push(`${tool || "hand"}=${n}`);
  }
  t.eq(got, ["hand=2", "minecraft:diamond_pickaxe=4", "nookworks:velarium_pickaxe=4", "nookworks:iron_hammer=4"], "Bedrock's own loot: 4 for our pickaxe and hammers");
});

test("misc_door_redstone", async (t) => {
  const lower = t.at(5, 0, 15);
  setTwoHigh(t.dim, lower, "nookworks:daemon_door", { "minecraft:cardinal_direction": "north", "nookworks:open": false });
  const open = () => !!state(t.block(5, 0, 15), "open") && !!state(t.block(5, 1, 15), "open");
  const look = async () => {
    await sleep(2); // a block set by script gives its power a tick later
    t.tick(5, 0, 15);
  };
  await look(); // first looked at: taken as it stands
  t.check(!open(), "shut");
  t.set(6, 0, 15, "minecraft:redstone_block");
  await look();
  t.check(open(), "a signal opens both halves");
  t.set(6, 0, 15, "minecraft:air");
  await look();
  t.check(!state(t.block(5, 0, 15), "open"), "shut as it goes");
  t.set(4, 1, 15, "minecraft:redstone_block");
  await look();
  t.check(open(), "a signal at the upper half");
  setOpen(t.block(5, 0, 15), false);
  await look();
  t.check(!open(), "shut by hand under a steady signal: stays shut");
  t.set(4, 1, 15, "minecraft:air");
});

test("misc_rope_signals", async (t) => {
  t.set(2, 0, 17, "minecraft:oak_fence");
  t.set(8, 0, 17, "minecraft:oak_fence");
  const a = t.at(2, 0, 17), b = t.at(8, 0, 17);
  const ends = [{ x: a.x + 0.5, y: a.y + 0.75, z: a.z + 0.5 }, { x: b.x + 0.5, y: b.y + 0.75, z: b.z + 0.5 }];
  const span = t.dim.spawnEntity("nookworks:rope_span", ends[0]);
  span.setDynamicProperty("ends", JSON.stringify(ends));
  span.setDynamicProperty("item", "nookworks:thin_rope");
  span.setDynamicProperty("cost", 6);
  span.setDynamicProperty("hung", JSON.stringify([0.2, 0.4, 0.6, 0.8].map((x) => ({ t: x, id: "nookworks:filament_bulb", at: 0, lit: false }))));
  const lit = () => [3, 4, 6, 7].filter((x) => t.block(x, 0, 17).typeId.startsWith("minecraft:light_block")).length;
  try {
    t.eq(switchLines(t.dim, a, true), 4, "four switched on");
    t.eq(lit(), 4, "four lights along the line");
    t.eq(switchLines(t.dim, a, true), 0, "already on: nothing changes");
    t.eq(switchLines(t.dim, b, false), 4, "the other post switches them too");
    t.eq(lit(), 0, "all off");
    t.eq(switchLines(t.dim, t.at(5, 0, 17), true), 0, "no line tied there");
    // a signal coming to a post switches them; a Hook takes it from what it is fixed to
    await sleep(6);
    t.set(2, 0, 18, "minecraft:redstone_block");
    for (let i = 0; i < 10 && lit() < 4; i++) await sleep(2);
    t.eq(lit(), 4, "a signal at the post: on");
    t.set(2, 0, 18, "minecraft:air");
    for (let i = 0; i < 10 && lit() > 0; i++) await sleep(2);
    t.eq(lit(), 0, "the signal gone: off");
    t.set(12, 3, 17, "minecraft:stone");
    const hook = t.set(12, 2, 17, "nookworks:hook", { "nookworks:face": "ceiling" });
    t.check(!postPowered(hook), "a hook with nothing on");
    t.set(12, 4, 17, "minecraft:redstone_block");
    await sleep(2);
    t.check(postPowered(t.block(12, 2, 17)), "a ceiling hook: powered through the block it hangs from");
  } finally {
    switchLines(t.dim, a, false);
    span.remove();
  }
});

test("misc_full_table", async (t) => {
  const dishes = ["minecraft:bread", "minecraft:cooked_beef", "minecraft:baked_potato", "minecraft:cookie"];
  t.set(1, 0, 3, "nookworks:oak_chair");
  for (let i = 0; i < 4; i++) {
    t.set(2 + i, 0, 3, "nookworks:oak_desk"); // a long table, one plate a desk
    const plate = t.set(2 + i, 1, 3, "nookworks:plate");
    if (i < 3) {
      plateData(plate).food = { id: dishes[i], n: 1 };
      store.save(plate);
    }
  }
  t.eq(dishesBeside(t.dim, t.at(1, 0, 3)), 3, "three dishes on the table");
  const p = fakePlayer("Diner");
  satAt(t.block(1, 0, 3), p);
  t.check(!p.hasTag("nw_quest_full_table"), "three: no feast");
  const last = t.block(5, 1, 3);
  plateData(last).food = { id: dishes[3], n: 1 };
  store.save(last);
  t.eq(dishesBeside(t.dim, t.at(1, 0, 3)), 4, "four now, across the long table");
  satAt(t.block(1, 0, 3), p);
  t.check(p.hasTag("nw_quest_full_table"), "four different dishes: earned");
  t.eq(dishesBeside(t.dim, t.at(1, 0, 5)), 0, "no table beside: none");
});

test("misc_moved_machine_mark", async (t) => {
  for (const id of ["nookworks:distiller", "nookworks:retort"]) {
    const s = new mc.ItemStack(id, 1);
    t.check(!keepMore(s, { recovered: true }), id + ": carrying nothing, no mark");
    keepIn(s, JSON.stringify({ tanks: { a: { f: "minecraft:water", n: 500 } }, fe: 10 }));
    t.check(keepMore(s, { recovered: true }), id + ": marked");
    const kept = JSON.parse(keptIn(s));
    t.eq([kept.recovered, kept.fe, kept.tanks.a.n], [true, 10, 500], id + ": the mark with what it carries");
  }
});

test("misc_two_high_one_drop", async (t) => {
  // one item for the pair, whichever half is broken (it had dropped two from the lower half)
  const ids = ["nookworks:dawnwood_door", "nookworks:standing_mirror", "nookworks:if_mirror"];
  const at = (i, j) => [i * 5, j * 5];
  ids.forEach((id, i) =>
    ["lower", "upper"].forEach((half, j) => {
      const [x, z] = at(i, j);
      t.set(x, 0, z, id, { "nookworks:half": "lower" });
      t.set(x, 1, z, id, { "nookworks:half": "upper" });
      breakByPlayer(t.block(x, half === "lower" ? 0 : 1, z), undefined);
    })
  );
  await sleep(5);
  ids.forEach((id, i) =>
    ["lower", "upper"].forEach((half, j) => {
      const [x, z] = at(i, j);
      t.eq(itemsAt(t, x, 0, z, id, 2), 1, `${id} broken at the ${half} half: one item`);
      t.check(t.block(x, 0, z).isAir && t.block(x, 1, z).isAir, `${id} broken at the ${half} half: both halves gone`);
    })
  );
});

test("misc_drops_once", async (t) => {
  // every block with a Java table, broken as a player's mining breaks it: never more of itself than its table gives
  const keys = Object.keys(DATA.blockLoot).filter((k) => mc.BlockTypes.get(`nookworks:${k}`));
  const over = [];
  for (let i = 0; i < keys.length; i += 36) {
    t.clear();
    const cells = [];
    keys.slice(i, i + 36).forEach((k, j) => {
      const x = (j % 6) * 3, z = Math.floor(j / 6) * 3;
      try {
        t.set(x, 0, z, `nookworks:${k}`);
        cells.push({ k, x, z });
      } catch (e) {
        console.warn(`[nookworks-test] INFO drops sweep: ${k} not set (${e})`);
      }
    });
    await sleep(2);
    for (const c of cells) {
      const b = t.block(c.x, 0, c.z);
      if (b?.typeId !== `nookworks:${c.k}`) continue; // popped (it stands on something), or turned into another by its place
      c.perm = b.permutation;
      breakByPlayer(b, undefined);
    }
    await sleep(5);
    for (const c of cells) {
      if (!c.perm) continue;
      const id = `nookworks:${c.k}`;
      const got = itemsAt(t, c.x, 0, c.z, id);
      let most = 0;
      for (let r = 0; r < 40; r++) most = Math.max(most, roll(DATA.blockLoot[c.k], { states: statesOf(c.perm) }).filter((o) => o.id === id).reduce((a, o) => a + o.n, 0));
      if (got > Math.max(most, 1)) over.push(`${c.k}: ${got} > ${most}`);
    }
  }
  t.clear();
  t.eq(over, [], "blocks dropping more of themselves than their table gives");
});

test("misc_blast_drops", async (t) => {
  // a table with no survives_explosion drops every time, as Java's (it had dropped half the time); one with it about half
  const barrel = mc.BlockPermutation.resolve("nookworks:iron_storage_barrel");
  for (let i = 0; i < 8; i++) blastDrops({ dimension: t.dim, block: { location: t.at(2, 0, 2) }, explodedBlockPermutation: barrel });
  const door = mc.BlockPermutation.resolve("nookworks:dawnwood_door", { "nookworks:half": "lower" });
  for (let i = 0; i < 40; i++) blastDrops({ dimension: t.dim, block: { location: t.at(10, 0, 10) }, explodedBlockPermutation: door });
  await sleep(3);
  t.eq(itemsAt(t, 2, 0, 2, "nookworks:iron_storage_barrel"), 8, "no survives_explosion: all eight");
  const doors = itemsAt(t, 10, 0, 10, "nookworks:dawnwood_door");
  t.check(doors >= 8 && doors <= 32, `survives_explosion: about half of 40 (${doors})`);
  // explosion_decay: each of four pebbles about an even chance
  const count = (ctx) => roll(DATA.blockLoot.pebbles, ctx).reduce((a, o) => a + o.n, 0);
  let n = 0;
  for (let i = 0; i < 200; i++) n += count({ states: { pebbles: 4 }, explosion: true });
  t.check(n > 300 && n < 500, `explosion_decay: ${n / 200} of 4 on average`);
  t.eq(count({ states: { pebbles: 4 } }), 4, "no blast: all four");
});

test("misc_plant_uprooted", async (t) => {
  // its ground broken by a player, a plant of ours Bedrock pops drops all of its Java loot: the plain drop (Bedrock's own
  // table, or the script's) and a ripe onion's extra (the script's; it had dropped nothing)
  for (const x of [0, 2, 4, 6]) {
    t.set(x, 0, 2, "minecraft:farmland");
    t.set(x, 1, 2, "nookworks:onions", { "nookworks:age": 7 });
  }
  t.set(8, 0, 8, "minecraft:farmland");
  t.set(8, 1, 8, "nookworks:onions", { "nookworks:age": 7 });
  for (const x of [0, 2, 4, 6]) {
    groundGoing(t.dim, t.at(x, 0, 2));
    t.block(x, 0, 2).setType("minecraft:air");
  }
  groundGoing(t.dim, t.at(8, 0, 8)); // a break that did not happen: the plant stands
  await sleep(4);
  t.check([0, 2, 4, 6].every((x) => t.block(x, 1, 2)?.typeId !== "nookworks:onions"), "popped with their ground");
  const n = itemsAt(t, 3, 1, 2, "nookworks:onion", 5);
  t.check(n > 4, `four ripe onions: one each and the extra (${n})`);
  t.eq(itemsAt(t, 8, 1, 8, "nookworks:onion", 2), 0, "still standing: nothing");
});

test("misc_settings_operator", async (t) => {
  t.eq(isOperator({ commandPermissionLevel: 0, playerPermissionLevel: 2 }), true, "a host with cheats off: an operator by player level");
  t.eq(isOperator({ commandPermissionLevel: 1, playerPermissionLevel: 1 }), true, "a command level: an operator");
  t.eq(isOperator({ commandPermissionLevel: 0, playerPermissionLevel: 1 }), false, "a member");
  t.eq(isOperator({ commandPermissionLevel: 0, playerPermissionLevel: 3 }), false, "custom permissions: not by level");
});

test("misc_storage_break_limit", async (t) => {
  // Java StorageBreakGuard: the storageBreakStackLimit setting, creative too (it had been a fixed 256, survival only)
  const keep = mc.world.getDynamicProperty("settings");
  const b = t.set(2, 0, 2, "nookworks:iron_storage_barrel");
  try {
    store.set(b, { items: [{ id: "minecraft:dirt", n: 64 * 30 }], sortDesc: false });
    const p = fakePlayer();
    p.getGameMode = () => mc.GameMode.Creative;
    const h = handlers.get("nookworks:iron_storage_barrel");
    setSetting("storageBreakStackLimit", 20);
    t.eq(!!h.beforeBreak({ block: b, player: p }), true, "30 stacks over a limit of 20: refused, in creative too");
    setSetting("storageBreakStackLimit", 256);
    t.eq(!!h.beforeBreak({ block: b, player: p }), false, "under the limit: it breaks");
  } finally {
    store.remove(b);
    mc.world.setDynamicProperty("settings", keep);
  }
});

test("misc_owner_cleared", async (t) => {
  // a Recycler broken at its intake: the body's owner is not left behind in the world's properties
  t.set(2, 0, 2, "nookworks:recycler", { "nookworks:half": "lower" });
  t.set(2, 1, 2, "nookworks:recycler", { "nookworks:half": "upper" });
  setOwner(t.block(2, 0, 2), fakePlayer("Owner2"));
  t.eq(ownerOf(t.block(2, 0, 2)), "fake-Owner2", "owned");
  breakByPlayer(t.block(2, 1, 2), undefined);
  await sleep(2);
  t.eq(ownerOf(t.block(2, 0, 2)), undefined, "forgotten with it");
});
