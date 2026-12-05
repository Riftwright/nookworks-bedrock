// Cut Flowers and the Fine Shears (docs/spec/tools.md §3; Java's CutFlowers / WoolShearsItem). The shears cut a Cut
// Flower from a planted flower, which grows the cut back in half a day; the last cut takes the plant, and a flower cut
// from gives nothing when broken. Besides, what vanilla's shears do: a sheep's wool (a chance of more), leaves and
// cobwebs dropping themselves, a pumpkin carved, a full hive's honeycomb (no campfire under it, the bees round it
// rise at the player), a mooshroom or snow golem shorn, a saddle,
// horse armour or carpet taken off, a tripwire cut disarmed; and a vine cut grows no further (a stand-in: what grows
// from it is taken away).
import { world, system, ItemStack, BlockPermutation } from "@minecraft/server";
import { onAnyBreak, onAnyPlace } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { DIRS, add, blockAt, posKey, consumeHeld, isCreative, safe, chance, isSolidBlock } from "../lib/util.js";
import { DATA } from "../generated/data.js";
import { isAdventure, wearHeld } from "./decor.js";
import { now } from "./vases.js";
import { isTied } from "./tied_loads.js";

export const REGROW = 12000;
const SHEARS = "nookworks:wool_shears";
// #minecraft:flowers, by Java's ids
const FLOWERS = new Set((DATA.tags["block:minecraft:flowers"] ?? []).map((f) => f.split(":")[1]));
// how many a flower gives whole; the rest one, a two-high one two
const CUTS = { blue_orchid: 2, azure_bluet: 2, cornflower: 2, sunflower: 1, pitcher_plant: 1, lilac: 3, peony: 3, rose_bush: 4,
  flowering_azalea: 3, cherry_leaves: 2, flowering_azalea_leaves: 2 };
const TALL = new Set(["sunflower", "lilac", "peony", "rose_bush", "pitcher_plant"]);
const BEDS = new Set(["pink_petals", "wildflowers"]);
const LEAVES = new Set(["cherry_leaves", "flowering_azalea_leaves"]);
// Bedrock's older ids and states for the same flowers
const RED = { poppy: "poppy", orchid: "blue_orchid", allium: "allium", houstonia: "azure_bluet", tulip_red: "red_tulip",
  tulip_orange: "orange_tulip", tulip_white: "white_tulip", tulip_pink: "pink_tulip", oxeye: "oxeye_daisy", cornflower: "cornflower",
  lily_of_the_valley: "lily_of_the_valley" };
const DOUBLE = { sunflower: "sunflower", syringa: "lilac", paeonia: "peony", rose: "rose_bush" };
const ALIAS = { yellow_flower: "dandelion", azalea_leaves_flowered: "flowering_azalea_leaves" };
const permState = (perm, name) => {
  try {
    return perm.getState(name);
  } catch {
    return undefined;
  }
};
const vanillaState = (b, name) => permState(b.permutation, name);

/** The flower (Java's id) a block of `perm` is, or null. */
function flowerOfPerm(perm) {
  const id = perm?.type.id;
  if (!id?.startsWith("minecraft:")) return null;
  const n = id.slice(10);
  const k = n === "red_flower" ? RED[permState(perm, "flower_type")] : n === "double_plant" ? DOUBLE[permState(perm, "double_plant_type")] : ALIAS[n] ?? n;
  return k && FLOWERS.has(k) ? k : null;
}
/** The flower (Java's id) a planted block is, or null: what the Fine Shears cut from. */
export function flowerOf(block) {
  return block ? flowerOfPerm(block.permutation) : null;
}
/** The flowers an item may be (a planted flower's own item; Bedrock's older ids stand for several), or none. */
export function flowersOfItem(id) {
  if (!id?.startsWith("minecraft:")) return [];
  const n = id.slice(10);
  if (n === "red_flower") return Object.values(RED);
  if (n === "double_plant") return Object.values(DOUBLE);
  const k = ALIAS[n] ?? n;
  return FLOWERS.has(k) ? [k] : [];
}
const isUpper = (b) => vanillaState(b, "upper_block_bit") === true;
/** Where a flower is kept by: a tall one's foot (a top half with no foot of its own is kept by itself). */
export function rootOf(block) {
  if (isUpper(block)) {
    const below = blockAt(block.dimension, add(block.location, DIRS.down));
    if (below && below.typeId === block.typeId && !isUpper(below)) return below;
  }
  return block;
}
/** A bed's clusters, 1..4 (Bedrock's growth 0..3; more shows as four). */
const amountOf = (b) => Math.max(1, Math.min(4, (vanillaState(b, "growth") ?? 0) + 1));
/** How many a flower gives when whole. */
export function cuts(kind, block) {
  if (BEDS.has(kind)) return block ? amountOf(block) : 1;
  return CUTS[kind] ?? (TALL.has(kind) ? 2 : 1);
}

// ---- what was cut from a flower: {kind, left, at}, kept by where its foot stands
const recKey = (dim, p) => "cf|" + posKey(dim, p);
function cutOf(root, kind) {
  const d = store.getKey(recKey(root.dimension, root.location));
  return d && d.kind === kind ? d : null;
}
/** Keeps `cut` for the flower whose foot is `root` (null: forgets it). */
export function keep(root, cut) {
  const k = recKey(root.dimension, root.location);
  if (!cut) {
    if (store.getKey(k)) store.removeKey(k);
    return;
  }
  Object.assign(store.getKey(k, () => ({})), cut);
  store.saveKey(k);
}
/** What a cut has come to by t: what grew back, and when the next began to grow (what had grown toward it kept). */
export function grown(cut, max, t) {
  const since = Math.max(0, t - cut.at);
  const left = Math.min(max, cut.left + Math.floor(since / REGROW));
  return { kind: cut.kind, left, at: left >= max ? t : t - (since % REGROW) };
}
/** How many the flower at `block` has to give now. */
export function left(block, t = now()) {
  if (!flowerOf(block)) return 0;
  const root = rootOf(block);
  const whole = flowerOf(root) ?? flowerOf(block);
  if (BEDS.has(whole)) return amountOf(root);
  const c = cutOf(root, whole);
  return c ? grown(c, cuts(whole), t).left : cuts(whole);
}
/** Whether the flower at `block` was ever cut from (so it gives nothing broken). */
export function everCut(block) {
  const root = rootOf(block);
  const whole = flowerOf(root);
  return !!whole && !!cutOf(root, whole);
}

// a plant taken by a cut leaves nothing: what it would drop as it goes is taken up again
const quiet = [];
function quietly(block, fn) {
  const l = block.location;
  quiet.push({ dim: block.dimension.id, x: l.x, y: l.y, z: l.z, until: system.currentTick + 3 });
  fn();
}
function removePlant(root) {
  const top = blockAt(root.dimension, add(root.location, DIRS.up));
  quietly(root, () => {
    if (top && top.typeId === root.typeId && isUpper(top)) top.setType("minecraft:air");
    root.setType("minecraft:air");
  });
}
const FACE = { Up: DIRS.up, Down: DIRS.down, North: DIRS.north, South: DIRS.south, East: DIRS.east, West: DIRS.west };

/** Cuts a Cut Flower from the flower at `block` at its `face`: it drops there, and the plant gives one less. */
export function cut(block, face) {
  const kind = flowerOf(block);
  if (!kind || left(block) <= 0) return false;
  const root = rootOf(block);
  const whole = flowerOf(root) ?? kind;
  const dim = block.dimension;
  const c = block.center();
  const n = FACE[face];
  // from leaves, a whole block, the sprig comes out of the face cut at
  const at = LEAVES.has(whole) && n ? { x: c.x + n.x * 0.65, y: c.y + n.y * 0.65 - (n.y < 0 ? 0.25 : 0), z: c.z + n.z * 0.65 } : c;
  dim.spawnItem(new ItemStack(`nookworks:cut_flower_${whole}`, 1), at);
  dim.playSound("mob.sheep.shear", c, { volume: 1, pitch: 1.2 });
  if (BEDS.has(whole)) {
    const a = amountOf(root);
    if (a > 1) root.setPermutation(root.permutation.withState("growth", a - 2));
    else quietly(root, () => root.setType("minecraft:air"));
    return true;
  }
  const max = cuts(whole);
  const was = cutOf(root, whole);
  const t = now();
  const cur = was ? grown(was, max, t) : { kind: whole, left: max, at: t };
  if (cur.left - 1 <= 0 && !LEAVES.has(whole)) {
    keep(root, null);
    removePlant(root); // the last one: nothing of it left (a tall one's top goes with its foot)
  } else keep(root, { kind: whole, left: cur.left - 1, at: cur.at });
  return true;
}
/** Bone meal on a flower cut from brings one cut back (null: not cut from, or whole: vanilla's). */
function boneMealPlan(block, player) {
  const root = rootOf(block);
  const whole = flowerOf(root);
  if (!whole || BEDS.has(whole) || !cutOf(root, whole)) return null;
  if (grown(cutOf(root, whole), cuts(whole), now()).left >= cuts(whole)) return null;
  return () => {
    const c = cutOf(root, whole);
    if (!c) return;
    const g = grown(c, cuts(whole), now());
    if (g.left >= cuts(whole)) return;
    keep(root, { kind: whole, left: g.left + 1, at: g.at });
    consumeHeld(player);
    try {
      block.dimension.spawnParticle("minecraft:crop_growth_emitter", block.center());
    } catch {}
    block.dimension.playSound("item.bone_meal.use", block.center());
  };
}

// a flower cut from, broken however (by hand, water, a piston, an explosion): its drop is taken up, it is forgotten
world.afterEvents.entitySpawn.subscribe(
  safe((e) => {
    const ent = e.entity;
    if (ent?.typeId !== "minecraft:item" || !ent.isValid) return;
    const stack = ent.getComponent("minecraft:item")?.itemStack;
    const kinds = flowersOfItem(stack?.typeId);
    if (!kinds.length) return;
    const dim = ent.dimension;
    const at = { x: Math.floor(ent.location.x), y: Math.floor(ent.location.y), z: Math.floor(ent.location.z) };
    const t = system.currentTick;
    while (quiet.length && quiet[0].until < t) quiet.shift();
    if (quiet.some((q) => q.dim === dim.id && Math.abs(q.x - at.x) <= 1 && q.y - at.y <= 1 && at.y - q.y <= 2 && Math.abs(q.z - at.z) <= 1)) {
      ent.remove();
      return;
    }
    if (kinds.every((k) => LEAVES.has(k) || BEDS.has(k))) return;
    for (const dy of [0, -1]) {
      const pos = { x: at.x, y: at.y + dy, z: at.z };
      const k = recKey(dim, pos);
      const kind = store.getKey(k)?.kind;
      if (!kinds.includes(kind) || LEAVES.has(kind)) continue;
      system.run(
        safe(() => {
          if (flowerOf(blockAt(dim, pos)) === kind) return; // still standing: not its drop
          store.removeKey(k);
          try {
            ent.remove();
          } catch {}
        }, "cut flower drop")
      );
      return;
    }
  }, "cut flower spawn")
);
// broken in creative (nothing drops), or leaves broken: forgotten; a block set down there is a new one
onAnyBreak(({ block, dim, perm, player }) => {
  const kind = flowerOfPerm(perm);
  if (!kind) return;
  if (!LEAVES.has(kind) && !(player && isCreative(player))) return;
  const p = permState(perm, "upper_block_bit") === true ? add(block.location, DIRS.down) : block.location;
  const k = recKey(dim, p);
  if (store.getKey(k)) store.removeKey(k);
});
onAnyPlace(({ block, dim }) => {
  const k = recKey(dim, block.location);
  if (store.getKey(k)) store.removeKey(k);
});

// ---- the Fine Shears on blocks
const PUMPKIN = "minecraft:pumpkin";
const HIVES = new Set(["minecraft:beehive", "minecraft:bee_nest"]);
const YAW_FACING = ["south", "west", "north", "east"];
const OPP = { north: "south", south: "north", east: "west", west: "east" };
function carve(block, player, face) {
  const f = String(face).toLowerCase();
  const toward = f === "up" || f === "down" ? OPP[YAW_FACING[((Math.round(player.getRotation().y / 90) % 4) + 4) % 4]] : f;
  try {
    block.setPermutation(BlockPermutation.resolve("minecraft:carved_pumpkin", { "minecraft:cardinal_direction": toward }));
  } catch {
    block.setType("minecraft:carved_pumpkin");
  }
  const c = block.center();
  const d = DIRS[toward];
  block.dimension.spawnItem(new ItemStack("minecraft:pumpkin_seeds", 4), { x: c.x + d.x * 0.65, y: c.y + 0.1, z: c.z + d.z * 0.65 });
  block.dimension.playSound("pumpkin.carve", c);
}
export function shearHive(block) {
  if (vanillaState(block, "honey_level") !== 5) return false;
  block.setPermutation(block.permutation.withState("honey_level", 0));
  block.dimension.spawnItem(new ItemStack("minecraft:honeycomb", 3), block.center());
  block.dimension.playSound("block.beehive.shear", block.center());
  if (!smokeyAt(block.dimension, block.location)) angerNearbyBees(block.dimension, block.location);
  return true;
}
// Java BeehiveBlock.useItemOn (the Fine Shears are shears): shorn with no campfire's smoke under it, the bees round the
// hive go for a player there (angerNearbyBees). The bees inside can't be let out by a script (GAPS.md).
const litCampfire = (b) => !!b && /^minecraft:(soul_)?campfire$/.test(b.typeId) && vanillaState(b, "extinguished") !== true;
/** A lit campfire up to 5 below; past the first block in the way only right under it (Java CampfireBlock.isSmokeyPos). */
export function smokeyAt(dim, pos) {
  for (let i = 1; i <= 5; i++) {
    const b = blockAt(dim, { x: pos.x, y: pos.y - i, z: pos.z });
    if (!b) return false;
    if (litCampfire(b)) return true;
    if (isSolidBlock(b)) return litCampfire(blockAt(dim, { x: pos.x, y: pos.y - i - 1, z: pos.z }));
  }
  return false;
}
/** The bees within 8 across and 6 up or down that have no target, sent at the players there: Bedrock's own
 *  disturbed-hive event sets each on the nearest one. Returns how many were sent. */
export function angerNearbyBees(dim, pos, players) {
  const box = { location: { x: pos.x - 8, y: pos.y - 6, z: pos.z - 8 }, volume: { x: 17, y: 13, z: 17 } };
  const bees = dim.getEntities({ type: "minecraft:bee", ...box });
  if (!bees.length) return 0;
  players ??= dim.getPlayers(box);
  if (!players.length) return 0;
  let n = 0;
  for (const bee of bees) {
    if (bee.target) continue;
    try {
      bee.triggerEvent("minecraft:exited_disturbed_hive");
      n++;
    } catch {}
  }
  return n;
}

// ---- a vine cut grows no further (Bedrock's vines can't be stopped: what grows beside one cut is taken away)
const VINE = "minecraft:vine";
const TRIM = "trimmedVines";
let trimmed = null; // posKey -> [was a vine beside it, by the six sides]
const SIDES = ["up", "down", "north", "south", "east", "west"];
function trims() {
  trimmed ??= new Map(Object.entries(JSON.parse(store.getBig(TRIM) ?? "{}")));
  return trimmed;
}
// one world property holds 32767 characters (some 500 vines): kept in parts
const saveTrims = () => store.setBig(TRIM, JSON.stringify(Object.fromEntries(trims())));
const besideVines = (block) => SIDES.map((s) => blockAt(block.dimension, add(block.location, DIRS[s]))?.typeId === VINE);
export function trimVine(block) {
  const k = posKey(block.dimension, block.location);
  if (trims().has(k)) return false;
  trims().set(k, besideVines(block));
  saveTrims();
  block.dimension.playSound("mob.sheep.shear", block.center(), { volume: 1, pitch: 1 });
  return true;
}
system.runInterval(
  safe(() => {
    if (!trims().size) return;
    let changed = false;
    for (const [k, was] of trims()) {
      const [dimId, rest] = k.split("|");
      const [x, y, z] = rest.split(",").map(Number);
      const dim = world.getDimension(dimId);
      const b = blockAt(dim, { x, y, z });
      if (!b) continue;
      if (b.typeId !== VINE) {
        trims().delete(k);
        changed = true;
        continue;
      }
      SIDES.forEach((s, i) => {
        const n = blockAt(dim, add(b.location, DIRS[s]));
        if (n?.typeId === VINE && !was[i]) n.setType("minecraft:air");
      });
    }
    if (changed) saveTrims();
  }, "trimmed vines"),
  100
);
// a vine set down beside one cut is the player's own
onAnyPlace(({ block }) => {
  if (block.typeId !== VINE || !trims().size) return;
  SIDES.forEach((s, i) => {
    const n = blockAt(block.dimension, add(block.location, DIRS[s]));
    const k = n && posKey(n.dimension, n.location);
    const was = k && trims().get(k);
    if (was) was[SIDES.indexOf({ up: "down", down: "up", north: "south", south: "north", east: "west", west: "east" }[s])] = true;
  });
  saveTrims();
});

world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || !e.itemStack || isTied(e.block)) return; // a tied load is no plant
  const { block, player } = e;
  const id = e.itemStack.typeId;
  if (id === "minecraft:bone_meal") {
    if (isAdventure(player)) return; // bone meal goes on a block only for one who may build
    const p = boneMealPlan(block, player);
    if (!p) return;
    e.cancel = true;
    system.run(safe(p, "cut flower bone meal"));
    return;
  }
  if (id !== SHEARS || isAdventure(player)) return;
  const face = e.blockFace;
  let act = null;
  if (flowerOf(block)) act = () => cut(block, face); // nothing to cut: still the end of the click
  else if (block.typeId === PUMPKIN) act = () => (carve(block, player, face), true);
  else if (HIVES.has(block.typeId) && vanillaState(block, "honey_level") === 5) act = () => shearHive(block);
  else if (block.typeId === VINE && !trims().has(posKey(block.dimension, block.location))) act = () => trimVine(block);
  if (!act) return;
  e.cancel = true;
  system.run(safe(() => act() && wearHeld(player, 1), "fine shears"));
});

// leaves, cobwebs, vines and the like drop themselves to the shears, as to vanilla's
const SHEARED = /^minecraft:(.*leaves.*|leaves2?|web|vine|glow_lichen|deadbush|dead_bush|short_grass|tallgrass|fern|seagrass|hanging_roots|nether_sprouts|twisting_vines|weeping_vines|bush|short_dry_grass)$/;
const WEARS = /leaves|^minecraft:(web|vine|glow_lichen)$/;
world.beforeEvents.playerBreakBlock.subscribe((e) => {
  if (e.itemStack?.typeId !== SHEARS || !SHEARED.test(e.block.typeId) || isCreative(e.player)) return;
  const { block, player } = e;
  const perm = block.permutation;
  e.cancel = true;
  system.run(
    safe(() => {
      if (block.permutation.type.id !== perm.type.id) return;
      let stack;
      try {
        stack = perm.getItemStack(1);
      } catch {}
      block.setType("minecraft:air");
      if (stack) block.dimension.spawnItem(stack, block.center());
      block.dimension.playSound(/leaves/.test(perm.type.id) ? "dig.grass" : perm.type.id === "minecraft:web" ? "dig.cloth" : "dig.grass", block.center());
      const k = recKey(block.dimension, block.location);
      if (store.getKey(k)) store.removeKey(k);
      if (WEARS.test(perm.type.id)) wearHeld(player, 1);
    }, "shears break")
  );
});
// a tripwire cut with them is disarmed first, so its hooks do not go off (Java TripWireBlock.playerWillDestroy)
const TRIPWIRE = "minecraft:trip_wire";
world.beforeEvents.playerBreakBlock.subscribe((e) => {
  if (e.itemStack?.typeId !== SHEARS || e.block.typeId !== TRIPWIRE) return;
  const { block, player } = e;
  e.cancel = true;
  system.run(
    safe(() => {
      if (block.typeId !== TRIPWIRE) return;
      block.setPermutation(block.permutation.withState("disarmed_bit", true));
      const { x, y, z } = block.location;
      if (isCreative(player)) block.setType("minecraft:air");
      else block.dimension.runCommand(`setblock ${x} ${y} ${z} air destroy`);
    }, "shears tripwire")
  );
});

// ---- the Fine Shears on mobs: a sheep on a lead shorn with the lead left on, now and then a wool more
const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
export const BONUS_ODDS = 3;
/** How many wool more: one roll, and one more a level of Fortune, each one in three. */
export function bonus(fortune, rand = Math.random) {
  let more = 0;
  for (let roll = 0; roll <= fortune; roll++) if (Math.floor(rand() * BONUS_ODDS) === 0) more++;
  return more;
}
function fortuneOf(stack) {
  try {
    return stack.getComponent("minecraft:enchantable")?.getEnchantment("fortune")?.level ?? 0;
  } catch {
    return 0;
  }
}
const has = (ent, c) => {
  try {
    return !!ent.getComponent(c);
  } catch {
    return false;
  }
};
// pigs and striders wear their saddle as a state; horses, donkeys, mules, camels and llamas in their inventory (saddle
// first, then the armour or carpet)
const SADDLED = new Set(["minecraft:pig", "minecraft:strider"]);
const BODY = /_horse_armor$|_carpet$/;
/**
 * What the Fine Shears take off a mob (Java Mob.attemptToShearEquipment: armour or carpet, then the saddle; never off a
 * mob someone rides): { slot | event, stack, sound }, or null.
 */
export function equipmentOff(ent) {
  try {
    if (ent.getComponent("minecraft:rideable")?.getRiders().length) return null;
  } catch {}
  let c;
  try {
    c = ent.getComponent("minecraft:inventory")?.container;
  } catch {}
  if (c) {
    const body = c.size > 1 ? c.getItem(1) : undefined;
    if (body && BODY.test(body.typeId)) return { slot: 1, stack: body, sound: body.typeId.endsWith("_carpet") ? "mob.llama.swag" : "mob.horse.armor" };
    const saddle = c.getItem(0);
    if (saddle?.typeId === "minecraft:saddle") return { slot: 0, stack: saddle, sound: "mob.horse.leather" };
    return null;
  }
  if (SADDLED.has(ent.typeId) && has(ent, "minecraft:is_saddled")) return { event: "minecraft:on_unsaddled", stack: new ItemStack("minecraft:saddle", 1), sound: "mob.horse.leather" };
  return null;
}
export function takeOff(ent, off) {
  if (off.event) ent.triggerEvent(off.event);
  else ent.getComponent("minecraft:inventory").container.setItem(off.slot, undefined);
  ent.dimension.spawnItem(off.stack, { ...ent.location, y: ent.location.y + 1 });
}
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  if (e.itemStack?.typeId !== SHEARS) return;
  const ent = e.target;
  const player = e.player;
  const fortune = fortuneOf(e.itemStack);
  let act = null;
  let sound = "mob.sheep.shear";
  const off = player.isSneaking ? null : equipmentOff(ent);
  if (off) {
    act = () => takeOff(ent, off);
    sound = off.sound;
  } else if (ent.typeId === "minecraft:sheep" && !has(ent, "minecraft:is_sheared") && !has(ent, "minecraft:is_baby")) {
    act = () => {
      const color = COLORS[ent.getComponent("minecraft:color")?.value ?? 0] ?? "white";
      const n = 1 + Math.floor(Math.random() * 3) + bonus(fortune);
      ent.dimension.spawnItem(new ItemStack(`minecraft:${color}_wool`, n), { ...ent.location, y: ent.location.y + 1 });
      ent.triggerEvent("minecraft:on_sheared");
    };
  } else if (ent.typeId === "minecraft:mooshroom" && !has(ent, "minecraft:is_baby")) {
    act = () => {
      const brown = ent.getComponent("minecraft:variant")?.value === 1;
      ent.dimension.spawnItem(new ItemStack(brown ? "minecraft:brown_mushroom" : "minecraft:red_mushroom", 5), { ...ent.location, y: ent.location.y + 1 });
      try {
        ent.triggerEvent("become_cow");
      } catch {
        ent.triggerEvent("minecraft:become_cow");
      }
    };
  } else if (ent.typeId === "minecraft:snow_golem" && !has(ent, "minecraft:is_sheared")) {
    act = () => {
      ent.triggerEvent("minecraft:on_sheared");
      ent.dimension.spawnItem(new ItemStack("minecraft:carved_pumpkin", 1), { ...ent.location, y: ent.location.y + 1.7 });
    };
  }
  if (!act) return;
  e.cancel = true;
  system.run(
    safe(() => {
      if (!ent.isValid) return;
      act();
      ent.dimension.playSound(sound, ent.location);
      wearHeld(player, 1);
    }, "fine shears mob")
  );
});
