// Moving items between our blocks (slots kept as packed items in block data) and vanilla containers, and where a
// machine's output goes (Java's MachineIO).
import { ItemStack } from "@minecraft/server";
import { DIRS, OPPOSITE, add, blockAt, center, isSolidBlock } from "./util.js";
import { packItem, unpackItem, sameItem, maxStack, packable } from "./store.js";
import { isAsleep } from "./blocks.js";

const HOPPER_FACING = { 0: "down", 2: "north", 3: "south", 4: "west", 5: "east" };
const RAILS = /^minecraft:(rail|golden_rail|detector_rail|activator_rail)$/;
const FIRE = /^minecraft:(fire|soul_fire)$/;
// entities that hold items as a hopper finds them (Java's VanillaInventoryCodeHooks)
const ITEM_ENTITIES = new Set(["minecraft:chest_minecart", "minecraft:hopper_minecart", "minecraft:chest_boat"]);

/** Vanilla container of a block (chest, barrel, hopper, ...), or undefined. */
export function containerOf(block) {
  try {
    if (isAsleep(block)) return undefined; // a tied chest: no machine reaches it
    return block?.getComponent("minecraft:inventory")?.container;
  } catch {
    return undefined;
  }
}

/** Adds packed item `p` into slots[i]; returns how many did not fit. */
export function addToSlot(slots, i, p, limit) {
  const cap = limit ?? maxStack(p.id);
  const cur = slots[i];
  if (!cur) {
    const n = Math.min(cap, p.n);
    slots[i] = { ...p, n };
    return p.n - n;
  }
  if (!sameItem(cur, p)) return p.n;
  const n = Math.min(cap - cur.n, p.n);
  cur.n += n;
  return p.n - n;
}

/** Adds into any of the listed slots; returns the count left over. */
export function addToSlots(slots, idxs, p, limit) {
  let left = p.n;
  for (const i of idxs) {
    if (slots[i] && sameItem(slots[i], p)) left = addToSlot(slots, i, { ...p, n: left }, limit);
    if (!left) return 0;
  }
  for (const i of idxs) {
    if (!slots[i]) left = addToSlot(slots, i, { ...p, n: left }, limit);
    if (!left) return 0;
  }
  return left;
}

export function takeFromSlot(slots, i, n = 1) {
  const cur = slots[i];
  if (!cur) return null;
  const k = Math.min(n, cur.n);
  cur.n -= k;
  if (cur.n <= 0) slots[i] = null;
  return { ...cur, n: k };
}

/** Pushes a packed item into a vanilla container; returns the count left. */
export function pushInto(container, p) {
  let left = p.n;
  while (left > 0) {
    const s = unpackItem({ ...p, n: left });
    if (!s) return left;
    const was = s.amount;
    const rest = container.addItem(s);
    const placed = was - (rest?.amount ?? 0);
    left -= placed;
    if (placed === 0) break;
  }
  return left;
}

/** Our blocks that take items pushed into them: typeId -> (block, packed, fromDir) => leftover. */
export const acceptors = new Map();

const below = (p) => ({ x: p.x, y: p.y - 1, z: p.z });

/** A rail at this block (no machine drops anything onto one). */
export function railAt(b) {
  return !!b && RAILS.test(b.typeId);
}

/** Java's empty collision shape: air, a liquid, or something one walks through (a carpet or snow layer is not). */
export function isOpen(b) {
  if (!b) return false;
  if (b.isAir || b.isLiquid) return true;
  return !isSolidBlock(b) && !/carpet|snow_layer|pointed_dripstone|candle/.test(b.typeId);
}

function wet(b) {
  try {
    return b.isLiquid || b.isWaterlogged;
  } catch {
    return b.isLiquid;
  }
}

/** The container of a chest or hopper minecart, or a chest boat, in the cell at pos. */
export function entityContainerAt(dim, pos) {
  let es = [];
  try {
    es = dim.getEntities({ location: { x: pos.x, y: pos.y, z: pos.z }, volume: { x: 1, y: 1, z: 1 } });
  } catch {}
  for (const e of es) {
    if (!ITEM_ENTITIES.has(e.typeId)) continue;
    try {
      const c = e.getComponent("minecraft:inventory")?.container;
      if (c) return c;
    } catch {}
  }
  return undefined;
}

/** What takes items at pos (Java's MachineIO.itemsAt): a container block, a block of ours that takes items, or a
 * cart or chest boat there. Returns insert(packed) -> count left, or null with none. */
export function itemsAt(dim, pos, fromDir = "up") {
  const b = blockAt(dim, pos);
  if (!b) return null;
  const c = containerOf(b);
  if (c) return (p) => pushInto(c, p);
  const acc = acceptors.get(b.typeId);
  if (acc) return (p) => acc(b, { ...p }, fromDir);
  const ec = entityContainerAt(dim, pos);
  if (ec) return (p) => pushInto(ec, p);
  return null;
}

/** The rail a thing let go at pos comes to rest on, falling through up to four open cells (not through a liquid). */
export function railBelow(dim, pos) {
  let at = pos;
  for (let fall = 0; fall <= 4; fall++) {
    const b = blockAt(dim, at);
    if (!b) return null;
    if (railAt(b)) return at;
    if (!isOpen(b) || wet(b)) return null;
    at = below(at);
  }
  return null;
}

/** What is let go at pos when it would land on a rail: into a cart standing there, the rest left to wait (all of it
 * with no cart). null when it lands on no rail. */
export function ontoRail(dim, pos, p) {
  const rail = railBelow(dim, pos);
  if (!rail) return null;
  const c = entityContainerAt(dim, rail);
  return c ? pushInto(c, p) : p.n;
}

/** Spawns packed item p at loc, still (as Java's ItemEntity with no motion), with an optional push. */
export function spawnPacked(dim, loc, p, push) {
  let left = p.n;
  while (left > 0) {
    const s = unpackItem({ ...p, n: left });
    if (!s) break;
    try {
      const e = dim.spawnItem(s, loc);
      e.clearVelocity();
      if (push) e.applyImpulse(push);
    } catch {}
    left -= s.amount;
  }
}

/** Drops it below the block if that is open, else on top, else beside (the first side open); never onto a rail.
 * false, and nothing dropped, when none is open (Java's MachineIO.dropOut). */
export function dropOut(dim, pos, p) {
  if (railBelow(dim, below(pos))) return false;
  let at = null;
  const b = blockAt(dim, below(pos));
  const a = blockAt(dim, add(pos, DIRS.up));
  if (isOpen(b)) at = { x: pos.x + 0.5, y: pos.y - 0.4, z: pos.z + 0.5 };
  else if (isOpen(a) && !railAt(a)) at = { x: pos.x + 0.5, y: pos.y + 1.1, z: pos.z + 0.5 };
  else
    for (const side of ["north", "east", "south", "west"]) {
      const q = add(pos, DIRS[side]);
      const s = blockAt(dim, q);
      if (s && isOpen(s) && !wet(s) && !FIRE.test(s.typeId) && !railBelow(dim, q)) {
        at = { x: q.x + 0.5, y: q.y + 0.1, z: q.z + 0.5 };
        break;
      }
    }
  if (!at) return false;
  spawnPacked(dim, at, p);
  return true;
}

/** dropOut, or on top all the same when nothing is open (Java's popOut, for what has nowhere to wait). */
export function popOut(dim, pos, p) {
  if (!dropOut(dim, pos, p)) spawnPacked(dim, { x: pos.x + 0.5, y: pos.y + 1.1, z: pos.z + 0.5 }, p);
}

/** Where a machine puts what it made (Java's MachineIO.deliverBelow): into what holds items below (a container, a
 * machine of ours, a cart or a chest boat); else into a cart on a rail it would land on, or waiting for one; else
 * dropped out where there is room (dropOut). With `noDrop`, into the container below only (Java's intoBelow).
 * Returns the count left (still in the machine). */
export function deliverBelow(block, p, { noDrop = false } = {}) {
  const dim = block.dimension;
  const pos = block.location;
  const into = itemsAt(dim, below(pos), "up");
  if (into) return into(p);
  if (noDrop) return p.n;
  const onto = ontoRail(dim, below(pos), p);
  if (onto !== null) return onto;
  return dropOut(dim, pos, p) ? 0 : p.n;
}

/** Whether a thing handed out of a front has room to come out (open, or a carpet or snow layer). */
function mouthOpen(b) {
  return isOpen(b) || /carpet|snow_layer/.test(b.typeId);
}

/** A machine worked by hand sends on what it made (Java's MachineIO.handOut): into a container under it, else one
 * in front, else out of its front onto the ground just there; a rail there takes it only into a cart. Returns the
 * count left to wait. */
export function handOut(block, front, p) {
  const dim = block.dimension;
  let left = p.n;
  for (const side of ["down", front]) {
    if (!left) break;
    const q = add(block.location, DIRS[side]);
    const nb = blockAt(dim, q);
    if (!nb) continue;
    const into = itemsAt(dim, q, OPPOSITE[side]);
    if (into) left = into({ ...p, n: left });
    else if (side === front && mouthOpen(nb)) {
      const onto = ontoRail(dim, q, { ...p, n: left });
      if (onto !== null) left = onto;
      else {
        const f = DIRS[front];
        const push = 0.07 + (Math.random() - Math.random()) * 0.015; // Java's triangle(0.07, 0.015)
        const at = { x: block.location.x + 0.5 + f.x * 0.65, y: block.location.y + 0.2, z: block.location.z + 0.5 + f.z * 0.65 };
        const tri = () => (Math.random() - Math.random()) * 0.015;
        spawnPacked(dim, at, { ...p, n: left }, { x: f.x * push + tri(), y: 0.1, z: f.z * push + tri() });
        left = 0;
      }
    }
  }
  return left;
}

/** Items offered by hoppers pointing into this block (from any side), up to `max` per hopper per call. `accept(packed)`
 * returns how many it took. A powered hopper is locked. */
export function pullFromHoppers(block, accept, max = 1) {
  for (const [dir, d] of Object.entries(DIRS)) {
    const nb = blockAt(block.dimension, add(block.location, d));
    if (!nb || nb.typeId !== "minecraft:hopper") continue;
    const f = HOPPER_FACING[nb.permutation.getState("facing_direction")];
    if (f !== OPPOSITE[dir]) continue;
    if (nb.permutation.getState("toggle_bit")) continue;
    const c = containerOf(nb);
    if (!c) continue;
    for (let i = 0; i < c.size; i++) {
      const s = c.getItem(i);
      if (!s || !packable(s)) continue;
      const p = packItem(s);
      p.n = Math.min(p.n, max);
      const took = accept(p, dir);
      if (took > 0) {
        if (s.amount > took) {
          s.amount -= took;
          c.setItem(i, s);
        } else c.setItem(i, undefined);
        break;
      }
    }
  }
}

/** Contents of a container as packed items (non-empty slots). */
export function packedContents(container) {
  const out = [];
  for (let i = 0; i < container.size; i++) {
    const s = container.getItem(i);
    if (s) out.push(packItem(s));
  }
  return out;
}

export function dropSlots(dim, pos, slots) {
  for (const p of slots ?? []) {
    let left = p?.n ?? 0;
    while (left > 0) {
      const s = unpackItem({ ...p, n: left });
      if (!s) break;
      dim.spawnItem(s, center(pos));
      left -= s.amount;
    }
  }
}

export function stackOf(id, n = 1) {
  try {
    return new ItemStack(id, n);
  } catch {
    return undefined;
  }
}
