// Magnet Chest, Trash Can, Item Warps, Elevators, Item/Precision Sorters (docs/java_spec.md §9).
import { redstoneIn, onBlock, TICK } from "../lib/blocks.js";
import { world, system } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import * as store from "../lib/store.js";
import { packItem, maxStack, packable } from "../lib/store.js";
import { acceptors, containerOf, itemsAt, ontoRail, isOpen, spawnPacked, pullFromHoppers, pushInto, dropSlots, addToSlots } from "../lib/inv.js";
import { DIRS, OPPOSITE, add, blockAt, held, setHeld, tr, state, setStates, safe, facing, isCreative, isSolidBlock } from "../lib/util.js";
import { registerInv, entityOf, containerOfBlock, dropAndRemove } from "../lib/invent.js";
import { itemText, redstoneAllows, redstoneButton, lookHorizontal } from "../lib/machine.js";
import { tagItems } from "../lib/ids.js";
import { DATA } from "../generated/data.js";
import { play } from "../lib/sound.js";
import { forgetBottled } from "./workshop2.js";
import { setting } from "./settings.js";

const setCardinal = (block, dir) => {
  try {
    block.setPermutation(block.permutation.withState("minecraft:cardinal_direction", dir));
  } catch {}
};
const triangle = (mean, dev) => mean + dev * (Math.random() - Math.random()); // Java's RandomSource.triangle

// ---- Magnet Chest (Java's MagnetChestBlockEntity): 27 slots; while not full it pulls in the dropped items within a
// 5-block cube around it; a hopper under it empties it; its iron lid sounds as it opens
const MAGNET_RADIUS = 5;
registerInv("magnet_chest", {
  size: 27,
  beforeOpen: (block) => system.run(() => play(block, "block.iron_lid.open", { volume: 0.5, pitch: 1 + Math.random() * 0.1 })),
  afterClose: (block) => play(block, "block.iron_lid.close", { volume: 0.5, pitch: 1 + Math.random() * 0.1 }),
});
function magnetFull(c) {
  for (let i = 0; i < c.size; i++) {
    const s = c.getItem(i);
    if (!s || s.amount < s.maxAmount) return false;
  }
  return true;
}
onBlock("magnet_chest", {
  place: ({ block }) => entityOf(block),
  broken: ({ block, dim }) => dropAndRemove(block, dim),
  tick: ({ block }) => {
    const c = containerOfBlock(block);
    if (!c) return;
    if (!magnetFull(c)) {
      const l = block.location;
      const box = { location: { x: l.x - MAGNET_RADIUS, y: l.y - MAGNET_RADIUS, z: l.z - MAGNET_RADIUS }, volume: { x: 2 * MAGNET_RADIUS + 1, y: 2 * MAGNET_RADIUS + 1, z: 2 * MAGNET_RADIUS + 1 } };
      for (const it of block.dimension.getEntities({ type: "minecraft:item", ...box })) {
        const s = it.getComponent("minecraft:item")?.itemStack;
        if (!s) continue;
        const rest = c.addItem(s);
        if (rest && rest.amount === s.amount) continue; // full
        try {
          block.dimension.spawnParticle("minecraft:portal_reverse_particle", { x: it.location.x, y: it.location.y + 0.2, z: it.location.z });
        } catch {}
        if (rest) it.dimension.spawnItem(rest, it.location);
        it.remove();
      }
    }
    const below = blockAt(block.dimension, add(block.location, DIRS.down));
    const hc = below?.typeId === "minecraft:hopper" && !below.permutation.getState("toggle_bit") && containerOf(below);
    if (hc) {
      for (let i = 0; i < c.size; i++) {
        const s = c.getItem(i);
        if (!s) continue;
        const one = s.clone();
        one.amount = 1;
        if (!hc.addItem(one)) {
          if (s.amount > 1) {
            s.amount--;
            c.setItem(i, s);
          } else c.setItem(i, undefined);
        }
        break;
      }
    }
  },
});
acceptors.set("nookworks:magnet_chest", (block, p) => {
  const c = containerOfBlock(block);
  if (!c) return p.n;
  return pushInto(c, p);
});

// ---- Trash Can (Java's TrashCanBlockEntity): while powered, anything put in is gone and counted - from hoppers
// pointing into it (drawn here), from what inserts items (machines' outputs, sorters, item warps: an acceptor, as
// Java's item capability on every side), and from a dropper or crafter facing it (their shot caught at its mouth)
const TRASH = "nookworks:trash_can";
/** Takes what it is given while powered (64 an insert, Java's capacity); returns the count left. */
export function swallow(block, p) {
  if (redstoneIn(block) <= 0) return p.n; // off: a line stops and queues rather than leaks (Java)
  const n = Math.min(p.n, 64);
  if (n <= 0) return p.n;
  forgetBottled(p); // a filled Mob Bottle's mob is not left saved in the world
  const d = store.get(block, () => ({ destroyed: 0 }));
  d.destroyed = Math.min(2147483647, (d.destroyed ?? 0) + n);
  store.save(block);
  heard(block);
  return p.n - n;
}
acceptors.set(TRASH, (block, p) => swallow(block, p));
onBlock("trash_can", {
  tick: ({ block }) => {
    const powered = redstoneIn(block) > 0;
    setStates(block, { powered });
    if (!powered) return;
    pullFromHoppers(block, (p) => p.n - swallow(block, p), 64);
    catchShots(block);
  },
  interact: ({ block, player }) => {
    const d = store.get(block, () => ({ destroyed: 0 }));
    player.onScreenDisplay.setActionBar({ rawtext: [tr("nookworks.bedrock.destroyed", d.destroyed)] });
  },
});
// A dropper or crafter puts into a container in front of it (Java); Bedrock's shoots it out, and against the can it
// lies at its mouth: caught there each beat while the can is on (Bedrock tells scripts of no dispensing)
const SHOOTER_FACING = { 0: "down", 1: "up", 2: "north", 3: "south", 4: "west", 5: "east" };
function shootsInto(nb, dir) {
  let f;
  if (nb.typeId === "minecraft:dropper") f = SHOOTER_FACING[nb.permutation.getState("facing_direction")];
  else if (nb.typeId === "minecraft:crafter") f = String(nb.permutation.getState("orientation") ?? "").split("_")[0];
  return f === dir;
}
function catchShots(block) {
  for (const [side, v] of Object.entries(DIRS)) {
    const nb = blockAt(block.dimension, add(block.location, v));
    if (!nb || !shootsInto(nb, OPPOSITE[side])) continue;
    const axis = v.x ? "x" : v.y ? "y" : "z";
    const face = block.location[axis] + (v[axis] > 0 ? 1 : 0); // the face between them
    for (const it of block.dimension.getEntities({ type: "minecraft:item", location: nb.location, volume: { x: 1, y: 1, z: 1 } })) {
      if (Math.abs(it.location[axis] - face) > 0.35) continue; // at its mouth only
      const s = it.getComponent("minecraft:item")?.itemStack;
      if (!s) continue;
      const left = swallow(block, packItem(s));
      if (left <= 0) it.remove();
      else if (left < s.amount) {
        s.amount = left;
        it.dimension.spawnItem(s, it.location);
        it.remove();
      }
    }
  }
}

/** Something taken in: a knock of its tin and the lava's sizzle under it, at most twice a second (Java's
 *  TrashCanBlockEntity.heard). */
const heardAt = new Map();
function heard(block) {
  const k = store.keyOf(block), now = system.currentTick;
  if (now - (heardAt.get(k) ?? -100) < 10) return;
  heardAt.set(k, now);
  if (heardAt.size > 256) heardAt.clear();
  play(block, "block.trash_can.swallow", { volume: 1, pitch: 0.9 + Math.random() * 0.2 });
  play(block, "block.trash_can.burn", { volume: 1, pitch: 1.6 + Math.random() * 0.3 });
}

// ---- Item Warps (Java's ItemWarpSender/ReceiverBlockEntity): a sender holds one stack (dropped on top of it or
// hoppered in) and sends it to the nearest receiver straight below or above (below wins a tie; one sitting on the
// sender itself is passed over), or along its facing for the horizontal ones. A receiver puts it into what holds
// items under it (or in front), else onto the ground once a beat, never onto a bare rail.
const WARP = "nookworks:item_warp_receiver";
const HWARP = "nookworks:horizontal_item_warp_receiver";
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
const ownerOf = (b) => store.getKey(store.keyOf(b))?.owner;
const sameOwner = (a, b) => !a || !b || a === b;
function findReceiver(block, owner) {
  const range = setting("itemWarpRange");
  const from = block.location;
  for (let i = 1; i <= range; i++)
    for (const dy of [-i, i]) {
      const b = blockAt(block.dimension, { x: from.x, y: from.y + dy, z: from.z });
      if (b?.typeId === WARP && !same(add(b.location, DIRS.down), from) && sameOwner(owner, ownerOf(b))) return b;
    }
  return null;
}
function findLineReceiver(block, owner) {
  const range = setting("itemWarpRange");
  const dir = facing(block);
  for (let i = 1; i <= range; i++) {
    const b = blockAt(block.dimension, add(block.location, DIRS[dir], i));
    if (!b) return null; // not loaded
    if (b.typeId === HWARP && !same(add(b.location, DIRS[facing(b)]), block.location) && sameOwner(owner, ownerOf(b))) return b;
  }
  return null;
}
/** What the vertical receiver could not place: the count left. */
function deliverDown(r, p) {
  const dim = r.dimension;
  const below = add(r.location, DIRS.down);
  const nb = blockAt(dim, below);
  if (!nb) return p.n; // wait for the chunk rather than load it
  const into = itemsAt(dim, below, "up");
  if (into) return into(p);
  const onto = ontoRail(dim, below, p);
  if (onto !== null) return onto; // landing on a rail: into a cart there, else kept for the next
  const y = isOpen(nb) ? r.location.y - 0.4 : r.location.y + 1.1;
  spawnPacked(dim, { x: r.location.x + 0.5, y, z: r.location.z + 0.5 }, p);
  return 0;
}
function deliverAhead(r, sender, p) {
  const dim = r.dimension;
  const out = facing(r);
  const q = add(r.location, DIRS[out]);
  if (same(q, sender.location)) return p.n; // facing back into its own sender
  const nb = blockAt(dim, q);
  if (!nb) return p.n;
  const into = itemsAt(dim, q, OPPOSITE[out]);
  if (into) return into(p);
  if (!isOpen(nb)) return p.n; // blocked and no inventory: wait
  const onto = ontoRail(dim, q, p);
  if (onto !== null) return onto;
  const v = DIRS[out];
  spawnPacked(dim, { x: r.location.x + 0.5 + v.x * 0.8, y: r.location.y + 0.3, z: r.location.z + 0.5 + v.z * 0.8 }, p, { x: v.x * 0.1, y: 0, z: v.z * 0.1 });
  return 0;
}
function senderTick(horizontal) {
  return ({ block }) => {
    const d = store.get(block, () => ({ slot: null }));
    // dropped on top (1 to 1.5 above it), or hoppered in
    if (!d.slot) {
      const l = block.location;
      for (const it of block.dimension.getEntities({ type: "minecraft:item", location: { x: l.x, y: l.y + 1, z: l.z }, volume: { x: 1, y: 0.5, z: 1 } })) {
        const s = it.getComponent("minecraft:item")?.itemStack;
        if (!s || !packable(s)) continue;
        d.slot = packItem(s);
        it.remove();
        break;
      }
    }
    if (!d.slot) pullFromHoppers(block, (p) => ((d.slot = p), p.n), 1);
    if (d.slot) {
      const r = horizontal ? findLineReceiver(block, d.owner) : findReceiver(block, d.owner);
      if (r) {
        const left = horizontal ? deliverAhead(r, block, d.slot) : deliverDown(r, d.slot);
        if (left !== d.slot.n)
          for (let i = 0; i < 4; i++)
            try {
              const c = r.center();
              block.dimension.spawnParticle("minecraft:portal_reverse_particle", { x: c.x + triangle(0, 0.3), y: c.y + triangle(0, 0.3), z: c.z + triangle(0, 0.3) });
            } catch {}
        d.slot = left > 0 ? { ...d.slot, n: left } : null;
      }
    }
    store.save(block);
  };
}
const ownPlace = (dirOf) => ({ block, player }) => {
  if (dirOf) setCardinal(block, dirOf(player));
  const d = store.get(block, () => ({ slot: null }));
  d.owner = player.id;
  store.save(block);
};
const dropBuffer = ({ block, dim }) => dropSlots(dim, block.location, [store.getKey(store.keyOf(block))?.slot].filter(Boolean));
onBlock("item_warp_sender", { tick: senderTick(false), broken: dropBuffer, placedBy: ownPlace() });
// the horizontal ones face the way the player looks (Java's getHorizontalDirection)
onBlock("horizontal_item_warp_sender", { tick: senderTick(true), broken: dropBuffer, placedBy: ownPlace(lookHorizontal) });
onBlock("item_warp_receiver", { placedBy: ownPlace() });
onBlock("horizontal_item_warp_receiver", {
  placedBy: ownPlace(lookHorizontal),
  // tapped with an empty hand, it says whose it is
  interact: ({ block, player }) => {
    if (held(player)) return;
    const o = ownerOf(block);
    const key = !o ? "old" : o === player.id ? "yours" : "theirs";
    player.onScreenDisplay.setActionBar({ rawtext: [tr(`message.nookworks.horizontal_item_warp.${key}`)] });
  },
});
for (const s of ["item_warp_sender", "horizontal_item_warp_sender"])
  acceptors.set(`nookworks:${s}`, (block, p) => {
    const d = store.get(block, () => ({ slot: null }));
    if (d.slot) return p.n;
    d.slot = p;
    store.save(block);
    return 0;
  });

// ---- Elevators (Java's Elevators): jump on one to go to the next above with headroom, press sneak to go down
const ELEVATOR = "nookworks:elevator";
const HARMFUL = /^minecraft:(fire|soul_fire|lava|flowing_lava|portal|end_portal|end_gateway|sweet_berry_bush|wither_rose|powder_snow|web)$/;
/** Collision height of what lies on an elevator, if it is thin (a carpet, two layers of snow at most); null if not. */
function thinCover(b) {
  if (/carpet$/.test(b.typeId)) return 1 / 16;
  if (b.typeId === "minecraft:snow_layer") {
    const h = state(b, "height") ?? 0;
    return h <= 1 ? (h * 2) / 16 : null; // one layer has no collision
  }
  return null;
}
const emptyShape = (b) => b.isAir || b.isLiquid || (!isSolidBlock(b) && !/carpet$|^minecraft:snow_layer$/.test(b.typeId));
function headroom(dim, e) {
  for (let i = 1; i <= 2; i++) {
    const b = blockAt(dim, add(e, DIRS.up, i));
    if (!b) return false;
    const thin = i === 1 && thinCover(b) !== null;
    if ((!emptyShape(b) && !thin) || HARMFUL.test(b.typeId)) return false;
  }
  return true;
}
/** The next elevator up or down from `from` with room over it (Java's findDestination), or null. */
export function elevatorDestination(dim, from, up) {
  const range = setting("elevatorRange");
  for (let i = 1; i <= range; i++) {
    const p = add(from, DIRS.up, up ? i : -i);
    if (p.y < dim.heightRange.min || p.y >= dim.heightRange.max) return null;
    const b = blockAt(dim, p);
    if (b?.typeId === ELEVATOR && headroom(dim, p)) return p;
  }
  return null;
}
function standingOn(pl) {
  try {
    if (String(pl.getGameMode()).toLowerCase() === "spectator" || pl.isFlying || pl.isGliding) return null;
  } catch {}
  const l = pl.location;
  const b = blockAt(pl.dimension, { x: Math.floor(l.x), y: Math.floor(l.y - 0.5), z: Math.floor(l.z) });
  return b?.typeId === ELEVATOR ? b.location : null;
}
function ride(pl, from, up) {
  if (pl.getComponent("minecraft:riding")) return false; // the mount would be left behind
  const to = elevatorDestination(pl.dimension, from, up);
  if (!to) return false;
  const on = blockAt(pl.dimension, add(to, DIRS.up));
  const cover = (on && thinCover(on)) ?? 0;
  const half = 0.3;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const l = pl.location;
  pl.teleport({ x: clamp(l.x, to.x + half, to.x + 1 - half), y: to.y + 1 + cover, z: clamp(l.z, to.z + half, to.z + 1 - half) }, { keepVelocity: false });
  // Java resets the fall distance (Elevators.resetFallDistance); scripts can't: a moment of slow falling, so the
  // landing on the elevator below never counts the height left behind (GAPS.md)
  try {
    pl.addEffect("slow_falling", 10, { amplifier: 0, showParticles: false });
  } catch {}
  try {
    pl.dimension.playSound("mob.endermen.portal", { x: to.x + 0.5, y: to.y + 1.5, z: to.z + 0.5 }, { volume: 0.4, pitch: 1.4 }); // PLAYER_TELEPORT
  } catch {}
  return true;
}
const wasRising = new Map();
const wasSneaking = new Map();
system.runInterval(
  safe(() => {
    for (const pl of world.getAllPlayers()) {
      // up: a jump from one (the rising edge of leaving it upwards); down: a press of sneak on one
      const vy = pl.getVelocity().y;
      const rising = (pl.isJumping ?? false) || (!pl.isOnGround && vy > 0.2);
      const jumped = rising && !wasRising.get(pl.id);
      wasRising.set(pl.id, rising);
      const sneaking = pl.isSneaking;
      const pressed = sneaking && !wasSneaking.get(pl.id);
      wasSneaking.set(pl.id, sneaking);
      if (!jumped && !pressed) continue;
      // a jump is seen a moment after it leaves the block: look just under the feet, or a little lower
      let from = standingOn(pl);
      if (!from && jumped) {
        const l = pl.location;
        const b = blockAt(pl.dimension, { x: Math.floor(l.x), y: Math.floor(l.y - 1.2), z: Math.floor(l.z) });
        if (b?.typeId === ELEVATOR) from = b.location;
      }
      if (from) ride(pl, from, jumped);
    }
  }, "elevators"),
  1
);
world.afterEvents.playerLeave.subscribe((e) => {
  wasRising.delete(e.playerId);
  wasSneaking.delete(e.playerId);
});

// ---- Sorters (Java's SorterBlockEntity): 5 input slots filled by hoppers from any side or drawn from the container
// above; registered items leave by the right-hand outlet seen from the front (Swap mirrors it), the rest by the left.
// The Sorter Gear sets the pace; what is kept out, or what the outlet could never take, is not drawn in, and goes
// back up if it is in.
const GEARS = { none: [8, 1], gold: [4, 1], diamond: [2, 1], netherite: [1, 4], velarium: [1, 64] };
const THROW_INTERVAL = 8;
const CLICK_GAP = 40;
const RIGHT = { north: "west", south: "east", east: "north", west: "south" }; // Java's facing.getCounterClockWise
const INPUTS = [0, 1, 2, 3, 4];
const SORTERS = { "nookworks:item_sorter": 9, "nookworks:precision_sorter": 18 };
const precise = (block) => block.typeId === "nookworks:precision_sorter";
for (const s of Object.keys(SORTERS)) {
  onBlock(s, {
    interact: ({ block, player }) => sorterUse(block, player),
    // facing the player (Java: the horizontal direction, opposite)
    placedBy: ({ block, player }) => setCardinal(block, OPPOSITE[lookHorizontal(player)]),
    broken: ({ block, dim }) => {
      const d = store.getKey(store.keyOf(block));
      if (d?.gear) dropSlots(dim, block.location, [{ id: `nookworks:${d.gear}_sorter_gear`, n: 1 }]);
      dropSlots(dim, block.location, (d?.input ?? []).filter(Boolean));
      if (d?.held) dropSlots(dim, block.location, [d.held]);
    },
    tick: ({ block }) => sorterTick(block),
  });
  acceptors.set(s, (block, p) => sorterAccept(block, p));
}
// the Golden, Diamond and Netherite Sorters of old: set down or loaded, one becomes an Item Sorter with that gear
// fitted (unless one is), facing as it did, its filter and load kept (Java's LegacySorterBlock)
for (const g of ["gold", "diamond", "netherite"]) {
  const become = ({ block }) => {
    const dir = facing(block);
    const swapped = !!state(block, "swapped");
    const d = sorterData(block);
    d.gear ??= g;
    block.setType("nookworks:item_sorter");
    setCardinal(block, dir);
    setStates(block, { gear: d.gear, swapped });
    store.set(block, d); // its data now an Item Sorter's
  };
  onBlock(`${g}_sorter`, { place: become, tick: become });
}
export function sorterData(block) {
  // a new sorter stops with a signal; one from before redstone modes always runs (Java: old saves load as ALWAYS)
  const d = store.get(block, () => ({ filter: [], keepOut: [], keepOnly: false, exclude: false, exact: false, gear: null, input: [null, null, null, null, null], cool: 0, rs: 2 }));
  d.filter ??= [];
  d.keepOut ??= [];
  d.input ??= [null, null, null, null, null];
  d.rs ??= 0;
  if (d.held) {
    d.input[0] ??= d.held;
    d.held = null;
  }
  return d;
}
const plain = (p) => !p.name && !p.lore?.length && !p.dmg && !p.ench && !p.dp;
const exactly = (a, b) => a.id === b.id && JSON.stringify([a.name, a.lore, a.dmg, a.ench, a.dp]) === JSON.stringify([b.name, b.lore, b.dmg, b.ench, b.dp]);
/** Whether candidate `p` is caught by a filter entry: an item id, "#tag", "@mod" or (Exact) an item as it was. */
function entryMatches(d, p, e, precision) {
  const exact = precision && d.exact;
  if (typeof e === "string") {
    if (e.startsWith("#")) return tagItems(e.slice(1)).has(p.id) && (!exact || plain(p));
    if (e.startsWith("@")) return p.id.split(":")[0] === e.slice(1) && (!exact || plain(p));
    return p.id === e && (!exact || plain(p));
  }
  return exact ? exactly(p, e) : p.id === e.id;
}
function isRegistered(block, d, p) {
  const precision = precise(block);
  const caught = d.filter.slice(0, SORTERS[block.typeId]).some((e) => entryMatches(d, p, e, precision));
  return (precision && d.exclude) !== caught;
}
function denies(block, d, p) {
  const named = d.keepOut.slice(0, 8).some((e) => entryMatches(d, p, e, precise(block)));
  return named !== !!d.keepOnly;
}
function outletFor(block, d, p) {
  let right = RIGHT[facing(block)];
  if (state(block, "swapped")) right = OPPOSITE[right];
  return isRegistered(block, d, p) ? right : OPPOSITE[right];
}
/** What the outlet could never take: a sorter there that keeps it out, a machine of ours that does not take it. */
function refuses(block, side, p, depth) {
  const q = blockAt(block.dimension, add(block.location, DIRS[side]));
  if (!q || depth > 8) return false;
  if (SORTERS[q.typeId]) return keepsOut(q, sorterData(q), p, depth + 1);
  return false; // a container's own rules (a furnace's slots) are not told to scripts: it takes what it takes
}
function keepsOut(block, d, p, depth = 0) {
  return denies(block, d, p) || refuses(block, outletFor(block, d, p), p, depth);
}
/** Into the outlet: a container, a machine of ours, a cart or boat there; else onto a rail's cart; else thrown out
 * as a dispenser throws, if the way is open. Returns how many went. */
function sorterOutput(block, side, p) {
  const dim = block.dimension;
  const q = add(block.location, DIRS[side]);
  const nb = blockAt(dim, q);
  if (!nb) return 0; // in an unloaded chunk: wait rather than load it
  const into = itemsAt(dim, q, OPPOSITE[side]);
  if (into) return p.n - into(p);
  if (!isOpen(nb)) return 0; // blocked outlet: wait
  const onto = ontoRail(dim, q, p);
  if (onto !== null) return p.n - onto;
  // Java's DefaultDispenseItemBehavior.spawnItem, speed 6
  const v = DIRS[side];
  const c = block.center();
  const speed = Math.random() * 0.1 + 0.2;
  const dev = 0.0172275 * 6;
  spawnPacked(dim, { x: c.x + v.x * 0.7, y: c.y - 0.15625, z: c.z + v.z * 0.7 }, p, { x: triangle(v.x * speed, dev), y: triangle(0.2, dev), z: triangle(v.z * speed, dev) });
  return p.n;
}
function throwsOut(block, side) {
  const q = add(block.location, DIRS[side]);
  const nb = blockAt(block.dimension, q);
  return !!nb && !itemsAt(block.dimension, q, OPPOSITE[side]) && isOpen(nb);
}
/** The container over a sorter it draws from and gives back to: a vanilla one or a Magnet Chest (a crafter's grid is
 * its recipe, not a store; a sorter above gives nothing out). */
function containerAbove(block) {
  const above = blockAt(block.dimension, add(block.location, DIRS.up));
  if (!above || above.typeId === "minecraft:crafter") return undefined;
  if (above.typeId === "nookworks:magnet_chest") return containerOfBlock(above, false);
  return containerOf(above);
}
function giveBack(block, d, slot) {
  const c = containerAbove(block);
  if (!c) return false;
  const p = d.input[slot];
  const left = pushInto(c, p);
  if (left === p.n) return false;
  d.input[slot] = left > 0 ? { ...p, n: left } : null;
  return left === 0;
}
function drawFromAbove(block, d, most) {
  if (most <= 0) return;
  const c = containerAbove(block);
  if (!c) return;
  for (let s = 1; s < 5; s++) if (d.input[s]) return;
  const h = d.input[0];
  for (let i = 0; i < c.size; i++) {
    const s = c.getItem(i);
    if (!s || !packable(s)) continue;
    const p = packItem(s);
    if (h && !exactly(h, p)) continue;
    if (!h && keepsOut(block, d, { ...p, n: 1 })) continue; // left where it is
    const room = Math.min(most, maxStack(p.id) - (h ? h.n : 0));
    if (room <= 0) return; // the input is a full stack already
    const k = Math.min(room, s.amount);
    if (s.amount > k) {
      s.amount -= k;
      c.setItem(i, s);
    } else c.setItem(i, undefined);
    d.input[0] = h ? { ...h, n: h.n + k } : { ...p, n: k };
    return;
  }
}
function sorterTick(block) {
  const d = sorterData(block);
  const gear = d.gear ?? "none";
  const [interval, batch] = GEARS[gear] ?? GEARS.none;
  setStates(block, { gear });
  // hoppers pointing into it, from any side (a hopper's pace: an item a beat)
  pullFromHoppers(block, (p) => p.n - sorterAccept(block, p, true), 1);
  const allowed = redstoneAllows(block, d.rs); // read once a beat, not for one that always runs
  const now = system.currentTick;
  for (let t = 0; t < TICK; t++) {
    if (--d.cool > 0) continue;
    if (!allowed) {
      d.cool = 0; // asked again next tick
      continue;
    }
    d.cool = interval;
    let waiting = false;
    for (const slot of INPUTS) {
      const p = d.input[slot];
      if (!p) continue;
      if (keepsOut(block, d, p)) {
        if (!giveBack(block, d, slot)) waiting = true;
        continue;
      }
      const side = outletFor(block, d, p);
      let n = batch;
      if (interval < THROW_INTERVAL && throwsOut(block, side)) {
        n = Math.min(maxStack(p.id), Math.floor((batch * THROW_INTERVAL) / interval));
        d.cool = THROW_INTERVAL;
      }
      const offered = Math.min(n, p.n);
      const moved = sorterOutput(block, side, { ...p, n: offered });
      if (moved > 0) {
        d.input[slot] = p.n > moved ? { ...p, n: p.n - moved } : null;
        const at = now + t;
        if (at - (d.click ?? -1e9) >= CLICK_GAP || at < d.click) { // (the tick count starts again on a reload)
          d.click = at;
          if (Math.random() < 0.5) play(block, "block.sorter.sort", { volume: 1, pitch: 0.95 + Math.random() * 0.1 });
        }
      }
      if (moved < offered) waiting = true; // the outlet is full or blocked: it keeps what it has
      if (moved > 0) break; // this beat's batch
    }
    if (!waiting) drawFromAbove(block, d, Math.floor((batch * d.cool) / interval));
  }
  store.save(block);
}
/** Put in by a hopper or a machine: what is kept out is refused. Returns the count left. */
function sorterAccept(block, p) {
  const d = sorterData(block);
  if (keepsOut(block, d, p)) return p.n;
  const left = addToSlots(d.input, INPUTS, p);
  if (left !== p.n) store.save(block);
  return left;
}

// ---- the sorter's screen, as forms
function entryText(e) {
  if (typeof e !== "string") return itemText(e.id);
  if (e.startsWith("#")) return { text: e };
  if (e.startsWith("@")) return tr("gui.nookworks.sorter.mod", e.slice(1));
  return itemText(e);
}
/** A filter entry for the held item: on the Precision Sorter one with data is kept as it is (for Exact), else its id. */
function asEntry(h, d, precision) {
  const p = packItem(h);
  p.n = 1;
  return precision && !plain(p) ? p : p.id;
}
function hasEntry(list, e) {
  return list.some((x) => JSON.stringify(x) === JSON.stringify(e));
}
async function sorterUse(block, player) {
  const d = sorterData(block);
  const h = held(player);
  // a Sorter Gear in hand is fitted (the one in it comes out)
  if (h?.typeId.endsWith("_sorter_gear")) {
    const g = h.typeId.slice(10).replace("_sorter_gear", "");
    if (d.gear) dropSlots(block.dimension, add(block.location, DIRS.up), [{ id: `nookworks:${d.gear}_sorter_gear`, n: 1 }]);
    d.gear = g;
    setStates(block, { gear: g });
    if (!isCreative(player)) setHeld(player, h.amount > 1 ? ((h.amount -= 1), h) : undefined);
    store.save(block);
    return;
  }
  const size = SORTERS[block.typeId];
  const precision = precise(block);
  const f = new ActionFormData().title({ rawtext: [{ translate: `block.nookworks.${block.typeId.slice(10)}` }] });
  const body = [tr("nookworks.bedrock.sorter_help"), { text: `\n§7${d.filter.length}/${size}` }];
  for (const p of d.input.filter(Boolean)) body.push({ text: "\n§8" }, tr("gui.nookworks.sorter.holding"), { text: ": " }, itemText(p.id), { text: ` x${p.n}` });
  f.body({ rawtext: body });
  const acts = [];
  const add_ = (label, act) => {
    f.button(label);
    acts.push(act);
  };
  if (h && d.filter.length < size && !hasEntry(d.filter, asEntry(h, d, precision)))
    add_({ rawtext: [{ text: "+ " }, itemText(h.typeId)] }, () => d.filter.push(asEntry(h, d, precision)));
  if (h && precision) add_({ rawtext: [tr("gui.nookworks.sorter.pick_tags")] }, () => system.run(() => tagPicker(block, player, h.typeId)));
  if (h && d.keepOut.length < 8 && !hasEntry(d.keepOut, asEntry(h, d, precision)))
    add_({ rawtext: [tr(d.keepOnly ? "nookworks.bedrock.sorter_only_add" : "nookworks.bedrock.sorter_keepout_add"), { text: " " }, itemText(h.typeId)] }, () => d.keepOut.push(asEntry(h, d, precision)));
  // taken out by what it is (another player may have taken out one before it meanwhile)
  const drop = (list, e) => list.includes(e) && list.splice(list.indexOf(e), 1);
  d.filter.forEach((e) => add_({ rawtext: [{ text: "§c- " }, entryText(e)] }, () => drop(d.filter, e)));
  d.keepOut.forEach((e) => add_({ rawtext: [{ text: "§6- " }, tr(d.keepOnly ? "gui.nookworks.sorter.allow" : "gui.nookworks.sorter.deny"), { text: " " }, entryText(e)] }, () => drop(d.keepOut, e)));
  add_({ rawtext: [tr(d.keepOnly ? "gui.nookworks.sorter.allow" : "gui.nookworks.sorter.deny"), { text: " ⇄" }] }, () => (d.keepOnly = !d.keepOnly));
  if (precision) {
    add_({ rawtext: [tr("gui.nookworks.sorter.blacklist.name"), { text: d.exclude ? ": §aON" : ": §7OFF" }] }, () => (d.exclude = !d.exclude));
    add_({ rawtext: [tr("gui.nookworks.sorter.components.name"), { text: d.exact ? ": §aON" : ": §7OFF" }] }, () => (d.exact = !d.exact));
  }
  add_({ rawtext: [tr("gui.nookworks.sorter.swap")] }, () => setStates(block, { swapped: !state(block, "swapped") }));
  if (d.gear)
    add_({ rawtext: [tr("nookworks.bedrock.sorter_gear_out"), { text: " " }, itemText(`nookworks:${d.gear}_sorter_gear`)] }, () => {
      if (!d.gear) return; // taken out meanwhile (another player)
      dropSlots(block.dimension, add(block.location, DIRS.up), [{ id: `nookworks:${d.gear}_sorter_gear`, n: 1 }]);
      d.gear = null;
      setStates(block, { gear: "none" });
    });
  const rb = redstoneButton(d);
  add_(rb.label, () => {
    rb.run();
    system.run(() => sorterUse(block, player));
  });
  f.button({ rawtext: [tr("gui.done")] });
  const r = await f.show(player);
  if (r.canceled || r.selection === undefined || !acts[r.selection]) return;
  if (!block.isValid || !SORTERS[block.typeId] || store.get(block) !== d) return; // broken (and set again) meanwhile
  acts[r.selection]();
  store.save(block);
}
/** A tag worth listing to sort by (Java's SorterTags.sortable): something in it, not too much (ours whatever their
 * size), and not one of vanilla's of a single thing. */
function sortable(t) {
  const n = tagItems(t).size;
  const ns = t.split(":")[0];
  return n > 0 && (n <= 128 || ns === "nookworks") && !(n === 1 && ns === "minecraft");
}
const TAG_ORDER = (t) => ({ c: 0, minecraft: 1 })[t.split(":")[0]] ?? 2;
/** Java's tag picker: the held item's mod and its tags (those the port carries), each a filter entry that catches all
 * in it; c: tags first, then vanilla's, then the rest. */
async function tagPicker(block, player, id) {
  const d = sorterData(block);
  const size = SORTERS[block.typeId];
  const options = [`@${id.split(":")[0]}`];
  const tags = Object.keys(DATA.tags ?? {}).filter((t) => t.includes(":") && !t.startsWith("block:") && tagItems(t).has(id) && sortable(t));
  tags.sort((a, b) => TAG_ORDER(a) - TAG_ORDER(b) || (a < b ? -1 : a > b ? 1 : 0));
  for (const t of tags) options.push(`#${t}`);
  const label = (o) => (o.startsWith("@") ? tr("gui.nookworks.sorter.mod.all", o.slice(1)) : { text: o });
  const f = new ActionFormData().title({ rawtext: [tr("gui.nookworks.sorter.pick_tags")] });
  f.body({ rawtext: [tr(options.length > 1 ? "gui.nookworks.sorter.pick_tags.tooltip" : "gui.nookworks.sorter.picker.no_tags")] });
  for (const o of options) f.button({ rawtext: [label(o)] });
  f.button({ rawtext: [tr("gui.nookworks.sorter.picker.back")] });
  const r = await f.show(player);
  if (r.canceled || r.selection === undefined) return;
  if (!block.isValid || !SORTERS[block.typeId]) return;
  if (store.get(block) !== d) return;
  if (r.selection >= options.length) return sorterUse(block, player);
  // where it goes: the filter, or the Keep Out / Only These row
  const o = options[r.selection];
  const row = d.keepOnly ? "allow" : "deny";
  const g = new ActionFormData().title({ rawtext: [label(o)] }).body({ rawtext: [label(o)] });
  g.button({ rawtext: [tr("gui.nookworks.sorter.picker.register")] });
  g.button({ rawtext: [tr(`gui.nookworks.sorter.picker.${row}`)] });
  g.button({ rawtext: [tr("gui.nookworks.sorter.picker.back")] });
  const s = await g.show(player);
  if (s.canceled || s.selection === undefined || !block.isValid || !SORTERS[block.typeId] || store.get(block) !== d) return;
  if (s.selection === 2) return tagPicker(block, player, id);
  const say = (key) => player.onScreenDisplay.setActionBar({ rawtext: [tr(key)] });
  if (s.selection === 0) {
    if (hasEntry(d.filter, o)) return say("gui.nookworks.sorter.picker.taken");
    if (d.filter.length >= size) return say("gui.nookworks.sorter.picker.full");
    d.filter.push(o);
  } else {
    if (hasEntry(d.keepOut, o)) return say(`gui.nookworks.sorter.picker.taken_${row}`);
    if (d.keepOut.length >= 8) return say(`gui.nookworks.sorter.picker.${row}_full`);
    d.keepOut.push(o);
  }
  store.save(block);
}
