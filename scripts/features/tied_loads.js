// Tied loads (Java rope/TiedLoads, TiedLoadEntity, carry/Carrying): sneak + use Rope on a block's top or side ties it
// up; a Rope hanging right above it then hoists and lets it down (rope.js clicks), and cut loose after a rope has
// moved it, it falls. Bedrock stand-in (docs/spec/tools.md R2): Bedrock entities cannot be drawn as any block, so the
// block stays a real block with a rope drawn round it (entity nookworks:rope_wrap); while tied its own use is refused.
// Moving it moves the real block through a structure kept in memory (a chest keeps its contents; our machines' data
// and inventory entity go with it).
import * as mc from "@minecraft/server";
import { world, system, ItemStack } from "@minecraft/server";
import { blockAt, isCreative, give, consumeHeld, safe, posKey, DIRS, add } from "../lib/util.js";
import { onAnyBreak, bump, onAsleep, breakByPlayer } from "../lib/blocks.js";
import { tagItems } from "../lib/ids.js";
import * as store from "../lib/store.js";
import { entityOf, tapGuards } from "../lib/invent.js";
import { refuse, mayBuild, fullCube, fullCubeType, hardness, replaceable, placeSound, wearHeld, rollWear, offhand, setOffhand } from "./toolkit.js";

const ROPE = "nookworks:rope";
const WRAP = "nookworks:rope_wrap";
export const MAX_SET = 16;
const GRAVITY = 0.04, MAX_FALL = 0.98;
const WOUND_ROUND = [DIRS.north, DIRS.south, DIRS.west, DIRS.east, DIRS.up]; // the floor is no matter
const PREFIX = "tl|";

// ---- the loads: world property "tl|<dim>|x,y,z" (the clicked block) -> { set: [[dx,dy,dz]...], type, resting,
//      falling, fy }; an index of every cell -> its load
const loads = new Map(); // key -> rec ({ dim, pos, ...saved })
const cells = new Map(); // cell key -> load key
let loaded = false;
function load() {
  if (loaded) return;
  loaded = true;
  for (const id of world.getDynamicPropertyIds()) {
    if (!id.startsWith(PREFIX)) continue;
    try {
      const k = id.slice(PREFIX.length);
      const [dim, xyz] = k.split("|");
      const [x, y, z] = xyz.split(",").map(Number);
      index({ dim, pos: { x, y, z }, ...JSON.parse(world.getDynamicProperty(id)) });
    } catch {}
  }
}
const keyOf = (rec) => posKey(rec.dim, rec.pos);
const partsOf = (rec) => rec.set.map(([dx, dy, dz]) => ({ x: rec.pos.x + dx, y: rec.pos.y + dy, z: rec.pos.z + dz }));
function index(rec) {
  loads.set(keyOf(rec), rec);
  for (const p of partsOf(rec)) cells.set(posKey(rec.dim, p), keyOf(rec));
}
function unindex(rec) {
  loads.delete(keyOf(rec));
  for (const p of partsOf(rec)) cells.delete(posKey(rec.dim, p));
}
function save(rec) {
  const { dim, pos, ...kept } = rec;
  world.setDynamicProperty(PREFIX + keyOf(rec), JSON.stringify({ set: kept.set, type: kept.type, resting: kept.resting, falling: kept.falling ?? 0, fy: kept.fy ?? 0 }));
}
function forget(rec) {
  unindex(rec);
  world.setDynamicProperty(PREFIX + keyOf(rec), undefined);
  for (const w of wraps(rec)) w.remove();
  bump(); // pipes, cables and machines look again: it is a block again
}

/** The load standing in a cell ({dimension, location} or dim + pos), or undefined. */
export function loadAt(dim, p) {
  load();
  const k = cells.get(posKey(dim.id ?? dim, p));
  return k ? loads.get(k) : undefined;
}
export const isTied = (block) => !!block && !!loadAt(block.dimension, block.location);
// Java: tied, the block is no block - it does not tick, and no hopper, pipe or cable reaches it. Here it stays a real
// block: ours don't tick (so their hoppers are not worked) and our pipes, cables and machines pass it by (lib/blocks.js
// isAsleep); vanilla hoppers still reach a vanilla chest, and a furnace still burns.
onAsleep(isTied);
export const allLoads = () => (load(), [...loads.values()]);

// ---- what can be tied (Carrying.check, TiedLoads.walledIn)
const isRope = (t) => t === ROPE || t === "nookworks:thin_rope";
const CHESTS = /^minecraft:(chest|trapped_chest|ender_chest|.*copper_chest|barrel)$/;
function tagsLet(t) {
  return !tagItems("block:nookworks:not_carriable").has(t) && t !== "minecraft:mob_spawner";
}
/** A full cube, a chest or barrel, or one of our machines opted in (#nookworks:carriable). */
export const whole = (t) => tagItems("block:nookworks:carriable").has(t) || CHESTS.test(t) || fullCubeType(t);
function carriable(b) {
  return !!b && !b.isAir && !b.isLiquid && !isRope(b.typeId) && tagsLet(b.typeId) && hardness(b.typeId) >= 0;
}
/** A double chest's other half (Bedrock tells by its 54 slots: the half beside it with the same facing). */
function otherHalf(b) {
  if (!/^minecraft:(chest|trapped_chest)$/.test(b.typeId)) return null;
  let size = 0;
  try {
    size = b.getComponent("minecraft:inventory")?.container?.size ?? 0;
  } catch {}
  if (size <= 27) return null;
  const f = b.permutation.getState("minecraft:cardinal_direction");
  const sides = f === "north" || f === "south" ? [DIRS.east, DIRS.west] : [DIRS.north, DIRS.south];
  for (const d of sides) {
    const n = blockAt(b.dimension, add(b.location, d));
    if (n?.typeId === b.typeId && n.permutation.getState("minecraft:cardinal_direction") === f) return n;
  }
  return null;
}
/** Why the block cannot be tied (a message key), or its set of blocks. */
export function tieCheck(b) {
  if (!carriable(b) || isTied(b)) return { why: "not_carriable" };
  if (!whole(b.typeId)) return { why: "not_whole" };
  const set = [b];
  const half = otherHalf(b);
  if (half) set.push(half);
  if (set.length > MAX_SET) return { why: "too_many" };
  if (!set.every(carriable)) return { why: "not_carriable" };
  if (walledIn(b.dimension, set.map((s) => s.location))) return { why: "walled_in" };
  return { set };
}
export function walledIn(dim, set) {
  const own = new Set(set.map((p) => posKey(dim, p)));
  for (const p of set)
    for (const d of WOUND_ROUND) {
      const q = add(p, d);
      if (!own.has(posKey(dim, q)) && fullCube(blockAt(dim, q))) return true;
    }
  return false;
}

// ---- the drawn rope: one per cell, at the cell's top (where the light is)
function wrapAt(dim, p) {
  return dim.getEntities({ type: WRAP, location: { x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }, maxDistance: 0.3 });
}
function wraps(rec) {
  const dim = world.getDimension(rec.dim);
  const out = [];
  for (const p of partsOf(rec))
    try {
      out.push(...wrapAt(dim, p));
    } catch {}
  return out;
}
function wrap(dim, p) {
  try {
    if (!wrapAt(dim, p).length) dim.spawnEntity(WRAP, { x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 });
  } catch {}
}

/** Ties up the block; returns the load or null (the player told why, in red). */
export function tie(block, player) {
  const c = tieCheck(block);
  if (c.why) {
    if (player) refuse(player, `message.nookworks.tied_load.${c.why}`);
    return null;
  }
  load();
  const dim = block.dimension, o = block.location;
  const rec = { dim: dim.id, pos: { ...o }, set: c.set.map((b) => [b.location.x - o.x, b.location.y - o.y, b.location.z - o.z]), type: block.typeId, resting: true, falling: 0, fy: 0 };
  index(rec);
  save(rec);
  bump();
  for (const p of partsOf(rec)) wrap(dim, p);
  try {
    dim.playSound("leashknot.place", block.center(), { volume: 1, pitch: 0.9 });
  } catch {}
  return rec;
}

/** Unties it (the rope comes off: the caller gives or drops it). */
export function untie(rec) {
  forget(rec);
  try {
    world.getDimension(rec.dim).playSound("leashknot.break", centerOf(rec), { volume: 1, pitch: 1 });
  } catch {}
}
const centerOf = (rec) => ({ x: rec.pos.x + 0.5, y: rec.pos.y + 0.5, z: rec.pos.z + 0.5 });
const dropRope = (rec) => world.getDimension(rec.dim).spawnItem(new ItemStack(ROPE, 1), centerOf(rec));
const isShears = (s) => !!s && (s.typeId === "minecraft:shears" || tagItems("c:tools/shear").has(s.typeId) || /shears$/.test(s.typeId));

/** A click on a tied load (its block, its wrap, its machine's inventory entity): untie, or be told it is tied. */
function click(rec, player, stack) {
  // shears in either hand (Java: off-hand shears with an empty main hand get the click)
  const offShears = !stack && isShears(offhand(player));
  const shears = isShears(stack) || offShears, bare = !stack && player.isSneaking && !offShears;
  if (shears || bare) {
    if (!mayBuild(player)) return;
    untie(rec);
    if (shears) {
      const dim = world.getDimension(rec.dim);
      try {
        dim.playSound("mob.sheep.shear", { ...centerOf(rec), y: rec.pos.y + 0.5 }, { volume: 1, pitch: 1 });
      } catch {}
      dropRope(rec); // cut: the rope falls off
      if (offShears) wearOffhand(player);
      else wearHeld(player, 1);
    } else if (!isCreative(player)) give(player, new ItemStack(ROPE, 1));
    return;
  }
  refuse(player, "message.nookworks.tied_load.tied");
}
function wearOffhand(player) {
  const s = offhand(player);
  const dur = s?.getComponent("minecraft:durability");
  if (!dur || isCreative(player) || !rollWear(s, 1)) return;
  if (dur.damage + 1 >= dur.maxDurability) {
    setOffhand(player, undefined);
    player.playSound?.("random.break");
  } else {
    dur.damage += 1;
    setOffhand(player, s);
  }
}

world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent) return;
  const { block, player } = e, s = e.itemStack;
  const rec = loadAt(block.dimension, block.location);
  if (rec) {
    e.cancel = true;
    system.run(safe(() => loads.has(keyOf(rec)) && click(rec, player, s), "tied click"));
    return;
  }
  // sneak + Rope on a top or side: tie it up (on the underside where a rope can hang, the rope is hung)
  if (s?.typeId !== ROPE || !player.isSneaking || !mayBuild(player) || isRope(block.typeId)) return;
  if (e.blockFace === "Down" && replaceable(blockAt(block.dimension, add(block.location, DIRS.down)))) return;
  e.cancel = true;
  system.run(
    safe(() => {
      if (tie(block, player)) consumeHeld(player); // none in creative
    }, "tie")
  );
});
// a machine's inventory entity covers its block: its clicks come here (lib/invent.js asks first)
tapGuards.push((ev, block) => {
  const player = ev.player, s = ev.itemStack;
  const rec = loadAt(block.dimension, block.location);
  if (rec) {
    ev.cancel = true;
    system.run(safe(() => loads.has(keyOf(rec)) && click(rec, player, s), "tied click"));
    return true;
  }
  if (s?.typeId !== ROPE || !player.isSneaking || !mayBuild(player)) return false;
  ev.cancel = true;
  system.run(
    safe(() => {
      if (tie(block, player)) consumeHeld(player);
    }, "tie")
  );
  return true;
});
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  if (e.target.typeId !== WRAP) return;
  e.cancel = true;
  const l = e.target.location;
  const rec = loadAt(e.target.dimension, { x: Math.floor(l.x), y: Math.floor(l.y) - 1, z: Math.floor(l.z) });
  const { player, itemStack } = e;
  if (rec) system.run(safe(() => loads.has(keyOf(rec)) && click(rec, player, itemStack), "tied click"));
});

// broken by a player: the rope comes off (none in creative), and the rest of the set goes with it
onAnyBreak(({ block, dim, player }) => {
  const rec = loadAt(dim, block.location);
  if (!rec) return;
  forget(rec);
  const creative = player && isCreative(player);
  for (const p of partsOf(rec)) {
    if (p.x === block.location.x && p.y === block.location.y && p.z === block.location.z) continue;
    const b = blockAt(dim, p);
    if (b && !b.isAir) dim.runCommand(`setblock ${p.x} ${p.y} ${p.z} air${creative ? "" : " destroy"}`);
  }
  if (!creative) dropRope(rec);
});

// ---- moving a load a row up or down (TiedLoads.hoist): the real block, its data and inventory entity, the rope round it
const BLOCKS_NOTHING = new Set(["minecraft:item", "minecraft:xp_orb", "minecraft:arrow", WRAP, "nookworks:rope_span", "nookworks:chain_span", "nookworks:text", "nookworks:label"]);
/** Whether every cell the load enters going dy rows is free; `allow` (a cell key) counts as free (the rope's bottom). */
export function canMove(rec, dy, { allow = null, entities = true } = {}) {
  const dim = world.getDimension(rec.dim);
  const own = new Set(partsOf(rec).map((p) => posKey(dim, p)));
  for (const p of partsOf(rec)) {
    const q = { x: p.x, y: p.y + dy, z: p.z };
    const k = posKey(dim, q);
    if (own.has(k) || k === allow) continue;
    if (q.y < dim.heightRange.min || q.y >= dim.heightRange.max) return false;
    const b = blockAt(dim, q);
    if (!b || !replaceable(b) || loadAt(dim, q)) return false;
    if (entities && dim.getEntities({ location: q, volume: { x: 1, y: 1, z: 1 } }).some((e) => !BLOCKS_NOTHING.has(e.typeId) && !e.typeId.startsWith("nookworks:inv_"))) return false;
  }
  return true;
}
let seq = 0;
/** Moves the load dy rows (cells already checked free). */
export function moveLoad(rec, dy) {
  const dim = world.getDimension(rec.dim);
  const parts = partsOf(rec);
  const min = { x: Math.min(...parts.map((p) => p.x)), y: Math.min(...parts.map((p) => p.y)), z: Math.min(...parts.map((p) => p.z)) };
  const max = { x: Math.max(...parts.map((p) => p.x)), y: Math.max(...parts.map((p) => p.y)), z: Math.max(...parts.map((p) => p.z)) };
  const id = `nookworks:tied_${system.currentTick}_${++seq}`;
  const sm = world.structureManager;
  sm.createFromWorld(id, dim, min, max, { includeEntities: false, includeBlocks: true, saveMode: mc.StructureSaveMode.Memory });
  const ws = wraps(rec);
  // our blocks' data and inventory entities go first, so the block placed finds them
  const moved = [];
  for (const p of parts) {
    const b = blockAt(dim, p);
    const q = { x: p.x, y: p.y + dy, z: p.z };
    const data = store.getKey(posKey(dim, p));
    const inv = b && b.typeId.startsWith("nookworks:") ? entityOf(b, false) : undefined;
    moved.push({ p, q, data, inv });
  }
  for (const m of moved) if (m.data) store.removeKey(posKey(dim, m.p));
  for (const m of moved) {
    if (m.data) {
      store.removeKey(posKey(dim, m.q));
      store.getKey(posKey(dim, m.q), () => m.data);
    }
    if (m.inv) m.inv.teleport({ x: m.inv.location.x, y: m.inv.location.y + dy, z: m.inv.location.z });
  }
  for (const p of parts) dim.runCommand(`setblock ${p.x} ${p.y} ${p.z} air`); // quietly: nothing spills
  try {
    sm.place(id, dim, { x: min.x, y: min.y + dy, z: min.z }, { includeEntities: false });
  } finally {
    sm.delete(id);
  }
  for (const w of ws) w.teleport({ x: w.location.x, y: w.location.y + dy, z: w.location.z });
  unindex(rec);
  world.setDynamicProperty(PREFIX + keyOf(rec), undefined);
  rec.pos = { x: rec.pos.x, y: rec.pos.y + dy, z: rec.pos.z };
  index(rec);
  save(rec);
  for (const p of partsOf(rec)) wrap(dim, p);
  bump();
}

/** The load a Rope whose bottom segment is at `bottom` holds: one with a cell right under it. */
export function heldBy(dim, bottom) {
  return loadAt(dim, add(bottom, DIRS.down));
}
/** Held by a Rope: a cell of the set with a Rope (not Thin Rope) right above it, outside the set. */
export function isHeld(rec) {
  const dim = world.getDimension(rec.dim);
  const own = new Set(partsOf(rec).map((p) => posKey(dim, p)));
  return partsOf(rec).some((p) => {
    const q = add(p, DIRS.up);
    return !own.has(posKey(dim, q)) && blockAt(dim, q)?.typeId === ROPE;
  });
}
/** A rope hoisted or let it down: from now on, let go, it falls. */
export function ropeMoved(rec, dy) {
  moveLoad(rec, dy);
  rec.resting = false;
  rec.falling = 0;
  rec.fy = 0;
  save(rec);
}

// ---- falling (TiedLoadEntity.fall): 0.04 blocks/tick^2 up to 0.98, a row at a time into free cells; it lands on
//      whole blocks and rests there, still tied. A load tied in mid-air rests where it is until a rope moves it.
export function fallTick(rec) {
  if (rec.resting) return;
  if (isHeld(rec)) {
    rec.falling = 0;
    return;
  }
  const dim = world.getDimension(rec.dim);
  const speed = Math.min((rec.falling ?? 0) + GRAVITY, MAX_FALL);
  const y = rec.pos.y + (rec.fy ?? 0); // its bottom: the block stands in the row its bottom is in (fy 0..1)
  const to = y - speed;
  const row = Math.floor(to + 1e-7);
  const rowNow = Math.floor(y + 1e-7);
  if (row === rowNow) {
    rec.falling = speed;
    rec.fy = to - rec.pos.y;
    return;
  }
  // its bottom comes into the next row down
  if (row < dim.heightRange.min) {
    // below the world: gone, as Java's entity falls out
    for (const p of partsOf(rec)) dim.runCommand(`setblock ${p.x} ${p.y} ${p.z} air`);
    forget(rec);
    return;
  }
  if (canMove(rec, -1, { entities: false })) {
    moveLoad(rec, -1);
    rec.falling = speed;
    rec.fy = to - rec.pos.y;
    save(rec);
    return;
  }
  const wasFalling = (rec.falling ?? 0) > GRAVITY;
  rec.falling = 0;
  rec.fy = 0;
  rec.resting = true;
  save(rec);
  if (wasFalling) placeSound(dim, centerOf(rec), rec.type, 1, 0.8);
}
system.runInterval(
  safe(() => {
    load();
    for (const rec of loads.values()) {
      if (rec.resting) continue;
      const dim = world.getDimension(rec.dim);
      if (!blockAt(dim, rec.pos)) continue; // not loaded
      fallTick(rec);
    }
  }, "tied fall"),
  1
);

// ---- killed (/kill, an entity clear): broken open where it stands, as Java's killed load (TiedLoadEntity.remove ->
//      TiedLoads.breakOpen): the block broken with its drops and what it held, no rope
/** Breaks a load open: the record forgotten, each block of its set broken as by an explosion's hand (drops, contents). */
export function breakOpen(rec) {
  if (!loads.has(keyOf(rec))) return false;
  forget(rec);
  const dim = world.getDimension(rec.dim);
  for (const p of partsOf(rec)) {
    const b = blockAt(dim, p);
    if (b && !b.isAir && !b.isLiquid) breakByPlayer(b, undefined);
  }
  return true;
}
world.afterEvents.entityDie.subscribe(
  safe((e) => {
    const w = e.deadEntity;
    let l;
    try {
      l = w.location;
    } catch {
      return;
    }
    const rec = loadAt(w.dimension, { x: Math.floor(l.x), y: Math.floor(l.y) - 1, z: Math.floor(l.z) });
    if (rec) breakOpen(rec);
  }, "wrap killed"),
  { entityTypes: [WRAP] }
);

// ---- a load whose block is gone (blown up, pushed, replaced) is untied and its rope dropped; a wrap gone missing
//      otherwise is drawn again
const missing = new Map();
system.runInterval(
  safe(() => {
    load();
    for (const rec of [...loads.values()]) {
      const dim = world.getDimension(rec.dim);
      const b = blockAt(dim, rec.pos);
      if (!b) continue;
      if (b.typeId !== rec.type) {
        forget(rec);
        dropRope(rec);
        continue;
      }
      for (const p of partsOf(rec)) {
        const k = posKey(dim, p);
        const n = wrapAt(dim, p);
        if (n.length > 1) for (const w of n.slice(1)) w.remove();
        if (n.length) {
          missing.delete(k);
          continue;
        }
        const c = (missing.get(k) ?? 0) + 1;
        missing.set(k, c);
        if (c >= 3) wrap(dim, p), missing.delete(k);
      }
    }
  }, "tied check"),
  20
);
