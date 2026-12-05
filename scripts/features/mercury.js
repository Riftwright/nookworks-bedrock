// The mercury chain (docs/spec/liquids.md 1.10-1.12): Sealed Retort, Stirring Tank, Vacuum Distiller and Condenser,
// and their places on the Mercury net (producers push to consumers, then to storage; consumers pull from storage).
// Each pushes what it made before it looks at its work, so redstone stops the work only ("own" redstone).
import { system, world } from "@minecraft/server";
import { defineMachine, putOut, machines, itemText, tuning, payWork } from "../lib/machine.js";
import { TICK } from "../lib/blocks.js";
import { DATA } from "../generated/data.js";
import { dataMapLookup, bedrockId, tagItems } from "../lib/ids.js";
import { roll } from "../lib/loot.js";
import { fill, drain, pushFluid, reach, portsOf, portAccepts, mercuryPush, mercuryTopUp, registerFluidHolder, registerMercuryHolder,
  isTowerCondenser, fluidHolders, orbs, PIPES, MERCURY_RATE, BOTTLE } from "../lib/fluids.js";
import { takeFromSlot, spawnPacked } from "../lib/inv.js";
import { DIRS, OPPOSITE, add, blockAt, posKey, parseKey, tr, chance } from "../lib/util.js";
import { maxStack } from "../lib/store.js";

const dm = (n) => DATA.dataMaps[`item/${n}`];
const T = (n) => tuning.time(n);
const keyOf = (b) => posKey(b.dimension, b.location);
const blockAtKey = (k) => {
  const { dim, pos } = parseKey(k);
  return blockAt(world.getDimension(dim), pos);
};
/** A Java fluid id as a liquid of ours ("nookworks:wood_vinegar" -> "wood_vinegar"). */
const fluidKey = (jid) => ({ liquid_experience: "experience", source: "vegetable_oil" })[jid.split(":").pop()] ?? jid.split(":").pop();
/** Java's flush: what it made waits in its output slots while nothing below takes it (machine.js moves it on). */
const outputWaits = (d, outs) => outs.some((i) => d.slots[i]);
/** Java's order after the stops for room or work: redstone, then power; the ticks paid for go on the progress. */
function payOrStop(ctx, fe) {
  if (!ctx.allowed) return "redstone";
  const paid = payWork(ctx.d, fe);
  if (!paid) return "no_power";
  ctx.d.progress += paid;
  return null;
}
/** Whether a job of max ticks is done this beat; the ticks left over go on to the next. */
function done(d, max) {
  if (d.progress < max) return false;
  d.progress = Math.max(0, Math.min(d.progress - max, max - 1));
  return true;
}

// ---- Sealed Retort: three alike input slots; a charge (a key in the data map and its reagents) -> mercury,
//      byproducts, wood vinegar from logs, a little liquid experience; with nothing to work on it boils piped water
const retorting = () => dm("retorting");
const recipeOf = (id) => dataMapLookup(retorting(), id);
let recipeKeys = null;
/** A name for a data map entry, to know when the work changes (several logs share one entry). */
function recipeName(r) {
  recipeKeys ??= new Map(Object.entries(retorting().values ?? {}).map(([k, v]) => [v, k]));
  return recipeKeys.get(r) ?? "?";
}
const itemSets = new Map();
/** The items an ingredient ("id" or "#tag") names. */
function itemsOf(ing) {
  let s = itemSets.get(ing);
  if (!s) {
    s = ing.startsWith("#") ? tagItems(ing.slice(1)) : new Set([bedrockId(ing)]);
    itemSets.set(ing, s);
  }
  return s;
}
let reagentSet = null;
function isReagent(id) {
  reagentSet ??= new Set(Object.values(retorting().values ?? {}).flatMap((v) => (v.reagents ?? []).flatMap((r) => [...itemsOf(r)])));
  return reagentSet.has(id);
}

/** One charge: a recipe, what it takes from each slot, and what it still lacks. Each need is matched to a slot so that
 *  as few as can be go short; the slots are tried in order (Java's RetortBlockEntity.charge). */
export function charge(recipe, keyId, held) {
  const needs = [keyId, ...(recipe.reagents ?? [])];
  const used = held.map(() => 0);
  const got = needs.map(() => false);
  let best = used.slice(), bestGot = got.slice(), fewest = Infinity;
  const match = (n, short) => {
    if (short >= fewest) return;
    if (n === needs.length) {
      fewest = short;
      best = used.slice();
      bestGot = got.slice();
      return;
    }
    for (let s = 0; s < held.length; s++) {
      if (held[s] && itemsOf(needs[n]).has(held[s].id) && held[s].n > used[s]) {
        used[s]++;
        got[n] = true;
        match(n + 1, short);
        used[s]--;
        got[n] = false;
        if (fewest === 0) return;
      }
    }
    match(n + 1, short + 1);
  };
  match(0, 0);
  return { recipe, key: keyId, used: best, missing: needs.filter((_, i) => !bestGot[i]), size: needs.length };
}
const sorted = (list) => list.sort((a, b) => (!!a.missing.length - !!b.missing.length) ||
  (a.missing.length ? a.missing.length - b.missing.length : b.size - a.size));
/** The charges the held items name, best first: whole ones, the biggest first; then those lacking fewest. */
export function charges(held) {
  const found = [];
  for (const s of held) {
    const r = s && recipeOf(s.id);
    if (!r || found.some((c) => c.recipe === r)) continue;
    found.push(charge(r, s.id, held));
  }
  return sorted(found);
}
/** As charges(); and with no key in the slots, the charges what is in them would go into, each lacking its key. */
function named(held) {
  const found = charges(held);
  const inn = held.filter((s) => s && isReagent(s.id));
  if (found.length || !inn.length) return found;
  for (const [k, r] of Object.entries(retorting().values ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const keyId = k.startsWith("#") ? [...itemsOf(k)][0] : bedrockId(k);
    if (keyId && inn.every((s) => (r.reagents ?? []).some((g) => itemsOf(g).has(s.id)))) found.push(charge(r, keyId, held));
  }
  return sorted(found);
}
/** What charges lack that needs a slot of its own: not more of a thing a slot holds, and one slot for what two want. */
function newSlots(list, held) {
  const wanted = [];
  for (const c of list)
    for (const need of c.missing) {
      const items = itemsOf(need);
      if (held.some((s) => s && items.has(s.id))) continue;
      if (wanted.some((w) => [...items].some((i) => itemsOf(w).has(i)))) continue;
      wanted.push(need);
    }
  return wanted;
}
/** Java's goesWith: may a hopper or pipe put this in? More of what a slot holds, or a key, or something a charge begun
 *  lacks - and only if every charge the slots would then name can still be made whole in the slots left. */
export function goesWith(held, p) {
  let first = -1;
  for (let s = 0; s < held.length; s++) {
    if (!held[s]) first = first < 0 ? s : first;
    else if (held[s].id === p.id) return true;
  }
  if (first < 0) return false;
  if (!recipeOf(p.id) && !newSlots(charges(held), held).some((need) => itemsOf(need).has(p.id))) return false;
  const after = held.slice();
  after[first] = { id: p.id, n: 1 };
  return newSlots(charges(after), after).length <= after.filter((s) => !s).length;
}
/** One kind to a slot; only keys and reagents. */
export function retortTakes(slots, slot, p) {
  if (slot > 2 || (!recipeOf(p.id) && !isReagent(p.id))) return false;
  for (let o = 0; o < 3; o++) if (o !== slot && slots[o]?.id === p.id) return false;
  return true;
}
/** The names of what the best charge still lacks ("Copper Ingot ×2, Zinc Ingot"), as rawtext, or null. */
export function missingNames(held) {
  const c = named(held)[0];
  if (!c || !c.missing.length) return null;
  const counts = new Map();
  for (const need of c.missing) {
    const id = need.startsWith("#") ? [...itemsOf(need)][0] ?? need : bedrockId(need);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const out = [];
  for (const [id, n] of counts) {
    if (out.length) out.push({ translate: "nookworks.list.separator" });
    out.push(id.startsWith("#") ? { text: id } : itemText(id));
    if (n > 1) out.push({ text: ` ×${n}` });
  }
  return { rawtext: out };
}

const retort = defineMachine("retort", {
  slots: 5, inputs: [0, 1, 2], outputs: [3, 4], energy: { cap: 10000, in: true, insert: 500 }, progressMax: () => T(100), keepsContents: true,
  redstone: "own", sound: "block.retort.run",
  tanks: {
    xp: { cap: 1000, gives: true, flow: "out" },
    water: { cap: 4000, accepts: (f) => f === "water", flow: "in" },
    liquid: { cap: 4000, gives: true, flow: "out" },
    mercury: { cap: 4000, gives: true, flow: "out" },
  },
  accepts: (d, p, i, inSlot) => retortTakes(d.slots, i, p) && (inSlot || goesWith(d.slots.slice(0, 3), p)),
  work: (ctx) => retortWork(ctx),
  lines: ({ d }) => {
    if (d.status !== "no_reagent") return [];
    const names = missingNames(d.slots.slice(0, 3));
    return names ? [tr("gui.nookworks.machine.status.no_reagent.detail", names)] : [];
  },
});
function retortWork(ctx) {
  const { block, d } = ctx;
  // what it made goes on whether it works or not
  pushRetort(block, d);
  const held = d.slots.slice(0, 3);
  const c = charges(held)[0] ?? null;
  let recipe = c?.recipe ?? null;
  // with nothing in the slots to cook, piped water is boiled as if it had come in a bucket
  const fromTank = !c && d.tanks.water.n >= 1000 && !!(recipe = recipeOf("minecraft:water_bucket"));
  if (recipe) {
    // the work done belongs to what it was done on
    const working = `${recipeName(recipe)}|${fromTank}`;
    if (d.working && d.working !== working) d.progress = 0;
    d.working = working;
  }
  const blocked = outputWaits(d, [3, 4]) ? "output_blocked"
    : !recipe ? (named(held).length ? "no_reagent" : "idle")
    : 4000 - d.tanks.mercury.n < (recipe.mercury ?? 0) ? "mercury_full"
    : !roomFor(d, recipe) ? "tank_full"
    : !fromTank && c.missing.length ? "no_reagent" : null;
  if (blocked) {
    if (blocked === "idle" || !recipe) d.progress = 0;
    return blocked;
  }
  const stop = payOrStop(ctx, 30);
  if (stop) return stop;
  if (!done(d, T(100))) return "running";
  if (fromTank) drain(d.tanks.water, 1000);
  else for (let s = 0; s < 3; s++) if (c.used[s]) takeFromSlot(d.slots, s, c.used[s]);
  if (recipe.mercury) fill(d.tanks.mercury, 4000, "mercury", recipe.mercury);
  if ((recipe.count ?? 1) > 0 && recipe.byproduct) {
    const id = bedrockId(recipe.byproduct);
    putOut(d, [3, 4], { id, n: Math.min(recipe.count ?? 1, maxStack(id)) });
  }
  if (recipe.remainder && !fromTank) putOut(d, [3, 4], { id: bedrockId(recipe.remainder), n: 1 }); // no bucket came with piped water
  if (recipe.liquid) fill(d.tanks.liquid, 4000, fluidKey(recipe.liquid.id), recipe.liquid.amount);
  keepXp(block, d, recipe.experience ?? 0);
  if (d.tanks.liquid.n > 0) drain(d.tanks.liquid, pushFluid(block, d.tanks.liquid.f, d.tanks.liquid.n));
  return "running";
}
function pushRetort(block, d) {
  if (d.tanks.mercury.n > 0) mercuryPush(block, d.tanks.mercury, MERCURY_RATE);
  // Java's ExperienceBuffer.push: up to 100 mB a tick to each side
  if (d.tanks.xp.n > 0) drain(d.tanks.xp, pushFluid(block, "experience", Math.min(d.tanks.xp.n, 6 * 100 * TICK)));
  if (d.tanks.liquid.n > 0) drain(d.tanks.liquid, pushFluid(block, d.tanks.liquid.f, d.tanks.liquid.n));
}
/** Whether the liquid tank has room for what a charge gives off (and holds nothing else). */
function roomFor(d, recipe) {
  if (!recipe.liquid) return true;
  const t = d.tanks.liquid, f = fluidKey(recipe.liquid.id);
  return (t.n <= 0 || t.f === f) && 4000 - t.n >= recipe.liquid.amount;
}
/** Java's ExperienceBuffer.keep: points as 20 mB each, rounded; what has no room comes out as orbs on top (the part of
 *  a point by chance). */
function keepXp(block, d, points) {
  const mb = Math.round(points * 20);
  const room = Math.min(mb, 1000 - d.tanks.xp.n);
  if (room > 0) fill(d.tanks.xp, 1000, "experience", room);
  const over = mb - Math.max(0, room);
  if (over <= 0) return;
  const pts = Math.floor(over / 20) + (chance((over % 20) / 20) ? 1 : 0);
  const { x, y, z } = block.location;
  if (pts > 0) orbs(block.dimension, { x: x + 0.5, y: y + 1.1, z: z + 0.5 }, pts);
}
/** Whether a Retort gives off a liquid (holds some, or a charge for it is in a slot): a Distiller's water is kept from it. */
function givesOffLiquid(d) {
  if (d.tanks.liquid.n > 0) return true;
  return d.slots.slice(0, 3).some((s) => s && recipeOf(s.id)?.liquid);
}
// pipes see its experience and liquid (drawn) and its water (filled); its mercury is on the Mercury net
registerFluidHolder("retort", (b) => {
  const d = retort.data(b);
  return [
    { tank: d.tanks.xp, cap: 1000, accepts: () => false, gives: true },
    { tank: d.tanks.water, cap: 4000, accepts: (f) => f === "water", gives: false },
    { tank: d.tanks.liquid, cap: 4000, accepts: () => false, gives: true },
  ];
});
registerMercuryHolder("retort", (b) => ({ tank: retort.data(b).tanks.mercury, cap: 4000, role: "producer" }));

// ---- Stirring Tank: biodiesel (methanol + caustic soda + oil), mud, amalgam; 20 FE/t, 80 t. Biodiesel goes out of
//      the top only (a Copper Tank above takes it as its whole column), unless liquid has come in through the top.
const METHANOL_ID = "nookworks:methanol";
// vanilla's #minecraft:convertable_to_mud (a block tag; not in the converted item tags)
const MUD_FROM = new Set(["minecraft:dirt", "minecraft:coarse_dirt", "minecraft:rooted_dirt"]);
const OIL_PER_BATCH = 250;
const WATER_PER_MUD = 250;
const makingBiodiesel = (d) => d.slots[0]?.id === METHANOL_ID || fromMethanolTank(d);
const fromMethanolTank = (d) => !d.slots[0] && d.tanks.methanol.n > 0;
const makingMud = (d) => !!d.slots[0] && MUD_FROM.has(d.slots[0].id);
const stirring = defineMachine("stirring_tank", {
  slots: 3, inputs: [0, 1], outputs: [2], energy: { cap: 10000, in: true, insert: 500 }, progressMax: () => T(80), keepsContents: true,
  keeps: ["catalyst"], redstone: "own", sound: "block.stirring_tank.run",
  tanks: {
    water: { cap: 4000, accepts: (f) => f === "water", flow: "in" },
    biodiesel: { cap: 1000, gives: true, flow: "up" },
    oil: { cap: 4000, accepts: (f) => f === "vegetable_oil", flow: "in" },
    methanol: { cap: 4000, accepts: (f) => f === "methanol", flow: "in" },
    mercury: { cap: 4000, accepts: (f) => f === "mercury", flow: "in" },
  },
  accepts: (d, p, i) =>
    i === 0 ? !!dataMapLookup(dm("amalgamation"), p.id) || p.id === METHANOL_ID || MUD_FROM.has(p.id) : p.id === "nookworks:caustic_soda",
  work: (ctx) => stirWork(ctx),
  lines: ({ d }) =>
    d.status === "low_oil" ? [tr("gui.nookworks.machine.status.low_oil.detail", OIL_PER_BATCH)]
    : d.status === "low_methanol" ? [tr("gui.nookworks.machine.status.low_methanol.detail", BOTTLE)] : [],
});
function stirWork(ctx) {
  const { block, d } = ctx;
  pushBiodiesel(block, d);
  if (makingBiodiesel(d)) return stirBiodiesel(ctx);
  if (makingMud(d)) return stirMud(ctx);
  const am = d.slots[0] ? dataMapLookup(dm("amalgamation"), d.slots[0].id) : null;
  // kept at least half full - and as full as the charge in it needs
  mercuryTopUp(block, d.tanks.mercury, 4000, Math.max(2000, am?.mercury ?? 0));
  const blocked = outputWaits(d, [2]) ? "output_blocked" : !am ? "idle" : d.tanks.mercury.n < am.mercury ? "no_mercury" : null;
  if (blocked) {
    if (blocked === "idle" || !am) d.progress = 0;
    return blocked;
  }
  const stop = payOrStop(ctx, 20);
  if (stop) return stop;
  if (!done(d, T(80))) return "running";
  takeFromSlot(d.slots, 0, 1);
  drain(d.tanks.mercury, am.mercury);
  putOut(d, 2, { id: bedrockId(am.result), n: am.count ?? 1 });
  return "running";
}
function stirBiodiesel(ctx) {
  const { d } = ctx;
  const piped = fromMethanolTank(d);
  const blocked = outputWaits(d, [2]) ? "output_blocked"
    : piped && d.tanks.methanol.n < BOTTLE ? "low_methanol"
    : !(d.catalyst > 0) && d.slots[1]?.id !== "nookworks:caustic_soda" ? "no_reagent"
    : d.tanks.oil.n < OIL_PER_BATCH ? "low_oil"
    : 1000 - d.tanks.biodiesel.n < OIL_PER_BATCH ? "tank_full" : null;
  if (blocked) {
    if (blocked === "low_oil" || blocked === "low_methanol") d.progress = 0;
    return blocked;
  }
  const stop = payOrStop(ctx, 20);
  if (stop) return stop;
  if (!done(d, T(80))) return "running";
  if (piped) drain(d.tanks.methanol, BOTTLE);
  else takeFromSlot(d.slots, 0, 1);
  if (d.catalyst > 0) d.catalyst--;
  else {
    takeFromSlot(d.slots, 1, 1);
    d.catalyst = 3; // a caustic soda serves four batches
  }
  drain(d.tanks.oil, OIL_PER_BATCH);
  fill(d.tanks.biodiesel, 1000, "biodiesel", OIL_PER_BATCH);
  if (!piped) putOut(d, 2, { id: "minecraft:glass_bottle", n: 1 }); // the methanol's bottle
  return "running";
}
function stirMud(ctx) {
  const { d } = ctx;
  const blocked = outputWaits(d, [2]) ? "output_blocked" : d.tanks.water.n < WATER_PER_MUD ? "low_water" : null;
  if (blocked) return blocked;
  const stop = payOrStop(ctx, 20);
  if (stop) return stop;
  if (!done(d, T(80))) return "running";
  takeFromSlot(d.slots, 0, 1);
  drain(d.tanks.water, WATER_PER_MUD);
  putOut(d, 2, { id: "minecraft:mud", n: 1 });
  return "running";
}
/** Out of the top, into a pipe or tank that takes biodiesel; not while the top is a feed. */
function pushBiodiesel(block, d) {
  const above = blockAt(block.dimension, add(block.location, DIRS.up));
  // the feed above is gone: the top is free to send out again
  if (d.topFeeds && above && !(PIPES.has(above.typeId) || fluidHolders.has(above.typeId))) d.topFeeds = false;
  if (d.tanks.biodiesel.n <= 0 || d.topFeeds) return;
  drain(d.tanks.biodiesel, pushFluid(block, "biodiesel", d.tanks.biodiesel.n, { faces: ["up"], whole: true }));
}
registerFluidHolder("stirring_tank", (b) => {
  const d = stirring.data(b);
  // what comes in through the top marks the top as a feed: biodiesel is not sent up a line that brings liquid in
  const input = (t, f0) => ({ tank: d.tanks[t], cap: 4000, accepts: (f) => f === f0, gives: false,
    insert: (f, n, face) => {
      const k = fill(d.tanks[t], 4000, f, n);
      if (k > 0 && face === "up") d.topFeeds = true;
      return k;
    } });
  return [input("water", "water"), input("oil", "vegetable_oil"), input("methanol", "methanol"),
    // drawn only from the top
    { tank: d.tanks.biodiesel, cap: 1000, accepts: () => false, gives: (face) => !face || face === "up" }];
});
registerMercuryHolder("stirring_tank", (b) => {
  const d = stirring.data(b);
  // it takes no mercury while it makes biodiesel or mud
  return { tank: d.tanks.mercury, cap: 4000, role: "consumer", takes: () => !makingBiodiesel(d) && !makingMud(d) };
});
// the Electrolytic Cell (machines.js) uses mercury too
registerMercuryHolder("electrolytic_cell", (b) => {
  const d = machines.get("nookworks:electrolytic_cell")?.data(b);
  return d?.tanks?.mercury ? { tank: d.tanks.mercury, cap: 4000, role: "consumer" } : null;
});

// ---- Vacuum Distiller: runs only as a tower (2 Distillation Columns and a Condenser on top); 60 FE/t, 120 t.
//      Wood vinegar (piped, a bucket, or bottles/buckets in the charge slot) -> 250 mB methanol + 750 mB water a run.
//      Methanol and mercury leave at the Condenser, into pipes only; water out of its own sides and bottom, never back
//      up a line wood vinegar came in by, nor to a Retort that may still be making wood vinegar.
const SIDES5 = ["north", "east", "south", "west", "down"];
const TOP5 = ["north", "east", "south", "west", "up"];
const WOOD_VINEGAR_RUN = 1000;
function towerOk(block) {
  const at = (i) => blockAt(block.dimension, add(block.location, DIRS.up, i))?.typeId;
  return at(1) === "nookworks:distillation_column" && at(2) === "nookworks:distillation_column" && at(3) === "nookworks:condenser";
}
const pouredAmount = (id) => (id === "nookworks:wood_vinegar_bucket" ? 1000 : id === "nookworks:wood_vinegar" ? BOTTLE : 0);
/** The methanol one run makes, in mB (its bonus counted in, so there is always room for it). */
const methanolMade = (r) => (r.result && bedrockId(r.result) === METHANOL_ID ? ((r.count ?? 1) + ((r.bonus_chance ?? 0) > 0 ? r.bonus ?? 0 : 0)) * BOTTLE : 0);
const distiller = defineMachine("distiller", {
  slots: 5, inputs: [0], outputs: [1, 2, 3, 4], energy: { cap: 20000, in: true, insert: 500 }, progressMax: () => T(120), keepsContents: true,
  redstone: "own", sound: "block.distiller.run",
  tanks: {
    methanol: { cap: 1000, gives: true, flow: "out" },
    wood_vinegar: { cap: 4000, accepts: (f) => f === "wood_vinegar", flow: "in" },
    water: { cap: 1000, gives: true, flow: "out", hand: false }, // no gauge in Java
    mercury: { cap: 4000, gives: true, flow: "out" },
  },
  accepts: (d, p) => pouredAmount(p.id) > 0 || !!dataMapLookup(dm("distillation"), p.id),
  work: (ctx) => {
    const { d } = ctx;
    const wv = d.tanks.wood_vinegar;
    // wood vinegar that rose with no pipe side noted came by hand
    if (wv.n > (d.wvSeen ?? wv.n) && !Object.keys(d.came ?? {}).length) d.pouredByHand = true;
    const status = distil(ctx);
    d.wvSeen = wv.n;
    return status;
  },
});
function distil(ctx) {
  const { block, d } = ctx;
  const formed = towerOk(block);
  const top = blockAt(block.dimension, add(block.location, DIRS.up, 3));
  if (formed && d.tanks.mercury.n > 0) mercuryPush(top, d.tanks.mercury, MERCURY_RATE, { pipesOnly: true });
  if (formed && d.tanks.methanol.n > 0) pushMethanol(block, top, d);
  lookAtSides(block, d);
  if (d.tanks.water.n > 0) {
    const open = SIDES5.filter((s) => !d.waterShut?.[s] && d.waterLine?.[s]);
    if (open.length) drain(d.tanks.water, pushFluid(block, "water", d.tanks.water.n, { faces: open }));
  }
  pourIn(d);
  const s = d.slots[0];
  const pouring = !!s && pouredAmount(s.id) > 0;
  let recipe = pouring || !s ? null : dataMapLookup(dm("distillation"), s.id);
  // with nothing else in the charge slot (or a bottle there waiting for room in the tank), the tank's wood vinegar
  const fromTank = !recipe && (!s || pouring) && d.tanks.wood_vinegar.n >= WOOD_VINEGAR_RUN
    && !!(recipe = dataMapLookup(dm("distillation"), "nookworks:wood_vinegar"));
  if (recipe && fromTank !== !!d.fromTank) {
    d.progress = 0; // the work done belongs to what it was done on
    d.fromTank = fromTank;
  }
  const blocked = !formed ? "incomplete"
    : outputWaits(d, [1, 2, 3, 4]) ? "output_blocked"
    : !recipe ? "idle"
    : 4000 - d.tanks.mercury.n < (recipe.mercury_returned ?? 0) ? "mercury_full"
    : 1000 - d.tanks.methanol.n < methanolMade(recipe) ? "tank_full" : null;
  if (blocked) {
    if (blocked === "idle" || !recipe) d.progress = 0;
    return blocked;
  }
  const stop = payOrStop(ctx, 60);
  if (stop) return stop;
  if (!done(d, T(120))) return "running";
  if (fromTank) {
    drain(d.tanks.wood_vinegar, WOOD_VINEGAR_RUN);
    leaveWater(block, d, WOOD_VINEGAR_RUN - methanolMade(recipe));
  } else takeFromSlot(d.slots, 0, 1);
  if (recipe.mercury_returned) fill(d.tanks.mercury, 4000, "mercury", recipe.mercury_returned);
  const methanolResult = methanolMade(recipe) > 0;
  for (const o of products(recipe)) {
    if (methanolResult && o.id === METHANOL_ID) {
      // the methanol goes into its tank as the liquid it is: nothing is bottled by the machine
      fill(d.tanks.methanol, 1000, "methanol", Math.min(1000 - d.tanks.methanol.n, o.n * BOTTLE));
      continue;
    }
    const left = putOut(d, [1, 2, 3, 4], o);
    if (left > 0) {
      const { x, y, z } = block.location;
      spawnPacked(block.dimension, { x: x + 0.5, y: y + 1, z: z + 0.5 }, { ...o, n: left });
    }
  }
  if (formed && d.tanks.methanol.n > 0) pushMethanol(block, top, d);
  return "running";
}
function products(recipe) {
  const out = [];
  if (recipe.result) {
    const id = bedrockId(recipe.result);
    out.push({ id, n: Math.min((recipe.count ?? 1) + (chance(recipe.bonus_chance ?? 0) ? recipe.bonus ?? 0 : 0), maxStack(id)) });
  } else if (recipe.loot_table) out.push(...roll(recipe.loot_table));
  if (chance(recipe.velarium_chance ?? 0)) out.push({ id: "nookworks:velarium_nugget", n: 1 });
  return out;
}
/** Bottles and buckets of wood vinegar in the charge slot are poured into its tank when there is room; the empty one
 *  goes to the outputs (and waits for room there, as a product would). */
function pourIn(d) {
  const s = d.slots[0];
  const n = s ? pouredAmount(s.id) : 0;
  if (!n || 4000 - d.tanks.wood_vinegar.n < n) return;
  const empty = { id: s.id.endsWith("_bucket") ? "minecraft:bucket" : "minecraft:glass_bottle", n: 1 };
  if (putOut(d, [1, 2, 3, 4], empty) > 0) return;
  takeFromSlot(d.slots, 0, 1);
  fill(d.tanks.wood_vinegar, 4000, "wood_vinegar", n);
  d.pouredByHand = true;
}
/** What a run gives off as water: into its 1,000 mB tank; the rest is let off as steam at the Condenser. */
function leaveWater(block, d, amount) {
  if (amount <= 0) return;
  const room = 1000 - d.tanks.water.n;
  fill(d.tanks.water, 1000, "water", Math.min(room, amount));
  if (amount > room) {
    const { x, y, z } = block.location;
    try {
      block.dimension.spawnParticle("minecraft:water_evaporation_bucket_emitter", { x: x + 0.5, y: y + 3 + 1.1, z: z + 0.5 });
    } catch {}
  }
}
/** Methanol out of the Condenser's sides and top into pipes only, never into a line that also reaches the base (a
 *  wood vinegar or water line, which methanol would plug); asked once a second. */
function pushMethanol(block, top, d) {
  const now = system.currentTick;
  if (!d.toBase || now - (d.toBaseAt ?? 0) >= 20 || now < d.toBaseAt) {
    d.toBaseAt = now;
    d.toBase = {};
    const base = keyOf(block);
    for (const side of TOP5) {
      const nb = blockAt(top.dimension, add(top.location, DIRS[side]));
      d.toBase[side] = !!nb && PIPES.has(nb.typeId) && reach(top, "copper", { faces: [side], pipesOnly: true, throughShut: true }).ends.some((e) => e.k === base);
    }
  }
  const open = TOP5.filter((s) => !d.toBase[s]);
  if (open.length) drain(d.tanks.methanol, pushFluid(top, "methanol", d.tanks.methanol.n, { faces: open, pipesOnly: true }));
}
/** May a Retort have water: it makes no wood vinegar and is under half full of water. */
function mayWater(rb) {
  const d = retort.data(rb);
  return !givesOffLiquid(d) && d.tanks.water.n < 2000;
}
/** Java's lookAtSides, once a second: which sides may give water (docs/spec/liquids.md 1.11). A side wood vinegar came
 *  in by is a feed: its line (what it reached then) gets no water, until for half a minute it reaches none of that. */
function lookAtSides(block, d) {
  const now = system.currentTick;
  const came = Object.keys(d.came ?? {}).length > 0;
  const wanted = came || d.tanks.water.n > 0;
  const first = d.shutAt === undefined;
  const due = first || now - d.shutAt >= 20 || now < d.shutAt;
  if (!due && !(d.stale && wanted)) return;
  d.shutAt = now;
  if (!wanted && !first) {
    d.stale = true;
    d.waterLine = {};
    return;
  }
  d.stale = false;
  d.feeds ??= {};
  d.against ??= {};
  d.missed ??= {};
  d.came ??= {};
  const lines = {};
  for (const side of SIDES5) {
    const nb = blockAt(block.dimension, add(block.location, DIRS[side]));
    if (!nb) continue;
    if (PIPES.has(nb.typeId)) lines[side] = reach(block, "copper", { faces: [side], pipesOnly: true, throughShut: true });
    else {
      if (d.against[side] && d.against[side] !== nb.typeId && !nb.isAir && d.feeds[side]) delete d.feeds[side]; // another block: a new line
      lines[side] = { ends: fluidHolders.has(nb.typeId) ? [{ k: keyOf(nb), face: OPPOSITE[side] }] : [], whole: true };
    }
    if (!nb.isAir) d.against[side] = nb.typeId;
  }
  delete d.came.up;
  for (const side of SIDES5) {
    const line = lines[side];
    if (d.came[side] && line?.whole) {
      delete d.came[side];
      d.feeds[side] = line.ends.map((e) => e.k).filter((k) => blockAtKey(k)?.typeId !== "nookworks:distiller").slice(0, 32);
      d.missed[side] = 0;
      d.pouredByHand = false;
    }
    const fed = d.feeds[side];
    if (fed && line?.whole) {
      if (fed.some((k) => line.ends.some((e) => e.k === k))) d.missed[side] = 0;
      else if ((d.missed[side] = (d.missed[side] ?? 0) + 1) >= 30) {
        delete d.feeds[side]; // its line has reached none of what it fed from for half a minute
        d.missed[side] = 0;
      }
    }
  }
  const fedFrom = new Set(Object.values(d.feeds).flat());
  // not knowing yet where its wood vinegar comes from, no Retort gets water
  const unsure = !Object.keys(d.feeds).length && !d.pouredByHand;
  d.waterShut = {};
  d.waterLine = {};
  for (const side of SIDES5) {
    const line = lines[side];
    if (!line || !line.whole) {
      d.waterShut[side] = true;
      continue;
    }
    const shut = !!d.feeds[side] || line.ends.some((e) => {
      if (fedFrom.has(e.k)) return true;
      const b = blockAtKey(e.k);
      return b?.typeId === "nookworks:retort" && (unsure || !mayWater(b));
    });
    d.waterShut[side] = shut;
    // and only toward something that takes water
    d.waterLine[side] = !shut && line.ends.some((e) => {
      const b = blockAtKey(e.k);
      return !!b && portsOf(b, e.face).some((p) => portAccepts(p, "water", e.face) &&
        (p.room ? p.room("water") > 0 : !!p.tank && (!p.tank.f || p.tank.n <= 0 || p.tank.f === "water") && p.tank.n < p.cap));
    });
  }
}
registerFluidHolder("distiller", (b) => {
  const d = distiller.data(b);
  return [
    // water is let out only by the sides that may give it (another's pulling pipe too)
    { tank: d.tanks.water, cap: 1000, accepts: () => false, gives: (face) => !!face && face !== "up" && !d.waterShut?.[face] },
    { tank: d.tanks.wood_vinegar, cap: 4000, accepts: (f) => f === "wood_vinegar", gives: false,
      insert: (f, n, face) => {
        const k = fill(d.tanks.wood_vinegar, 4000, f, n);
        if (k > 0 && face) (d.came ??= {})[face] = true;
        return k;
      } },
  ];
});
registerMercuryHolder("distiller", (b) => ({ tank: distiller.data(b).tanks.mercury, cap: 4000, role: "producer" }));
// the Condenser of a whole tower: its Distiller's methanol, to draw (never from below)
registerFluidHolder("condenser", (b, face) => {
  if (face === "down" || !isTowerCondenser(b)) return [];
  const base = blockAt(b.dimension, add(b.location, DIRS.down, 3));
  return [{ tank: distiller.data(base).tanks.methanol, cap: 1000, accepts: () => false, gives: true }];
});
