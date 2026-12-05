// Repair Box, Laser, Planter, Spawn Egg Brewer, Spawner Controller and links, Trading Counter, Barter Terminal
// (docs/java_spec.md §2, §10). Where Bedrock's script API cannot reach (spawner contents, villager trades), the
// replacement is described in GAPS.md.
import { world, system, ItemStack, BlockPermutation } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { defineMachine, useEnergy, putOut, itemText, fits, tuning, lookNearest, lookHorizontal } from "../lib/machine.js";
import { onBlock, TICK } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { DIRS, OPPOSITE, add, blockAt, tr, actionbar, setStates, state, posKey, parseKey, facing, isSolidBlock, isCreative } from "../lib/util.js";
import { deliverBelow, takeFromSlot } from "../lib/inv.js";
import { containerOfBlock } from "../lib/invent.js";
import { drain, keepIn, keptIn, keptLines } from "../lib/fluids.js";
import { selfDropping } from "./drops.js";
import { dimName } from "./lode_pearl.js";
import { play } from "../lib/sound.js";
import { roll } from "../lib/loot.js";
import { momentOwner } from "../lib/moments.js";
import { tagItems } from "../lib/ids.js";
import { registerHolder } from "../lib/energy.js";
import { DATA } from "../generated/data.js";
import { setting } from "./settings.js";
import { isPlacedLog, search, looksLikeTree, fastLeafDecay } from "./chain_breaking.js";
import { placeSound } from "./toolkit.js";
import { cropBed, riceSpot } from "./crops.js";
import { fanOf, driveFan } from "./ventilation.js";
import { visitsIn } from "./kitchen_util.js";

const E = (n) => Math.ceil(n * setting("machineEnergy"));
const dir6 = (b) => state(b, "minecraft:facing_direction") ?? state(b, "minecraft:cardinal_direction") ?? "north";
const keyOf = (b) => posKey(b.dimension, b.location);
function setFacing(block, trait, dir) {
  try {
    block.setPermutation(block.permutation.withState(trait, dir));
  } catch {}
}
const fireSound = (dim, at, volume, pitch) => {
  try {
    dim.playSound("mob.ghast.fireball", at, { volume, pitch }); // Java's FIRECHARGE_USE
  } catch {}
};

// ---- Repair Box: every time(10) ticks, 5 durability back on the most worn item for 200 FE + 20 mB of experience
defineMachine("repair_box", {
  slots: 6, inputs: [0, 1, 2, 3, 4, 5], energy: { cap: 20000, in: true, insert: 500 },
  tanks: { xp: { cap: 4000, accepts: (f) => f === "experience" } },
  // its iron lid (Java's RepairBoxBlockEntity.playSound: 0.5, 0.9-1.0)
  beforeOpen: (block) => system.run(() => play(block, "block.iron_lid.open", { volume: 0.5, pitch: 0.9 + Math.random() * 0.1 })),
  afterClose: (block) => play(block, "block.iron_lid.close", { volume: 0.5, pitch: 0.9 + Math.random() * 0.1 }),
  accepts: (d, p) => {
    try {
      return !!new ItemStack(p.id, 1).getComponent("minecraft:durability");
    } catch {
      return false;
    }
  },
  work({ block, d, holds }) {
    // finished pieces go into a container below (never dropped), unless redstone holds them
    if (!holds)
      d.slots.forEach((s, i) => {
        if (s && !s.dmg && deliverBelow(block, s, { noDrop: true }) === 0) d.slots[i] = null;
      });
    d.t = (d.t ?? 0) + TICK;
    const every = tuning.time(10);
    let status = d.status ?? "idle";
    while (d.t >= every) {
      d.t -= every;
      status = repairOnce(block, d);
      if (status !== "running") {
        d.t = 0;
        break;
      }
    }
    return status;
  },
});
function repairOnce(block, d) {
  let worst = -1, most = 0;
  d.slots.forEach((s, i) => {
    if (s?.dmg > most) (most = s.dmg), (worst = i);
  });
  if (worst < 0) return "idle";
  if (d.tanks.xp.n < 20) return "no_experience";
  const cost = tuning.energy(200);
  if ((d.fe ?? 0) < cost) return "no_power";
  d.fe -= cost;
  drain(d.tanks.xp, 20);
  const c = containerOfBlock(block, false);
  const real = c?.getItem(worst);
  const dur = real?.getComponent("minecraft:durability");
  if (dur) {
    dur.damage = Math.max(0, dur.damage - 5);
    c.setItem(worst, real);
  }
  d.slots[worst].dmg = Math.max(0, d.slots[worst].dmg - 5);
  // done with it: a light ring; else heard every few steps (Java's RepairBoxBlockEntity :421-428)
  if (!d.slots[worst].dmg) play(block, "block.repair_box.done", { volume: 1, pitch: 1 });
  else if (Math.random() < 0.25) play(block, "block.repair_box.mend", { volume: 1, pitch: 0.9 + Math.random() * 0.2 });
  return "running";
}

// ---- Laser (Java's LaserBlockEntity): a beam up to 8 blocks ahead, fired only at something worth it: a living
// thing (4 damage every 10 ticks), a flammable block (30% a second to light the face it hits), a tree (felled whole
// once 4,000 FE has built up) or a pumpkin or melon (cut for 500). 400 FE a tick while it fires, 2 standing by.
const RANGE = 8;
const FE_PER_TICK = 400;
const FE_STANDBY = 2;
const FE_PER_FELL = 4000;
const FE_PER_CUT = 500;
const DAMAGE_INTERVAL = 10;
const BEAM_HOLD = 10;
const MAX_TRUNK_SCAN = 64;
const isLog = (t) => tagItems("block:minecraft:logs").has(t);
const cuttable = (b) => tagItems("block:nookworks:laser_cuts").has(b.typeId);
// Bedrock tells scripts nothing of flammability: Java's flammable blocks by name
const FLAMMABLE = /^(minecraft|nookworks):(stripped_)?(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|dawnwood)_(log|wood|planks|stairs|slab|double_slab|fence|fence_gate|mosaic|mosaic_stairs|mosaic_slab)$|_leaves$|_wool$|_carpet$|^minecraft:(hay_block|bookshelf|chiseled_bookshelf|tnt|dried_kelp_block|coal_block|scaffolding|beehive|bee_nest|target|composter|lectern|bamboo_block|stripped_bamboo_block|vine|bamboo_mosaic.*)$/;
function coated(b) {
  try {
    return JSON.parse(world.getDynamicProperty(`fc|${b.dimension.id}`) ?? "[]").includes(`${b.location.x},${b.location.y},${b.location.z}`);
  } catch {
    return false;
  }
}
const burns = (b) => FLAMMABLE.test(b.typeId) && !coated(b);

defineMachine("laser", {
  energy: { cap: 120000, in: true, insert: 4000 },
  redstone: "own",
  lampHold: 0,
  sound: (ctx) => (ctx.lit ? "block.laser.run" : null),
  placedBy: ({ block, player }) => setFacing(block, "minecraft:facing_direction", OPPOSITE[lookNearest(player)]),
  work(ctx) {
    const { block, d, allowed } = ctx;
    const dim = block.dimension;
    const f = dir6(block);
    d.age ??= 0;
    d.lastFired ??= -1e9;
    let length = 0;
    let status = "standby";
    if (!allowed) {
      d.age += TICK;
      status = "redstone";
    } else {
      let path = beamPath(block, f);
      let targets = beamTargets(block, f, path);
      for (let t = 0; t < TICK; t++) {
        d.age++;
        length = 0;
        const work = targets.length > 0 || (path.hit && worthFiringAt(d, path.hit));
        const cost = tuning.energy(work ? FE_PER_TICK : FE_STANDBY);
        if ((d.fe ?? 0) < cost) {
          status = "no_power";
        } else {
          d.fe -= cost;
          status = work ? "running"
            : path.hit && keyOf(path.hit) === d.judged && d.verdict === "waiting" ? "charging"
            : path.hit && cuttable(path.hit) ? "charging_cut"
            : "standby";
          if (work) {
            length = path.reach;
            d.lastFired = d.age;
            d.lastLength = path.reach;
            if (d.age % DAMAGE_INTERVAL === 0)
              for (const e of targets)
                try {
                  if (e.isValid) e.applyDamage(4, { cause: "fire" });
                } catch {}
            if (path.hit && hitBlock(d, path.hit, f)) {
              momentOwner(block, "generator"); // a job done with nothing left in a slot (Java's First Spark)
              // felled or cut: the beam goes on to what is behind
              path = beamPath(block, f);
              targets = beamTargets(block, f, path);
            }
          }
        }
        if (length === 0 && status === "no_power" && d.age - d.lastFired < BEAM_HOLD) length = d.lastLength ?? 0;
      }
    }
    setStates(block, { beam: Math.min(RANGE, length) });
    ctx.lit = length > 0;
    return status;
  },
});
/** Out to the first block in its way (one with collision), or as far as it reaches. */
function beamPath(block, f) {
  for (let i = 1; i <= RANGE; i++) {
    const b = blockAt(block.dimension, add(block.location, DIRS[f], i));
    if (!b) return { reach: i - 1 };
    if (isSolidBlock(b)) return { hit: b, reach: i };
  }
  return { reach: RANGE };
}
/** Living things in the beam (its box 0.8 across), not creative or spectating players. */
function beamTargets(block, f, path) {
  if (path.reach <= 0) return [];
  const v = DIRS[f];
  const c = block.center();
  const axis = v.x ? "x" : v.y ? "y" : "z";
  const sign = v[axis];
  // from just past its face to the face of what it hits (or the beam's end)
  const a = c[axis] + sign * 0.6;
  const b = c[axis] + sign * (path.hit ? path.reach - 0.5 : path.reach + 0.4);
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const mid = { x: c.x + (v.x * path.reach) / 2, y: c.y + (v.y * path.reach) / 2, z: c.z + (v.z * path.reach) / 2 };
  const out = [];
  for (const e of block.dimension.getEntities({ location: mid, maxDistance: path.reach / 2 + 3, excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:armor_stand"] })) {
    if (!e.getComponent("minecraft:health")) continue;
    if (e.typeId === "minecraft:player") {
      try {
        const m = String(e.getGameMode()).toLowerCase();
        if (m === "creative" || m === "spectator") continue;
      } catch {}
    }
    const l = e.location;
    // an entity's place is its feet: its body (up to ~1.8 high, ~0.6 wide) reaches into the beam's box
    const inY = (y0, y1) => l.y < y1 && l.y + 1.8 > y0;
    const near = (k) => Math.abs(l[k] - c[k]) <= 0.4 + 0.3;
    let hit;
    if (axis === "y") hit = near("x") && near("z") && inY(lo, hi);
    else hit = l[axis] + 0.3 > lo && l[axis] - 0.3 < hi && near(axis === "x" ? "z" : "x") && inY(c.y - 0.4, c.y + 0.4);
    if (hit) out.push(e);
  }
  return out;
}
function worthFiringAt(d, hit) {
  if (cuttable(hit)) return (d.fe ?? 0) >= tuning.energy(FE_PER_CUT) + tuning.energy(FE_PER_TICK);
  const flammable = burns(hit);
  if (isLog(hit.typeId)) {
    if (keyOf(hit) !== d.judged || (d.age % 100 === 0 && d.verdict !== "waiting")) return true;
    if (d.verdict === "not_a_tree") return flammable;
    if (d.verdict === "waiting") return (d.fe ?? 0) >= tuning.energy(FE_PER_FELL) + tuning.energy(FE_PER_TICK);
    return true; // felled
  }
  return flammable;
}
/** What the beam does to the block it hits; true when it took the block away. */
function hitBlock(d, hit, f) {
  const dim = hit.dimension;
  if (cuttable(hit)) {
    if ((d.fe ?? 0) < tuning.energy(FE_PER_CUT)) return false;
    d.fe -= tuning.energy(FE_PER_CUT);
    const { x, y, z } = hit.location;
    dim.runCommand(`setblock ${x} ${y} ${z} air destroy`); // its own loot: a pumpkin, slices of melon
    fireSound(dim, hit.center(), 0.4, 1.9);
    return true; // a gourd never catches fire from it
  }
  if (isLog(hit.typeId)) {
    const surged = d.verdict === "waiting" && (d.fe ?? 0) >= tuning.energy(FE_PER_FELL);
    if (keyOf(hit) !== d.judged || d.age % 20 === 0 || surged) {
      const at = hit.center();
      d.verdict = fellTree(d, hit);
      d.judged = d.verdict === "felled" ? null : keyOf(hit);
      if (d.verdict === "felled") {
        fireSound(dim, at, 0.6, 1.6);
        return true;
      }
    }
    if (d.verdict !== "not_a_tree") return false; // a tree waiting for its surge never sets the forest alight
  }
  if (d.age % 20 === 0 && Math.random() < 0.3 && burns(hit)) {
    const front = blockAt(dim, add(hit.location, DIRS[OPPOSITE[f]]));
    if (front?.isAir)
      try {
        front.setType("minecraft:fire");
      } catch {}
  }
  return false;
}
/** Fells the tree the log belongs to: from its base, every log of its kind joined to it, its leaves left to decay. */
function fellTree(d, hit) {
  const dim = hit.dimension;
  const type = hit.typeId;
  if (isPlacedLog(dim.id, hit.location)) return "not_a_tree"; // a wall
  let base = hit.location;
  for (let step = 0; step < MAX_TRUNK_SCAN; step++) {
    const below = { x: base.x, y: base.y - 1, z: base.z };
    const b = blockAt(dim, below);
    if (!b || b.typeId !== type || isPlacedLog(dim.id, below)) break;
    base = below;
  }
  const logs = search(dim, base, (b, p) => b.typeId === type && !isPlacedLog(dim.id, p), setting("timberMax"));
  const tree = [base, ...logs];
  if (!looksLikeTree(dim, tree)) return "not_a_tree";
  if ((d.fe ?? 0) < tuning.energy(FE_PER_FELL)) return "waiting";
  d.fe -= tuning.energy(FE_PER_FELL);
  fastLeafDecay(dim, tree, null, null);
  for (const p of tree) dim.runCommand(`setblock ${p.x} ${p.y} ${p.z} air destroy`);
  return "felled";
}

// ---- Planter (Java's PlanterBlockEntity): 9 slots of plants; every time(10) ticks one goes into the first open spot
// of the 3 x 5 field in front (air, or a water source for a water plant), 20 FE a plant
// Bedrock's own plants pop off Nourished Soil (GAPS.md): its crops go on farmland only, its other plants on any dirt
// but that soil (pink petals and wildflowers stand there: its dirt tag)
const FARMLAND = /^minecraft:farmland$/;
const DIRT = /^minecraft:(dirt|grass_block|podzol|coarse_dirt|moss_block|pale_moss_block|farmland|dirt_with_roots|mud|muddy_mangrove_roots|mycelium)$/;
const SOIL = /^nookworks:nourished_soil$/;
const DRY = /sand$|terracotta$|^minecraft:(hardened_clay|suspicious_sand)$/;
const NETHER = /^minecraft:(crimson_nylium|warped_nylium|soul_soil|mycelium)$/;
const CLAY = /^minecraft:clay$/;
const on = (re) => (soil) => re.test(soil.typeId);
const onAny = (...res) => (soil) => res.some((re) => re.test(soil.typeId));
const crop = (block) => ({ block, on: on(FARMLAND) });
const ground = (block) => ({ block, on: on(DIRT) });
// Bedrock lets a script set any block anywhere: what each plant stands on is Java's canSurvive, by hand
const PLANTS = {
  "minecraft:wheat_seeds": crop("minecraft:wheat"), "minecraft:carrot": crop("minecraft:carrots"),
  "minecraft:potato": crop("minecraft:potatoes"), "minecraft:beetroot_seeds": crop("minecraft:beetroot"),
  "minecraft:melon_seeds": crop("minecraft:melon_stem"), "minecraft:pumpkin_seeds": crop("minecraft:pumpkin_stem"),
  "minecraft:torchflower_seeds": crop("minecraft:torchflower_crop"), "minecraft:pitcher_pod": crop("minecraft:pitcher_crop"),
  "minecraft:sweet_berries": ground("minecraft:sweet_berry_bush"),
  "minecraft:nether_wart": { block: "minecraft:nether_wart", on: on(/^minecraft:soul_sand$/) },
  "minecraft:crimson_fungus": { block: "minecraft:crimson_fungus", on: onAny(DIRT, NETHER) },
  "minecraft:warped_fungus": { block: "minecraft:warped_fungus", on: onAny(DIRT, NETHER) },
  "minecraft:crimson_roots": { block: "minecraft:crimson_roots", on: onAny(DIRT, NETHER) },
  "minecraft:warped_roots": { block: "minecraft:warped_roots", on: onAny(DIRT, NETHER) },
  "minecraft:nether_sprouts": { block: "minecraft:nether_sprouts", on: onAny(DIRT, NETHER) },
  "minecraft:brown_mushroom": { block: "minecraft:brown_mushroom", on: on(/^minecraft:(mycelium|podzol|crimson_nylium|warped_nylium)$/) },
  "minecraft:red_mushroom": { block: "minecraft:red_mushroom", on: on(/^minecraft:(mycelium|podzol|crimson_nylium|warped_nylium)$/) },
  "minecraft:deadbush": { block: "minecraft:deadbush", on: onAny(DIRT, DRY) },
  "minecraft:short_dry_grass": { block: "minecraft:short_dry_grass", on: onAny(DIRT, DRY) },
  "minecraft:tall_dry_grass": { block: "minecraft:tall_dry_grass", on: onAny(DIRT, DRY) },
  "minecraft:waterlily": { block: "minecraft:waterlily", on: (soil) => soil.typeId === "minecraft:water" || /ice$/.test(soil.typeId) },
  "minecraft:seagrass": { block: "minecraft:seagrass", on: (soil) => isSolidBlock(soil), water: true },
  "minecraft:mangrove_propagule": { block: "minecraft:mangrove_propagule", on: onAny(DIRT, CLAY) },
  "minecraft:azalea": { block: "minecraft:azalea", on: onAny(DIRT, CLAY) },
  "minecraft:flowering_azalea": { block: "minecraft:flowering_azalea", on: onAny(DIRT, CLAY) },
  "minecraft:wither_rose": { block: "minecraft:wither_rose", on: onAny(DIRT, /^minecraft:(netherrack|soul_sand|soul_soil)$/) },
};
for (const id of ["dandelion", "poppy", "blue_orchid", "allium", "azure_bluet", "red_tulip", "orange_tulip", "white_tulip",
  "pink_tulip", "oxeye_daisy", "cornflower", "lily_of_the_valley", "torchflower", "open_eyeblossom", "closed_eyeblossom",
  "short_grass", "fern", "pink_petals", "wildflowers", "bush", "firefly_bush", "leaf_litter"])
  PLANTS[`minecraft:${id}`] = ground(`minecraft:${id}`);
for (const id of ["pink_petals", "wildflowers"]) PLANTS[`minecraft:${id}`].on = onAny(DIRT, SOIL);
for (const id of ["sunflower", "lilac", "rose_bush", "peony", "tall_grass", "large_fern"])
  PLANTS[`minecraft:${id}`] = { ...ground(`minecraft:${id}`), tall: true };
// our own (tools/behaviors.py PLACED_ON): the crops - the End Seed's sprout too (Java EndSproutBlock is a crop) - on
// farmland or tilled Nourished Soil, the Dawnwood sapling on any dirt, that soil too; rice into a water source open
// above, on soil (Java RiceBlock)
const OWN_SOIL = { dawnwood_sapling: onAny(DIRT, SOIL) };
/** What a stored item plants and what it stands on: { block, on(soil, spot), water?, tall? }, or null (exported for
 * tests). */
export function plantFor(id) {
  if (PLANTS[id]) return PLANTS[id];
  if (/^minecraft:.*_sapling$/.test(id)) return ground(id);
  const places = id.startsWith("nookworks:") && DATA.items[id.slice(10)]?.places;
  if (!places || places === id.slice(10)) return null;
  if (places === "rice") return { block: "nookworks:rice", on: (soil, spot) => riceSpot(spot), water: true };
  if (places === "methanol") return null;
  return { block: `nookworks:${places}`, on: OWN_SOIL[places] ?? cropBed };
}
const isWater = (b) => b?.typeId === "minecraft:water" || b?.typeId === "minecraft:flowing_water";
/** Open for a plant: air, or a water source. */
function open(b) {
  if (!b) return false;
  if (b.isAir) return true;
  return b.typeId === "minecraft:water" && (state(b, "minecraft:liquid_depth") ?? 0) === 0;
}
function spotsOf(block) {
  const f = facing(block);
  const fwd = DIRS[f];
  const side = DIRS[{ north: "east", east: "south", south: "west", west: "north" }[f]]; // Java's clockWise
  const out = [];
  for (let dd = 1; dd <= 5; dd++)
    for (let w = -1; w <= 1; w++)
      out.push({ x: block.location.x + fwd.x * dd + side.x * w, y: block.location.y, z: block.location.z + fwd.z * dd + side.z * w });
  return out;
}
function plantAt(block, d, p, now) {
  const dim = block.dimension;
  const spot = blockAt(dim, p);
  const soil = blockAt(dim, add(p, DIRS.down));
  if (!spot || !soil) return false;
  const wet = isWater(spot);
  for (let k = 0; k < d.slots.length; k++) {
    const s = d.slots[k];
    const plant = s && plantFor(s.id);
    if (!plant || !!plant.water !== wet || !plant.on(soil, spot)) continue;
    const above = blockAt(dim, add(p, DIRS.up));
    if (plant.tall && !above?.isAir) continue;
    try {
      if (plant.tall) {
        spot.setPermutation(BlockPermutation.resolve(plant.block, { upper_block_bit: false }));
        above.setPermutation(BlockPermutation.resolve(plant.block, { upper_block_bit: true }));
      } else spot.setType(plant.block);
    } catch {
      continue;
    }
    if (plant.water)
      try {
        spot.setWaterlogged(true); // its water kept (as rice planted by hand)
      } catch {}
    if (now - (d.heardAt ?? -1e9) >= 5) {
      d.heardAt = now;
      placeSound(dim, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }, plant.block, 0.7, 1);
    }
    for (let i = 0; i < 3; i++)
      try {
        dim.spawnParticle("minecraft:villager_happy", { x: p.x + 0.5 + (Math.random() - 0.5) * 0.4, y: p.y + 0.3 + (Math.random() - 0.5) * 0.2, z: p.z + 0.5 + (Math.random() - 0.5) * 0.4 });
      } catch {}
    takeFromSlot(d.slots, k, 1);
    d.fe -= tuning.energy(20);
    momentOwner(block, "generator");
    return true;
  }
  return false;
}
defineMachine("planter", {
  slots: 9, inputs: [0, 1, 2, 3, 4, 5, 6, 7, 8], energy: { cap: 10000, in: true, insert: 500 }, autoOut: false,
  accepts: (d, p) => !!plantFor(p.id),
  // facing the way the player looks
  placedBy: ({ block, player }) => setFacing(block, "minecraft:cardinal_direction", lookHorizontal(player)),
  work({ block, d, now }) {
    d.t = (d.t ?? 0) + TICK;
    const every = tuning.time(10);
    let status = d.status ?? "idle";
    while (d.t >= every) {
      d.t -= every;
      if ((d.fe ?? 0) < tuning.energy(20)) status = "no_power";
      else if (spotsOf(block).some((p) => open(blockAt(block.dimension, p)) && plantAt(block, d, p, now))) status = "running";
      else status = d.slots.some((s) => s) ? "no_space" : "idle";
    }
    return status;
  },
});

// ---- Spawn Egg Brewer: a filled Mob Bottle + an egg + blaze powder (10 brews each) -> that mob's spawn egg, 200 t
/** A filled Mob Bottle destroyed or emptied: the structure keeping its mob is deleted (or it stays in the world). */
export function forgetBottled(p) {
  const id = p?.dp?.saved;
  if (!id) return;
  try {
    world.structureManager.delete(id);
  } catch {}
}
// Bedrock's egg ids are not always the entity's: "_v2" dropped (villager, zombie villager), two named otherwise
const EGG_OF = { "minecraft:evocation_illager": "minecraft:evoker_spawn_egg", "minecraft:tropicalfish": "minecraft:tropical_fish_spawn_egg" };
/** The spawn egg of a kind of mob, or null when Bedrock has none. */
export function eggOf(type) {
  const id = EGG_OF[type] ?? `${type.replace(/_v2$/, "")}_spawn_egg`;
  try {
    return new ItemStack(id, 1) && id;
  } catch {
    return null;
  }
}
defineMachine("spawn_egg_brewer", {
  slots: 4, inputs: [0, 1, 2], outputs: [3], progressMax: () => 200,
  keeps: ["brews"], // the blaze powder taken in goes with its item (Java's brews_left)
  accepts: (d, p, i) => [p.id === "nookworks:mob_bottle" && !!p.dp?.mob, p.id === "minecraft:egg", p.id === "minecraft:blaze_powder"][i],
  work({ d }) {
    if (d.brews > 10) d.brews = 10; // as Java's applyImplicitComponents clamps what an item brings
    const bottle = d.slots[0];
    const egg = bottle?.dp?.mob && eggOf(bottle.dp.mob);
    if (!egg) return "idle";
    if (!fits(d, 3, [{ id: egg, n: 1 }])) return "blocked";
    if (!bottle || !d.slots[1] || (!(d.brews > 0) && !d.slots[2])) {
      d.progress = 0;
      return "idle";
    }
    d.progress += TICK;
    if (d.progress < 200) return "running";
    d.progress = 0;
    if (!(d.brews > 0)) {
      takeFromSlot(d.slots, 2, 1);
      d.brews = 10;
    }
    d.brews--;
    takeFromSlot(d.slots, 1, 1);
    // the bottle is emptied, not used up; the mob it kept (a structure saved in the world: tools.js) goes with it
    forgetBottled(bottle);
    d.slots[0] = { id: "nookworks:mob_bottle", n: 1 };
    putOut(d, 3, { id: egg, n: 1 }); // not a powered job: no First Spark (Java's MachineJobs.done, powered false)
    return "running";
  },
});

// ---- Spawner links and controller (Java's SpawnerControllerBlockEntity). Bedrock scripts can't read or change a
//      vanilla spawner, so the controller is a spawner of its own: it brings forth the mob of the Mob Bottle put in
//      it beside each Spawner Link Sender paired with the receiver under it, by its settings, paying Java's running
//      cost each 10 ticks from the receiver's power (none paid, none made).
const pairing = new Map();
const senderLit = new Map(); // sender key -> tick its light goes out
onBlock("spawner_link_sender", {
  interact: ({ block, player }) => {
    pairing.set(player.id, posKey(block.dimension, block.location));
    actionbar(player, tr("nookworks.bedrock.link_started"));
  },
  tick: ({ block }) => {
    const until = senderLit.get(keyOf(block));
    if (state(block, "lit") && !(until > system.currentTick)) setStates(block, { lit: false });
  },
});
onBlock("spawner_link_receiver", {
  interact: ({ block, player }) => {
    const s = pairing.get(player.id);
    if (!s) return;
    pairing.delete(player.id);
    const d = store.get(block, () => ({ senders: [] }));
    d.senders ??= [];
    if (!d.senders.includes(s)) d.senders.push(s);
    store.save(block);
    actionbar(player, tr("nookworks.bedrock.linked", d.senders.length));
  },
  // set down by a player, what its item carried comes back (Java's applyImplicitComponents)
  placedBy: ({ block, player }) => {
    const k = recvCarried.get(player.id);
    recvCarried.delete(player.id);
    if (!k || system.currentTick - k.t > 1 || block.typeId !== RECV) return;
    const o = JSON.parse(k.raw);
    const d = store.get(block, () => ({ senders: [] }));
    d.senders = Array.isArray(o.senders) ? o.senders : [];
    d.fe = Math.max(0, Math.min(o.fe ?? 0, RECV_CAP));
    store.save(block);
  },
  // broken, it drops itself with its links and power (none in creative; in a blast, as its Java table rolls)
  broken: ({ block, dim, player, explosion }) => {
    if (player && isCreative(player)) return;
    if (explosion && !roll(DATA.blockLoot.spawner_link_receiver ?? { pools: [] }, { explosion: true, states: {} }).some((o) => o.id === RECV)) return;
    (dim ?? block.dimension).spawnItem(receiverItem(store.getKey(store.keyOf(block))), block.center());
  },
});
const RECV_CAP = 400000;
registerHolder("spawner_link_receiver", { cap: RECV_CAP, in: true, insert: 20000 });
// Java keeps the link and power in the receiver's item (spawner_link, spawner_link_stamp, held_energy), a line on it
// naming the sender; here the senders it is linked with. Its Java table is not rolled as well.
const RECV = "nookworks:spawner_link_receiver";
selfDropping.add(RECV);
keptLines.push((o, mark) =>
  (o.senders ?? []).map((k) => {
    const { dim, pos } = parseKey(k);
    const dn = dimName(dim);
    const where = { translate: dn.translate ?? dn.text, with: mark() }; // (the dimension's name carries the data, unseen)
    return { rawtext: [{ text: "§r§7" }, { translate: "message.nookworks.spawner_link.target",
      with: { rawtext: [{ text: String(pos.x) }, { text: String(pos.y) }, { text: String(pos.z) }, where] } }] };
  })
);
/** The receiver's item: its links and power in it; plain (it stacks) with neither. */
export function receiverItem(d) {
  const s = new ItemStack(RECV, 1);
  const fe = Math.floor(d?.fe ?? 0);
  const senders = d?.senders ?? [];
  if (fe > 0 || senders.length) keepIn(s, JSON.stringify({ fe, senders }));
  return s;
}
const recvCarried = new Map(); // player -> what the receiver in hand carries, read as a tap begins
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId !== RECV) return;
  const raw = keptIn(e.itemStack);
  if (raw) recvCarried.set(e.player.id, { raw, t: system.currentTick });
  else recvCarried.delete(e.player.id);
});

const SC = "gui.nookworks.spawner_controller.";
// 1 s steps up to 10 s, then 5 s steps to 120 s (Java's stepInterval)
const INTERVALS = [...Array.from({ length: 10 }, (_, i) => (i + 1) * 20), ...Array.from({ length: 22 }, (_, i) => (15 + i * 5) * 20)];
/** FE a tick per spawner (Java's SpawnerSettings.energyPerTick). */
export function spawnerCost(s) {
  if (!s.on) return 0;
  const perMob = (20 * 200) / 4;
  const cost = ((perMob * s.count) / s.interval) * (s.anyLight ? 2 : 1) * (s.needsPlayer ? 1 : 2);
  return tuning.energy(Math.round(Math.max(20, cost) * (s.silent ? 1.25 : 1)));
}
function sendersOf(recv) {
  const rd = recv && store.getKey(keyOf(recv));
  const out = [];
  for (const sk of rd?.senders ?? []) {
    const { dim, pos } = parseKey(sk);
    if (dim !== recv.dimension.id) continue; // a link works within one dimension
    const sb = blockAt(world.getDimension(dim), pos);
    if (sb?.typeId === "nookworks:spawner_link_sender") out.push(sb);
  }
  return out;
}
defineMachine("spawner_controller", {
  slots: 1, inputs: [0],
  redstone: "own",
  lampHold: 0,
  sound: { event: "block.spawner_controller.run", steady: true },
  alerts: () => false, // not one of Java's machines the stop alert watches
  accepts: (d, p) => p.id === "nookworks:mob_bottle" && !!p.dp?.mob,
  init: (d) => Object.assign(d, { on: true, interval: 200, count: 4, maxNearby: 6, anyLight: false, needsPlayer: true, silent: false, t: 0 }),
  lines: ({ d }) => {
    if (!d.linked) return [tr(SC + "status.none")];
    const st = !d.powered ? "no_power" : d.held ? "redstone" : !d.on ? "off" : "active";
    const out = [tr(SC + "status." + st + (d.linked === 1 ? ".one" : ""), d.linked)];
    if (st === "active") out.push(tr(SC + "using", d.held ? 0 : d.linked * spawnerCost(d)));
    return out;
  },
  buttons: [{ label: { rawtext: [tr("nookworks.bedrock.settings")] }, run: ({ block, player, d }) => system.run(() => spawnerSettings(block, player, d)) }],
  work(ctx) {
    const { block, d, allowed, now } = ctx;
    d.anyLight ??= false;
    d.needsPlayer ??= true;
    d.silent ??= false;
    d.interval = Math.max(20, Math.min(2400, d.interval ?? 200));
    const recv = blockAt(block.dimension, add(block.location, DIRS.down));
    const isRecv = recv?.typeId === "nookworks:spawner_link_receiver";
    const senders = isRecv ? sendersOf(recv) : [];
    d.linked = senders.length;
    d.held = !allowed;
    const running = d.on && !d.held;
    const cost = senders.length * TICK * (running ? spawnerCost(d) : 0);
    const rd = isRecv ? store.get(recv, () => ({ senders: [], fe: 0 })) : null;
    const stored = rd?.fe ?? 0;
    d.powered = senders.length > 0 && stored >= cost;
    ctx.lit = d.powered && stored > 0;
    if (isRecv) setStates(recv, { lit: ctx.lit });
    if (ctx.lit)
      for (const sb of senders) {
        senderLit.set(keyOf(sb), now + TICK * 2 + 5);
        setStates(sb, { lit: true });
      }
    if (!d.powered) {
      d.t = 0;
      return senders.length ? "no_power" : "idle";
    }
    rd.fe -= cost;
    store.save(recv);
    if (!running) return d.held ? "redstone" : "idle";
    const mob = d.slots[0]?.dp?.mob;
    if (!mob) return "idle";
    d.t = (d.t ?? 0) + TICK;
    if (d.t >= d.interval) {
      d.t = 0;
      for (const sb of senders) spawnAround(sb, mob, d);
    }
    return "running";
  },
});
/** A vanilla spawner's round (Java's BaseSpawner): up to `count` tries within 4 blocks, while fewer than maxNearby
 * of the mob are about; only with a player within 16 blocks when the settings ask for one. */
function spawnAround(sb, mob, s) {
  const dim = sb.dimension;
  const c = sb.center();
  if (s.needsPlayer && !dim.getPlayers({ location: c, maxDistance: 16 }).length) return;
  const l = sb.location;
  for (let i = 0; i < s.count; i++) {
    const near = dim.getEntities({ type: mob, location: { x: l.x - 4, y: l.y - 4, z: l.z - 4 }, volume: { x: 9, y: 9, z: 9 } }).length;
    if (near >= s.maxNearby) return;
    const p = { x: l.x + (Math.random() - Math.random()) * 4 + 0.5, y: l.y + Math.floor(Math.random() * 3) - 1, z: l.z + (Math.random() - Math.random()) * 4 + 0.5 };
    const at = blockAt(dim, { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
    const up = blockAt(dim, { x: Math.floor(p.x), y: Math.floor(p.y) + 1, z: Math.floor(p.z) });
    if (!at || isSolidBlock(at) || (up && isSolidBlock(up))) continue;
    try {
      dim.spawnEntity(mob, p);
    } catch {}
  }
}
async function spawnerSettings(block, player, d) {
  const pick = (k, a, b) => [tr(SC + k + "." + a), tr(SC + k + "." + b)];
  let at = INTERVALS.findIndex((v) => v >= d.interval);
  if (at < 0) at = INTERVALS.length - 1;
  const f = new ModalFormData().title({ rawtext: [tr("block.nookworks.spawner_controller")] })
    .toggle({ rawtext: [tr(SC + "state")] }, { defaultValue: !!d.on })
    .dropdown({ rawtext: [tr(SC + "interval")] }, INTERVALS.map((v) => tr(SC + "seconds", v / 20)), { defaultValueIndex: at })
    .slider({ rawtext: [tr(SC + "count")] }, 1, 16, { valueStep: 1, defaultValue: d.count })
    .slider({ rawtext: [tr(SC + "nearby")] }, 1, 64, { valueStep: 1, defaultValue: d.maxNearby })
    .dropdown({ rawtext: [tr(SC + "light")] }, pick("light", "normal", "any"), { defaultValueIndex: d.anyLight ? 1 : 0 })
    .dropdown({ rawtext: [tr(SC + "player")] }, pick("player", "needed", "not_needed"), { defaultValueIndex: d.needsPlayer === false ? 1 : 0 })
    .dropdown({ rawtext: [tr(SC + "silent")] }, pick("silent", "off", "on"), { defaultValueIndex: d.silent ? 1 : 0 });
  const r = await f.show(player);
  if (r.canceled) return;
  const [en, iv, c, m, light, pl, sil] = r.formValues;
  Object.assign(d, { on: !!en, interval: INTERVALS[Number(iv)] ?? 200, count: Number(c), maxNearby: Number(m),
    anyLight: Number(light) === 1, needsPlayer: Number(pl) === 0, silent: Number(sil) === 1 });
  store.save(block);
}

// ---- Trading Counter: the villager in the cell behind it trades by itself, payment in by hopper, goods out below.
//      Bedrock scripts can't see a villager's own offers, so each profession has a fixed list of its usual
//      first-tier trades (Java's counter used the villager's real ones).
const TRADES = {
  1: [["minecraft:wheat", 20, "minecraft:emerald", 1], ["minecraft:potato", 26, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:bread", 6]],
  2: [["minecraft:string", 20, "minecraft:emerald", 1], ["minecraft:coal", 10, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:cooked_cod", 6]],
  3: [["minecraft:white_wool", 18, "minecraft:emerald", 1], ["minecraft:emerald", 2, "minecraft:shears", 1]],
  4: [["minecraft:stick", 32, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:arrow", 16]],
  5: [["minecraft:paper", 24, "minecraft:emerald", 1], ["minecraft:emerald", 9, "minecraft:bookshelf", 1]],
  6: [["minecraft:paper", 24, "minecraft:emerald", 1], ["minecraft:emerald", 7, "minecraft:empty_map", 1]],
  7: [["minecraft:rotten_flesh", 32, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:redstone", 2]],
  8: [["minecraft:coal", 15, "minecraft:emerald", 1], ["minecraft:emerald", 5, "minecraft:iron_helmet", 1]],
  9: [["minecraft:coal", 15, "minecraft:emerald", 1], ["minecraft:emerald", 3, "minecraft:iron_axe", 1]],
  10: [["minecraft:coal", 15, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:stone_axe", 1]],
  11: [["minecraft:chicken", 14, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:cooked_porkchop", 5]],
  12: [["minecraft:leather", 6, "minecraft:emerald", 1], ["minecraft:emerald", 3, "minecraft:leather_chestplate", 1]],
  13: [["minecraft:clay_ball", 10, "minecraft:emerald", 1], ["minecraft:emerald", 1, "minecraft:brick", 10]],
};
function counterVillager(block) {
  const behind = add(block.location, DIRS[OPPOSITE[facing(block)]]);
  return block.dimension.getEntities({ type: "minecraft:villager_v2", location: { x: behind.x + 0.5, y: behind.y, z: behind.z + 0.5 }, maxDistance: 0.8 })[0];
}
defineMachine("trading_counter", {
  slots: 18, inputs: [0, 1, 2, 3, 4, 5, 6, 7, 8], outputs: [9, 10, 11, 12, 13, 14, 15, 16, 17], hopperRate: 8,
  init: (d) => (d.ticked = []),
  lines: ({ block, d }) => {
    const v = counterVillager(block);
    return [v ? { text: `§a● ${v.nameTag || "Villager"}` } : tr("nookworks.bedrock.no_villager")];
  },
  buttons: [{ label: { rawtext: [tr("nookworks.bedrock.trades")] }, run: ({ block, player, d }) => system.run(() => tradeForm(block, player, d)) }],
  work({ block, d }) {
    d.t = (d.t ?? 0) + TICK;
    if (d.t < 20) return "idle";
    d.t = 0;
    const v = counterVillager(block);
    if (!v) return "idle";
    const prof = v.getComponent("minecraft:variant")?.value ?? 0;
    for (const i of d.ticked ?? []) {
      const tr_ = TRADES[prof]?.[i];
      if (!tr_) continue;
      const [want, wn, give, gn] = tr_;
      const have = d.slots.slice(0, 9).reduce((s, x) => s + (x?.id === want ? x.n : 0), 0);
      if (have < wn) continue;
      if (!fits(d, [9, 10, 11, 12, 13, 14, 15, 16, 17], [{ id: give, n: gn }])) continue;
      putOut(d, [9, 10, 11, 12, 13, 14, 15, 16, 17], { id: give, n: gn });
      let left = wn;
      for (let k = 0; k < 9 && left; k++) if (d.slots[k]?.id === want) left -= takeFromSlot(d.slots, k, left).n;
      return "running";
    }
    return "idle";
  },
});
async function tradeForm(block, player, d) {
  const v = counterVillager(block);
  const prof = v?.getComponent("minecraft:variant")?.value ?? 0;
  const list = TRADES[prof] ?? [];
  if (!list.length) return actionbar(player, tr("nookworks.bedrock.no_villager"));
  const f = new ModalFormData().title({ rawtext: [tr("block.nookworks.trading_counter")] });
  list.forEach(([w, wn, g, gn], i) => f.toggle({ rawtext: [itemText(w), { text: ` x${wn} → ` }, itemText(g), { text: ` x${gn}` }] }, { defaultValue: (d.ticked ?? []).includes(i) }));
  const r = await f.show(player);
  if (r.canceled) return;
  d.ticked = r.formValues.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
  store.save(block);
}

// ---- Barter Terminal: grown piglins within 6 blocks take its gold, one each per 119 t, and their barter goes in
//      its outputs (Java's sealed room with Nether air is not needed: Bedrock can't stop piglins zombifying, so keep
//      them in the Nether or in a boat). Its Nether air, 20 FE/t, is blown through the Ventilation Fan at the end of
//      its Ducts (or against its back), which turns while it is made and 40 t after (Java FAN_HOLD), once the power has
//      held a second.
const FAN_HOLD = 40;
/** Turns the terminal's fan (null: none), and lets the one it turned before go if that is another. */
function turnFan(block, d, fan) {
  const was = d.fan;
  if (was && !(fan && was.x === fan.x && was.y === fan.y && was.z === fan.z)) driveFan(block.dimension, was, false);
  if (fan) driveFan(block.dimension, fan, true);
  d.fan = fan ? { x: fan.x, y: fan.y, z: fan.z } : undefined;
}
/** The Nether's motes blown out of a turning fan's guard (Java VentFanBlock.animateTick: 1 in 2 a visit; Bedrock has no
 *  crimson spore particle: red dust stands in). */
function fanMotes(dim, p) {
  const fan = blockAt(dim, p);
  if (!fan || !state(fan, "driven")) return;
  const out = DIRS[facing(fan)];
  for (let i = visitsIn(fan, TICK); i > 0; i--) {
    if (Math.random() >= 0.5) continue;
    const across = Math.random() * 0.6 - 0.3;
    try {
      dim.spawnParticle("minecraft:redstone_ore_dust_particle", { x: p.x + 0.5 + out.x * 0.55 + (out.z ? across : 0), y: p.y + 0.2 + Math.random() * 0.6, z: p.z + 0.5 + out.z * 0.55 + (out.x ? across : 0) });
    } catch {}
  }
}
defineMachine("barter_terminal", {
  slots: 11, inputs: [0], outputs: [2, 3, 4, 5, 6, 7, 8, 9, 10], energy: { cap: 20000, in: true },
  sound: "block.barter_terminal.run",
  accepts: (d, p) => p.id === "minecraft:gold_ingot",
  work({ block, d, now }) {
    const piglins = block.dimension.getEntities({ type: "minecraft:piglin", location: block.center(), maxDistance: 6 }).filter((p) => !p.getComponent("minecraft:is_baby"));
    const fan = fanOf(block);
    const bartering = piglins.length > 0 && !!d.slots[0];
    // the air is paid for while there is a fan to blow it (Java: a whole room), and while piglins barter
    const paid = (!!fan || bartering) && useEnergy(d, E(20) * TICK);
    if (!paid) d.shortAt = now;
    if (fan && paid && now - (d.shortAt ?? -1e9) > 20) d.madeAt = now;
    turnFan(block, d, fan && now - (d.madeAt ?? -1e9) < FAN_HOLD ? fan : null);
    if (d.fan) fanMotes(block.dimension, d.fan);
    if (!bartering) return "idle";
    if (!paid) return "no_power";
    d.t = (d.t ?? 0) + TICK * piglins.length;
    while (d.t >= 119 && d.slots[0]?.id === "minecraft:gold_ingot") {
      d.pending ??= roll("piglin_bartering");
      if (!fits(d, [2, 3, 4, 5, 6, 7, 8, 9, 10], d.pending)) return "blocked";
      d.t -= 119;
      takeFromSlot(d.slots, 0, 1);
      for (const o of d.pending) putOut(d, [2, 3, 4, 5, 6, 7, 8, 9, 10], o);
      d.pending = null;
    }
    return "running";
  },
  // taken away, its fan stops (Java setRemoved)
  broken: ({ d, dim, block }) => d.fan && driveFan(dim ?? block.dimension, d.fan, false),
});
