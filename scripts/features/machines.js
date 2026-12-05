// Generators and the FE machines (Java 1.11 machine/*), on the framework in lib/machine.js.
// Times are counted in game ticks; work() runs every TICK (10) ticks and does TICK ticks' worth, each tick paid for
// as Java's are (payWork), so a machine short of power works the ticks it can pay.
import { defineMachine, useEnergy, putOut, spaceFor, fits, tuning, payWork, itemText, redstoneAllows, alerts, machineItem, machines } from "../lib/machine.js";
import { TICK, onAnyBreak } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { dropAndRemove } from "../lib/invent.js";
import { DATA } from "../generated/data.js";
import { dataMapLookup, bedrockId, matches, tagItems } from "../lib/ids.js";
import { roll } from "../lib/loot.js";
import { fill, drain, pushFluid, mercuryTopUp, keptIn } from "../lib/fluids.js";
import { setting } from "./settings.js";
import { DIRS, add, blockAt, facing, isCreative, tr, randInt, give, isSolidBlock } from "../lib/util.js";
import { takeFromSlot, itemsAt, containerOf, pushInto, ontoRail, railBelow, railAt, isOpen, popOut, spawnPacked } from "../lib/inv.js";
import { cutShort } from "../lib/energy.js";
import { maxStack, sameItem, unpackItem } from "../lib/store.js";
import { play } from "../lib/sound.js";
import { ItemStack } from "@minecraft/server";
import { smoke } from "./ventilation.js";
import { visitsIn } from "./kitchen_util.js";

const dm = (n) => DATA.dataMaps[`item/${n}`];
const E = (n) => Math.ceil(n * setting("machineEnergy"));       // FE per tick, after the setting (other areas' use)
const T = (n) => tuning.time(n);
const G = (n) => tuning.generated(n);

/** Whether a packed item holds other things a machine would destroy with it (Java's RecyclingRecipe.holdsThings,
 * :88-99): a Crate's stacks, a machine's or tank's liquid, carried in its item data (one a stack) or its lore
 * (fluids.js keepIn). The power a machine keeps is no such thing, nor a tool's settings. */
export function holdsThings(p) {
  let raw = p?.dp?.contents;
  if (raw === undefined && p?.lore?.length) raw = keptIn({ maxAmount: 64, getLore: () => p.lore }); // the lines as a stack gives them
  if (raw === undefined || raw === null) return false;
  let o;
  try {
    o = JSON.parse(raw);
  } catch {
    return true;
  }
  if (Array.isArray(o)) return o.some(Boolean); // a Crate's slots
  return Object.values(o?.tanks ?? {}).some((t) => t?.n > 0);
}
/** An item changed from its plain form (named, worn, enchanted, with data): Java's component patch. */
function patched(p) {
  return !!(p.name || p.dmg || p.ench || p.dp || p.lore);
}
const maxDur = new Map();
/** The durability of an item kind, 0 when it has none (Java's isDamageableItem). */
export function durabilityOf(id) {
  let m = maxDur.get(id);
  if (m === undefined) {
    try {
      m = new ItemStack(id, 1).getComponent("minecraft:durability")?.maxDurability ?? 0;
    } catch {
      m = 0;
    }
    maxDur.set(id, m);
  }
  return m;
}
/** The fraction of durability left. */
function left(p) {
  const max = durabilityOf(p.id);
  return max ? 1 - (p.dmg ?? 0) / Math.max(1, max) : 1;
}
/** n whole, the fraction a chance of one more (Java's (int) x + (random < x - (int) x ? 1 : 0)). */
function chanceCount(x) {
  const n = Math.floor(x);
  return n + (Math.random() < x - n ? 1 : 0);
}
/** Progress after a job of `max` ticks is done in a beat: the ticks left over go on to the next. */
function carry(progress, max) {
  return Math.max(0, Math.min(progress - max, max - 1));
}
/** A slot's item changed kind: its progress starts again (Java's swapped). */
function swapped(d, s) {
  const k = s ? s.id : null;
  if (d.inId !== k) {
    d.inId = k;
    d.progress = 0;
  }
}
/** Empties set aside (Java's putAside): into what holds items below, else dropped on top. */
function putAside(block, p) {
  const into = itemsAt(block.dimension, add(block.location, DIRS.down), "up");
  const n = into ? into(p) : p.n;
  if (n > 0) spawnPacked(block.dimension, { x: block.location.x + 0.5, y: block.location.y + 1.0, z: block.location.z + 0.5 }, { ...p, n });
}
/** A hopper below draws from a generator's slot what does not burn (its empties), as Java's canTakeItemThroughFace. */
function hopperTakes(block, d, slot, burns) {
  const p = d.slots[slot];
  if (!p || burns(p)) return;
  const h = blockAt(block.dimension, add(block.location, DIRS.down));
  if (h?.typeId !== "minecraft:hopper" || h.permutation.getState("toggle_bit")) return;
  const c = containerOf(h);
  if (!c) return;
  const n = pushInto(c, { ...p, n: 1 });
  if (n === 0) takeFromSlot(d.slots, slot, 1);
}
function orbs(dim, loc, points) {
  for (let n = Math.min(points, 800); n > 0; n--) {
    try {
      dim.spawnEntity("minecraft:xp_orb", loc);
    } catch {
      return;
    }
  }
}

// ---- fuel: a furnace's burn time (Java's GeneratorBlockEntity.burnTime reads the furnace fuel values). Scripts can't
// read an item's minecraft:fuel: vanilla's by name here (only wood that burns: no stone slab, iron door, crimson sign),
// the mod's own as its items carry them (DATA.fuel, from FuelAndCompost and the wood tags), the bottles Java's own.
const FUEL = {
  "minecraft:coal": 1600, "minecraft:charcoal": 1600, "minecraft:coal_block": 16000, "minecraft:blaze_rod": 2400,
  "minecraft:lava_bucket": 20000, "minecraft:dried_kelp_block": 4001, "minecraft:stick": 100, "minecraft:bamboo": 50,
  "minecraft:scaffolding": 50, "minecraft:bowl": 100, "minecraft:bow": 300, "minecraft:crossbow": 300,
  "minecraft:fishing_rod": 300, "minecraft:ladder": 300, "minecraft:mangrove_roots": 300, "minecraft:deadbush": 100,
  "minecraft:azalea": 100, "minecraft:flowering_azalea": 100, "minecraft:mangrove_propagule": 100,
  "minecraft:short_dry_grass": 100, "minecraft:tall_dry_grass": 100, "minecraft:wooden_door": 200,
  "minecraft:wooden_button": 100, "minecraft:wooden_pressure_plate": 300, "minecraft:trapdoor": 300, "minecraft:fence_gate": 300,
  "nookworks:vegetable_oil_bottle": 4000, "nookworks:biodiesel_bottle": 4000,
};
for (const b of ["crafting_table", "chest", "trapped_chest", "barrel", "bookshelf", "chiseled_bookshelf", "lectern", "jukebox", "noteblock",
  "daylight_detector", "cartography_table", "fletching_table", "smithing_table", "loom", "composter", "banner"])
  FUEL[`minecraft:${b}`] = 300;
const WOOD = /^minecraft:(stripped_)?(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo)_([a-z_]+)$/;
const WOOD_PART = { planks: 300, log: 300, wood: 300, block: 300, mosaic: 300, stairs: 300, mosaic_stairs: 300, fence: 300,
  fence_gate: 300, trapdoor: 300, pressure_plate: 300, shelf: 300, slab: 150, mosaic_slab: 150, door: 200, sign: 200,
  hanging_sign: 800, boat: 1200, chest_boat: 1200, raft: 1200, chest_raft: 1200, button: 100, sapling: 100 };
export function burnTime(id) {
  const f = FUEL[id] ?? DATA.fuel?.[id];
  if (f) return f;
  const w = WOOD.exec(id);
  if (w) return WOOD_PART[w[3]] ?? 0;
  if (/^minecraft:wooden_(sword|pickaxe|axe|shovel|hoe)$/.test(id)) return 200;
  if (/^minecraft:[a-z_]+_wool$/.test(id)) return 100;
  if (/^minecraft:[a-z_]+_carpet$/.test(id) && !/moss/.test(id)) return 67;
  return 0;
}
const EMPTY_OF = { "minecraft:lava_bucket": "minecraft:bucket", "nookworks:vegetable_oil_bucket": "minecraft:bucket",
  "nookworks:biodiesel_bucket": "minecraft:bucket", "nookworks:vegetable_oil_bottle": "minecraft:glass_bottle",
  "nookworks:biodiesel_bottle": "minecraft:glass_bottle" };

/** Burns in a Generator (Java's GeneratorBlockEntity.burns): a fuel, but nothing holding things. */
function burns(p) {
  return burnTime(p.id) > 0 && !holdsThings(p);
}
const EMPTIES = new Set(Object.values(EMPTY_OF));

// ---- exhaust while lit (Java's animateTick, on the client's visits: kitchen_util.js visitsIn): its smoke drawn into a
//      Range Hood over it or a running fan before it (ventilation.js smoke()), else rising
const SMOKE = "minecraft:basic_smoke_particle";
const STEP = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
const LEFT_OF = { north: "west", east: "north", south: "east", west: "south" }; // Java's getCounterClockWise
function particle(dim, id, p) {
  try {
    dim.spawnParticle(id, p);
  } catch {}
}
/** Generator: out of the top vents 1 in 3 a visit, and a furnace's smoke and flame at the firebox on its front. */
export function generatorExhaust({ block }) {
  const l = block.location;
  const [sx, sz] = STEP[facing(block)] ?? STEP.north;
  for (let i = visitsIn(block, TICK); i > 0; i--) {
    if (Math.random() < 1 / 3) smoke(block, SMOKE, { x: l.x + 0.5, y: l.y + 1.05, z: l.z + 0.5 });
    const across = Math.random() * 0.6 - 0.3;
    const p = { x: l.x + 0.5 + (sx ? sx * 0.52 : across), y: l.y + (Math.random() * 6) / 16, z: l.z + 0.5 + (sz ? sz * 0.52 : across) };
    particle(block.dimension, SMOKE, p);
    particle(block.dimension, "minecraft:basic_flame_particle", p);
  }
}
/** Diesel Generator: a thin stream out of its stack (a quarter right of the front's middle, a quarter back), now and
 * then a darker puff (Java's large smoke: Bedrock's own smoke stands in). */
export function dieselExhaust({ block }) {
  const l = block.location;
  const f = facing(block);
  const [fx, fz] = STEP[f] ?? STEP.north;
  const [rx, rz] = STEP[LEFT_OF[f] ?? "west"];
  const p = { x: l.x + 0.5 + rx * 0.25 - fx * 0.25, y: l.y + 1.02, z: l.z + 0.5 + rz * 0.25 - fz * 0.25 };
  for (let i = visitsIn(block, TICK); i > 0; i--) {
    smoke(block, SMOKE, p);
    smoke(block, SMOKE, { ...p, y: p.y + 0.1 });
    if (Math.random() < 1 / 3) smoke(block, SMOKE, p);
  }
}
/** Electric Furnace: a wisp of heat out of the vents on top, 1 in 5 a visit; no flame (no fire in it). */
export function furnaceExhaust({ block }) {
  const l = block.location;
  for (let i = visitsIn(block, TICK); i > 0; i--)
    if (Math.random() < 1 / 5) smoke(block, SMOKE, { x: l.x + 0.3 + Math.random() * 0.4, y: l.y + 1.02, z: l.z + 0.3 + Math.random() * 0.4 });
}

// ---- Generator: 40 FE/t, 50,000 FE, sends 200 FE/t; solid fuel, or 15 mB gulps of oil/biodiesel (16 t a mB).
// It sends first, then burns only a tick that fits whole; redstone banks the fire. One slot: an empty left by the
// last of a stack waits in it (a hopper below takes it), the empties of a stack are put aside.
defineMachine("generator", {
  slots: 1, inputs: [0], outputs: [],
  energy: { cap: 50000, out: 200 }, redstone: "own", lampHold: 0,
  tanks: { fuel: { cap: 4000, accepts: (f) => f === "vegetable_oil" || f === "biodiesel" } }, heldTanks: ["fuel"],
  accepts: (d, p, i, inSlot) => burns(p) || (!!inSlot && EMPTIES.has(p.id)),
  sound: "block.generator.run",
  ambient: generatorExhaust,
  work(ctx) {
    const { block, d, allowed, now } = ctx;
    if (d.slots.length > 1) {
      // saved with a second slot for empties: they are put aside
      for (const p of d.slots.slice(1)) if (p) putAside(block, p);
      d.slots.length = 1;
    }
    hopperTakes(block, d, 0, burns);
    const per = G(40);
    let full = false;
    for (let t = 0; t < TICK; t++) {
      full = d.fe + per > 50000;
      if (allowed && !(d.burn > 0) && !full) startBurning(block, d);
      if (allowed && d.burn > 0 && !full) {
        d.burn--;
        d.fe += per;
        d.lastBurned = now;
      }
    }
    const lit = allowed && d.burn > 0 && d.lastBurned !== undefined && now - d.lastBurned >= 0 && now - d.lastBurned <= 40;
    ctx.lit = lit;
    const s = !allowed ? "redstone" : lit ? "running" : full ? "full" : "no_fuel";
    return (s === "running" || s === "full") && cutShort(block) ? "too_many_cables" : s;
  },
  lines: ({ d }) => (d.burn > 0 ? [tr("gui.nookworks.machine.burning", Math.floor(d.burn / 20))] : []),
});
function startBurning(block, d) {
  const s = d.slots[0];
  const time = s && burns(s) ? burnTime(s.id) : 0;
  if (time <= 0) {
    // no fuel in the slot: a gulp from the tank
    const gulp = Math.min(15, d.tanks.fuel.n);
    if (gulp > 0 && d.tanks.fuel.f) {
      drain(d.tanks.fuel, gulp);
      d.burn = d.burnMax = gulp * 16;
    }
    return;
  }
  const empty = EMPTY_OF[s.id];
  takeFromSlot(d.slots, 0, 1);
  if (empty) {
    if (!d.slots[0]) d.slots[0] = { id: empty, n: 1 };
    else putAside(block, { id: empty, n: 1 }); // a stack of bottles: the empties go aside
  }
  d.burn = d.burnMax = time;
}

// ---- Diesel Generator: biodiesel only, 240 FE/t, 1,280 FE a mB (15 mB gulps), 240,000 FE, sends 1,200 FE/t
defineMachine("diesel_generator", {
  slots: 1, inputs: [0], outputs: [],
  energy: { cap: 240000, out: 1200 }, redstone: "own", lampHold: 0,
  tanks: { fuel: { cap: 4000, accepts: (f) => f === "biodiesel" } }, heldTanks: ["fuel"],
  accepts: (d, p, i, inSlot) => p.id === "nookworks:biodiesel_bucket" || p.id === "nookworks:biodiesel_bottle" || (!!inSlot && EMPTIES.has(p.id)),
  sound: "block.diesel_generator.run",
  ambient: dieselExhaust,
  work(ctx) {
    const { block, d, allowed, now } = ctx;
    if (d.slots.length > 1) {
      for (const p of d.slots.slice(1)) if (p) putAside(block, p);
      d.slots.length = 1;
    }
    if (d.burn !== undefined) {
      d.burning = (d.burning ?? 0) + d.burn * 240; // saved as ticks before
      delete d.burn;
    }
    hopperTakes(block, d, 0, (p) => p.id.startsWith("nookworks:biodiesel_"));
    // the slot pours into the tank; stopped by redstone only what leaves its empty in the slot (a lone bucket)
    const s = d.slots[0];
    const mb = s?.id === "nookworks:biodiesel_bucket" ? 1000 : s?.id === "nookworks:biodiesel_bottle" ? 250 : 0;
    if (mb > 0 && !(s.n > 1 && !allowed) && 4000 - d.tanks.fuel.n >= mb) {
      fill(d.tanks.fuel, 4000, "biodiesel", mb);
      const empty = EMPTY_OF[s.id];
      takeFromSlot(d.slots, 0, 1);
      if (!d.slots[0]) d.slots[0] = { id: empty, n: 1 };
      else putAside(block, { id: empty, n: 1 });
    }
    const per = G(240);
    let full = false;
    let ran = false;
    for (let t = 0; t < TICK; t++) {
      full = d.fe + per > 240000;
      if (!allowed || full) continue;
      if ((d.burning ?? 0) < 240 && d.tanks.fuel.n > 0) {
        const gulp = Math.min(15, d.tanks.fuel.n);
        drain(d.tanks.fuel, gulp);
        d.burning = (d.burning ?? 0) + gulp * 1280;
      }
      if ((d.burning ?? 0) >= 240) {
        d.burning -= 240;
        d.fe += per;
        d.lastBurned = now;
        ran = true;
      }
    }
    const hasFuel = (d.burning ?? 0) >= 240 || d.tanks.fuel.n > 0;
    const lit = allowed && hasFuel && d.lastBurned !== undefined && now - d.lastBurned >= 0 && now - d.lastBurned <= 40;
    ctx.lit = lit;
    const st = !allowed ? "redstone" : ran || lit ? "running" : full ? "full" : "no_fuel";
    return (st === "running" || st === "full") && cutShort(block) ? "too_many_cables" : st;
  },
  lines: ({ d }) => {
    const left = Math.floor(((d.tanks.fuel.n ?? 0) * 1280 + (d.burning ?? 0)) / 240);
    return left > 0 ? [tr("gui.nookworks.machine.burning", Math.floor(left / 20))] : [];
  },
});

// ---- Creative Generator: endless power to everything joined; a redstone signal stops it (Java's default mode)
defineMachine("creative_generator", {
  energy: { cap: 2e9, out: 1e8 }, redstone: false, keepsEnergy: false, // (no Java loot of its own to keep it in)
  work({ block, d }) {
    if (!redstoneAllows(block, 2)) {
      d.fe = 0;
      return "redstone";
    }
    d.fe = 2e9;
    return "running";
  },
  place: ({ block, previous }) => {},
});

// ---- Crusher: 20 FE/t, 60 t a piece; worn gear gives back 45% of the result times the durability left
function crushRecipe(p) {
  if (!p || holdsThings(p)) return null;
  const v = dataMapLookup(dm("crushing"), p.id);
  if (!v) return null;
  let r = v.result;
  if (r.startsWith("#")) r = [...tagItems(r.slice(1))][0];
  if (!r) return null; // a tag result with nothing in it: that recipe is off (Java's rule)
  const id = bedrockId(r);
  return { id, n: Math.min(v.count ?? 1, maxStack(id)) };
}
export function crushOutput(r, input) {
  if (!durabilityOf(input.id)) return { ...r };
  const n = chanceCount(r.n * 0.45 * left(input));
  return n > 0 ? { id: r.id, n } : null;
}
defineMachine("crusher", {
  slots: 2, inputs: [0], outputs: [1], energy: { cap: 10000, in: true, insert: 200 }, redstone: "own",
  progressMax: () => T(60),
  accepts: (d, p) => !!crushRecipe(p),
  sound: "block.crusher.run",
  work(ctx) {
    const { d } = ctx;
    swapped(d, d.slots[0]);
    const r = crushRecipe(d.slots[0]);
    if (d.slots[1]) {
      if (!r) d.progress = 0;
      return "output_blocked";
    }
    if (!r) {
      d.progress = 0;
      return "idle";
    }
    if (!ctx.allowed) return "redstone";
    const paid = payWork(d, 20);
    if (!paid) return "no_power";
    d.progress += paid;
    if (d.progress >= T(60)) {
      d.progress = carry(d.progress, T(60));
      const out = crushOutput(r, d.slots[0]);
      takeFromSlot(d.slots, 0, 1);
      d.slots[1] = out;
    }
    return "running";
  },
});

// ---- Electric Furnace: 40 FE/t, a smelting recipe's cooking time halved; keeps the experience as a 1,000 mB tank
// (20 mB a point) that pipes draw from, what does not fit poured out as orbs
defineMachine("electric_furnace", {
  slots: 2, inputs: [0], outputs: [1], energy: { cap: 20000, in: true, insert: 200 }, redstone: "own",
  tanks: { xp: { cap: 1000, accepts: () => false, gives: true } },
  progressMax: ({ d }) => d.cookTime || 1,
  accepts: (d, p) => !!DATA.smelting[p.id],
  sound: "block.electric_furnace.run",
  ambient: furnaceExhaust,
  work(ctx) {
    const { block, d } = ctx;
    const xp = d.tanks.xp;
    if (xp.n > 0) drain(xp, pushFluid(block, "experience", Math.min(xp.n, 100 * TICK)));
    swapped(d, d.slots[0]);
    const s = d.slots[0];
    const r = s && DATA.smelting[s.id];
    if (!r) {
      d.progress = 0;
      return "idle";
    }
    const result = { id: r[0], n: 1 };
    const out = d.slots[1];
    if (out && (!sameItem(out, result) || out.n + result.n > maxStack(result.id))) return "output_blocked";
    if (!ctx.allowed) return "redstone";
    d.cookTime = Math.max(1, T(Math.floor((r[1] ?? 200) / 2)));
    const paid = payWork(d, 40);
    if (!paid) return "no_power";
    d.progress += paid;
    if (d.progress >= d.cookTime) {
      d.progress = carry(d.progress, d.cookTime);
      takeFromSlot(d.slots, 0, 1);
      putOut(d, 1, result);
      keepExperience(block, d, r[2] ?? 0);
    }
    return "running";
  },
  broken: ({ d, block, dim }) => {
    // what it kept pours out as orbs
    const pts = Math.floor((d.tanks?.xp?.n ?? 0) / 20);
    if (pts > 0) orbs(dim ?? block.dimension, block.center(), pts);
  },
});
function keepExperience(block, d, points) {
  const mb = Math.round(points * 20);
  const add = Math.min(mb, 1000 - d.tanks.xp.n);
  d.xpOver = (d.xpOver ?? 0) + (mb - Math.max(0, add));
  if (d.xpOver >= 20) {
    orbs(block.dimension, block.center(), Math.floor(d.xpOver / 20));
    d.xpOver %= 20;
  }
  if (add > 0) fill(d.tanks.xp, 1000, "experience", add);
}

// ---- Stone Maker: a lava bucket on the right and a water bucket (or blue ice, with soul soil) on the left make
// cobblestone, stone (its setting) or basalt; 20 FE/t (30 for stone), 20 t each; what it makes goes into the
// container below only, else collects inside up to a stack. The buckets, ice and soul soil are kept.
const MAKER_OUT = 0, COOLER = 1, LAVA = 2, SOUL_SOIL = 3;
function stoneProduct(d) {
  if (d.slots[LAVA]?.id !== "minecraft:lava_bucket") return null;
  const c = d.slots[COOLER]?.id;
  if (c === "minecraft:blue_ice") return d.slots[SOUL_SOIL]?.id === "minecraft:soul_soil" ? "minecraft:basalt" : null;
  return c === "minecraft:water_bucket" ? (d.makesStone ? "minecraft:stone" : "minecraft:cobblestone") : null;
}
defineMachine("stone_maker", {
  slots: 4, inputs: [COOLER, LAVA, SOUL_SOIL], outputs: [MAKER_OUT], energy: { cap: 10000, in: true, insert: 200 },
  redstone: "own", keepOutputs: true, limit: 1, progressMax: () => T(20),
  init: (d) => (d.makesStone = false),
  accepts: (d, p, i, inSlot) => {
    const ok = i === COOLER ? p.id === "minecraft:water_bucket" || p.id === "minecraft:blue_ice"
      : i === LAVA ? p.id === "minecraft:lava_bucket" : i === SOUL_SOIL && p.id === "minecraft:soul_soil";
    return ok && (inSlot || !d.slots[i]); // one each, a hopper keeps one there
  },
  sound: "block.stone_maker.run",
  work(ctx) {
    const { d } = ctx;
    if (d.makesStone === undefined) {
      // made before its slots, of the two buckets it now takes: given them, so it goes on as it did
      d.makesStone = false;
      if (!d.slots[COOLER]) d.slots[COOLER] = { id: "minecraft:water_bucket", n: 1 };
      if (!d.slots[LAVA]) d.slots[LAVA] = { id: "minecraft:lava_bucket", n: 1 };
    }
    const product = stoneProduct(d);
    if (!product) return "idle";
    const held = d.slots[MAKER_OUT];
    if (held && (held.id !== product || held.n >= maxStack(held.id))) return "output_blocked";
    if (!ctx.allowed) return "redstone";
    const paid = payWork(d, product === "minecraft:stone" ? 30 : 20);
    if (!paid) return "no_power";
    d.progress += paid;
    if (d.progress >= T(20)) {
      d.progress = carry(d.progress, T(20));
      if (held) held.n++;
      else d.slots[MAKER_OUT] = { id: product, n: 1 };
    }
    return "running";
  },
  lines: ({ d }) => [tr("gui.nookworks.stone_maker.makes", itemText(d.makesStone ? "minecraft:stone" : "minecraft:cobblestone"))],
  buttons: [{
    label: ({ d }) => ({ rawtext: [tr("gui.nookworks.stone_maker.makes", itemText(d.makesStone ? "minecraft:stone" : "minecraft:cobblestone"))] }),
    run: ({ d }) => (d.makesStone = !d.makesStone),
  }],
});

// ---- Compressor: nine of a thing into what the crafting grid presses them into, 40 t at 20 FE/t; it keeps to the
// slot it is pressing (Java's sticky slot) and says it waits for nine
const PRESS_INPUTS = [0, 2, 3, 4];
function pressResult(p) {
  if (!p || patched(p)) return null; // named or otherwise changed things are not pressed
  return DATA.crafting9[p.id] ?? null;
}
defineMachine("compressor", {
  slots: 5, inputs: PRESS_INPUTS, outputs: [1], energy: { cap: 10000, in: true, insert: 200 }, redstone: "own",
  progressMax: () => T(40),
  accepts: (d, p, i, inSlot) => {
    if (!pressResult(p)) return false;
    if (inSlot) return true;
    const cur = d.slots[i];
    if (cur) return sameItem(cur, p);
    return !PRESS_INPUTS.some((j) => j !== i && d.slots[j] && sameItem(d.slots[j], p));
  },
  sound: "block.compressor.run",
  work(ctx) {
    const { d } = ctx;
    if (d.slots[1]) return "output_blocked";
    const full = (j) => d.slots[j]?.n >= 9 && !!pressResult(d.slots[j]);
    d.pressing ??= 0;
    const slot = full(d.pressing) ? d.pressing : PRESS_INPUTS.find(full) ?? -1;
    if (slot < 0) {
      d.progress = 0;
      return PRESS_INPUTS.some((j) => d.slots[j] && pressResult(d.slots[j])) ? "needs_nine" : "idle";
    }
    if (slot !== d.pressing) {
      d.pressing = slot;
      d.progress = 0;
    }
    const [rid, rn] = pressResult(d.slots[slot]);
    if (!ctx.allowed) return "redstone";
    const paid = payWork(d, 20);
    if (!paid) return "no_power";
    d.progress += paid;
    if (d.progress >= T(40)) {
      d.progress = carry(d.progress, T(40));
      takeFromSlot(d.slots, slot, 9);
      d.slots[1] = { id: rid, n: rn };
    }
    return "running";
  },
});

// ---- Recycler (two high; the intake on top): half the metal back as scrap or gold nuggets, times the durability
// left; 40 FE/t, clamp(15 x metal, 20, 120) t a piece
function recycleRecipe(p) {
  if (!p || holdsThings(p)) return null;
  return dataMapLookup(dm("recycling"), p.id) ?? null;
}
const expected = (v) => v.metal * 0.5 * (v.kind === "gold" ? 9 : 1);
const recycleTime = (v) => T(Math.max(20, Math.min(120, Math.round(15 * v.metal))));
const recycled = (v) => (v.kind === "gold" ? "minecraft:gold_nugget" : "nookworks:scrap");
const isUpper = (b) => b.permutation.getState("nookworks:half") === "upper";
defineMachine("recycler", {
  slots: 3, inputs: [0], outputs: [1, 2], energy: { cap: 20000, in: true, insert: 400, body: (b) => (isUpper(b) ? blockAt(b.dimension, add(b.location, DIRS.down)) : b) },
  redstone: "own",
  part: (b) => (isUpper(b) ? blockAt(b.dimension, add(b.location, DIRS.down)) ?? { typeId: "" } : null),
  partsOf: (b) => [blockAt(b.dimension, add(b.location, DIRS.up))].filter((u) => u?.typeId === b.typeId),
  accepts: (d, p) => !!recycleRecipe(p),
  progressMax: ({ d }) => {
    const v = recycleRecipe(d.slots[0]);
    return v ? recycleTime(v) : 0;
  },
  sound: "block.recycler.run",
  deliver: ({ block }, p) => recyclerDeliver(block, p),
  work(ctx) {
    const { d } = ctx;
    swapped(d, d.slots[0]);
    const v = recycleRecipe(d.slots[0]);
    if (!v) {
      d.progress = 0;
      return "idle";
    }
    const most = { id: recycled(v), n: Math.min(64, Math.ceil(expected(v)) + 1) };
    if (![1, 2].some((i) => !d.slots[i] || (sameItem(d.slots[i], most) && d.slots[i].n + most.n <= maxStack(most.id)))) return "output_blocked";
    if (!ctx.allowed) return "redstone";
    const paid = payWork(d, 40);
    if (!paid) return "no_power";
    d.progress += paid;
    const time = recycleTime(v);
    if (d.progress >= time) {
      d.progress = carry(d.progress, time);
      const n = Math.min(64, chanceCount(expected(v) * left(d.slots[0])));
      takeFromSlot(d.slots, 0, 1);
      if (n > 0) putOut(d, [1, 2], { id: recycled(v), n });
    }
    return "running";
  },
  // set down, it stands two high (the intake on top), or not at all with no room over it
  placedBy: ({ block, player }) => {
    const up = blockAt(block.dimension, add(block.location, DIRS.up));
    if (!up?.isAir) {
      block.setType("minecraft:air");
      return false; // refused: machine.js gives the item back with the power it carried
    }
    block.setPermutation(block.permutation.withState("nookworks:half", "lower"));
    up.setPermutation(block.permutation.withState("nookworks:half", "upper"));
  },
});
// one half broken takes the other. The pair drops one item, the body's with its power (Java's loot, half=lower): the
// body broken drops it itself (machine.js); the intake broken, the body goes and drops it here (none in creative)
onAnyBreak(({ block, dim, perm, typeId, player }) => {
  if (typeId !== "nookworks:recycler") return;
  const upper = perm.getState("nookworks:half") === "upper";
  const other = blockAt(dim, add(block.location, upper ? DIRS.down : DIRS.up));
  if (other?.typeId !== typeId) return;
  if (upper) {
    if (!(player && isCreative(player))) dim.spawnItem(machineItem(machines.get(typeId), store.getKey(store.keyOf(other))), other.center());
    dropAndRemove(other, dim);
    store.remove(other);
  }
  other.setType("minecraft:air");
});
/** Java's RecyclerBlockEntity.deliver: below; else onto a rail's cart; else dropped below if open; else over the
 * intake; else beside; else it waits. */
function recyclerDeliver(block, p) {
  const dim = block.dimension;
  const pos = block.location;
  const below = add(pos, DIRS.down);
  const into = itemsAt(dim, below, "up");
  if (into) return into(p);
  const onto = ontoRail(dim, below, p);
  if (onto !== null) return onto;
  if (isOpen(blockAt(dim, below))) {
    popOut(dim, pos, p);
    return 0;
  }
  let at = add(pos, DIRS.up, 2);
  const top = blockAt(dim, at);
  if (!isOpen(top) || railAt(top)) {
    at = null;
    for (const side of ["north", "east", "south", "west"]) {
      const q = add(pos, DIRS[side]);
      const s = blockAt(dim, q);
      if (s && isOpen(s) && !s.isLiquid && !/^minecraft:(soul_)?fire$/.test(s.typeId) && !railBelow(dim, q)) {
        at = q;
        break;
      }
    }
    if (!at) return p.n;
  }
  spawnPacked(dim, { x: at.x + 0.5, y: at.y + 0.1, z: at.z + 0.5 }, p);
  return 0;
}

// ---- Electrolytic Cell: 80 FE/t, 100 t a run; water, and mercury for some (at least 250 mB, or what the run takes)
defineMachine("electrolytic_cell", {
  slots: 3, inputs: [0], outputs: [1, 2], energy: { cap: 20000, in: true, insert: 500 }, redstone: "own",
  progressMax: () => T(100),
  tanks: { water: { cap: 4000, accepts: (f) => f === "water" }, mercury: { cap: 4000, accepts: (f) => f === "mercury" } },
  heldTanks: ["water", "mercury"],
  accepts: (d, p) => !!dataMapLookup(dm("electrolysis"), p.id),
  sound: "block.electrolytic_cell.run",
  work(ctx) {
    const { d } = ctx;
    swapped(d, d.slots[0]);
    const s = d.slots[0];
    const v = s && dataMapLookup(dm("electrolysis"), s.id);
    // mercury from the Mercury net: kept half full, and as full as the run needs (liquids area)
    mercuryTopUp(ctx.block, d.tanks.mercury, 4000, Math.max(2000, v ? Math.max(250, v.mercury ?? 0) : 0));
    const blocked = d.slots[1] || d.slots[2] ? "output_blocked"
      : !v ? "idle"
      : d.tanks.water.n < (v.water ?? 0) ? "low_water"
      : v.needs_mercury && d.tanks.mercury.n < Math.max(250, v.mercury ?? 0) ? "no_mercury"
      : !ctx.allowed ? "redstone" : null;
    if (blocked) {
      if (blocked === "idle" || !v) d.progress = 0;
      return blocked;
    }
    const paid = payWork(d, 80);
    if (!paid) return "no_power";
    d.progress += paid;
    if (d.progress >= T(100)) {
      d.progress = carry(d.progress, T(100));
      const id = bedrockId(v.result);
      const out = { ...s, id, n: Math.min(v.count ?? 1, maxStack(id)) }; // keeps what the input carried (a name...)
      delete out.dmg;
      takeFromSlot(d.slots, 0, 1);
      drain(d.tanks.water, v.water ?? 0);
      if (v.mercury) drain(d.tanks.mercury, v.mercury);
      if (v.bonus_chance && Math.random() < v.bonus_chance) out.n += Math.min(v.bonus ?? 1, maxStack(id) - out.n);
      putOut(d, [1, 2], out);
    }
    return "running";
  },
});

// ---- Water Pump: 1,000 mB per 20 t from the water source below, 10 FE/t; pushes out of its top and sides into
// anything that takes water (a Copper Tank above as its whole column). Liquids area.
const isWaterSource = (b) => !!b && (b.typeId === "minecraft:water" || b.typeId === "minecraft:flowing_water") && (b.permutation.getState("liquid_depth") ?? 0) === 0;
/** Java's refills: vanilla makes the source again (two or more sources beside it, over something solid or more water);
 * null while a neighbour is not loaded (the pump waits rather than drink a lake dry). */
function refills(dim, pos) {
  let sources = 0;
  for (const side of ["north", "east", "south", "west"]) {
    const nb = blockAt(dim, add(pos, DIRS[side]));
    if (!nb) return null;
    let logged = false;
    try {
      logged = nb.isWaterlogged;
    } catch {}
    if (isWaterSource(nb) || logged) sources++;
  }
  if (sources < 2) return false;
  const under = blockAt(dim, add(pos, DIRS.down));
  if (!under) return null;
  return isSolidBlock(under) || isWaterSource(under);
}
defineMachine("water_pump", {
  energy: { cap: 10000, in: true, insert: 200 }, redstone: "own", sound: "block.water_pump.run",
  tanks: { water: { cap: 4000, gives: true } },
  // a full tank is a water line at rest, not a stop to see to
  alerts: (s) => s !== "tank_full" && alerts(s),
  work(ctx) {
    const { block, d } = ctx;
    if (d.tanks.water.n > 0) drain(d.tanks.water, pushFluid(block, "water", d.tanks.water.n, { faces: ["north", "east", "south", "west", "up"], whole: true }));
    const below = blockAt(block.dimension, add(block.location, DIRS.down));
    const max = T(20);
    const blocked = !isWaterSource(below) ? "no_water"
      : 4000 - d.tanks.water.n < 1000 ? "tank_full"
      : !ctx.allowed ? "redstone"
      : (d.fe ?? 0) <= 0 ? "no_power"
      : d.progress + TICK >= max && refills(block.dimension, below.location) === null ? "unloaded" : null;
    if (blocked) {
      if (blocked !== "no_power" && blocked !== "redstone" && blocked !== "unloaded") d.progress = 0;
      return blocked;
    }
    const paid = payWork(d, 10);
    if (!paid) return "no_power";
    d.progress += paid;
    if (d.progress >= max) {
      d.progress = 0;
      if (refills(block.dimension, below.location) !== true) below.setType("minecraft:air");
      fill(d.tanks.water, 4000, "water", 1000);
    }
    return "running";
  },
});

// ---- Sifter: no power. A held siftable block sifts at once (no mesh); hoppers feed it, a block per sifterTicks
// (twice that through the mesh, where a finer table exists). What it turns up waits until it fits slots 1-9.
const JAVA_OF = new Map(Object.entries(DATA.renames ?? {}).map(([j, b]) => [b, j]));
const javaId = (id) => JAVA_OF.get(id) ?? id;
function siftKey(id, fine) {
  const [ns, path] = javaId(id).split(":");
  return `${fine ? "sifting_fine" : "sifting"}/${ns}/${path}`;
}
/** Java's SifterBlockEntity.canSift: in the tag nookworks:siftable, with a sifting table. */
export function canSift(id) {
  return tagItems("nookworks:siftable").has(id) && !!DATA.loot[siftKey(id, false)];
}
/** Whether the mesh sifts this finer (and so takes twice as long). */
const throughMesh = (id, mesh) => mesh && !!DATA.loot[siftKey(id, true)];
export function sift(id, mesh) {
  return roll(throughMesh(id, mesh) ? siftKey(id, true) : siftKey(id, false));
}
const SIFT_OUT = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const BREAK_SOUND = (id) => (/sand|salt/.test(id) ? "dig.sand" : /mud/.test(id) ? "block.mud.break" : /soul/.test(id) ? "dig.soul_sand" : /gravel|grit/.test(id) ? "dig.gravel" : "dig.grass");
defineMachine("sifter", {
  slots: 11, inputs: [0, 10], outputs: SIFT_OUT, redstone: "own",
  accepts: (d, p, i) => (i === 0 ? canSift(p.id) : p.id === "nookworks:brass_mesh"),
  claimsItem: (h) => tagItems("nookworks:siftable").has(h.typeId),
  progressMax: ({ d }) => d.lastTicks ?? setting("sifterTicks"),
  interact({ block, player, d }) {
    const h = player.getComponent("minecraft:equippable").getEquipment("Mainhand");
    if (!h || player.isSneaking || !tagItems("nookworks:siftable").has(h.typeId)) return false;
    if (!canSift(h.typeId)) {
      // tagged, but nothing sifts out of it
      player.onScreenDisplay.setActionBar({ rawtext: [tr("message.nookworks.sifter.nothing")] });
      return true;
    }
    // by hand: no mesh; what it turns up comes out on top, a moment before it can be picked up
    for (const o of sift(h.typeId, false)) {
      const s = unpackItem(o);
      if (!s) continue;
      try {
        block.dimension.spawnItem(s, { x: block.location.x + 0.5, y: block.location.y + 1.05, z: block.location.z + 0.5 });
      } catch {}
    }
    if (!isCreative(player)) {
      if (h.amount > 1) {
        h.amount--;
        player.getComponent("minecraft:equippable").setEquipment("Mainhand", h);
      } else player.getComponent("minecraft:equippable").setEquipment("Mainhand", undefined);
    }
    // the block's break sound; grains that are no block (crude salt) a rustle of sand
    if (h.typeId === "nookworks:crude_salt") block.dimension.playSound("dig.sand", block.center(), { volume: 0.6, pitch: 1.3 });
    else block.dimension.playSound(BREAK_SOUND(h.typeId), add(block.location, DIRS.up), { volume: 1, pitch: 0.8 });
    return true;
  },
  work(ctx) {
    const { block, d } = ctx;
    // what it turned up goes into its slots as they empty
    if (d.pending?.length) {
      placePending(d);
      if (d.pending.length) return ctx.holds ? "redstone" : "output_blocked";
    }
    if (!ctx.allowed) return "redstone";
    let budget = TICK;
    let worked = false;
    while (budget > 0) {
      if (d.cooldown > 0) {
        const t = Math.min(d.cooldown, budget);
        d.cooldown -= t;
        budget -= t;
        worked = true;
        if (d.cooldown > 0) break;
        if (budget <= 0) break;
      }
      const s = d.slots[0];
      if (!s || !canSift(s.id)) return worked ? "running" : "idle";
      const mesh = d.slots[10]?.id === "nookworks:brass_mesh";
      const one = takeFromSlot(d.slots, 0, 1);
      d.pending = [...(d.pending ?? []), ...sift(one.id, mesh)];
      // now and then, softer: what it sifts giving way
      if (Math.random() < 1 / 3) block.dimension.playSound(BREAK_SOUND(one.id), block.center(), { volume: 0.35, pitch: 1.1 + Math.random() * 0.15 });
      placePending(d);
      d.cooldown = setting("sifterTicks") * (throughMesh(one.id, mesh) ? 2 : 1);
      d.lastTicks = d.cooldown;
      worked = true;
      if (d.pending.length) break;
    }
    d.progress = d.lastTicks ? d.lastTicks - (d.cooldown ?? 0) : 0;
    return "running";
  },
  broken: ({ d, block, dim }) => {
    for (const o of d.pending ?? []) spawnPacked(dim ?? block.dimension, block.center(), o);
  },
});
function placePending(d) {
  const rest = [];
  for (const o of d.pending) {
    const left = putOut(d, SIFT_OUT, o);
    if (left > 0) rest.push({ ...o, n: left });
  }
  d.pending = rest;
}
