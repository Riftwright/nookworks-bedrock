// Chairs, stools and benches (docs/spec/misc.md D10; Java's ChairBlock / SeatEntity): a click sits you down, whatever is
// in hand (not sneaking, not riding): an invisible seat entity is ridden. Under a low ceiling the seat goes lower, or
// you can't sit. Getting up puts you in front of the chair if there is room, else beside or behind it.
import { world, system } from "@minecraft/server";
import { onBlock } from "../lib/blocks.js";
import { DIRS, add, blockAt, safe, facing, isSolidBlock, actionbar, tr } from "../lib/util.js";
import { play } from "../lib/sound.js";
import { satAt } from "./full_table.js";
import { DATA } from "../generated/data.js";

const SEAT = "nookworks:seat";
export const SEAT_HEIGHT = 0.42, LOW_SEAT = 0.25;
const HEAD = 1.8 - 0.6; // a rider's head over the seat: their height, less where they sit on it
/** How high above the floor one sits: a chair's seat, a stool's (and a bench's) two pixels lower. */
export const usualHeight = (typeId) => (/_(stool|bench)$/.test(typeId) ? SEAT_HEIGHT - 2 / 16 : SEAT_HEIGHT);
const SEATS = Object.keys(DATA.blockStates).filter((b) => /_(chair|stool|bench)$/.test(b));
const isSeat = (typeId) => typeId?.startsWith("nookworks:") && SEATS.includes(typeId.slice(10));

/** How far up a block's collision reaches inside it, [bottom, top] (null: nothing to bump into). Slabs and trapdoors by
 * their state, vanilla's or ours; an open trapdoor stands at the side: in the way `overhead` (Java takes the lowest
 * point of its shape) but not of someone standing in the middle. Anything else solid is whole. */
export function shapeY(b, overhead = false) {
  if (!isSolidBlock(b)) return null;
  const st = (n) => {
    try {
      return b.permutation.getState(n);
    } catch {
      return undefined;
    }
  };
  if (/slab/.test(b.typeId) && !/double/.test(b.typeId)) {
    const t = st("nookworks:type") ?? st("minecraft:vertical_half") ?? (st("top_slot_bit") ? "top" : "bottom");
    return t === "top" ? [0.5, 1] : t === "double" ? [0, 1] : [0, 0.5];
  }
  if (/trapdoor/.test(b.typeId)) {
    if (st("open_bit") || st("nookworks:open")) return overhead ? [0, 1] : null;
    return st("upside_down_bit") || st("minecraft:vertical_half") === "top" ? [13 / 16, 1] : [0, 3 / 16];
  }
  return [0, 1];
}
/** The underside of what is overhead within three blocks (Infinity: nothing; Java's DismountHelper.findCeilingFrom). */
export function ceilingOver(block) {
  for (let i = 1; i <= 3; i++) {
    const b = blockAt(block.dimension, add(block.location, DIRS.up, i));
    if (!b) return Infinity;
    const s = shapeY(b, true);
    if (s) return b.location.y + s[0];
  }
  return Infinity;
}
/** Java's SeatEntity.seatHeight: the usual height, or lower to keep the head under the ceiling (-1: too low). */
export function seatHeight(usual, ceiling, floorY) {
  const top = ceiling - floorY - HEAD - 0.02;
  return top >= usual ? usual : top >= LOW_SEAT ? top : -1;
}
function seatsOn(block) {
  const l = block.location;
  return block.dimension.getEntities({ type: SEAT, location: block.center(), maxDistance: 1.2 })
    .filter((s) => Math.floor(s.location.x) === l.x && Math.floor(s.location.y + 0.01) === l.y && Math.floor(s.location.z) === l.z);
}
const ridersOf = (s) => s.getComponent("minecraft:rideable")?.getRiders() ?? [];
const sitting = new Map(); // seat id -> {seat, player, block}

export function sit(block, player) {
  for (const s of seatsOn(block)) {
    if (ridersOf(s).length) return false; // taken
    s.remove(); // a leftover: the spot is reused
  }
  const h = seatHeight(usualHeight(block.typeId), ceilingOver(block), block.location.y);
  if (h < 0) {
    actionbar(player, tr("message.nookworks.chair.too_low"));
    return false;
  }
  const c = block.center();
  const seat = block.dimension.spawnEntity(SEAT, { x: c.x, y: block.location.y + h, z: c.z });
  const sat = seat.getComponent("minecraft:rideable")?.addRider(player);
  if (!sat) {
    seat.remove();
    return false;
  }
  sitting.set(seat.id, { seat, player, block });
  play(block, "block.seat.sit", { volume: 1, pitch: 0.95 + Math.random() * 0.1 });
  satAt(block, player); // the pack's quest: four dishes on the table sat down at
  return true;
}

onBlock(SEATS, {
  interact: ({ block, player }) => {
    if (player.isSneaking || player.getComponent("minecraft:riding")) return;
    sit(block, player);
  },
  broken: ({ block, dim }) => {
    const c = { x: block.location.x + 0.5, y: block.location.y + 0.4, z: block.location.z + 0.5 };
    for (const s of dim.getEntities({ type: SEAT, location: c, maxDistance: 1 })) s.remove();
  },
});

/** Where one getting up from the chair stands (Java's getDismountLocationForPassenger): on the floor in front, else to
 * its right, its left, behind, where there is room to stand (null: as the game puts them). With the chair gone, Java
 * takes north for its front; so does facing(). */
const CLOCKWISE = { north: "east", east: "south", south: "west", west: "north" };
const OPP = { north: "south", south: "north", east: "west", west: "east" };
export function getUpAt(block) {
  const front = facing(block), dim = block.dimension;
  for (const side of [front, CLOCKWISE[front], OPP[CLOCKWISE[front]], OPP[front]]) {
    const p = add(block.location, DIRS[side]);
    const at = blockAt(dim, p), below = blockAt(dim, add(p, DIRS.down));
    if (!at || !below) continue;
    // the floor: the top of what is there (a slab, a trapdoor), else of what is under it, less a block
    const s = shapeY(at), u = shapeY(below);
    const floor = s ? s[1] : u ? u[1] - 1 : -Infinity;
    if (!(floor > -Infinity && floor < 1)) continue;
    // room for someone 1.8 tall from there
    let room = true;
    for (let k = Math.floor(floor); room && k < floor + 1.8; k++) {
      const b = k < 0 ? below : k === 0 ? at : blockAt(dim, add(p, DIRS.up, k));
      const c = b && shapeY(b);
      if (!b || (c && c[0] < floor + 1.8 - k && c[1] > floor - k)) room = false;
    }
    if (room) return { x: p.x + 0.5, y: p.y + floor, z: p.z + 0.5 };
  }
  return null;
}

// a seat goes the moment nobody sits on it or its chair is gone; whoever got up stands beside the chair
system.runInterval(
  safe(() => {
    for (const [id, s] of sitting) {
      const { seat, player, block } = s;
      const gone = !seat.isValid;
      const riders = gone ? [] : ridersOf(seat);
      let chair;
      try {
        chair = block.typeId;
      } catch {}
      if (riders.length && isSeat(chair)) continue;
      sitting.delete(id);
      if (!gone) seat.remove();
      try {
        // up off the chair, or off where it was (Java moves the rider of a broken chair too)
        if (player.isValid && !player.getComponent("minecraft:riding") && chair !== undefined) {
          const to = getUpAt(block);
          const l = player.location;
          if (to && Math.abs(l.x - block.location.x - 0.5) < 2 && Math.abs(l.z - block.location.z - 0.5) < 2) player.teleport(to);
        }
      } catch {}
    }
  }, "seats"),
  2
);
// leftovers (a reload, an unloaded chair): seats with nobody on them, or no chair under them
system.runInterval(
  safe(() => {
    for (const dim of ["overworld", "nether", "the_end"].map((d) => world.getDimension(d))) {
      for (const s of dim.getEntities({ type: SEAT })) {
        if (sitting.has(s.id)) continue;
        const b = blockAt(dim, { x: Math.floor(s.location.x), y: Math.floor(s.location.y + 0.01), z: Math.floor(s.location.z) });
        if (!ridersOf(s).length || (b && !isSeat(b.typeId))) s.remove();
      }
    }
  }, "seats"),
  40
);
