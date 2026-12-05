// What the kitchen's blocks share: Java's overlay messages and sounds, handing things to a player
// (ItemUtils.createFilledResult, TrayBlock.keepHandEmpty), and what a lifted Plate, Wooden Tray or Kitchen Tap carries in
// its item.
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { held, setHeld, give, isCreative, actionbar, tr, OPPOSITE, isSolidBlock } from "../lib/util.js";
import { unpackItem } from "../lib/store.js";
import { itemText } from "../lib/machine.js";
import { play } from "../lib/sound.js";

/** Java's sendOverlayMessage. */
export const say = (player, key, ...args) => actionbar(player, tr(key, ...args));
/** The same in red (ChatFormatting.RED). */
export const refuse = (player, key, ...args) => actionbar(player, { rawtext: [{ text: "§c" }, tr(key, ...args)] });

/** One of the mod's own sounds (Java event name) at the block, at Java's volume and pitch. */
export function sound(block, event, volume = 1, pitch = 1) {
  play(block, event, { volume, pitch });
}
/** A vanilla sound by its Bedrock name (Java's SoundEvents) at the block. */
export function vanilla(block, name, volume = 1, pitch = 1) {
  try {
    block.dimension.playSound(name, block.center(), { volume, pitch });
  } catch {}
}
/** Java's 0.95 + random * 0.1. */
export const vary = () => 0.95 + Math.random() * 0.1;

// ---- Java's client animateTick: each tick 667 tries within 16 and within 32 blocks of a player, nearer more often
// (as lib/machine.js workSound). Steam, spitting oil and sizzles come on those visits, not every tick.
const tri = (r, d) => ((d = Math.abs(d)) >= r ? 0 : (r - d) / (r * r));
/** The chance a tick's animateTick visits `block`, for the nearest player within 32. */
export function visitChance(block) {
  const l = block.location;
  let best = 0;
  try {
    for (const p of block.dimension.getPlayers({ location: block.center(), maxDistance: 32 })) {
      const dx = Math.floor(p.location.x) - l.x, dy = Math.floor(p.location.y) - l.y, dz = Math.floor(p.location.z) - l.z;
      best = Math.max(best, Math.min(1, 667 * (tri(16, dx) * tri(16, dy) * tri(16, dz) + tri(32, dx) * tri(32, dy) * tri(32, dz))));
    }
  } catch {}
  return best;
}
/** How many visits `block` gets in a beat of `ticks` game ticks. */
export function visitsIn(block, ticks) {
  const v = visitChance(block);
  let n = 0;
  if (v > 0) for (let i = 0; i < ticks; i++) if (Math.random() < v) n++;
  return n;
}

// vanilla items with Java's FOOD component (Bedrock gives vanilla items no minecraft:food component to scripts)
const VANILLA_FOOD = new Set(["apple", "baked_potato", "beef", "beetroot", "beetroot_soup", "bread", "carrot", "chicken",
  "chorus_fruit", "cod", "cooked_beef", "cooked_chicken", "cooked_cod", "cooked_mutton", "cooked_porkchop", "cooked_rabbit",
  "cooked_salmon", "cookie", "dried_kelp", "enchanted_golden_apple", "glow_berries", "golden_apple", "golden_carrot",
  "honey_bottle", "melon_slice", "mushroom_stew", "mutton", "poisonous_potato", "porkchop", "potato", "pufferfish",
  "pumpkin_pie", "rabbit", "rabbit_stew", "rotten_flesh", "salmon", "spider_eye", "suspicious_stew", "sweet_berries",
  "tropical_fish"].map((n) => "minecraft:" + n));
const foodCache = new Map();
/** Whether the item is eaten (Java's FOOD component). */
export function isFood(id) {
  if (VANILLA_FOOD.has(id)) return true;
  let f = foodCache.get(id);
  if (f === undefined) {
    try {
      f = !!new ItemStack(id, 1).getComponent("minecraft:food");
    } catch {
      f = false;
    }
    foodCache.set(id, f);
  }
  return f;
}

function inventory(player) {
  return player.getComponent("minecraft:inventory")?.container;
}

/** Java's ItemUtils.createFilledResult: one of the held stack becomes `result` (the last one in the hand itself, else
 * into the inventory); in creative the hand keeps its stack and `result` is given if none is had yet. */
export function fillHand(player, result) {
  if (!result) return;
  if (isCreative(player)) {
    const inv = inventory(player);
    for (let i = 0; inv && i < inv.size; i++) if (inv.getItem(i)?.typeId === result.typeId) return;
    give(player, result);
    return;
  }
  const h = held(player);
  if (!h || h.amount <= 1) setHeld(player, result);
  else {
    h.amount -= 1;
    setHeld(player, h);
    give(player, result);
  }
}

/** Java's TrayBlock.keepHandEmpty: what went into the hand's own slot moves to another free one, if there is one. */
export function keepHandEmpty(player) {
  const inv = inventory(player);
  if (!inv) return;
  const hand = player.selectedSlotIndex;
  const s = inv.getItem(hand);
  if (!s) return;
  for (let i = 0; i < inv.size; i++) {
    if (i !== hand && !inv.getItem(i)) {
      inv.setItem(i, s);
      inv.setItem(hand, undefined);
      return;
    }
  }
}

/** A packed item into the inventory in stacks a hand can hold (what does not fit drops at the player). */
export function givePacked(player, p) {
  let left = p?.n ?? 0;
  while (left > 0) {
    const s = unpackItem({ ...p, n: left });
    if (!s) break;
    give(player, s);
    left -= s.amount;
  }
}

/** Java's mayBuild: not in adventure mode, nor a spectator. */
export function mayBuild(player) {
  try {
    const m = player.getGameMode();
    return m !== GameMode.Adventure && m !== GameMode.Spectator;
  } catch {
    return true;
  }
}

/** The way the player looks, as a horizontal direction (Java's getDirection). */
export function lookDir(player) {
  const y = ((player.getRotation().y % 360) + 360) % 360;
  return y >= 315 || y < 45 ? "south" : y < 135 ? "west" : y < 225 ? "north" : "east";
}
/** Java's getDirection().getOpposite(): what a block set down by the player faces. */
export const facingAway = (player) => OPPOSITE[lookDir(player)];
/** Java's Direction.getCounterClockWise. */
export const CCW = { north: "west", west: "south", south: "east", east: "north" };

/** Where on the block a click landed, 0..1 from its north-west bottom corner (the event may give world coordinates). */
export function hitLocal(block, at) {
  const b = block.location;
  if (!at) return { x: 0.5, y: 0.5, z: 0.5 };
  const inWorld = Math.abs(at.x - (b.x + 0.5)) <= 0.5001 && Math.abs(at.z - (b.z + 0.5)) <= 0.5001;
  return inWorld ? { x: at.x - b.x, y: at.y - b.y, z: at.z - b.z } : at;
}

// small things that stand on a table, and hold up nothing themselves (Java: no centre support on their top)
const LOW = /^nookworks:(plate|wooden_tray|placed_bowls|iron_pot|frying_pan|kitchen_tap|wine_glass|mug|placed_bottles|placed_books)$/;
/** Java's canSupportCenter or canSupportRigidBlock below `block` (unloaded: taken as held up). `placing`: a bottom slab
 * holds up nothing set down now; one set down on it before this rule stays. */
export function standsOn(block, placing = false) {
  let b;
  try {
    b = block.below();
  } catch {
    return true;
  }
  if (!b) return true;
  return isSolidBlock(b) && !LOW.test(b.typeId) && !(placing && lowSlab(b));
}
/** A slab in the lower half of its block: its top face is not the block's top (Java: no centre support). */
function lowSlab(b) {
  if (!/_slab$/.test(b.typeId)) return false;
  const get = (n) => {
    try {
      return b.permutation.getState(n);
    } catch {
      return undefined;
    }
  };
  return get("minecraft:vertical_half") === "bottom" || get("nookworks:type") === "bottom";
}
const REPLACEABLE = /^minecraft:(air|short_grass|tall_grass|fern|large_fern|deadbush|snow_layer|vine|glow_lichen|light_block.*)$/;
/** Java's canBeReplaced with no fluid there. */
export const replaceable = (b) => !!b && !b.isLiquid && (b.isAir || REPLACEABLE.test(b.typeId));

// ---- what an item carries (Java: the item's container or fluid component, one to a stack while laden). Bedrock keeps
// dynamic properties only on items that never stack, so it is written into the lore: each line names a thing ("Cookie
// x3", "Plate (Cookie x3)", "Water 750 / 1000 mB") and carries its id and count as arguments its translation never
// shows. Two items stack only when they carry the same.
const MARK = "nw";

const nameKey = (id) => itemText(id).translate ?? id;

/** One lore line for a packed thing ({id, n, food?: {id, n}}). */
function foodLine(p) {
  const w = [MARK, p.id, String(p.n)];
  if (p.food) w.push(p.food.id, String(p.food.n));
  const parts = [{ text: "§r§7" }, { translate: nameKey(p.id), with: w }];
  if (p.food) parts.push({ text: " (" }, itemText(p.food.id), { text: p.food.n > 1 ? ` x${p.food.n})` : ")" });
  else if (p.n > 1) parts.push({ text: ` x${p.n}` });
  return { rawtext: parts };
}

/** A tank's line: "Water 750 / 1000 mB". */
function fluidLine(t, cap) {
  return { rawtext: [{ text: "§r§7" }, { translate: "nookworks.copper_tank.holds", with: { rawtext: [
    { translate: `gui.nookworks.tank.${t.f}`, with: [MARK, t.f, String(t.n)] }, { text: String(t.n) }, { text: String(cap) }] } }] };
}

function marked(o) {
  if (!o || typeof o !== "object") return null;
  if (Array.isArray(o.with) && o.with[0] === MARK) return o.with;
  for (const v of Object.values(o)) {
    for (const x of Array.isArray(v) ? v : [v]) {
      const r = typeof x === "object" ? marked(x) : null;
      if (r) return r;
    }
  }
  return null;
}

/** What the item carries: [{id, n, food?}] (a Kitchen Tap's: [{id: fluid, n: mB}]), or null. */
export function cargoOf(stack) {
  let lore;
  try {
    lore = stack?.getLore() ?? [];
  } catch {
    return null;
  }
  const out = [];
  for (const line of lore) {
    let j;
    try {
      j = JSON.parse(String(line).trim());
    } catch {
      continue;
    }
    const w = marked(j);
    if (!w) continue;
    const p = { id: w[1], n: Number(w[2]) || 0 };
    if (w[3]) p.food = { id: w[3], n: Number(w[4]) || 0 };
    out.push(p);
  }
  return out.length ? out : null;
}

/** Writes what the item carries (nothing: plain again). */
export function setCargo(stack, list) {
  stack.setLore((list ?? []).filter((p) => p && p.n > 0).map(foodLine));
  return stack;
}

/** A Kitchen Tap's item carrying its cup. */
export function setFluidCargo(stack, t, cap) {
  stack.setLore(t?.f && t.n > 0 ? [fluidLine(t, cap)] : []);
  return stack;
}

// What a player is setting down, read as the click begins (the place event does not say which item it was).
const carrying = new Map();
const CARRIERS = new Set(["nookworks:plate", "nookworks:wooden_tray", "nookworks:kitchen_tap"]);
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!s || !CARRIERS.has(s.typeId)) return;
  const cargo = cargoOf(s);
  if (cargo) carrying.set(e.player.id, { id: s.typeId, cargo, t: system.currentTick });
  else carrying.delete(e.player.id);
});
/** What the item just set down by the player carried, or null. */
export function carried(player, typeId) {
  const c = carrying.get(player.id);
  carrying.delete(player.id);
  if (!c || c.id !== typeId || system.currentTick - c.t > 1) return null;
  return c.cargo;
}
