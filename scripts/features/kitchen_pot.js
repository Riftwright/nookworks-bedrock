// Iron Pot and Frying Pan (Java IronPotBlock, IronPotBlockEntity, PotRecipe), the pot set down on a Grill over a
// campfire, the Grill (GrillBlock/Entity) and the Electric Stove (docs/spec/kitchen.md 1.1, 1.2, 1.4).
// The block scripts tick every TICK (10) game ticks: timers move ten ticks a beat.
import { ItemStack, BlockPermutation, system, world } from "@minecraft/server";
import { keepIn, keptIn } from "../lib/fluids.js";
import { selfDropping } from "./drops.js";
import { onBlock, TICK } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { packItem, sameItem, maxStack } from "../lib/store.js";
import { DIRS, add, blockAt, held, consumeHeld, isCreative, state, setStates, tr, actionbar, center, chance } from "../lib/util.js";
// ventilation.js imports this module too: smoke() is called only once the world runs
import { smoke } from "./ventilation.js";
import { DATA } from "../generated/data.js";
import { matches, bedrockId, tagItems, dataMapLookup } from "../lib/ids.js";
import { itemText } from "../lib/machine.js";
import { acceptors, pullFromHoppers, deliverBelow, dropSlots } from "../lib/inv.js";
import * as energy from "../lib/energy.js";
import { quest, questNear, momentOwner } from "../lib/moments.js";
import { say, refuse, sound, vanilla, vary, fillHand, keepHandEmpty, givePacked, facingAway, cargoOf, isFood, mayBuild, visitsIn } from "./kitchen_util.js";

export const SLOTS = 8;
export const SETTLE = 40;
export const CAPACITY = 1000;
export const BOTTLE = 250;
export const POT = "nookworks:iron_pot";
export const PAN = "nookworks:frying_pan";
export const GRILL = "nookworks:grill";
const STOVE = "nookworks:electric_stove";
export const isVessel = (t) => t === POT || t === PAN;
const limit = (pan) => (pan ? 4 : SLOTS);
const capacity = (pan) => (pan ? BOTTLE : CAPACITY);
const below = (b, n = 1) => blockAt(b.dimension, add(b.location, DIRS.down, n));
const above = (b, n = 1) => blockAt(b.dimension, add(b.location, DIRS.up, n));

// ---- recipes (recipe type nookworks:pot): in id order, as the pot looks for them
export const RECIPES = Object.entries(DATA.machineRecipes)
  .filter(([k, r]) => k.startsWith("pot_") && Array.isArray(r.ingredients))
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([k, r]) => ({
    key: k, pan: !!r.pan, liquid: r.liquid, amount: r.amount ?? 0, time: r.time ?? 200,
    container: r.container ? bedrockId(r.container) : null,
    result: { id: bedrockId(r.result.id ?? r.result), count: r.result.count ?? 1 },
    parts: r.ingredients.map((i) => ({ ing: i.ingredient ?? i, count: i.count ?? 1 })),
  }));
const BY_KEY = new Map(RECIPES.map((r) => [r.key, r]));

const partFor = (r, id) => r.parts.findIndex((p) => matches(p.ing, id));

/** Java's PotRecipe.batches: how many batches the contents make in `held` mB of `liquid`; `alone`: every thing in
 * the vessel must belong to the recipe. */
export function batches(r, contents, liquid, held, alone) {
  if (!liquid || liquid !== r.liquid) return 0;
  const have = r.parts.map(() => 0);
  for (const s of contents) {
    if (!s || s.n <= 0) continue;
    const part = partFor(r, s.id);
    if (part < 0) {
      if (alone) return 0;
      continue;
    }
    have[part] += s.n;
  }
  let b = r.amount > 0 ? Math.floor(held / r.amount) : Infinity;
  r.parts.forEach((p, i) => {
    b = Math.min(b, Math.floor(have[i] / p.count));
  });
  if (b === Infinity) return 0;
  return Math.min(b, Math.max(1, Math.floor(99 / Math.max(1, r.result.count))));
}

export function find(contents, liquid, held, pan) {
  return RECIPES.find((r) => r.pan === pan && batches(r, contents, liquid, held, true) > 0) ?? null;
}

/** Java's PotRecipe.findTurn: the recipe of all of it, else the first thing's dish of the most kinds. */
export function findTurn(contents, liquid, held, pan) {
  const whole = find(contents, liquid, held, pan);
  if (whole) return whole;
  for (const first of contents) {
    if (!first || first.n <= 0) continue;
    let turn = null;
    for (const r of RECIPES) {
      if (r.pan !== pan || partFor(r, first.id) < 0 || batches(r, contents, liquid, held, false) <= 0) continue;
      const kinds = r.parts.length;
      const best = turn ? turn.parts.length : -1;
      if (kinds > best || (kinds === best && r.key < turn.key)) turn = r;
    }
    if (turn) return turn;
  }
  return null;
}

export const isIngredient = (id, pan) => RECIPES.some((r) => r.pan === pan && partFor(r, id) >= 0);

// ---- the pot's data: Java's block entity
function fresh() {
  return { items: new Array(SLOTS).fill(null), liquid: null, mb: 0, dish: null, container: null, later: [], freed: [],
    progress: {}, settled: SETTLE, fromTap: false };
}
/** Brings data of any age to today's shape (1.0.3 pots: a list of kinds, the dish's bowl in the dish). */
export function normalize(d) {
  if (!Array.isArray(d.items)) d.items = [];
  d.items = d.items.map((s) => (s && s.n > 0 ? s : null));
  while (d.items.length < SLOTS) d.items.push(null);
  d.mb = Math.max(0, d.mb ?? 0);
  if (d.mb <= 0) d.liquid = null;
  if (d.dish && "container" in d.dish) {
    d.container = d.dish.container ?? null;
    delete d.dish.container;
  }
  if (d.dish && !(d.dish.n > 0)) d.dish = null;
  d.container ??= null;
  d.later ??= [];
  d.freed ??= [];
  d.progress ??= {};
  d.settled ??= SETTLE;
  d.fromTap ??= false;
  delete d.cook;
  delete d.settle;
  return d;
}
export function potData(block) {
  return normalize(store.get(block, fresh));
}

export const liquidOf = (d) => (d.mb > 0 && d.liquid ? d.liquid : null);
export const count = (d) => d.items.reduce((n, s) => n + (s?.n ?? 0), 0);

/** Every dish the vessel cooks now, side by side, each with its own things and its share of the liquid. */
export function plan(d, pan) {
  const left = d.items.map((s) => (s ? { ...s } : null));
  const liq = liquidOf(d);
  let liquidLeft = d.mb;
  const out = [];
  for (let n = 0; n < SLOTS; n++) {
    const r = findTurn(left, liq, liquidLeft, pan);
    if (!r || out.some((t) => t.r === r)) break;
    const b = batches(r, left, liq, liquidLeft, false);
    if (b <= 0) break;
    out.push({ r, batches: b });
    for (const part of r.parts) {
      let need = part.count * b;
      for (const s of left) {
        if (need > 0 && s && s.n > 0 && matches(part.ing, s.id)) {
          const k = Math.min(need, s.n);
          s.n -= k;
          need -= k;
        }
      }
    }
    liquidLeft -= r.amount * b;
  }
  return out;
}

const freedOf = (d, id) => d.freed.reduce((n, s) => n + (s.id === id ? s.n : 0), 0);
const servable = (d) => (!d.dish ? 0 : d.container ? Math.min(d.dish.n, freedOf(d, d.container)) : d.dish.n);
const bowlsWanted = (d) => (!d.container || !d.dish ? 0 : Math.max(0, d.dish.n - freedOf(d, d.container)));

function servesInto(d, f) {
  if (d.container && d.dish && f.id === d.container) return true;
  return d.later.some((w) => w.container && f.id === w.container);
}
/** The dish in front taken out: the next one done comes forward. */
function promote(d) {
  if (d.dish) return;
  const next = d.later.shift();
  if (next) {
    d.dish = next.dish;
    d.container = next.container ?? null;
  } else d.container = null;
}
const changed = (d) => promote(d);
function stirred(d) {
  d.settled = 0;
  changed(d);
}

export function refusesLiquid(d, what, mB, pan) {
  const have = liquidOf(d);
  return d.dish ? "dish" : have && have !== what ? "other" : d.mb + mB > capacity(pan) ? "full" : null;
}
export function addLiquid(d, what, mB, pan) {
  if (refusesLiquid(d, what, mB, pan)) return false;
  d.liquid = what;
  d.mb += mB;
  return true;
}
export function drainLiquid(d, mB) {
  if (d.mb < mB || d.dish) return false;
  d.mb -= mB;
  if (d.mb <= 0) {
    d.mb = 0;
    d.liquid = null;
  }
  return true;
}

/** One of packed `p` in, if there is room and no dish waits. */
export function addIngredient(d, p, pan) {
  if (d.dish || count(d) >= limit(pan)) return false;
  for (let i = 0; i < SLOTS; i++) {
    const s = d.items[i];
    if (!s) {
      d.items[i] = { ...p, n: 1 };
      stirred(d);
      return true;
    }
    if (sameItem(s, p)) {
      s.n++;
      stirred(d);
      return true;
    }
  }
  return false;
}

/** The last kind put in, all of it. */
export function takeIngredient(d) {
  for (let i = SLOTS - 1; i >= 0; i--) {
    const s = d.items[i];
    if (s) {
      d.items[i] = null;
      stirred(d);
      return s;
    }
  }
  return null;
}

/** One serving of the dish (its container is the caller's). */
export function serve(d) {
  if (!d.dish) return null;
  const out = { ...d.dish, n: 1 };
  if (--d.dish.n <= 0) d.dish = null;
  changed(d);
  return out;
}
/** A serving into each freed container of the dish's kind. */
export function serveIntoFreed(d) {
  const out = [];
  if (!d.container) return out;
  for (const bowl of d.freed) {
    while (bowl.id === d.container && bowl.n > 0 && d.dish) {
      bowl.n--;
      out.push({ ...d.dish, n: 1 });
      if (--d.dish.n <= 0) d.dish = null;
    }
  }
  d.freed = d.freed.filter((s) => s.n > 0);
  if (out.length) changed(d);
  return out;
}
export function takeDish(d) {
  const out = d.dish;
  d.dish = null;
  changed(d);
  return out;
}
/** The freed bowls and bottles, but those a dish still waiting is served into. */
export function takeFreed(d) {
  const out = d.freed.filter((f) => !servesInto(d, f));
  if (out.length) {
    d.freed = d.freed.filter((f) => servesInto(d, f));
    changed(d);
  }
  return out;
}
function dishKinds(d) {
  const kinds = [];
  for (const s of [d.dish, ...d.later.map((w) => w.dish)]) if (s && !kinds.some((k) => sameItem(k, s))) kinds.push(s);
  return kinds.length;
}
function tookDishes(player, d) {
  if (dishKinds(d) >= 2) quest(player, "two_dishes");
}

// what a used thing leaves (Java's crafting remainder): the bowl of a Bowl of Rice, a milk bucket's bucket
const BOTTLED = new Set(["nookworks:methanol", "nookworks:wood_vinegar", "nookworks:vegetable_oil_bottle", "nookworks:biodiesel_bottle",
  "nookworks:liquid_experience_bottle", "minecraft:honey_bottle"]);
export function remainder(id) {
  if (/_bucket$/.test(id) && id !== "minecraft:bucket") return "minecraft:bucket";
  if (BOTTLED.has(id)) return "minecraft:glass_bottle";
  if (id.startsWith("nookworks:") && tagItems("nookworks:bowl_dishes").has(id)) return "minecraft:bowl";
  return null;
}
function free(d, id, n) {
  for (const f of d.freed) {
    if (f.id === id && f.n + n <= maxStack(id)) {
      f.n += n;
      return;
    }
  }
  d.freed.push({ id, n });
}
const joins = (dish, dishInto, made, into) => (dishInto ?? null) === (into ?? null) && sameItem(dish, made) && dish.n + made.n <= 99;

/** A turn's dish done: its own things out of the pot, the dish in front or behind the one there. */
export function cook(block, d, turn, pan) {
  const r = turn.r;
  const b = Math.min(turn.batches, batches(r, d.items, liquidOf(d), d.mb, false));
  if (b <= 0) return;
  for (const part of r.parts) {
    let left = part.count * b;
    for (let i = 0; i < SLOTS; i++) {
      const s = d.items[i];
      if (left > 0 && s && s.n > 0 && matches(part.ing, s.id)) {
        const take = Math.min(left, s.n);
        const rem = remainder(s.id);
        if (rem) free(d, rem, take);
        s.n -= take;
        if (s.n <= 0) d.items[i] = null;
        left -= take;
      }
    }
  }
  const made = { id: r.result.id, n: r.result.count * b };
  const into = r.container;
  if (!d.dish) {
    d.dish = made;
    d.container = into;
  } else if (joins(d.dish, d.container, made, into)) d.dish.n += made.n;
  else {
    const w = d.later.find((x) => joins(x.dish, x.container, made, into));
    if (w) w.dish.n += made.n;
    else d.later.push({ dish: made, container: into });
  }
  d.mb -= r.amount * b;
  if (block && stoveUnder(block)) momentOwner(stoveUnder(block), "generator"); // a powered job of the stove's: First Spark for its owner
  if (block && d.fromTap && stoveUnder(block)) questNear(block.dimension, block.location, 10, "tap_kitchen");
  if (d.mb <= 0) {
    d.mb = 0;
    d.liquid = null;
    d.fromTap = false;
  }
  changed(d);
  if (block) sound(block, "block.iron_pot.done", 0.6, pan ? 1.15 : 1.0);
}

/** One beat (TICK game ticks) of Java's serverTick. */
export function stepPot(block, d, pan, hot) {
  d.settled = Math.min(SETTLE, d.settled + TICK);
  const p = hot || Object.keys(d.progress).length ? plan(d, pan) : [];
  const cooking = hot && p.length > 0;
  for (const k of Object.keys(d.progress)) if (!p.some((t) => t.r.key === k)) delete d.progress[k];
  if (!cooking) return false;
  for (const t of p) d.progress[t.r.key] ??= 0;
  if (d.settled < SETTLE) return true;
  const done = [];
  for (const t of p) {
    d.progress[t.r.key] += TICK;
    if (d.progress[t.r.key] >= t.r.time) done.push(t);
  }
  for (const t of done) {
    delete d.progress[t.r.key];
    cook(block, d, t, pan);
  }
  return true;
}

export function percent(d) {
  let best = -1;
  for (const [k, ticks] of Object.entries(d.progress)) {
    const r = BY_KEY.get(k);
    if (r) best = Math.max(best, Math.min(100, Math.floor((ticks * 100) / Math.max(1, r.time))));
  }
  return best;
}

// ---- heat (Java IronPotBlock.heated)
const HEATS = new Set((DATA.tags["block:nookworks:heats_pots"] ?? []).map(bedrockId));
// a furnace's "lit" is another block on Bedrock
for (const [unlit, lit] of [["minecraft:furnace", "minecraft:lit_furnace"], ["minecraft:smoker", "minecraft:lit_smoker"],
  ["minecraft:blast_furnace", "minecraft:lit_blast_furnace"]])
  if (HEATS.delete(unlit)) HEATS.add(lit);
if (HEATS.has("minecraft:lava")) HEATS.add("minecraft:flowing_lava");
const CAMPFIRES = new Set(["minecraft:campfire", "minecraft:soul_campfire"]);
export const isCampfire = (b) => !!b && CAMPFIRES.has(b.typeId);
function litCampfire(b) {
  if (!isCampfire(b)) return false;
  try {
    return !b.permutation.getState("extinguished");
  } catch {
    return false;
  }
}
const lit = (b) => state(b, "lit") !== false;
const heats = (b) => !!b && HEATS.has(b.typeId) && lit(b);
/** A lit campfire or anything that heats a pot, under a block that conducts heat (a hopper). */
export const heatsThrough = (b) => heats(b) || litCampfire(b);
export function heated(block) {
  const b = below(block);
  if (isVessel(block.typeId) && state(block, "on_grill")) return litCampfire(b);
  if (b?.typeId === "minecraft:hopper") return heatsThrough(below(block, 2));
  return heats(b);
}
function stoveUnder(block) {
  if (state(block, "on_grill")) return null;
  const b = below(block);
  const s = b?.typeId === "minecraft:hopper" ? below(block, 2) : b;
  return s?.typeId === STOVE ? s : null;
}

// ---- what is shown
const C_WARN = "§6"; // E0A548
const C_GOOD = "§a"; // 7EDC7E
const C_DIM = "§7"; // A3A9B2
const tinted = (c, m) => ({ rawtext: [{ text: c }, m, { text: "§r" }] });

export function describe(d, pan) {
  if (d.dish) {
    const n = String(d.dish.n);
    if (d.container) {
      const key = freedOf(d, d.container) > 0 ? "nookworks.iron_pot.ready_serve_freed" : "nookworks.iron_pot.ready_serve";
      return tr(key, n, itemText(d.dish.id), itemText(d.container));
    }
    return tr("nookworks.iron_pot.ready", n, itemText(d.dish.id));
  }
  const liq = liquidOf(d);
  const parts = [tr(liq === "oil" ? "nookworks.iron_pot.oil" : liq === "water" ? "nookworks.iron_pot.water" : "nookworks.iron_pot.empty",
    String(d.mb), String(capacity(pan)))];
  for (const s of d.items) if (s) parts.push(tr("nookworks.list.separator"), tr("nookworks.iron_pot.item", itemText(s.id), String(s.n)));
  return { rawtext: parts };
}

const allPartOf = (d, r) => d.items.every((s) => !s || partFor(r, s.id) >= 0);

/** Why a heated vessel with liquid and things in it cooks nothing, or null. */
export function stuck(block, d, pan) {
  const liq = liquidOf(d);
  if (count(d) === 0 || !liq || !heated(block) || findTurn(d.items, liq, d.mb, pan)) return null;
  let mayBecome = false;
  let otherTakes = false;
  for (const r of RECIPES) {
    if (r.pan !== pan) continue;
    if (r.liquid === liq && batches(r, d.items, liq, Number.MAX_SAFE_INTEGER, false) > 0)
      return tinted(C_WARN, tr(liq === "water" ? "nookworks.iron_pot.needs_water" : "nookworks.iron_pot.needs_oil", String(r.amount)));
    if (allPartOf(d, r)) {
      mayBecome ||= r.liquid === liq;
      otherTakes ||= r.liquid !== liq;
    }
  }
  if (!mayBecome && otherTakes) return tinted(C_WARN, tr(liq === "water" ? "nookworks.iron_pot.cooks_in_oil" : "nookworks.iron_pot.cooks_in_water"));
  return tinted(C_WARN, tr("nookworks.iron_pot.no_recipe"));
}

/** The rest of Java's readout (Jade, the Wrench), which Bedrock has no place for: shown under the contents. */
function readout(block, d, pan) {
  const lines = [];
  for (const w of d.later) lines.push(tr("nookworks.iron_pot.also_ready", String(w.dish.n), itemText(w.dish.id)));
  const freedKey = d.dish && d.container ? "nookworks.iron_pot.freed.after" : "nookworks.iron_pot.freed";
  for (const f of d.freed)
    if (f.n > 0 && !(d.container && d.dish && f.id === d.container)) lines.push(tinted(C_DIM, tr(freedKey, itemText(f.id), String(f.n))));
  if (d.dish && count(d) > 0) {
    const waiting = [];
    for (const s of d.items) {
      if (!s) continue;
      if (waiting.length) waiting.push(tr("nookworks.list.separator"));
      waiting.push(tr("nookworks.iron_pot.item", itemText(s.id), String(s.n)));
    }
    lines.push(tinted(C_DIM, tr("nookworks.iron_pot.waiting", { rawtext: waiting })));
  }
  const pct = percent(d);
  const hot = heated(block);
  if (pct >= 0) lines.push(tinted(C_GOOD, tr("nookworks.iron_pot.cooking", String(pct))));
  else if ((!d.dish || count(d) > 0) && !hot) {
    if (isCampfire(below(block)) && !state(block, "on_grill")) lines.push(tinted(C_WARN, tr("nookworks.iron_pot.needs_grill")));
    else if (count(d) > 0) lines.push(tinted(C_DIM, tr("nookworks.iron_pot.cold")));
  } else if (count(d) > 0 && !liquidOf(d)) lines.push(tinted(C_WARN, tr("nookworks.iron_pot.dry")));
  return lines;
}

function showContents(block, player, d, pan) {
  const why = stuck(block, d, pan);
  const parts = [describe(d, pan)];
  if (why) parts.push({ text: "  " }, why);
  for (const l of readout(block, d, pan)) parts.push({ text: "\n" }, l);
  actionbar(player, { rawtext: parts });
}

// ---- what goes in by hand
function waterPotion(s) {
  if (s.typeId !== "minecraft:potion") return false;
  try {
    const id = s.getComponent("minecraft:potion")?.potionEffectType?.id;
    return id === "minecraft:water" || id === "water";
  } catch {
    return false;
  }
}
/** What pouring the held thing in adds, or null. */
function pours(s) {
  if (s.typeId === "minecraft:water_bucket" || waterPotion(s)) return "water";
  return s.typeId === "nookworks:vegetable_oil_bucket" || s.typeId === "nookworks:vegetable_oil_bottle" ? "oil" : null;
}
/** What an empty bucket or bottle comes back full of. */
function filled(s, liquid) {
  if (!liquid) return null;
  if (s.typeId === "minecraft:bucket") return liquid === "water" ? "minecraft:water_bucket" : "nookworks:vegetable_oil_bucket";
  if (s.typeId === "minecraft:glass_bottle") return liquid === "water" ? "minecraft:potion" : "nookworks:vegetable_oil_bottle";
  return null;
}
const platedOf = (id) => {
  const v = dataMapLookup(DATA.dataMaps["item/plated"], id);
  return v ? bedrockId(v.plated) : null;
};

function itemOn(block, player, d, pan, h) {
  // a Plate in hand: fried rice and the like are served onto it
  if (d.dish && h.typeId === "nookworks:plate" && platedOf(d.dish.id)) {
    if (cargoOf(h)) return refuse(player, "message.nookworks.plate.taken");
    tookDishes(player, d);
    const plated = platedOf(serve(d).id);
    fillHand(player, new ItemStack(plated, 1));
    if (held(player)?.typeId !== "nookworks:plate") keepHandEmpty(player);
    sound(block, "block.plate.clink", 0.5, 1.0);
    return true;
  }
  // the dish's own container (a bowl, a glass bottle): a serving ladled into it
  if (d.dish && d.container && h.typeId === d.container) {
    const container = d.container;
    tookDishes(player, d);
    const one = serve(d);
    fillHand(player, new ItemStack(one.id, 1));
    if (held(player)?.typeId !== container) keepHandEmpty(player);
    vanilla(block, "bottle.fill", 0.6, 0.8); // Java's iron_pot.serve: the bottle fill at pitch 0.8
    return true;
  }
  const pour = pours(h);
  if (pour && pan && pour === "water") return refuse(player, "nookworks.frying_pan.only_oil");
  if (pour) {
    const bucket = h.typeId.endsWith("_bucket");
    const mB = bucket ? CAPACITY : BOTTLE;
    const why = refusesLiquid(d, pour, mB, pan);
    if (why)
      return refuse(player, why === "dish" ? "nookworks.iron_pot.take_dish_first" : why === "other" ? "nookworks.iron_pot.no_mixing"
        : pan ? "nookworks.frying_pan.no_room" : "nookworks.iron_pot.no_room");
    addLiquid(d, pour, mB, pan);
    fillHand(player, new ItemStack(bucket ? "minecraft:bucket" : "minecraft:glass_bottle", 1));
    vanilla(block, bucket ? "bucket.empty_water" : "bottle.empty", 0.8, pour === "oil" ? 0.8 : 1.0);
    return true;
  }
  const full = filled(h, liquidOf(d));
  if (full) {
    const bucket = h.typeId === "minecraft:bucket";
    const mB = bucket ? CAPACITY : BOTTLE;
    if (!d.dish && d.mb < BOTTLE && percent(d) < 0) {
      // under a bottle's worth left: tipped out
      drainLiquid(d, d.mb);
      say(player, "nookworks.iron_pot.tipped_out");
      vanilla(block, bucket ? "bucket.empty_water" : "bottle.empty", 0.5, 1.2);
      return true;
    }
    if (!drainLiquid(d, mB))
      return refuse(player, d.dish ? "nookworks.iron_pot.take_dish_first" : pan ? "nookworks.frying_pan.too_little" : "nookworks.iron_pot.too_little");
    fillHand(player, new ItemStack(full, 1));
    vanilla(block, bucket ? "bucket.fill_water" : "bottle.fill", 0.8, 1.0);
    return true;
  }
  if (isIngredient(h.typeId, pan)) {
    if (!addIngredient(d, packItem(h), pan))
      return refuse(player, d.dish ? "nookworks.iron_pot.take_dish_first" : pan ? "nookworks.frying_pan.full" : "nookworks.iron_pot.full");
    consumeHeld(player); // a bowl it came in stays with it in the pot until the cooking frees it
    const liq = liquidOf(d);
    const event = liq === "water" ? "block.iron_pot.plop" : liq === "oil" && heated(block) ? "block.iron_pot.sear" : "block.iron_pot.add";
    sound(block, event, 0.6, vary());
    return true;
  }
  if (isIngredient(h.typeId, !pan)) return refuse(player, pan ? "nookworks.frying_pan.goes_in_pot" : "nookworks.iron_pot.goes_in_pan");
  if (/_bucket$/.test(h.typeId) && h.typeId !== "minecraft:bucket")
    return refuse(player, pan ? "nookworks.frying_pan.only_oil" : "nookworks.iron_pot.only_water_or_oil");
  if (isFood(h.typeId)) return refuse(player, pan ? "nookworks.frying_pan.not_an_ingredient" : "nookworks.iron_pot.not_an_ingredient");
  return false;
}

function emptyHand(block, player, d, pan) {
  const out = [];
  if (player.isSneaking) out.push(takeIngredient(d));
  else if (d.dish && !d.container) {
    tookDishes(player, d);
    // every dish done that a hand takes, at once
    for (let n = 0; n <= SLOTS && d.dish && !d.container; n++) out.push(takeDish(d));
    out.push(...takeFreed(d));
  } else if (d.dish) {
    tookDishes(player, d);
    out.push(...serveIntoFreed(d)); // into the bowls the rice came in
  } else out.push(...takeFreed(d));
  const got = out.filter((p) => p && p.n > 0);
  for (const p of got) givePacked(player, p);
  if (got.length) {
    keepHandEmpty(player);
    sound(block, "block.iron_pot.add", 0.45, 1.2);
  } else showContents(block, player, d, pan);
}

export function interactPot({ block, player }) {
  const d = potData(block);
  const pan = block.typeId === PAN;
  const h = held(player);
  if (h) itemOn(block, player, d, pan, h);
  else emptyHand(block, player, d, pan);
  store.save(block);
  if (block.isValid && block.typeId === (pan ? PAN : POT)) showLiquid(block, d, pan);
}

// the water or oil in it at the height of how much there is, a film in the pan (Java's IronPotRenderer): the block's
// liquid parts, chosen by states (tools/behaviors.py); grey water as the mug's, not coloured by what cooks
export function showLiquid(block, d, pan) {
  const what = liquidOf(d);
  setStates(block, pan ? { oil: !!what } : { liquid: what ?? "none", depth: Math.min(4, Math.max(1, Math.ceil((4 * d.mb) / CAPACITY))) });
}

// ---- the Kitchen Tap pours into a vessel under it, by the vessel's own rules
const POT_LIQUID = { water: "water", vegetable_oil: "oil" };
/** Whether `n` mB of fluid `f` would go in now. */
export function vesselTakes(block, f, n) {
  const what = POT_LIQUID[f];
  const pan = block.typeId === PAN;
  if (!what || (pan && what !== "oil")) return false;
  return !refusesLiquid(potData(block), what, n, pan);
}
/** Pours up to `n` mB of `f` in, in Java's 25 mB pours; returns how much went. */
export function pourInto(block, f, n) {
  const what = POT_LIQUID[f];
  const pan = block.typeId === PAN;
  if (!what || (pan && what !== "oil")) return 0;
  const d = potData(block);
  let k = Math.min(n, Math.floor((capacity(pan) - d.mb) / 25) * 25);
  if (k <= 0 || !addLiquid(d, what, k, pan)) return 0;
  d.fromTap = true;
  store.save(block);
  return k;
}

// ---- hoppers and what takes items: ingredients in while no dish waits, bowls the dish lacks; dishes and freed things out
function slotFor(d, p) {
  let empty = -1;
  for (let i = 0; i < SLOTS; i++) {
    const s = d.items[i];
    if (s && sameItem(s, p)) return i;
    if (!s && empty < 0) empty = i;
  }
  return empty;
}
function insert(block, p) {
  const d = potData(block);
  const pan = block.typeId === PAN;
  if (d.dish && d.container && p.id === d.container) {
    const take = Math.min(p.n, bowlsWanted(d));
    if (take > 0) {
      free(d, p.id, take);
      store.save(block);
    }
    return p.n - Math.max(0, take);
  }
  if (d.dish || count(d) >= limit(pan) || !isIngredient(p.id, pan)) return p.n;
  const i = slotFor(d, p);
  if (i < 0) return p.n;
  const take = Math.min(p.n, limit(pan) - count(d));
  if (d.items[i]) d.items[i].n += take;
  else d.items[i] = { ...p, n: take };
  d.settled = 0;
  store.save(block);
  return p.n - take;
}
/** A hopper under it, not locked by redstone: what pulls things out of the block above it. */
export function hopperBelow(block) {
  const b = below(block);
  try {
    return b?.typeId === "minecraft:hopper" && !b.permutation.getState("toggle_bit");
  } catch {
    return false;
  }
}
function handOn(block, d) {
  if (!hopperBelow(block)) return false;
  let moved = false;
  const n = servable(d);
  if (n > 0) {
    const left = deliverBelow(block, { ...d.dish, n }, { noDrop: true });
    const took = n - left;
    if (took > 0) {
      d.dish.n -= took;
      if (d.container) {
        let bowls = took;
        for (const b of d.freed) {
          const used = b.id === d.container ? Math.min(bowls, b.n) : 0;
          b.n -= used;
          bowls -= used;
        }
        d.freed = d.freed.filter((b) => b.n > 0);
      }
      if (d.dish.n <= 0) d.dish = null;
      changed(d);
      moved = true;
    }
  }
  for (const f of [...d.freed]) {
    if (servesInto(d, f)) continue;
    const left = deliverBelow(block, f, { noDrop: true });
    if (left !== f.n) {
      f.n = left;
      moved = true;
    }
  }
  if (moved) d.freed = d.freed.filter((b) => b.n > 0);
  return moved;
}

// ---- the pot on a Grill over a campfire: one block, on_grill
const REPLACEABLE = /^minecraft:(air|short_grass|tall_grass|fern|large_fern|deadbush|snow_layer|vine|glow_lichen|light_block.*)$/;
const overFireGrill = (b) => b?.typeId === GRILL && isCampfire(below(b));
function setVessel(block, type, facing, onGrill, d) {
  block.setPermutation(BlockPermutation.resolve(type, { "minecraft:cardinal_direction": facing, "nookworks:on_grill": onGrill }));
  store.set(block, d);
  showLiquid(block, d, type === PAN);
}
/** A grill under the pot went over a fire, or the pot was set in the block over one: it sits down on the grate. */
export function sitDown(block) {
  const g = below(block);
  if (!overFireGrill(g)) return false;
  const d = potData(block);
  dropGrill(g);
  const type = block.typeId;
  const facing = state(block, "minecraft:cardinal_direction") ?? "north";
  store.remove(block);
  block.setType("minecraft:air");
  store.remove(g);
  setVessel(g, type, facing, true, d);
  return true;
}
/** The campfire under the pot on its grill went: the grill stands back up, the pot goes up onto it. */
export function standUp(block) {
  const d = potData(block);
  const type = block.typeId;
  const facing = state(block, "minecraft:cardinal_direction") ?? "north";
  const up = above(block);
  store.remove(block);
  block.setPermutation(BlockPermutation.resolve(GRILL, { "nookworks:over_fire": false }));
  if (!up || up.location.y >= block.dimension.heightRange.max || up.isLiquid || !REPLACEABLE.test(up.typeId)) {
    // no room above: the pot comes off as an item and its contents spill
    dropPot(block.dimension, block.location, d);
    block.dimension.spawnItem(new ItemStack(type, 1), center(block.location));
    return;
  }
  setVessel(up, type, facing, false, d);
}

export function dropPot(dim, pos, d) {
  dropSlots(dim, pos, [...d.items, d.dish, ...d.later.map((w) => w.dish), ...d.freed].filter(Boolean));
}

function tickPot({ block }) {
  const pan = block.typeId === PAN;
  if (state(block, "on_grill")) {
    if (!isCampfire(below(block))) return standUp(block);
  } else if (overFireGrill(below(block))) return void sitDown(block);
  const d = potData(block);
  const before = JSON.stringify(d);
  pullFromHoppers(block, (p) => p.n - insert(block, p), 1);
  const hot = heated(block);
  if (stepPot(block, d, pan, hot)) ambient(block, d, pan);
  handOn(block, d);
  if (JSON.stringify(d) !== before) store.save(block);
  showLiquid(block, d, pan);
}

// smoke off a pot, a pan or a grill goes through ventilation.js's smoke(): drawn into a Range Hood over it or the
// nearest running Ventilation Fan it is in front of (Java Ventilation.intakeFor / smoke), else rising
const gauss = () => {
  let u = 0;
  while (!u) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
};

// steam off boiling water, spitting oil (Java's client animateTick: on each visit, a puff 1 in 3 / 1 in 2, the boil
// 1 in 8, the fat sizzling 1 in 6)
function ambient(block, d, pan) {
  const visits = visitsIn(block, TICK);
  if (!visits) return;
  const oil = liquidOf(d) === "oil";
  const top = block.location.y + (state(block, "on_grill") ? 7.5 : 6.5) / 16 - (pan ? 4 / 16 : 0);
  let heard = false;
  for (let i = 0; i < visits; i++) {
    if (chance(oil ? 1 / 2 : 1 / 3)) // smoke off the fat, white steam off water (Java: rising at 0.02 / 0.03)
      smoke(block, "minecraft:basic_smoke_particle", { x: block.location.x + 0.5 + gauss() * 0.12, y: top, z: block.location.z + 0.5 + gauss() * 0.12 }, !oil, oil ? 0.02 : 0.03);
    if (!heard && chance(oil ? 1 / 6 : 1 / 8)) {
      heard = true;
      sound(block, oil ? "block.iron_pot.fry" : "block.iron_pot.boil", oil ? 0.5 : 0.4, vary());
    }
  }
}

onBlock(["iron_pot", "frying_pan"], {
  interact: interactPot,
  tick: tickPot,
  place: ({ block }) => {
    potData(block);
    store.save(block);
  },
  placedBy: ({ block, player }) => {
    const g = below(block);
    if (!overFireGrill(g)) return;
    if (grillData(g).slots.some(Boolean)) {
      // food on the grate: the pot does not go down there (clear it first)
      const type = block.typeId;
      store.remove(block);
      block.setType("minecraft:air");
      if (!isCreative(player)) player.getComponent("minecraft:inventory")?.container?.addItem(new ItemStack(type, 1));
      return;
    }
    sitDown(block);
  },
  // broken on its grill, only the pot comes away: the grill stays over the fire
  beforeBreak: ({ block, player }) => {
    if (!state(block, "on_grill")) return false;
    const type = block.typeId;
    const creative = isCreative(player);
    system.run(() => {
      if (!block.isValid || block.typeId !== type) return;
      const d = potData(block);
      dropPot(block.dimension, block.location, d);
      if (!creative) block.dimension.spawnItem(new ItemStack(type, 1), center(block.location));
      store.remove(block);
      block.setPermutation(BlockPermutation.resolve(GRILL, { "nookworks:over_fire": true }));
    });
    return true;
  },
  broken: ({ block, dim }) => {
    const d = store.getKey(store.keyOf(block));
    if (d) dropPot(dim, block.location, normalize(d));
  },
});
acceptors.set(POT, insert);
acceptors.set(PAN, insert);

// ---- Grill: four places, each cooking what a campfire cooks in its time; a piece stays on the grate done
const GRILL_SLOTS = 4;
export function grillData(block) {
  const d = store.get(block, () => ({ slots: new Array(GRILL_SLOTS).fill(null) }));
  if (d.items) {
    // 1.0.3: a list of raw items, cooked ones marked done
    d.slots = new Array(GRILL_SLOTS).fill(null);
    d.items.slice(0, GRILL_SLOTS).forEach((it, i) => {
      d.slots[i] = { id: it.done ? DATA.campfire[it.id]?.[0] ?? it.id : it.id, n: 1, t: it.t ?? 0, done: !!it.done };
    });
    delete d.items;
  }
  if (!Array.isArray(d.slots)) d.slots = new Array(GRILL_SLOTS).fill(null);
  return d;
}
const grillHot = (block) => {
  const b = below(block);
  return litCampfire(b) || (b?.typeId === "minecraft:hopper" && heatsThrough(below(block, 2)));
};
function dropGrill(block) {
  const d = grillData(block);
  dropSlots(block.dimension, block.location, d.slots.filter(Boolean).map((s) => ({ ...s, t: undefined, done: undefined })));
  d.slots = new Array(GRILL_SLOTS).fill(null);
  store.save(block);
}
/** One piece off: the last placed that is done, else the last placed. */
export function grillTake(d) {
  let at = -1;
  for (let i = GRILL_SLOTS - 1; i >= 0; i--) {
    if (!d.slots[i]) continue;
    if (d.slots[i].done) {
      at = i;
      break;
    }
    if (at < 0) at = i;
  }
  if (at < 0) return null;
  const s = d.slots[at];
  d.slots[at] = null;
  const { t, done, ...p } = s;
  return p;
}
export function grillPut(d, p) {
  const i = d.slots.findIndex((s) => !s);
  if (i < 0 || !DATA.campfire[p.id]) return false;
  d.slots[i] = { ...p, n: 1, t: 0, done: false };
  return true;
}
/** One beat of the grate: cold pieces lose 2 a tick, hot ones gain 1; done ones become what they cook into. */
export function stepGrill(d, hot) {
  let any = false;
  for (let i = 0; i < GRILL_SLOTS; i++) {
    const s = d.slots[i];
    if (!s || s.done) continue;
    if (!hot) {
      if (s.t > 0) {
        s.t = Math.max(0, s.t - 2 * TICK);
        any = true;
      }
      continue;
    }
    s.t += TICK;
    any = true;
    const c = DATA.campfire[s.id];
    if (s.t >= (c?.[1] ?? 600)) d.slots[i] = { id: c ? bedrockId(c[0]) : s.id, n: 1, t: 0, done: true };
  }
  return any;
}

onBlock("grill", {
  interact: ({ block, player }) => {
    const d = grillData(block);
    const h = held(player);
    if (h) {
      if (isVessel(h.typeId) && isCampfire(below(block))) {
        // a pot or pan set down on the grate over the fire (not by a player who may not build here)
        if (!mayBuild(player)) return;
        if (d.slots.some(Boolean)) return refuse(player, "nookworks.grill.clear_first");
        const type = h.typeId;
        store.remove(block);
        setVessel(block, type, facingAway(player), true, fresh());
        consumeHeld(player);
        vanilla(block, "block.lantern.place", 1.0, 0.9);
        return;
      }
      if (!DATA.campfire[h.typeId]) return;
      if (!grillPut(d, packItem(h))) return refuse(player, "nookworks.grill.full");
      consumeHeld(player);
      sound(block, grillHot(block) ? "block.iron_pot.sear" : "block.grill.place", 0.5, vary());
      store.save(block);
      return;
    }
    if (!d.slots.some(Boolean)) return;
    const out = [];
    if (player.isSneaking) for (let p; (p = grillTake(d)); ) out.push(p);
    else out.push(grillTake(d));
    for (const p of out) givePacked(player, p);
    sound(block, "block.grill.place", 0.4, 1.3);
    store.save(block);
  },
  tick: ({ block }) => {
    setStates(block, { over_fire: isCampfire(below(block)) });
    const d = grillData(block);
    pullFromHoppers(block, (p) => (grillPut(d, p) ? 1 : 0), 1);
    const hot = grillHot(block);
    let any = stepGrill(d, hot);
    // done pieces only go on into what is under it (Java: a hopper takes out only done ones)
    for (let i = 0; i < GRILL_SLOTS && hopperBelow(block); i++) {
      const s = d.slots[i];
      if (s?.done && deliverBelow(block, { id: s.id, n: 1, name: s.name, lore: s.lore }, { noDrop: true }) === 0) {
        d.slots[i] = null;
        any = true;
      }
    }
    if (hot && d.slots.some((s) => s && !s.done)) {
      // Java's animateTick: on each visit, each piece still cooking smokes 15 in 100 over its place (low on the grate
      // over a fire, at the top standing), and sizzles 1 in 10 of those
      const grate = state(block, "over_fire") ? 0.15 : 1.0;
      let heard = false;
      for (let v = visitsIn(block, TICK); v > 0; v--)
        d.slots.forEach((s, i) => {
          if (!s || s.done || !chance(0.15)) return;
          const l = block.location;
          smoke(block, "minecraft:basic_smoke_particle", { x: l.x + (i % 2 === 0 ? 0.3 : 0.7), y: l.y + grate, z: l.z + (i < 2 ? 0.3 : 0.7) });
          if (!heard && chance(0.1)) {
            heard = true;
            sound(block, "block.grill.sizzle", 0.4, vary());
          }
        });
    }
    if (any) store.save(block);
  },
  broken: ({ block, dim }) => {
    const d = store.getKey(store.keyOf(block));
    if (!d) return;
    const slots = d.slots ?? (d.items ?? []).map((it) => ({ id: it.done ? DATA.campfire[it.id]?.[0] ?? it.id : it.id, n: 1 }));
    dropSlots(dim, block.location, slots.filter(Boolean).map(({ t, done, ...p }) => p));
  },
});
acceptors.set(GRILL, (block, p) => {
  const d = grillData(block);
  let left = p.n;
  while (left > 0 && grillPut(d, { ...p, n: 1 })) left--;
  if (left !== p.n) store.save(block);
  return left;
});

// ---- Electric Stove: heats the pot or pan on it (or on the hopper on it) while that has something to cook
export const STOVE_CAP = 8000;
energy.registerHolder("electric_stove", { cap: STOVE_CAP, in: true, insert: 500 });
/** Whether the vessel at `block` has something to cook (Java's wantsHeat): a dish waiting alone costs nothing. */
export function wantsHeat(block) {
  const d = store.getKey(store.keyOf(block));
  return !!d && plan(normalize(d), block.typeId === PAN).length > 0;
}
export function stepStove(block, d) {
  let v = above(block);
  if (v?.typeId === "minecraft:hopper") v = above(block, 2);
  const wanted = !!v && isVessel(v.typeId) && wantsHeat(v);
  const cost = energy.tuning.energy(10); // FE a tick
  let hot = false;
  if (wanted) {
    if (d.ranDry && d.fe >= cost * 20) d.ranDry = false;
    if (!d.ranDry && d.fe >= cost * TICK) {
      d.fe -= cost * TICK;
      hot = true;
    } else d.ranDry = true;
  }
  d.status = hot ? "running" : wanted ? "no_power" : "idle";
  return hot;
}
// broken, its power goes with its item (Java's held_energy, as every powered block's; lore as a machine's); its Java
// table is not rolled as well
selfDropping.add(STOVE);
/** The stove's item carrying `fe`. */
export function stoveItem(fe) {
  const s = new ItemStack(STOVE, 1);
  if (fe > 0) keepIn(s, JSON.stringify({ fe: Math.floor(fe) }));
  return s;
}
/** The power an item carries. */
export function feIn(stack) {
  try {
    return JSON.parse(keptIn(stack) ?? "{}")?.fe ?? 0;
  } catch {
    return 0;
  }
}
const settingDown = new Map(); // player id -> { fe, t }: read as the click begins (the place event does not say)
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId !== STOVE) return;
  const fe = feIn(e.itemStack);
  if (fe > 0) settingDown.set(e.player.id, { fe, t: system.currentTick });
  else settingDown.delete(e.player.id);
});
onBlock("electric_stove", {
  tick: ({ block }) => {
    const d = energy.data(block);
    const hot = stepStove(block, d);
    if (setStates(block, { lit: hot })) sound(block, "block.switch.click", 0.35, hot ? 1.0 : 0.9);
    store.save(block);
  },
  placedBy: ({ block, player }) => {
    const c = settingDown.get(player.id);
    settingDown.delete(player.id);
    if (!c || system.currentTick - c.t > 1 || block.typeId !== STOVE) return;
    energy.data(block).fe = Math.min(c.fe, STOVE_CAP);
    store.save(block);
  },
  broken: ({ block, dim, player, explosion }) => {
    if (player && isCreative(player)) return; // creative breaks drop nothing
    if (explosion && Math.random() >= 0.5) return; // survives_explosion (lib/loot.js's even chance)
    const d = store.getKey(store.keyOf(block));
    (dim ?? block.dimension).spawnItem(stoveItem(d?.fe ?? 0), center(block.location));
  },
});
