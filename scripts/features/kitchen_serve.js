// Serving (Java's Serving, PlateBlock, TrayBlock, PlacedBowlsBlock): the Plate (one kind of food, as many as the
// serving table lets, or a dish on its own plate), the Wooden Tray (lots packed into the board's quarters, plates
// among them, bread dough rising) and bowls set down on a table, with the sneak-click that sets a bowl or a dish on its
// plate down on top of a block. A lifted Plate or Tray carries what was on it (kitchen_util's cargo).
import { BlockPermutation, ItemStack, system, world } from "@minecraft/server";
import { onBlock } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { packItem, unpackItem, sameItem } from "../lib/store.js";
import { DATA } from "../generated/data.js";
import { bedrockId, tagItems } from "../lib/ids.js";
import { DIRS, held, setHeld, give, consumeHeld, isCreative, actionbar, tr, safe } from "../lib/util.js";
import { acceptors, pullFromHoppers, deliverBelow, dropSlots } from "../lib/inv.js";
import { itemText } from "../lib/machine.js";
import { refuse, sound, keepHandEmpty, givePacked, mayBuild, facingAway, cargoOf, setCargo, carried, CCW, hitLocal, standsOn,
  replaceable, isFood } from "./kitchen_util.js";
import { hopperBelow } from "./kitchen_pot.js";
import { isTied } from "./tied_loads.js";

export const PLATE = "nookworks:plate";
export const TRAY = "nookworks:wooden_tray";
export const BOWLS = "nookworks:placed_bowls";
const DOUGH = "nookworks:bread_dough";
const RISEN = "nookworks:risen_dough";
export const TRAY_SLOTS = 4;
export const RISE_TICKS = 3600;
const MAX_BOWLS = 2;
const now = () => world.getAbsoluteTime();

// ---- the serving table (nookworks:serving; anything not listed: plate 1, tray 1, a quarter of a board)
const QUARTERS = { quarter: 1, half: 2, whole: 4 };
const SERVING = new Map();
for (const [k, v] of Object.entries(DATA.dataMaps["item/serving"]?.values ?? {})) {
  if (k.startsWith("#")) for (const id of tagItems(k.slice(1))) SERVING.set(id, v);
}
for (const [k, v] of Object.entries(DATA.dataMaps["item/serving"]?.values ?? {})) if (!k.startsWith("#")) SERVING.set(bedrockId(k), v);
export function serving(id) {
  const v = SERVING.get(id) ?? {};
  return { plate: v.plate ?? 1, tray: v.tray ?? 1, quarters: QUARTERS[v.room ?? "quarter"] ?? 1 };
}

const BOWL_DISHES = tagItems("nookworks:bowl_dishes");
const SERVED_ON_PLATES = tagItems("nookworks:served_on_plates");
const GOES_ON_PLATES = tagItems("nookworks:goes_on_plates");
const GOES_ON_TRAYS = tagItems("nookworks:goes_on_trays");
const BOTTLE_LOOK = new Set(Object.keys(DATA.dataMaps["item/placed_bottle"]?.values ?? {}).map(bedrockId));
const PLATED = new Map(Object.entries(DATA.dataMaps["item/plated"]?.values ?? {}).map(([k, v]) => [bedrockId(k), bedrockId(v.plated)]));
const PLATED_DISHES = new Set(PLATED.values());

export { isFood };
export const inBowl = (id) => BOWL_DISHES.has(id);
export const isPlated = (id) => PLATED_DISHES.has(id);
export const platedOf = (id) => PLATED.get(id) ?? null;
export const setsDownAsBowl = (id) => inBowl(id) || id === "minecraft:bowl";
const wantsPlate = (id) => SERVED_ON_PLATES.has(id);
/** PlateBlockEntity.fits: food (or a cake), not a bottle stood up as one, not a dish in a bowl. */
export const plateFits = (id) => (isFood(id) || GOES_ON_PLATES.has(id)) && !BOTTLE_LOOK.has(id) && !inBowl(id);
/** TrayBlockEntity.fits: food not stood up as a bottle, the board's own things (dough, cake), or a Plate. */
export const trayFits = (id) => (isFood(id) && !BOTTLE_LOOK.has(id)) || GOES_ON_TRAYS.has(id) || id === PLATE;
/** Java's isSameItemSameComponents. */
const same = (a, b) => !!a && !!b && sameItem(a, b) && JSON.stringify(a.lore ?? null) === JSON.stringify(b.lore ?? null)
  && JSON.stringify(a.food ?? null) === JSON.stringify(b.food ?? null);
const one = (h) => ({ ...packItem(h), n: 1 });
const named = (p) => (p.n > 1 ? tr("nookworks.iron_pot.item", itemText(p.id), p.n) : itemText(p.id));

/** The stack a lot is (a Plate with what is on it). */
export function stackOf(p) {
  if (!p) return undefined;
  const { food, ...rest } = p;
  const s = unpackItem(rest);
  if (s && food) setCargo(s, [food]);
  return s;
}
/** A held thing as one lot's worth (a laden Plate: its food with it). */
function lotOf(h) {
  const p = one(h);
  if (h.typeId === PLATE) {
    delete p.lore;
    const c = cargoOf(h)?.[0];
    if (c) p.food = { id: c.id, n: c.n };
  }
  return p;
}
const giveLot = (player, p) => {
  const s = stackOf(p);
  if (s) give(player, s);
};

function up(b) {
  try {
    return b.above();
  } catch {
    return undefined;
  }
}
/** Our block gone with no drops (lifted, emptied). */
function clear(block) {
  store.remove(block);
  block.setType("minecraft:air");
}
/** Sets one of our small blocks, with whatever of these states it has. */
function setBlock(block, type, states) {
  let perm;
  try {
    perm = BlockPermutation.resolve(type, states);
  } catch {
    perm = BlockPermutation.resolve(type);
    for (const [k, v] of Object.entries(states)) {
      try {
        perm = perm.withState(k, v);
      } catch {}
    }
  }
  block.setPermutation(perm);
}
/** Set down where nothing holds it up: taken back, the item to the player (not used up in creative). */
function refused(block, player, item) {
  clear(block);
  if (!isCreative(player) && item) give(player, item);
}

// ================================================================== Plate
export function plateData(block) {
  const d = store.get(block, () => ({ food: null }));
  if (d.items) {
    // 1.0.3: one food in a list
    const it = d.items[0];
    d.food = it ? { id: it.id, n: 1 } : null;
    delete d.items;
  }
  if (d.food === undefined) d.food = null;
  return d;
}
/** PlateBlockEntity.takes: onto an empty plate, or beside more of the same while there is room. */
export function plateTakes(food, p) {
  if (!plateFits(p.id)) return false;
  return !food || (!isPlated(food.id) && same(food, p) && food.n < serving(p.id).plate);
}
/** Plating.plateTakes: a Plate on a tray, which takes no dish on its own plate. */
const lotPlateTakes = (on, p) => plateFits(p.id) && !isPlated(p.id) && (!on || (same(on, p) && on.n < serving(p.id).plate));
const plateFull = (food) => !!food && (isPlated(food.id) || food.n >= serving(food.id).plate);

function showPlate(player, d) {
  if (d.food) actionbar(player, named(d.food));
}

/** What a held item does on a plate; false: used as on any block. */
function plateItemOn(block, player, d, h) {
  const id = h.typeId;
  if (inBowl(id)) {
    const plated = platedOf(id);
    if (!plated || d.food) {
      // a soup stays in its bowl; a bowl goes on no plate
      refuse(player, plated ? "message.nookworks.plate.taken" : "message.nookworks.plate.bowl");
      return true;
    }
    consumeHeld(player);
    d.food = { id: plated, n: 1 };
    give(player, new ItemStack("minecraft:bowl", 1)); // the bowl it came in (Plating.emptied)
    sound(block, "block.plate.clink", 0.5, 1.0);
    return true;
  }
  if (isPlated(id)) {
    if (d.food) return false;
    d.food = one(h);
    consumeHeld(player);
    give(player, new ItemStack(PLATE, 1)); // the plate it came on: this one is its plate now
    sound(block, "block.plate.clink", 0.5, 1.12);
    return true;
  }
  if (!plateFits(id)) return false;
  const p = one(h);
  if (!plateTakes(d.food, p)) {
    if (!plateFull(d.food) || !same(d.food, p)) return false; // another food on a plate already served
    refuse(player, "message.nookworks.plate.full");
    return true;
  }
  if (d.food) d.food.n++;
  else d.food = p;
  consumeHeld(player);
  sound(block, "block.plate.clink", 0.5, 1.12);
  return true;
}

function plateEmptyHand(block, player, d) {
  if (!d.food) return;
  let off;
  if (isPlated(d.food.id)) {
    off = d.food; // the dish goes with its plate
    clear(block);
  } else if (player.isSneaking) {
    if (!mayBuild(player)) return;
    const lifted = setCargo(new ItemStack(PLATE, 1), [{ id: d.food.id, n: d.food.n }]);
    clear(block);
    setHeld(player, lifted);
    sound(block, "block.plate.clink", 0.45, 0.88);
    return;
  } else {
    off = { ...d.food, n: 1 };
    d.food.n--;
    if (d.food.n <= 0) d.food = null;
    store.save(block);
  }
  givePacked(player, off);
  keepHandEmpty(player);
  sound(block, "block.plate.clink", 0.35, 1.25);
  if (block.typeId === PLATE) showPlate(player, d);
}

function dropPlate(block, dim, d, withPlate) {
  const food = d?.food ?? (d?.items?.[0] ? { id: d.items[0].id, n: 1 } : null);
  if (food) dropSlots(dim, block.location, [food]);
  if (withPlate && !(food && isPlated(food.id))) dropSlots(dim, block.location, [{ id: PLATE, n: 1 }]);
}

onBlock("plate", {
  interact: ({ block, player }) => {
    const d = plateData(block);
    const h = held(player);
    if (!h) return plateEmptyHand(block, player, d);
    if (plateItemOn(block, player, d, h) && block.typeId === PLATE) {
      store.save(block);
      showPlate(player, d);
    }
  },
  placedBy: ({ block, player }) => {
    const cargo = carried(player, PLATE);
    if (!standsOn(block, true)) return refused(block, player, setCargo(new ItemStack(PLATE, 1), cargo ?? []));
    if (!cargo?.[0]) return;
    plateData(block).food = { id: cargo[0].id, n: cargo[0].n }; // set down laden: the food is on it again
    store.save(block);
  },
  // what holds it up went: it comes off, with its food
  tick: ({ block }) => {
    if (standsOn(block)) return;
    dropPlate(block, block.dimension, plateData(block), true);
    clear(block);
  },
  // the Plate item drops here (its loot is empty), unless the plate belongs to a dish on it
  broken: ({ block, dim, player }) => {
    dropPlate(block, dim, store.getKey(store.keyOf(block)), !(player && isCreative(player)));
  },
});

/** PlateBlock.setDown: a dish on its plate set down on top of `clicked` (sneak, top face); where, or null. */
export function platePlaceFor(clicked, face) {
  if (face !== "Up") return null;
  const at = up(clicked);
  if (!replaceable(at)) return null;
  return standsOn(at, true) ? at : null;
}
export function setDownPlate(clicked, face, player) {
  const at = platePlaceFor(clicked, face);
  const h = held(player);
  if (!at || !h || !isPlated(h.typeId)) return false;
  setBlock(at, PLATE, { "minecraft:cardinal_direction": facingAway(player) });
  store.set(at, { food: one(h) });
  consumeHeld(player);
  sound(at, "block.plate.clink", 0.5, 1.06);
  return true;
}

// ================================================================== Wooden Tray
export function trayData(block) {
  const d = store.get(block, () => ({ slots: new Array(TRAY_SLOTS).fill(null), rises: new Array(TRAY_SLOTS).fill(0) }));
  if (d.items) {
    // 1.0.3: single things, dough timed from when it went on (an old tray holding more than packs keeps it)
    d.slots = new Array(TRAY_SLOTS).fill(null);
    d.rises = new Array(TRAY_SLOTS).fill(0);
    d.items.slice(0, TRAY_SLOTS).forEach((it, i) => {
      d.slots[i] = { id: it.id, n: 1 };
      d.rises[i] = it.id === DOUGH ? (it.at ?? now()) + RISE_TICKS : 0;
    });
    delete d.items;
  }
  d.slots ??= new Array(TRAY_SLOTS).fill(null);
  d.rises ??= new Array(TRAY_SLOTS).fill(0);
  return d;
}

const onPlate = (p) => p.id === PLATE || isPlated(p.id);
/** Serving.rows: each lot's row (0, 1; 2 for a whole board), or null when they do not pack. What stands on the board
 * goes first, then plates, so a plate among bowls gets a row to itself. */
export function rows(slots) {
  const row = new Array(slots.length).fill(-1);
  const used = [0, 0];
  const lots = slots.filter(Boolean).length;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s || onPlate(s) !== (pass === 1)) continue;
      const q = serving(s.id).quarters;
      if (q === 4) {
        if (lots !== 1) return null;
        row[i] = 2;
        continue;
      }
      const into = used[0] + q <= 2 ? 0 : used[1] + q <= 2 ? 1 : -1;
      if (into < 0) return null;
      used[into] += q;
      row[i] = into;
    }
  }
  return row;
}
export const packs = (slots) => rows(slots) !== null;

const BACK = 5, FRONT = 11, MIDDLE = 8, LEFT = 5, RIGHT = 11;
const BY_COUNT = [[[8, 8]], [[5, 8], [11, 8]], [[5, 5.5], [11, 5.5], [8, 11]], [[5, 5], [11, 5], [5, 11], [11, 11]]];
/** Serving.trayPlaces: where each lot stands on a south-facing board, [x, z] in px. */
export function trayPlaces(slots) {
  const at = new Array(slots.length).fill(null);
  const lots = slots.filter(Boolean).length;
  if (!lots) return at;
  const row = rows(slots);
  if (!row || lots === 1) {
    const places = BY_COUNT[Math.min(lots, BY_COUNT.length) - 1];
    let n = 0;
    for (let i = 0; i < slots.length; i++) if (slots[i]) at[i] = places[Math.min(n++, places.length - 1)];
    return at;
  }
  const inRow = [0, 0];
  const behind = [0, 0]; // how much a row wants to be the back one: a long thing in it, then its plates
  for (let i = 0; i < slots.length; i++) {
    const r = row[i];
    if (r !== 0 && r !== 1) continue;
    inRow[r]++;
    behind[r] += (serving(slots[i].id).quarters === 2 ? 4 : 0) + (onPlate(slots[i]) ? 1 : 0);
  }
  const oneRow = inRow[1] === 0;
  const swap = !oneRow && behind[1] > behind[0];
  const seen = [0, 0];
  for (let i = 0; i < slots.length; i++) {
    const r = row[i];
    if (r < 0) continue;
    const z = oneRow ? MIDDLE : (r === 0) !== swap ? BACK : FRONT;
    const x = inRow[r] === 1 ? MIDDLE : seen[r]++ === 0 ? LEFT : RIGHT;
    at[i] = [x, z];
  }
  return at;
}

/** A Plate on the tray that takes the food, one already holding it first. */
function plateFor(d, p) {
  let empty = -1;
  for (let i = 0; i < TRAY_SLOTS; i++) {
    const s = d.slots[i];
    if (s?.id !== PLATE || !lotPlateTakes(s.food, p)) continue;
    if (s.food) return i;
    if (empty < 0) empty = i;
  }
  return empty;
}
function roomAt(d, i, p) {
  const w = [...d.slots];
  w[i] = p;
  return packs(w);
}
/** A lot of the same with room and not rising, else the first empty place if the board has room there. */
function slotFor(d, p) {
  const most = serving(p.id).tray;
  for (let i = 0; i < TRAY_SLOTS; i++) {
    const s = d.slots[i];
    if (s && s.n < most && !d.rises[i] && same(s, p)) return i;
  }
  for (let i = 0; i < TRAY_SLOTS; i++) if (!d.slots[i]) return roomAt(d, i, p) ? i : -1;
  return -1;
}
export const trayTakes = (d, p) => trayFits(p.id) && (plateFor(d, p) >= 0 || (!wantsPlate(p.id) && slotFor(d, p) >= 0));
export const trayWantsPlate = (d, p) => wantsPlate(p.id) && plateFor(d, p) < 0;

/** One thing set on the tray (onto a plate there that takes it, else into a lot). */
export function trayPlace(d, p) {
  if (!trayFits(p.id)) return false;
  const pl = plateFor(d, p);
  if (pl >= 0) {
    const lot = d.slots[pl];
    if (lot.food) lot.food.n++;
    else lot.food = { ...p, n: 1 };
    return true;
  }
  const i = wantsPlate(p.id) ? -1 : slotFor(d, p);
  if (i < 0) return false;
  if (d.slots[i]) d.slots[i].n++;
  else {
    d.slots[i] = { ...p, n: 1 };
    d.rises[i] = p.id === DOUGH ? now() + RISE_TICKS : 0;
  }
  return true;
}
function takeFrom(d, i) {
  const s = d.slots[i];
  const out = { ...s, n: 1 };
  s.n--;
  if (s.n <= 0) {
    d.slots[i] = null;
    d.rises[i] = 0;
  }
  return out;
}
/** TrayBlockEntity.takeAt: one from the lot nearest the spot clicked (x, z in px on a south-facing board). */
export function trayTakeAt(d, x, z) {
  const places = trayPlaces(d.slots);
  let nearest = -1;
  let best = Infinity;
  for (let i = 0; i < TRAY_SLOTS; i++) {
    if (!places[i] || !d.slots[i]) continue;
    const dd = (places[i][0] - x) ** 2 + (places[i][1] - z) ** 2;
    if (dd < best) {
      best = dd;
      nearest = i;
    }
  }
  for (let i = TRAY_SLOTS - 1; nearest < 0 && i >= 0; i--) if (d.slots[i]) nearest = i;
  return nearest < 0 ? null : takeFrom(d, nearest);
}
/** The spot clicked on a tray, in px across and along its facing (Java's takeAt). */
export function boardSpot(facing, local) {
  const f = DIRS[facing] ?? DIRS.south;
  const a = DIRS[CCW[facing] ?? "east"];
  const dx = local.x - 0.5;
  const dz = local.z - 0.5;
  return { x: (dx * a.x + dz * a.z + 0.5) * 16, z: (dx * f.x + dz * f.z + 0.5) * 16 };
}
/** Dough with no time set starts rising; risen in time, it is Risen Dough. */
export function riseBy(d, t) {
  let changed = false;
  for (let i = 0; i < TRAY_SLOTS; i++) {
    if (d.slots[i]?.id !== DOUGH) continue;
    if (!d.rises[i]) {
      d.rises[i] = t + RISE_TICKS;
      changed = true;
    }
    if (t >= d.rises[i]) {
      d.slots[i] = { id: RISEN, n: d.slots[i].n };
      d.rises[i] = 0;
      changed = true;
    }
  }
  return changed;
}

function trayLines(d) {
  const t = now();
  const out = [];
  for (let i = 0; i < TRAY_SLOTS; i++) {
    const s = d.slots[i];
    if (!s) continue;
    const left = (d.rises[i] ?? 0) - t;
    out.push(left > 0 ? tr("nookworks.tray.rising", itemText(s.id), Math.floor((left + 1199) / 1200)) : named(s));
  }
  return out;
}
function showTray(player, d) {
  const lines = trayLines(d);
  if (!lines.length) return;
  const parts = [];
  lines.forEach((l, i) => parts.push(...(i ? [{ text: "\n" }] : []), l));
  actionbar(player, { rawtext: parts });
}

function trayFacing(block) {
  try {
    return block.permutation.getState("minecraft:cardinal_direction") ?? "south";
  } catch {
    return "south";
  }
}

function interactTray({ block, player, faceLocation }) {
  const d = trayData(block);
  const h = held(player);
  if (h) {
    if (!trayFits(h.typeId)) return;
    const p = lotOf(h);
    if (!trayTakes(d, p)) return refuse(player, trayWantsPlate(d, p) ? "message.nookworks.tray.wants_plate" : "message.nookworks.tray.full");
    trayPlace(d, p);
    consumeHeld(player);
    sound(block, h.typeId === DOUGH ? "block.tray.dough" : "block.tray.knock", 0.5, 1.0);
    store.save(block);
    showTray(player, d);
    return;
  }
  if (!d.slots.some(Boolean)) return;
  if (player.isSneaking) {
    if (!mayBuild(player)) return;
    const lifted = setCargo(new ItemStack(TRAY, 1), d.slots.filter(Boolean));
    clear(block);
    setHeld(player, lifted);
    sound(block, "block.tray.knock", 0.45, 0.9);
    return;
  }
  const spot = boardSpot(trayFacing(block), hitLocal(block, faceLocation));
  const off = trayTakeAt(d, spot.x, spot.z);
  store.save(block);
  giveLot(player, off);
  keepHandEmpty(player);
  sound(block, "block.tray.knock", 0.3, 1.2);
  showTray(player, d);
}

/** Hoppers: what fits and wants no plate, up to the serving's tray count in a lot (not onto rising dough). */
function trayInsert(block, p) {
  const d = trayData(block);
  if (!trayFits(p.id) || wantsPlate(p.id)) return p.n;
  const lot = { ...p };
  if (lot.id === PLATE) {
    delete lot.lore;
    const c = p.lore ? cargoOf(unpackItem(p)) : null;
    if (c?.[0]) lot.food = { id: c[0].id, n: c[0].n };
  }
  const most = serving(p.id).tray;
  let left = p.n;
  for (let i = 0; i < TRAY_SLOTS && left; i++) {
    const s = d.slots[i];
    if (!s || d.rises[i] || !same(s, { ...lot, n: 1 })) continue;
    const k = Math.min(left, most - s.n);
    if (k > 0) {
      s.n += k;
      left -= k;
    }
  }
  for (let i = 0; i < TRAY_SLOTS && left; i++) {
    if (d.slots[i] || !roomAt(d, i, { ...lot, n: 1 })) continue;
    const k = Math.min(left, most);
    d.slots[i] = { ...lot, n: k };
    d.rises[i] = p.id === DOUGH ? now() + RISE_TICKS : 0;
    left -= k;
  }
  if (left !== p.n) store.save(block);
  return left;
}
/** Into a hopper under it: one thing a beat, never rising dough. */
function trayHandOn(block, d) {
  if (!hopperBelow(block)) return false;
  for (let i = 0; i < TRAY_SLOTS; i++) {
    const s = d.slots[i];
    if (!s || d.rises[i]) continue;
    const st = stackOf({ ...s, n: 1 });
    if (!st || deliverBelow(block, packItem(st), { noDrop: true }) > 0) continue;
    takeFrom(d, i);
    return true;
  }
  return false;
}
function dropTray(block, dim, d) {
  for (const s of d?.slots ?? d?.items?.map((it) => ({ id: it.id, n: 1 })) ?? []) {
    if (!s) continue;
    if (s.food) {
      const st = stackOf(s);
      if (st) dim.spawnItem(st, block.center());
    } else dropSlots(dim, block.location, [s]);
  }
}

onBlock("wooden_tray", {
  interact: interactTray,
  placedBy: ({ block, player }) => {
    const cargo = carried(player, TRAY);
    if (!standsOn(block, true)) return refused(block, player, setCargo(new ItemStack(TRAY, 1), cargo ?? []));
    if (!cargo) return;
    // set down laden: the lots are on it again, dough starting its rise anew
    const d = trayData(block);
    cargo.slice(0, TRAY_SLOTS).forEach((p, i) => (d.slots[i] = p));
    d.rises = new Array(TRAY_SLOTS).fill(0);
    store.save(block);
  },
  tick: ({ block }) => {
    if (!standsOn(block)) {
      dropTray(block, block.dimension, trayData(block));
      block.dimension.spawnItem(new ItemStack(TRAY, 1), block.center());
      return clear(block);
    }
    const d = trayData(block);
    let changed = riseBy(d, now());
    pullFromHoppers(block, (p) => p.n - trayInsert(block, p), 1);
    if (trayHandOn(block, d)) changed = true;
    if (changed) store.save(block);
  },
  broken: ({ block, dim }) => dropTray(block, dim, store.getKey(store.keyOf(block))),
});
acceptors.set(TRAY, (block, p) => trayInsert(block, p));

// ================================================================== bowls set down on a table
export function bowlsData(block) {
  const d = store.get(block, () => ({ bowls: [] }));
  d.bowls ??= [];
  return d;
}
const bowlsHere = (b) => store.getKey(store.keyOf(b))?.bowls?.length ?? 0;
function bowlsFacing(block, d) {
  try {
    return block.permutation.getState("minecraft:cardinal_direction") ?? d.facing ?? "north";
  } catch {
    return d.facing ?? "north";
  }
}
/** PlacedBowlsBlock.clicked: with two, the one on the side of the centre the click landed (across = facing ccw). */
export function clickedBowl(facing, local, count) {
  if (count < 2) return 0;
  const a = DIRS[CCW[facing] ?? "west"];
  const along = (local.x - 0.5) * a.x + (local.z - 0.5) * a.z;
  return along < 0 ? 0 : 1;
}
function refreshBowls(block, d) {
  if (!d.bowls.length) return clear(block);
  try {
    block.setPermutation(block.permutation.withState("nookworks:bowls", d.bowls.length));
  } catch {}
  store.save(block);
}
/** PlacedBowlsBlock.placeFor: beside the one there, or on top of the block clicked (its top face). */
export function bowlPlaceFor(clicked, face) {
  const at = clicked.typeId === BOWLS ? clicked : face === "Up" ? up(clicked) : null;
  if (!at) return null;
  if (at.typeId === BOWLS) return bowlsHere(at) < MAX_BOWLS ? at : null;
  return replaceable(at) && standsOn(at, true) ? at : null;
}
export function setDownBowl(clicked, face, player) {
  const at = bowlPlaceFor(clicked, face);
  const h = held(player);
  if (!at || !h || !setsDownAsBowl(h.typeId)) return false;
  let d;
  if (at.typeId !== BOWLS) {
    const f = facingAway(player);
    setBlock(at, BOWLS, { "minecraft:cardinal_direction": f, "nookworks:bowls": 1 });
    d = { bowls: [], facing: f };
    store.set(at, d);
  } else d = bowlsData(at);
  if (d.bowls.length >= MAX_BOWLS) return false;
  d.bowls.push(one(h));
  consumeHeld(player);
  refreshBowls(at, d);
  sound(at, "block.tray.knock", 0.5, 1.07);
  return true;
}

onBlock("placed_bowls", {
  interact: ({ block, player, faceLocation }) => {
    const d = bowlsData(block);
    const h = held(player);
    if (h) {
      // a plain click with a bowl adds it beside the one there
      if (setsDownAsBowl(h.typeId) && d.bowls.length < MAX_BOWLS && mayBuild(player)) setDownBowl(block, "Up", player);
      return;
    }
    if (!mayBuild(player) || !d.bowls.length) return;
    const i = clickedBowl(bowlsFacing(block, d), hitLocal(block, faceLocation), d.bowls.length);
    const [taken] = d.bowls.splice(Math.min(i, d.bowls.length - 1), 1);
    refreshBowls(block, d);
    givePacked(player, taken);
    keepHandEmpty(player);
    sound(block, "block.tray.knock", 0.3, 1.25);
  },
  tick: ({ block }) => {
    if (standsOn(block)) return;
    dropSlots(block.dimension, block.location, bowlsData(block).bowls);
    clear(block);
  },
  broken: ({ block, dim }) => dropSlots(dim, block.location, store.getKey(store.keyOf(block))?.bowls ?? []),
});

// ---- sneak + use on a block's top: a bowl (or a dish in one) set down there, or a dish on its plate (Java's
// PlacedBowlsBlock.Placing); the click is used up, so the soup is not eaten
const setting = new Map(); // player id -> tick a set-down used the click
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const h = e.itemStack;
  const player = e.player;
  if (!h || !player.isSneaking) return;
  const bowl = setsDownAsBowl(h.typeId);
  if (!bowl && !isPlated(h.typeId)) return;
  if (!mayBuild(player)) return;
  const block = e.block;
  if (isTied(block)) return; // tied: the click unties it (tied_loads.js)
  const face = e.blockFace;
  if (bowl ? !bowlPlaceFor(block, face) && block.typeId !== BOWLS : !platePlaceFor(block, face)) return;
  e.cancel = true;
  setting.set(player.id, system.currentTick);
  if (!e.isFirstEvent) return;
  system.run(safe(() => (bowl ? setDownBowl(block, face, player) : setDownPlate(block, face, player)), "setDown"));
});
world.beforeEvents.itemUse.subscribe((e) => {
  const t = setting.get(e.source.id);
  if (t !== undefined && system.currentTick - t <= 1) e.cancel = true;
});
