// Dock-a-Daemon Door, Destination Panel and the If mirror (Java travel/*, ifworld/*).
// - One door per dimension; the first set down is the home door. A door is a gate only when set into a wall (the ten
//   blocks round its doorway full blocks), open, and walked into from its front: the side whoever set it down stood on.
// - The home door leads where each player picked at the Destination Panel beside it, among the places they have been;
//   a return door always leads home. A first trip sets a return door down in a stone-brick frame near where the player
//   last was there (the Nether: where a portal from the home door would come out; the End: a ledge by its platform).
// - The If: Bedrock has no dimensions of a pack's own, so the If is a far part of the overworld picked by six Dice
//   thrown at the home mirror (one number per world, 46,656 places). One mirror stands at home, one in the If.
import { world, system, ItemStack, BlockPermutation, GameMode } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { onBlock } from "../lib/blocks.js";
import { DIRS, OPPOSITE, HORIZONTAL, add, blockAt, held, tr, actionbar, safe, setStates, state, isCreative, randInt } from "../lib/util.js";
import { fullCube, hardness, hasBlockEntity, replaceable } from "./toolkit.js";
import { loadAround } from "../lib/area.js";
import { moment } from "../lib/moments.js";
import { play } from "../lib/sound.js";
import { signalIn } from "./redstone.js";

const DOOR = "nookworks:daemon_door";
const MIRROR = "nookworks:if_mirror";
const MASONRY = "minecraft:stone_bricks";
export const OW = "minecraft:overworld", NETHER = "minecraft:nether", END = "minecraft:the_end", IF = "if";
const COOLDOWN = 40; // ticks before a door takes the same player again
const PAUSE = 20; // the same for a mirror
const SEARCH = 16; // how far round its base a return door is looked for a spot
const SAFE_DROP = 3; // how far one may come out above what one lands on
const THROWS = 6;
const IF_SIZE = 100000; // how far from its middle the If reaches
const END_SPAWN = { x: 100, y: 50, z: 0 };
const NAME = { [OW]: "dimension.minecraft.overworld", [NETHER]: "dimension.minecraft.the_nether", [END]: "dimension.minecraft.the_end", [IF]: "dimension.nookworks.if" };
const ORDER = [OW, NETHER, END, IF];
const placeName = (p) => (NAME[p] ? tr(NAME[p]) : { text: p });
const YAW = { south: 0, west: 90, north: 180, east: -90 };
const ACROSS = { north: "east", south: "east", east: "south", west: "south" };
const keyOf = (p) => `${p.x},${p.y},${p.z}`;
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;
const floor = (l) => ({ x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z) });
const getJ = (k, d) => {
  try {
    return JSON.parse(world.getDynamicProperty(k) ?? "null") ?? d;
  } catch {
    return d;
  }
};
const setJ = (k, v) => world.setDynamicProperty(k, JSON.stringify(v));
const say = (player, key, ...a) => actionbar(player, tr(key, ...a));

// ---- the If's place: one number per world (Java IfWorld)
export function ifData() {
  return getJ("ifWorld", { faces: [], home: null, there: null, setDown: false });
}
const saveIf = (d) => setJ("ifWorld", d);
export const rolled = (d = ifData()) => d.faces.length >= THROWS;
export const ifNumber = (d = ifData()) => d.faces.slice(0, THROWS).join("");
/** Where the If lies: a ring 1,000,000 to 3,000,000 blocks out, as a hash of its number (kept from the first port). */
export function ifPlace(faces) {
  const n = faces.slice(0, THROWS).reduce((s, f) => s * 6 + (f - 1), 0) + 1;
  let h = (n * 2654435761) % 4294967296;
  const ang = (h / 4294967296) * Math.PI * 2;
  h = (h * 1103515245 + 12345) % 2147483648;
  const r = 1000000 + (h / 2147483648) * 2000000;
  return { x: Math.round(Math.cos(ang) * r), z: Math.round(Math.sin(ang) * r) };
}
export function ifOffset(d = ifData()) {
  return rolled(d) ? ifPlace(d.faces) : null;
}
/** The place a spot is in: its dimension, or the If (the overworld far out). */
export function placeOf(dimId, loc) {
  const o = dimId === OW ? ifOffset() : null;
  return o && Math.abs(loc.x - o.x) < IF_SIZE && Math.abs(loc.z - o.z) < IF_SIZE ? IF : dimId;
}
const dimOf = (place) => world.getDimension(place === IF ? OW : place);
const scaleOf = (place) => (place === NETHER ? 1 / 8 : 1);
/** Where a spot in one place lies in another, as a portal would take it (the If is the overworld's double). */
export function scaled(from, to, p) {
  const fo = from === IF ? ifOffset() : null, too = to === IF ? ifOffset() : null;
  const k = scaleOf(from) / scaleOf(to);
  const x = (p.x - (fo?.x ?? 0)) * (1 / k), z = (p.z - (fo?.z ?? 0)) * (1 / k);
  return { x: Math.floor(x + (too?.x ?? 0)), y: p.y, z: Math.floor(z + (too?.z ?? 0)) };
}

// ---- doors kept for the world (Java DaemonDoors): one per place, the home door's place, places that ever had one
export function doorsData() {
  const doors = getJ("doors", {});
  for (const v of Object.values(doors)) delete v.f; // the first port kept the facing too
  const had = getJ("doorPlaces", null) ?? Object.keys(doors);
  let home = world.getDynamicProperty("homeDoor") ?? null;
  if (home && !doors[home]) home = null;
  return { doors, home, had };
}
const saveDoors = (d) => {
  setJ("doors", d.doors);
  setJ("doorPlaces", d.had);
  world.setDynamicProperty("homeDoor", d.home ?? undefined);
};
export function recordDoor(place, pos) {
  const d = doorsData();
  d.doors[place] = { x: pos.x, y: pos.y, z: pos.z };
  if (!d.had.includes(place)) d.had.push(place);
  if (!d.home) d.home = place;
  saveDoors(d);
  return d;
}
function forgetDoor(place, pos) {
  const d = doorsData();
  if (!same(d.doors[place], pos)) return;
  delete d.doors[place];
  if (d.home === place) d.home = null;
  saveDoors(d);
}
const isHome = (place, pos, d = doorsData()) => d.home === place && same(d.doors[place], pos);
const standsAt = (b) => b?.typeId === DOOR && state(b, "half") === "lower";

// ---- each player's travels (Java TravelLog): places been to, where they last were in each, the panel's choice
export function travelLog(player) {
  let log;
  try {
    log = JSON.parse(player.getDynamicProperty("travel") ?? "null");
  } catch {}
  if (!log) {
    // the first port: visited {dim: last seen}, doorTarget
    let old = {};
    try {
      old = JSON.parse(player.getDynamicProperty("visited") ?? "{}");
    } catch {}
    log = { v: Object.keys(old), last: old, to: player.getDynamicProperty("doorTarget") ?? null };
  }
  return log;
}
const saveLog = (player, log) => player.setDynamicProperty("travel", JSON.stringify(log));

const seen = new Map(); // player id -> {place, at}: where the tracker last saw them
/** {@code player} about to be moved on: where they leave from is kept, as Java's TravelLog.onLeave. */
function leaving(player) {
  const log = travelLog(player);
  log.last[placeOf(player.dimension.id, player.location)] = floor(player.location);
  saveLog(player, log);
  seen.delete(player.id);
}
function track(player) {
  const place = placeOf(player.dimension.id, player.location);
  const was = seen.get(player.id);
  seen.set(player.id, { place, at: floor(player.location) });
  const log = travelLog(player);
  let dirty = !player.getDynamicProperty("travel");
  if (was && was.place !== place) {
    log.last[was.place] = was.at;
    dirty = true;
  }
  if (!log.v.includes(place)) {
    log.v.push(place);
    dirty = true;
  }
  if (dirty) saveLog(player, log);
  // the first port rolled the If per player: the world takes the first such number
  const n = player.getDynamicProperty("ifNumber");
  if (n !== undefined) {
    const d = ifData();
    if (!rolled(d) && typeof n === "number" && n >= 1) {
      let k = n - 1;
      d.faces = [];
      for (let i = 0; i < THROWS; i++, k = Math.floor(k / 6)) d.faces.unshift((k % 6) + 1);
      saveIf(d);
    }
    for (const k of ["ifNumber", "ifFaces", "ifReturn", "inIf", "visited", "doorTarget"]) player.setDynamicProperty(k, undefined);
  }
}
system.runInterval(
  safe(() => {
    for (const p of world.getAllPlayers()) track(p);
  }, "travel log"),
  10
);
world.afterEvents.playerDimensionChange.subscribe(
  safe((e) => {
    const log = travelLog(e.player);
    log.last[placeOf(e.fromDimension.id, e.fromLocation)] = floor(e.fromLocation);
    saveLog(e.player, log);
    seen.delete(e.player.id);
  }, "dimension change")
);

// ---- blocks: what may be built over, what stands, what falls
const FALLS = /^minecraft:(gravel|sand|red_sand|suspicious_sand|suspicious_gravel|.*concrete_powder|anvil|chipped_anvil|damaged_anvil|dragon_egg|scaffolding|pointed_dripstone)$|^nookworks:(deepslate_gravel|nether_grit|end_gravel|basalt_gravel)$/;
const FIRE = /^minecraft:(fire|soul_fire)$/;
const LAVA = /^minecraft:(lava|flowing_lava)$/;
const free = (b) => !b || b.isAir || b.isLiquid || replaceable(b); // what a falling block falls into
/** Gravel, sand and the like with nothing under them, or only more of them over a hollow. */
export function mayFall(dim, pos) {
  let p = pos;
  for (let depth = 0; depth < 32; depth++) {
    const b = blockAt(dim, p);
    if (!b || !FALLS.test(b.typeId)) return false;
    p = add(p, DIRS.down);
    if (p.y < dim.heightRange.min || free(blockAt(dim, p))) return true;
  }
  return false;
}
/** Two blocks of open air: nothing to stand inside, no lava, no water, no fire. */
export function open(dim, pos) {
  for (const p of [pos, add(pos, DIRS.up)]) {
    const b = blockAt(dim, p);
    if (!b || b.isLiquid || FIRE.test(b.typeId) || !(b.isAir || replaceable(b))) return false;
    if (b.typeId === "minecraft:water" || LAVA.test(b.typeId)) return false;
  }
  return true;
}
const sturdy = (b) => !!b && fullCube(b);
/** Room to stand: open, over a floor that holds and is not lava, magma, or gravel over a hollow. */
export function standable(dim, pos) {
  if (!open(dim, pos)) return false;
  const f = blockAt(dim, add(pos, DIRS.down));
  return sturdy(f) && !LAVA.test(f.typeId) && f.typeId !== "minecraft:magma" && !mayFall(dim, add(pos, DIRS.down));
}
/** Room to stand, and under it within SAFE_DROP blocks something to land on that is not lava, magma or fire. */
export function safeLanding(dim, pos) {
  if (!open(dim, pos)) return false;
  for (let d = 1; d <= SAFE_DROP; d++) {
    const b = blockAt(dim, add(pos, DIRS.down, d));
    if (b && !b.isAir) return !LAVA.test(b.typeId) && b.typeId !== "minecraft:magma" && !FIRE.test(b.typeId);
  }
  return false;
}
function nearGate(dim, pos) {
  for (let x = -2; x <= 2; x++)
    for (let y = -1; y <= 2; y++)
      for (let z = -2; z <= 2; z++) {
        const t = blockAt(dim, { x: pos.x + x, y: pos.y + y, z: pos.z + z })?.typeId;
        if (t === DOOR || t === MIRROR) return true;
      }
  return false;
}

/** The ten blocks round a door's doorway: beside both halves, under the lower, over the upper, the four corners. */
export function frameCells(lower, front) {
  const a = DIRS[ACROSS[front]];
  const out = [];
  for (let up = -1; up <= 2; up++)
    for (let side = -1; side <= 1; side++) if (side !== 0 || up === -1 || up === 2) out.push({ x: lower.x + a.x * side, y: lower.y + up, z: lower.z + a.z * side });
  return out;
}
export function framed(dim, lower, front) {
  return frameCells(lower, front).every((p) => fullCube(blockAt(dim, p)));
}
const frameable = (b) => !!b && !fullCube(b) && hardness(b.typeId) >= 0 && !hasBlockEntity(b);
/** Each block round the doorway that is not a full block made one of stone bricks (never one holding anything). */
function frame(dim, lower, front) {
  for (const p of frameCells(lower, front)) {
    const b = blockAt(dim, p);
    if (frameable(b)) b.setType(MASONRY);
  }
}
/** A door may go in a frame where each block of it is full already or may be built over, and nothing falls. */
function doorFits(dim, lower, front) {
  for (const p of frameCells(lower, front)) {
    const b = blockAt(dim, p);
    if (!b || mayFall(dim, p)) return false;
    if (fullCube(b)) continue;
    if (hasBlockEntity(b) || !(b.isAir || replaceable(b)) || hardness(b.typeId) < 0) return false;
  }
  return true;
}
/** A two-high block set down whole: the cell above cleared first, then the lower half, then the upper. */
export function setTwoHigh(dim, pos, typeId, states) {
  const up = blockAt(dim, add(pos, DIRS.up));
  up.setType("minecraft:air");
  blockAt(dim, pos).setPermutation(BlockPermutation.resolve(typeId, { ...states, "nookworks:half": "lower" }));
  up.setPermutation(BlockPermutation.resolve(typeId, { ...states, "nookworks:half": "upper" }));
}
/** What a trip sets down: a door in its frame, open, or the If's mirror, its glass towards `out`. */
export const DOOR_PLACER = {
  fits: doorFits,
  place(dim, pos, out) {
    frame(dim, pos, out);
    setTwoHigh(dim, pos, DOOR, { "minecraft:cardinal_direction": out, "nookworks:open": true, "nookworks:hinge": "left" });
  },
};
export const MIRROR_PLACER = {
  fits: () => true,
  place(dim, pos, out) {
    setTwoHigh(dim, pos, MIRROR, { "minecraft:cardinal_direction": out });
  },
};

/** The top of a column (Java's MOTION_BLOCKING height: the first open cell over what is there), and the ground under leaves. */
function heights(dim, x, z, top) {
  let y = top;
  try {
    const t = dim.getTopmostBlock({ x, z });
    if (t) y = Math.min(top, t.location.y + 1);
  } catch {}
  let g = y;
  while (g > dim.heightRange.min + 1) {
    const b = blockAt(dim, { x, y: g - 1, z });
    if (!b || !(b.isAir || /leaves/.test(b.typeId) || (!b.isLiquid && replaceable(b)))) break;
    g--;
  }
  return { height: y, ground: g };
}
const hasSky = (dim) => dim.id === OW;
const topOf = (dim) => (dim.id === NETHER ? 125 : dim.heightRange.max - 3);
const inBox = (box, p) => !!box && p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y && p.z >= box.min.z && p.z <= box.max.z;
export function endPlatform() {
  const y = END_SPAWN.y - 1;
  return { min: { x: END_SPAWN.x - 3, y: y - 1, z: END_SPAWN.z - 3 }, max: { x: END_SPAWN.x + 3, y: y + 4, z: END_SPAWN.z + 3 } };
}

/**
 * Sets a two-high thing (a return door, the If's mirror) down near `base` as a portal is set down: on the nearest spot
 * with standing room in front of it within SEARCH blocks, never within two blocks of another door or mirror, nor in
 * `avoid`; with `underSky` (a place the player has not been) a spot under the open sky only. With none, on a little
 * stone-brick floor of its own. Resolves to where its lower half went, or null.
 */
export async function setDown(dim, base, underSky, placer, avoid = null) {
  const sky = underSky && hasSky(dim);
  const top = topOf(dim);
  if (!(await loadAround(dim, base, 2, 200))) return null;
  // spots nearest first; up to SEARCH blocks above and below the base first, then the rest of each column (Bedrock
  // reads blocks slowly: the whole height at once took too long)
  const tried = new Set();
  for (const band of [SEARCH, Infinity]) {
    const spots = [];
    const scan = function* () {
      for (let x = base.x - SEARCH; x <= base.x + SEARCH; x++) {
        for (let z = base.z - SEARCH; z <= base.z + SEARCH; z++) {
          const { height, ground } = heights(dim, x, z, top);
          const lowest = sky ? Math.max(dim.heightRange.min + 1, ground) : dim.heightRange.min + 1;
          for (let y = Math.min(height, base.y + band); y >= Math.max(lowest, base.y - band); y--) {
            const at = { x, y, z };
            if (tried.has(keyOf(at))) continue;
            tried.add(keyOf(at));
            if (standable(dim, at) && !inBox(avoid, at)) spots.push({ at, d: (x - base.x) ** 2 + (y - base.y) ** 2 + (z - base.z) ** 2 });
          }
          yield; // a column a step: the game goes on between
        }
      }
    };
    await new Promise((resolve) => system.runJob((function* () {
      yield* scan();
      resolve();
    })()));
    spots.sort((a, b) => a.d - b.d);
    for (const { at } of spots) {
      if (nearGate(dim, at)) continue;
      const out = HORIZONTAL.find((s) => {
        const f = add(at, DIRS[s]);
        return standable(dim, f) && !inBox(avoid, f) && placer.fits(dim, at, s);
      });
      if (!out) continue;
      placer.place(dim, at, out);
      return at;
    }
  }
  return ownFloor(dim, base, sky, placer, top);
}

/** No spot: a little floor of its own, on the surface (a raft at sea) or as a portal's, a rim round it where it is high. */
function ownFloor(dim, base, sky, placer, top) {
  const min = dim.heightRange.min;
  let y;
  if (sky) y = Math.max(min + 1, Math.min(top - 1, heights(dim, base.x, base.z, top).ground));
  else {
    const low = Math.max(min + 1, 70), high = top - 8;
    y = high < low ? Math.max(min + 1, Math.min(top - 1, base.y)) : Math.max(low, Math.min(high, base.y));
  }
  const start = { x: base.x, y, z: base.z };
  const out = "north";
  const room = [start, add(start, DIRS.up), add(start, DIRS.north), add(add(start, DIRS.north), DIRS.up)];
  const cleared = [], masonry = [];
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 2; dy++)
      for (let dz = -2; dz <= 1; dz++) {
        const p = { x: start.x + dx, y: start.y + dy, z: start.z + dz };
        const b = blockAt(dim, p);
        if (!b || hardness(b.typeId) < 0) continue; // bedrock and the like stay
        if (room.some((r) => same(r, p))) {
          if (hasBlockEntity(b)) return null; // a chest where the room would be: not cleared away
          if (!b.isAir) cleared.push(b);
        } else if ((dy === -1 && (!sturdy(b) || mayFall(dim, p))) || b.isLiquid) {
          if (!hasBlockEntity(b)) masonry.push(b);
        }
      }
  if (!sky)
    for (let dx = -2; dx <= 2; dx++)
      for (let dz = -3; dz <= 2; dz++) {
        if (Math.abs(dx) !== 2 && dz !== -3 && dz !== 2) continue;
        const p = { x: start.x + dx, y: start.y, z: start.z + dz };
        const b = blockAt(dim, p);
        if (b && (b.isAir || replaceable(b)) && !hasBlockEntity(b) && !sturdy(blockAt(dim, add(p, DIRS.down)))) masonry.push(b);
      }
  if (placer === DOOR_PLACER && frameCells(start, out).some((p) => {
    const b = blockAt(dim, p);
    return !b || (!fullCube(b) && (hasBlockEntity(b) || hardness(b.typeId) < 0));
  }))
    return null;
  for (const b of cleared) b.setType("minecraft:air");
  for (const b of masonry) b.setType(MASONRY);
  placer.place(dim, start, out);
  return start;
}

/** The End's first door: a ledge of stone bricks east of the obsidian platform, the door at its far end (Java endLanding). */
async function endLanding(end) {
  const y = END_SPAWN.y - 1, west = END_SPAWN.x + 3, east = west + 4;
  const door = { x: east - 1, y, z: END_SPAWN.z };
  if (!(await loadAround(end, door, 1, 200))) return null;
  const doorFrame = frameCells(door, "west").map(keyOf);
  const masonry = [], cleared = [];
  let clear = true;
  for (let x = west; x <= east && clear; x++)
    for (let z = END_SPAWN.z - 2; z <= END_SPAWN.z + 2 && clear; z++) {
      const fl = blockAt(end, { x, y: y - 1, z });
      if (fl && (fl.isAir || replaceable(fl))) masonry.push(fl);
      const rim = x === east || Math.abs(z - END_SPAWN.z) === 2;
      for (let up = 0; up <= 2; up++) {
        const p = { x, y: y + up, z };
        if (doorFrame.includes(keyOf(p))) continue;
        const b = blockAt(end, p);
        if (!b) {
          clear = false;
          break;
        }
        if (rim && up === 0) {
          if (b.isAir || replaceable(b)) masonry.push(b);
        } else if (!b.isAir) {
          if (!replaceable(b) || hasBlockEntity(b)) {
            clear = false;
            break;
          }
          cleared.push(b);
        }
      }
    }
  if (!clear || !doorFits(end, door, "west")) return setDown(end, { x: END_SPAWN.x + 5, y: END_SPAWN.y, z: END_SPAWN.z }, false, DOOR_PLACER, endPlatform());
  // the platform the ledge joins, as an end portal makes it
  for (let dx = -2; dx <= 2; dx++)
    for (let dz = -2; dz <= 2; dz++)
      for (let dy = -1; dy <= 2; dy++) blockAt(end, { x: END_SPAWN.x + dx, y: y + dy, z: END_SPAWN.z + dz })?.setType(dy === -1 ? "minecraft:obsidian" : "minecraft:air");
  for (const b of masonry) b.setType(MASONRY);
  for (const b of cleared) b.setType("minecraft:air");
  DOOR_PLACER.place(end, door, "west");
  return door;
}

/**
 * Where to come out at a two-high door or mirror whose front is `out`: in front if it is a safe landing, else behind,
 * else the nearest standing room within two blocks, else in front or behind with room at all; null with none.
 */
export function standingRoom(dim, at, out) {
  const front = add(at, DIRS[out]), back = add(at, DIRS[OPPOSITE[out]]);
  if (safeLanding(dim, front)) return front;
  if (safeLanding(dim, back)) return back;
  let best = null, bd = Infinity;
  for (let x = -2; x <= 2; x++)
    for (let y = -1; y <= 1; y++)
      for (let z = -2; z <= 2; z++) {
        const c = { x: at.x + x, y: at.y + y, z: at.z + z };
        const d = (c.x - front.x) ** 2 + (c.y - front.y) ** 2 + (c.z - front.z) ** 2;
        if (d < bd && standable(dim, c)) {
          best = c;
          bd = d;
        }
      }
  return best ?? (open(dim, front) ? front : open(dim, back) ? back : null);
}
function arrival(dim, at, out, behindFaces) {
  const stand = standingRoom(dim, at, out);
  if (!stand) return null;
  const behind = same(stand, add(at, DIRS[OPPOSITE[out]]));
  return { dim, loc: { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }, yaw: YAW[behind ? behindFaces : out] };
}
/** In front of the door, facing away from it, the door opened behind them (Java arriveAt). */
function arriveAtDoor(dim, door) {
  const b = blockAt(dim, door);
  const out = state(b, "minecraft:cardinal_direction") ?? "north";
  const a = arrival(dim, door, out, OPPOSITE[out]);
  if (a && !state(b, "open")) setOpen(b, true);
  return a;
}
function arriveAtMirror(dim, mirror) {
  const out = state(blockAt(dim, mirror), "minecraft:cardinal_direction") ?? "north";
  return arrival(dim, mirror, out, OPPOSITE[out]);
}

/** The player's respawn point, or the world's spawn when that is in the If. */
async function respawn(player) {
  let sp;
  try {
    sp = player.getSpawnPoint();
  } catch {}
  if (sp && placeOf(sp.dimension.id, sp) !== IF) return { dim: sp.dimension, loc: { x: sp.x + 0.5, y: sp.y, z: sp.z + 0.5 } };
  const ow = world.getDimension(OW);
  const s = world.getDefaultSpawnLocation();
  let y = s.y;
  if (y > ow.heightRange.max) {
    await loadAround(ow, { x: s.x, y: 64, z: s.z }, 1);
    try {
      y = (ow.getTopmostBlock({ x: s.x, z: s.z })?.location.y ?? 64) + 1;
    } catch {
      y = 64;
    }
  }
  return { dim: ow, loc: { x: s.x + 0.5, y, z: s.z + 0.5 } };
}

/** The first stack of an item in the player's inventory: what a door or mirror taken up is set down again from. */
function carried(player, typeId) {
  const inv = player.getComponent("minecraft:inventory")?.container;
  if (!inv) return null;
  for (let i = 0; i < inv.size; i++) if (inv.getItem(i)?.typeId === typeId) return { inv, i };
  return null;
}
function useCarried(c) {
  if (!c) return;
  const s = c.inv.getItem(c.i);
  if (s.amount > 1) {
    s.amount--;
    c.inv.setItem(c.i, s);
  } else c.inv.setItem(c.i, undefined);
}

// ---- the door
function setOpen(block, open) {
  const lower = state(block, "half") === "upper" ? blockAt(block.dimension, add(block.location, DIRS.down)) : block;
  if (!lower) return;
  setStates(lower, { open });
  const up = blockAt(block.dimension, add(lower.location, DIRS.up));
  if (up?.typeId === DOOR) setStates(up, { open });
}
// a signal at either half opens it and shuts it as it goes; only as it changes, so a hand works it between (Java
// DoorBlock.neighborChanged; set down where a signal is, it stands open)
const doorPowered = new Map(); // the lower half's place -> whether it took a signal when last looked at
const doorKey = (b) => `${b.dimension.id}|${b.location.x},${b.location.y},${b.location.z}`;
export function doorSignal(lower) {
  const up = blockAt(lower.dimension, add(lower.location, DIRS.up));
  return signalIn(lower) > 0 || (up?.typeId === DOOR && signalIn(up) > 0);
}
onBlock("daemon_door", {
  tick: ({ block }) => {
    if (state(block, "half") !== "lower") return;
    const k = doorKey(block), now = doorSignal(block), was = doorPowered.get(k);
    doorPowered.set(k, now);
    if (was === undefined || was === now || now === !!state(block, "open")) return; // first looked at: taken as it stands
    setOpen(block, now);
    block.dimension.playSound(now ? "block.barrel.open" : "block.barrel.close", block.center());
  },
  placedBy: ({ block, player }) => {
    const place = placeOf(block.dimension.id, block.location);
    const there = doorsData().doors[place];
    const above = blockAt(block.dimension, add(block.location, DIRS.up));
    const refuse = (msg) => {
      block.setType("minecraft:air");
      if (player && !isCreative(player)) player.dimension.spawnItem(new ItemStack(DOOR, 1), player.location);
      if (msg && player) actionbar(player, msg);
    };
    if (there && !same(there, block.location)) {
      const b = blockAt(dimOf(place), there);
      if (!b || standsAt(b)) return refuse(tr("message.nookworks.daemon_door.one_here", there.x, there.y, there.z));
      forgetDoor(place, there); // loaded and gone
    }
    if (!above || !(above.isAir || replaceable(above))) return refuse(null);
    setStates(block, { half: "lower", hinge: "left" });
    above.setPermutation(block.permutation.withState("nookworks:half", "upper"));
    recordDoor(place, block.location);
    const powered = doorSignal(block);
    doorPowered.set(doorKey(block), powered);
    if (powered) setOpen(block, true);
    if (player) say(player, isHome(place, block.location) ? "message.nookworks.daemon_door.home" : "message.nookworks.daemon_door.return");
  },
  interact: ({ block, player }) => {
    const lower = state(block, "half") === "upper" ? blockAt(block.dimension, add(block.location, DIRS.down)) : block;
    if (!lower) return;
    const opening = !state(lower, "open");
    setOpen(lower, opening);
    block.dimension.playSound(opening ? "block.barrel.open" : "block.barrel.close", lower.center());
    if (!opening) return;
    // opened where it would lead somewhere but stands in no wall: it says it must be set into one
    const place = placeOf(lower.dimension.id, lower.location);
    const d = doorsData();
    const to = travelLog(player).to;
    const leads = isHome(place, lower.location, d) ? !!to && to !== place : !!d.home;
    if (leads && !framed(lower.dimension, lower.location, state(lower, "minecraft:cardinal_direction") ?? "north"))
      say(player, "message.nookworks.daemon_door.unframed");
  },
  broken: ({ block, perm, dim }) => {
    const half = perm.getState("nookworks:half");
    const other = blockAt(dim, add(block.location, half === "lower" ? DIRS.up : DIRS.down));
    if (other?.typeId === DOOR) other.setType("minecraft:air");
    const lower = half === "lower" ? block.location : add(block.location, DIRS.down);
    forgetDoor(placeOf(dim.id, lower), lower);
  },
});

const lastTrip = new Map(); // player id -> tick of their last trip (door or mirror)
const busy = new Set();
const prevAt = new Map(); // player id -> where they were a look ago: which way they move
/** A player stepping into an open doorway from the front, moving towards its back. */
system.runInterval(
  safe(() => {
    for (const p of world.getAllPlayers()) {
      const l = p.location;
      const was = prevAt.get(p.id);
      prevAt.set(p.id, { x: l.x, z: l.z });
      if (!was || busy.has(p.id)) continue;
      let gm;
      try {
        gm = p.getGameMode();
      } catch {}
      if (gm === GameMode.Spectator || !p.isValid) continue;
      // Java's doorway: the middle of the block, ten pixels square
      const fx = Math.floor(l.x), fz = Math.floor(l.z);
      if (Math.abs(l.x - fx - 0.5) > 0.61 || Math.abs(l.z - fz - 0.5) > 0.61) continue;
      for (const dy of [0, 1]) {
        const b = blockAt(p.dimension, { x: fx, y: Math.floor(l.y) + dy, z: fz });
        if (b?.typeId !== DOOR || !state(b, "open")) continue;
        const lower = state(b, "half") === "upper" ? blockAt(p.dimension, add(b.location, DIRS.down)) : b;
        const front = DIRS[state(lower, "minecraft:cardinal_direction") ?? "north"];
        if ((l.x - was.x) * front.x + (l.z - was.z) * front.z >= 0) break;
        walkIn(p, lower);
        break;
      }
    }
  }, "doors"),
  2
);

async function walkIn(player, door) {
  if ((lastTrip.get(player.id) ?? -1e9) + COOLDOWN > system.currentTick) return;
  lastTrip.set(player.id, system.currentTick); // also when it goes nowhere: said once, not every tick in the doorway
  const dim = door.dimension, pos = door.location;
  const front = state(door, "minecraft:cardinal_direction") ?? "north";
  if (!framed(dim, pos, front)) return; // a door like any other
  busy.add(player.id);
  try {
    const place = placeOf(dim.id, pos);
    if (!doorsData().doors[place]) recordDoor(place, pos); // set down by a command, or from before it was kept
    const outward = isHome(place, pos);
    const to = outward ? await out(player, place, pos) : await home(player);
    if (to) go(player, dim, pos, to, "door");
  } finally {
    busy.delete(player.id);
  }
}

/** The door recorded in a place, if it still stands (loaded to see); else forgotten. */
async function existing(place) {
  const pos = doorsData().doors[place];
  if (!pos) return null;
  const dim = dimOf(place);
  if (!(await loadAround(dim, pos, 1))) return pos; // not to be seen: taken at its word
  if (standsAt(blockAt(dim, pos))) return pos;
  forgetDoor(place, pos);
  return null;
}
async function frameIfBare(dim, pos) {
  const front = state(blockAt(dim, pos), "minecraft:cardinal_direction") ?? "north";
  if (framed(dim, pos, front)) return true;
  if (doorFits(dim, pos, front)) frame(dim, pos, front);
  return framed(dim, pos, front);
}

/** Through the home door: to the place the player chose at the panel. */
async function out(player, from, door) {
  const log = travelLog(player);
  const to = log.to;
  if (!to || to === from) return null; // set off at the panel: a door like any other
  if (to === IF && !rolled()) return say(player, "message.nookworks.daemon_door.gone"), null;
  if (!log.v.includes(to)) return say(player, "message.nookworks.daemon_door.not_been", placeName(to)), null;
  let dim;
  try {
    dim = dimOf(to);
  } catch {
    return say(player, "message.nookworks.daemon_door.gone"), null;
  }
  let there = await existing(to);
  if (!there) {
    // the first door there is the trip's to set down; one taken up since is set down again from the traveller's pocket
    const c = doorsData().had.includes(to) && !isCreative(player) ? carried(player, DOOR) : undefined;
    if (c === null) return say(player, "message.nookworks.daemon_door.taken_up", placeName(to)), null;
    let base = log.last[to];
    // a world of another measure (the Nether's eighth): its door where a portal from this door would come out
    if (scaleOf(from) !== scaleOf(to)) base = scaled(from, to, door);
    if (!base && to === END) there = await endLanding(dim);
    else there = await setDown(dim, base ?? scaled(from, to, door), !log.last[to], DOOR_PLACER, to === END ? endPlatform() : null);
    if (!there) return say(player, "message.nookworks.daemon_door.no_room"), null;
    useCarried(c);
    recordDoor(to, there);
  } else if (!(await loadAround(dim, there, 1)) || !(await frameIfBare(dim, there))) {
    // out of a wall and not to be walled in: arrived there, they would find an ordinary door and no way back
    return say(player, "message.nookworks.daemon_door.far_unframed", placeName(to)), null;
  }
  const a = arriveAtDoor(dim, there);
  if (!a) say(player, "message.nookworks.daemon_door.blocked");
  return a;
}

/** Through a return door: to the home door, or with none standing, the respawn point. */
async function home(player) {
  const d = doorsData();
  const there = d.home ? await existing(d.home) : null;
  if (!there || !isHome(d.home, there)) {
    say(player, "message.nookworks.daemon_door.no_home");
    return respawn(player);
  }
  const dim = dimOf(d.home);
  await loadAround(dim, there, 1);
  const a = arriveAtDoor(dim, there);
  if (a) return a;
  say(player, "message.nookworks.daemon_door.blocked_home");
  return respawn(player);
}

/** Moves the player through a door or mirror; the gate's sounds and motes at both ends. */
function go(player, fromDim, gate, to, kind) {
  const fromPlace = placeOf(fromDim.id, gate);
  leaving(player);
  try {
    player.teleport(to.loc, to.yaw === undefined ? { dimension: to.dim } : { dimension: to.dim, rotation: { x: 0, y: to.yaw } });
  } catch {
    say(player, "message.nookworks.daemon_door.refused");
    return false;
  }
  const at = { x: Math.floor(to.loc.x), y: Math.floor(to.loc.y), z: Math.floor(to.loc.z) };
  const mid = { x: at.x + 0.5, y: at.y + 1, z: at.z + 0.5 };
  if (kind === "door") {
    fromDim.playSound("mob.endermen.portal", { x: gate.x + 0.5, y: gate.y + 0.5, z: gate.z + 0.5 }, { volume: 0.5, pitch: 1.4 });
    to.dim.playSound("mob.endermen.portal", mid, { volume: 0.5, pitch: 1.4 });
    motes(to.dim, mid, "minecraft:portal_reverse_particle", 20);
  } else {
    fromDim.playSound("chime.amethyst_block", { x: gate.x + 0.5, y: gate.y + 1.5, z: gate.z + 0.5 }, { volume: 1, pitch: 0.6 });
    to.dim.playSound("chime.amethyst_block", mid, { volume: 1, pitch: 0.8 });
    motes(to.dim, mid, "minecraft:endrod", 12);
  }
  lastTrip.set(player.id, system.currentTick);
  try {
    player.clearVelocity();
  } catch {}
  if (placeOf(to.dim.id, to.loc) === IF && fromPlace !== IF) moment(player, "if_world");
  return true;
}
function motes(dim, at, particle, n) {
  for (let i = 0; i < n; i++)
    try {
      dim.spawnParticle(particle, { x: at.x + (Math.random() - 0.5) * 0.6, y: at.y + (Math.random() - 0.5) * 1.2, z: at.z + (Math.random() - 0.5) * 0.6 });
    } catch {}
}

// ---- the Destination Panel: picks, per player, where the home door beside it leads
const REACH = 2;
export function doorNear(dim, panel) {
  let best = null, bd = Infinity;
  for (let x = -REACH; x <= REACH; x++)
    for (let y = -REACH; y <= 1; y++)
      for (let z = -REACH; z <= REACH; z++) {
        const p = { x: panel.x + x, y: panel.y + y, z: panel.z + z };
        const d = x * x + y * y + z * z;
        if (d < bd && standsAt(blockAt(dim, p))) {
          best = p;
          bd = d;
        }
      }
  return best;
}
/** The places a player may pick: those they have been to but here, the overworld, Nether, End and If first. */
export function choices(log, here) {
  const r = (p) => (ORDER.includes(p) ? ORDER.indexOf(p) : 99);
  return log.v.filter((p) => p !== here && (p !== IF || rolled())).sort((a, b) => r(a) - r(b) || a.localeCompare(b));
}
onBlock("destination_panel", {
  interact: ({ block, player }) => {
    const door = doorNear(block.dimension, block.location);
    const d = doorsData();
    const place = door && placeOf(block.dimension.id, door);
    if (!door) return say(player, "message.nookworks.destination_panel.no_door");
    if (!isHome(place, door, d)) {
      if (!d.home) return say(player, "message.nookworks.destination_panel.no_home");
      return say(player, "message.nookworks.destination_panel.leads_home", placeName(d.home));
    }
    system.run(() => panelForm(player, place));
  },
});
async function panelForm(player, here) {
  const log = travelLog(player);
  const list = choices(log, here);
  const cur = list.includes(log.to) ? log.to : null;
  const body = !list.length ? [tr("gui.nookworks.destination_panel.none")]
    : cur ? [tr("gui.nookworks.destination_panel.opens_onto", placeName(cur)), { text: "\n" }, tr("gui.nookworks.destination_panel.walk_through")]
    : [tr("gui.nookworks.destination_panel.nowhere"), { text: "\n" }, tr("gui.nookworks.destination_panel.pick")];
  const f = new ActionFormData().title({ rawtext: [tr("block.nookworks.destination_panel")] }).body({ rawtext: body });
  const mark = (on) => ({ text: on ? "§2> " : "" });
  f.button({ rawtext: [mark(!cur), tr("gui.nookworks.destination_panel.off")] });
  for (const c of list) f.button({ rawtext: [mark(c === cur), placeName(c)] });
  const r = await f.show(player);
  if (r.canceled || r.selection === undefined) return;
  const now = travelLog(player);
  now.to = r.selection === 0 ? null : list[r.selection - 1];
  saveLog(player, now);
}

// ---- the If mirror (Java IfMirrorBlock, IfMirrors, IfTravel)
/** The mirror standing on a side (the If's in the If; elsewhere the home one), as recorded. */
const mirrorOn = (side, d = ifData()) => (side === IF ? (d.there ? { dim: OW, ...d.there } : null) : d.home);
function recordMirror(dimId, pos) {
  const d = ifData();
  if (placeOf(dimId, pos) === IF) {
    d.there = { x: pos.x, y: pos.y, z: pos.z };
    d.setDown = true;
  } else d.home = { dim: dimId, x: pos.x, y: pos.y, z: pos.z };
  saveIf(d);
}
const mirrorStands = (b) => b?.typeId === MIRROR && state(b, "half") === "lower";
onBlock("if_mirror", {
  placedBy: ({ block, player }) => {
    const side = placeOf(block.dimension.id, block.location) === IF ? IF : "home";
    const there = mirrorOn(side);
    const above = blockAt(block.dimension, add(block.location, DIRS.up));
    const refuse = (msg) => {
      block.setType("minecraft:air");
      if (player && !isCreative(player)) player.dimension.spawnItem(new ItemStack(MIRROR, 1), player.location);
      if (msg && player) actionbar(player, msg);
    };
    if (there && !(there.dim === block.dimension.id && same(there, block.location))) {
      const b = blockAt(world.getDimension(there.dim), there);
      if (!b || mirrorStands(b))
        return refuse(side === IF ? tr("message.nookworks.if_mirror.one_in_if", there.x, there.y, there.z)
          : tr("message.nookworks.if_mirror.one_at_home", there.x, there.y, there.z, placeName(placeOf(there.dim, there))));
    }
    if (!above || !(above.isAir || replaceable(above))) return refuse(null);
    setStates(block, { half: "lower" });
    above.setPermutation(block.permutation.withState("nookworks:half", "upper"));
    recordMirror(block.dimension.id, block.location);
    if (!player) return;
    const d = ifData();
    if (side === IF) say(player, "message.nookworks.if_mirror.way_home");
    else if (rolled(d)) say(player, "message.nookworks.if_mirror.number", ifNumber(d));
    else say(player, "message.nookworks.if_mirror.throw");
  },
  broken: ({ block, perm, dim }) => {
    const half = perm.getState("nookworks:half");
    const other = blockAt(dim, add(block.location, half === "lower" ? DIRS.up : DIRS.down));
    if (other?.typeId === MIRROR) other.setType("minecraft:air");
    const lower = half === "lower" ? block.location : add(block.location, DIRS.down);
    const d = ifData();
    if (d.there && dim.id === OW && same(d.there, lower)) d.there = null;
    if (d.home && d.home.dim === dim.id && same(d.home, lower)) d.home = null;
    saveIf(d);
  },
  interact: ({ block, player, face }) => {
    const lower = state(block, "half") === "upper" ? blockAt(block.dimension, add(block.location, DIRS.down)) : block;
    if (!lower) return;
    const h = held(player);
    if (h?.typeId === "nookworks:dice") return throwDie(lower, player);
    if (h) return; // through the glass with an empty hand only
    if (!rolled()) return say(player, "message.nookworks.if_mirror.throw");
    const glass = state(lower, "minecraft:cardinal_direction") ?? "north";
    if (face && String(face).toLowerCase() === OPPOSITE[glass]) return say(player, "message.nookworks.if_mirror.back"); // its back is wood
    mirrorThrough(player, lower);
  },
});
/** A mirror a side has none recorded for (set down before mirrors were kept): it is that side's. */
function adopt(lower) {
  const side = placeOf(lower.dimension.id, lower.location) === IF ? IF : "home";
  const there = mirrorOn(side);
  if (!there) recordMirror(lower.dimension.id, lower.location);
}
const isHomeMirror = (lower, d = ifData()) => !!d.home && d.home.dim === lower.dimension.id && same(d.home, lower.location);

/** A Die thrown at the home mirror while the If is not rolled: one more face. */
export function throwDie(lower, player, face = randInt(1, 6)) {
  adopt(lower);
  const d = ifData();
  if (rolled(d)) return say(player, "message.nookworks.if_mirror.number", ifNumber(d));
  if (placeOf(lower.dimension.id, lower.location) === IF || !isHomeMirror(lower, d)) return say(player, "message.nookworks.if_mirror.not_home");
  d.faces.push(face);
  saveIf(d);
  const top = add(lower.location, DIRS.up);
  play(lower.dimension, { x: top.x + 0.5, y: top.y + 0.5, z: top.z + 0.5 }, "block.dice.clack", { volume: 0.8, pitch: 1.6 });
  if (rolled(d)) {
    say(player, "message.nookworks.if_mirror.rolled", ifNumber(d));
    lower.dimension.playSound("resonate.amethyst_block", { x: top.x + 0.5, y: top.y + 0.5, z: top.z + 0.5 }, { volume: 1, pitch: 0.7 });
  } else say(player, "message.nookworks.if_mirror.thrown", face, d.faces.length, THROWS);
}

async function mirrorThrough(player, lower) {
  if ((lastTrip.get(player.id) ?? -1e9) + PAUSE > system.currentTick || busy.has(player.id)) return;
  lastTrip.set(player.id, system.currentTick);
  adopt(lower);
  busy.add(player.id);
  try {
    const inIf = placeOf(lower.dimension.id, lower.location) === IF;
    const to = inIf ? await mirrorHome(player) : await into(player, lower);
    if (to) go(player, lower.dimension, lower.location, to, "mirror");
  } finally {
    busy.delete(player.id);
  }
}
/** From home into the If: in front of the If's mirror, set down on the first trip near where the player last was. */
async function into(player, mirror) {
  const ow = world.getDimension(OW);
  const d = ifData();
  let there = d.there;
  if (there) {
    if (!(await loadAround(ow, there, 1))) return say(player, "message.nookworks.if_mirror.blocked"), null;
    if (!mirrorStands(blockAt(ow, there))) {
      d.there = null;
      saveIf(d);
      there = null;
    }
  }
  if (!there) {
    const c = d.setDown && !isCreative(player) ? carried(player, MIRROR) : undefined;
    if (c === null) return say(player, "message.nookworks.if_mirror.taken_up"), null;
    const log = travelLog(player);
    let base = log.last[IF];
    const firstTime = !base;
    if (firstTime) {
      // the If is the overworld's double: it lies where home would
      const same = scaled(placeOf(mirror.dimension.id, mirror.location), IF, mirror.location);
      await loadAround(ow, { x: same.x, y: 64, z: same.z }, 1, 200);
      base = { x: same.x, y: heights(ow, same.x, same.z, topOf(ow)).ground, z: same.z };
    }
    there = await setDown(ow, base, firstTime, MIRROR_PLACER);
    if (!there) return say(player, "message.nookworks.if_mirror.no_room"), null;
    useCarried(c);
    recordMirror(OW, there);
  }
  const a = arriveAtMirror(ow, there);
  if (!a) say(player, "message.nookworks.if_mirror.blocked");
  return a;
}
/** From the If, home: to the home mirror, or the respawn point. */
async function mirrorHome(player) {
  const h = ifData().home;
  const dim = h && world.getDimension(h.dim);
  if (h && (await loadAround(dim, h, 1)) && mirrorStands(blockAt(dim, h))) {
    const a = arriveAtMirror(dim, h);
    if (a) return a;
    say(player, "message.nookworks.if_mirror.blocked_home");
    return respawn(player);
  }
  say(player, "message.nookworks.if_mirror.no_home");
  return respawn(player);
}

export { setOpen, arriveAtDoor, endLanding, existing };
