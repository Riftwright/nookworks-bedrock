// Kitchen Tap (Java's KitchenTapBlock, KitchenTapBlockEntity): set on the side of a Copper Pipe, a cauldron or anything
// holding liquid, its spout pointing away. Turned by hand or by a redstone edge; open, it runs 25 mB a tick from its
// cup (topped up from what it is on, only while something below would take it) into the vessel under the spout, or
// one block lower across air. Bottles and buckets fill at it. Its cup goes with the item.
import { BlockPermutation, ItemStack, system, world } from "@minecraft/server";
import { onBlock, redstoneIn, TICK } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { DIRS, OPPOSITE, HORIZONTAL, add, blockAt, held, isCreative, state, isSolidBlock, safe } from "../lib/util.js";
import { registerFluidHolder, portsOf, portAccepts, portInsert, portExtract, portFluid, portAmount, portGives, containerFor,
  PIPE_FAMILY, COPPER_LINE, sideOff, fill, drain } from "../lib/fluids.js";
import { loopSound } from "../lib/sound.js";
import { say, sound, vanilla, fillHand, carried, setFluidCargo, lookDir } from "./kitchen_util.js";
import { selfDropping } from "./drops.js";
import { isVessel, vesselTakes, pourInto } from "./kitchen_pot.js";

export const TAP = "nookworks:kitchen_tap";
export const CUP = 1000;
export const PER_TICK = 25;
const POUR_SHOWN = 12;
const REACH = 1;
const FITTINGS = new Set(["nookworks:valve", "nookworks:sight_glass"]);
const CAULDRON = /^(minecraft:cauldron|nookworks:.*_cauldron)$/;

export function tapData(block) {
  const d = store.get(block, () => ({ cup: { f: null, n: 0 }, filling: 0, pouredAt: -100 }));
  d.cup ??= { f: null, n: 0 };
  d.filling ??= 0;
  d.pouredAt ??= -100;
  return d;
}
const facingOf = (block) => state(block, "minecraft:cardinal_direction") ?? "north";
const behindOf = (block, facing = facingOf(block)) => blockAt(block.dimension, add(block.location, DIRS[OPPOSITE[facing]]));

// ---- what holds it up: the block behind (Java's canSurvive)
function axisOf(d) {
  return d === "up" || d === "down" ? "y" : d === "north" || d === "south" ? "z" : "x";
}
/** Whether the tap facing `facing` at `block` stands: on a Copper Pipe whose side there is not off (a fitting only on
 * its own line), on a cauldron, or on anything with liquid on that side; never on a pot, a pan or another tap. */
export function supported(block, facing) {
  const there = behindOf(block, facing);
  if (!there) return true; // unloaded: left as it is
  const fam = PIPE_FAMILY[there.typeId];
  if (fam) {
    if (fam !== "copper" || sideOff(there, facing)) return false;
    return !FITTINGS.has(there.typeId) || axisOf(state(there, "minecraft:block_face") ?? "up") === axisOf(facing);
  }
  if (CAULDRON.test(there.typeId)) return true;
  if (isVessel(there.typeId) || there.typeId === TAP) return false;
  return portsOf(there, facing).length > 0;
}

// ---- the cup: a pipe joined to its back pushes in; nothing is drawn out by pipe
registerFluidHolder("kitchen_tap", (b, face) => {
  if (face && face !== OPPOSITE[facingOf(b)]) return [];
  return [{ tank: tapData(b).cup, cap: CUP, accepts: (f) => COPPER_LINE.has(f), gives: false }];
});

// ---- what it is on, and what it pours into
const sourcePorts = (block) => {
  const f = facingOf(block);
  const b = behindOf(block, f);
  return b ? portsOf(b, f).filter((p) => portGives(p, f)) : [];
};
function firstIn(ports) {
  for (const p of ports) if (portAmount(p) > 0 && portFluid(p)) return portFluid(p);
  return null;
}
function gapOpen(b) {
  return !!b && !b.isLiquid && (b.isAir || !isSolidBlock(b));
}
/** The vessel under the spout (a pot or pan, or anything taking liquid from above), or one lower across air. */
export function into(block) {
  let at = add(block.location, DIRS.down);
  for (let gap = 0; ; gap++) {
    const b = blockAt(block.dimension, at);
    if (!b) return null;
    if (isVessel(b.typeId) || portsOf(b, "up").length) return b;
    if (gap >= REACH || !gapOpen(b)) return null;
    at = add(at, DIRS.down);
  }
}
function room(p, f) {
  if (p.room) return p.room(f);
  const t = p.tank;
  return t && (!t.f || t.n <= 0 || t.f === f) ? p.cap - t.n : 0;
}
/** Whether n mB of f would go into the target now (a whole-bucket one: all of n or none). */
export function wouldTake(target, f, n) {
  if (isVessel(target.typeId)) return vesselTakes(target, f, n);
  return portsOf(target, "up").some((p) => portAccepts(p, f, "up") && (p.whole ? n >= p.whole && room(p, f) >= p.whole : room(p, f) > 0));
}
/** Pours up to n mB of f in; returns how much went. */
function pourStep(target, f, n) {
  if (isVessel(target.typeId)) return pourInto(target, f, n);
  let moved = 0;
  for (const p of portsOf(target, "up")) {
    if (moved >= n) break;
    if (!portAccepts(p, f, "up") || (p.whole && n - moved < p.whole)) continue;
    moved += portInsert(p, f, n - moved, "up");
  }
  if (moved > 0) store.save(target);
  return moved;
}
/** Tops the cup up from what the tap is on. */
function draw(block, d, kind) {
  const f = facingOf(block);
  const behind = behindOf(block, f);
  let got = 0;
  for (const p of sourcePorts(block)) {
    const want = CUP - d.cup.n;
    if (want <= 0) break;
    if (portFluid(p) !== kind || portAmount(p) <= 0 || (p.whole && want < p.whole)) continue;
    const n = portExtract(p, p.whole ? p.whole : Math.min(want, portAmount(p)), f);
    if (n > 0) {
      fill(d.cup, CUP, kind, n);
      got += n;
    }
  }
  if (got > 0 && behind) store.save(behind);
  return got;
}

/** One beat's run (Java's run, TICK ticks of it): whether anything poured. */
export function run(block, d) {
  const target = into(block);
  if (!target) {
    d.filling = 0;
    return null;
  }
  const n = PER_TICK * TICK;
  if (d.cup.n < CUP) {
    const kind = d.cup.n > 0 ? d.cup.f : firstIn(sourcePorts(block));
    if (kind && (wouldTake(target, kind, PER_TICK) || wouldTake(target, kind, CUP))) draw(block, d, kind); // nothing waits for nobody
  }
  if (d.cup.n <= 0) {
    d.filling = 0;
    return null;
  }
  const kind = d.cup.f;
  const fell = block.location.y - 1 - target.location.y;
  const went = pourStep(target, kind, Math.min(n, d.cup.n));
  if (went > 0) {
    drain(d.cup, went);
    d.filling = 0;
    return { f: kind, fell, target };
  }
  // a vessel taking only whole buckets (a cauldron): poured for as long as the cup's worth would run, then given it
  if (!wouldTake(target, kind, d.cup.n)) {
    d.filling = 0;
    return null;
  }
  d.filling += TICK;
  if (d.filling * PER_TICK >= d.cup.n) {
    drain(d.cup, pourStep(target, kind, d.cup.n));
    d.filling = 0;
  }
  return { f: kind, fell, target };
}

function stream(block, ran) {
  const top = block.location.y + 0.4;
  const bottom = ran.target.location.y + 1;
  const x = block.location.x + 0.5;
  const z = block.location.z + 0.5;
  for (let y = top; y > bottom; y -= 0.35) {
    try {
      block.dimension.spawnParticle("minecraft:water_drip_particle", { x, y, z });
    } catch {}
  }
  try {
    block.dimension.spawnParticle("minecraft:water_splash_particle", { x, y: bottom + 0.05, z });
  } catch {}
  const thick = ran.f === "vegetable_oil" || ran.f === "biodiesel";
  loopSound(block, "block.kitchen_tap.pour", { pitch: thick ? 0.85 : 1.0 });
}

function setTap(block, s) {
  let perm = block.permutation;
  for (const [k, v] of Object.entries(s)) {
    try {
      perm = perm.withState(`nookworks:${k}`, v);
    } catch {}
  }
  block.setPermutation(perm);
}
/** Java's turn: the new open (and powered) set, the click of the handle when open changed. */
function turn(block, s) {
  const was = !!state(block, "open");
  const open = s.open ?? was;
  setTap(block, { ...s, pouring: open && !!state(block, "pouring") });
  if (was !== open) sound(block, "block.kitchen_tap.turn", 0.5, open ? 1.1 : 0.9);
}

/** How much of f the tap can give a hand now: its cup, then what it is on. */
function outletAmount(block, d) {
  const kind = d.cup.n > 0 ? d.cup.f : firstIn(sourcePorts(block));
  if (!kind) return { kind: null, n: 0 };
  let n = d.cup.f === kind ? d.cup.n : 0;
  for (const p of sourcePorts(block)) if (portFluid(p) === kind && !p.whole) n += portAmount(p);
  return { kind, n };
}
function takeOut(block, d, kind, n) {
  let left = n;
  if (d.cup.f === kind) left -= drain(d.cup, Math.min(left, d.cup.n));
  const f = facingOf(block);
  for (const p of sourcePorts(block)) {
    if (left <= 0) break;
    if (portFluid(p) !== kind || p.whole) continue;
    left -= portExtract(p, left, f);
  }
  const behind = behindOf(block, f);
  if (behind) store.save(behind);
  return n - left;
}

function interact({ block, player }) {
  const d = tapData(block);
  const h = held(player);
  if (h?.typeId === "minecraft:glass_bottle" || h?.typeId === "minecraft:bucket") {
    const bottle = h.typeId === "minecraft:glass_bottle";
    const need = bottle ? 250 : CUP;
    const { kind, n } = outletAmount(block, d);
    const filled = kind && containerFor(h.typeId, kind);
    if (!filled || n < need) return say(player, "message.nookworks.kitchen_tap.nothing");
    takeOut(block, d, kind, need);
    store.save(block);
    fillHand(player, filled[0]);
    vanilla(block, bottle ? "bottle.fill" : "bucket.fill_water", bottle ? 0.8 : 1.0, 1.0);
    return;
  }
  // anything else (an empty hand, a full bucket) turns it
  const open = !state(block, "open");
  turn(block, { open });
  say(player, open ? "message.nookworks.kitchen_tap.open" : "message.nookworks.kitchen_tap.shut");
}

function tick({ block }) {
  if (!supported(block, facingOf(block))) return breakOff(block);
  const d = tapData(block);
  const before = d.cup.n + d.filling * 7 + (d.cup.f ?? "").length;
  // a redstone edge: rising opens it, falling shuts it (a hand may turn it in between)
  const powered = redstoneIn(block) > 0;
  if (powered !== !!state(block, "powered")) turn(block, { powered, open: powered });
  const now = system.currentTick;
  if (state(block, "open")) {
    const ran = run(block, d);
    if (ran) {
      d.pouredAt = now;
      stream(block, ran);
    }
  }
  const shown = now - d.pouredAt <= POUR_SHOWN;
  if (!!state(block, "pouring") !== shown) setTap(block, { pouring: shown });
  if (d.cup.n + d.filling * 7 + (d.cup.f ?? "").length !== before) store.save(block);
}

/** The tap as an item, its cup with it. */
export function tapItem(d) {
  return setFluidCargo(new ItemStack(TAP, 1), d?.cup, CUP);
}
function breakOff(block) {
  block.dimension.spawnItem(tapItem(tapData(block)), block.center());
  store.remove(block);
  block.setType("minecraft:air");
}

// the face clicked to set it, read as the click begins
const clickedFace = new Map();
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId === TAP) clickedFace.set(e.player.id, { face: String(e.blockFace).toLowerCase(), t: system.currentTick });
});

onBlock("kitchen_tap", {
  interact,
  tick,
  placedBy: ({ block, player }) => {
    const cargo = carried(player, TAP);
    const c = clickedFace.get(player.id);
    clickedFace.delete(player.id);
    // on the face clicked, else the nearest way the player looks round that would stand (Java's getStateForPlacement)
    const look = lookDir(player);
    const order = [];
    if (c && system.currentTick - c.t <= 1 && HORIZONTAL.includes(c.face)) order.push(c.face);
    order.push(OPPOSITE[look], ...HORIZONTAL.filter((h) => h !== look && h !== OPPOSITE[look]), look);
    const facing = order.find((f) => supported(block, f));
    if (!facing) {
      store.remove(block);
      block.setType("minecraft:air");
      if (!isCreative(player)) player.getComponent("minecraft:inventory")?.container?.addItem(tapItem({ cup: cargo?.[0] ? { f: cargo[0].id, n: cargo[0].n } : null }));
      return;
    }
    const powered = redstoneIn(block) > 0;
    block.setPermutation(BlockPermutation.resolve(TAP, { "minecraft:cardinal_direction": facing, "nookworks:open": false,
      "nookworks:powered": powered, "nookworks:pouring": false }));
    const d = tapData(block);
    if (cargo?.[0]) d.cup = { f: cargo[0].id, n: Math.min(CUP, cargo[0].n) };
    store.save(block);
  },
  // broken, it drops itself keeping its cup (Java's fluid_contents; its Java table is not rolled as well): nothing in
  // creative, and a blast spares it half the time (survives_explosion, lib/loot.js's even chance)
  broken: ({ block, dim, player, explosion }) => {
    if (player && isCreative(player)) return;
    if (explosion && Math.random() >= 0.5) return;
    const d = store.getKey(store.keyOf(block));
    (dim ?? block.dimension).spawnItem(tapItem(d && (!d._t || d._t === TAP) ? d : null), block.center());
  },
});
selfDropping.add(TAP);
