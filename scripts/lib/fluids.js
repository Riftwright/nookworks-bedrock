// Liquids as numbers (mB), as Bedrock has no custom fluids: tanks in block data, moved along pipes.
// Three pipe families, as Java's: Copper Pipes (and their fittings, the Valve and the Sight Glass) carry water, oil,
// biodiesel, methanol and wood vinegar; Experience Pipes liquid experience; Mercury Pipes mercury, a network of its own
// with roles (producers push to consumers, then to storage; consumers pull from storage).
// Pipes hold no stock here (docs/spec/liquids.md D9-D13): what a source pushes goes through the joined pipes of its
// family straight into the nearest holders that take it; a pipe side the Wrench set to pull draws from the holder
// against it. Tanks never push into side pipes, as Java's.
import { world, system, ItemStack } from "@minecraft/server";
import { DIRS, OPPOSITE, add, blockAt, posKey, parseKey, id, tr, state, setHeld, give, isCreative, actionbar } from "./util.js";
import { worldVersion, bump, TICK, isAsleep } from "./blocks.js";
import * as store from "./store.js";
import { play } from "./sound.js";

export const FLUIDS = {
  water: { color: "§9" }, lava: { color: "§6" }, vegetable_oil: { color: "§e" }, biodiesel: { color: "§6" },
  methanol: { color: "§b" }, wood_vinegar: { color: "§6" }, experience: { color: "§a" }, mercury: { color: "§7" },
};
/** What a Copper Pipe line carries (and a Copper Tank holds). */
export const COPPER_LINE = new Set(["water", "vegetable_oil", "biodiesel", "methanol", "wood_vinegar"]);
export const familyOf = (f) => (COPPER_LINE.has(f) ? "copper" : f === "experience" ? "exp" : f === "mercury" ? "hg" : null);
/** Java's per-tick rates, per work() call (every TICK ticks). */
export const PIPE_RATE = 1000 * TICK; // a Copper or Experience Pipe moves a bucket a tick
export const MERCURY_RATE = 100 * TICK;
export const BOTTLE = 250;
export const BUCKET = 1000;

/** Filled containers: item -> [fluid, mB, empty container] (the water bottle, a potion, is told apart by fluidIn) */
export const FILLED = {
  "minecraft:water_bucket": ["water", 1000, "minecraft:bucket"],
  "minecraft:lava_bucket": ["lava", 1000, "minecraft:bucket"],
  "nookworks:vegetable_oil_bucket": ["vegetable_oil", 1000, "minecraft:bucket"],
  "nookworks:vegetable_oil_bottle": ["vegetable_oil", 250, "minecraft:glass_bottle"],
  "nookworks:biodiesel_bucket": ["biodiesel", 1000, "minecraft:bucket"],
  "nookworks:biodiesel_bottle": ["biodiesel", 250, "minecraft:glass_bottle"],
  "nookworks:methanol_bucket": ["methanol", 1000, "minecraft:bucket"],
  "nookworks:methanol": ["methanol", 250, "minecraft:glass_bottle"],
  "nookworks:wood_vinegar_bucket": ["wood_vinegar", 1000, "minecraft:bucket"],
  "nookworks:wood_vinegar": ["wood_vinegar", 250, "minecraft:glass_bottle"],
  "nookworks:experience_bucket": ["experience", 1000, "minecraft:bucket"],
  "nookworks:liquid_experience_bottle": ["experience", 250, "minecraft:glass_bottle"],
  "nookworks:mercury_bucket": ["mercury", 1000, "minecraft:bucket"],
};
/** [empty container, fluid] -> filled item (FILLED only) */
export function filledOf(empty, f) {
  for (const [item, [fl, , e]] of Object.entries(FILLED)) if (e === empty && fl === f) return [item, FILLED[item][1]];
  return null;
}
/** A water bottle: Bedrock's potion of data 0 (its potion component names the water effect). */
export function isWaterBottle(s) {
  if (s?.typeId !== "minecraft:potion") return false;
  try {
    const c = s.getComponent("minecraft:potion");
    const t = c?.potionEffectType?.id ?? c?.potionEffectType;
    if (t !== undefined && t !== null) return /(^|:)water$/i.test(String(t));
  } catch {}
  return false;
}
/** [fluid, mB, empty] of a filled bucket or bottle in hand (a water bottle too), or null. */
export function fluidIn(s) {
  if (!s) return null;
  if (isWaterBottle(s)) return ["water", 250, "minecraft:glass_bottle"];
  return FILLED[s.typeId] ?? null;
}
/** The filled container of fluid f for an empty bucket or glass bottle (a water bottle too), as [ItemStack, mB], or null. */
export function containerFor(empty, f) {
  if (empty === "minecraft:glass_bottle" && f === "water") {
    try {
      return [new ItemStack("minecraft:potion", 1), 250];
    } catch {
      return null;
    }
  }
  const got = filledOf(empty, f);
  return got ? [new ItemStack(got[0], 1), got[1]] : null;
}

export function fluidName(f) {
  return f === "lava" ? { translate: "gui.nookworks.tank.lava" } : tr(`gui.nookworks.tank.${f}`);
}

// ---- sounds of containers (Java's per-fluid bucket sounds, mercury and lava as lava; a bottle's BOTTLE_FILL / BOTTLE_EMPTY)
export function pourSound(dim, loc, f, bottle, { volume = 1, pitch = 1, fill = false } = {}) {
  const lava = f === "lava" || f === "mercury";
  const name = bottle ? (fill ? "bottle.fill" : "bottle.empty") : fill ? (lava ? "bucket.fill_lava" : "bucket.fill_water") : lava ? "bucket.empty_lava" : "bucket.empty_water";
  try {
    dim.playSound(name, loc, { volume, pitch });
  } catch {}
}

/** Java's ItemUtils.createFilledResult: the held one becomes `result` (in creative it stays, and `result` is given once). */
export function swapHeld(player, h, result) {
  if (typeof result === "string") result = new ItemStack(result, 1);
  if (isCreative(player)) {
    const inv = player.getComponent("minecraft:inventory")?.container;
    let has = false;
    for (let i = 0; inv && i < inv.size && !has; i++) has = inv.getItem(i)?.typeId === result.typeId;
    if (!has) give(player, result);
    return;
  }
  if (h.amount > 1) {
    h.amount -= 1;
    setHeld(player, h);
    give(player, result);
  } else setHeld(player, result);
}

// ---- pipes
export const PIPE_FAMILY = { "nookworks:copper_pipe": "copper", "nookworks:valve": "copper", "nookworks:sight_glass": "copper",
  "nookworks:experience_pipe": "exp", "nookworks:mercury_pipe": "hg" };
export const PIPES = new Set(Object.keys(PIPE_FAMILY));
const FITTINGS = new Set(["nookworks:valve", "nookworks:sight_glass"]);
export const SIX = ["north", "east", "south", "west", "up", "down"];
const BIT = { down: 1, up: 2, north: 4, south: 8, west: 16, east: 32 };

/** typeId -> (block, face) => [port] a Copper or Experience Pipe (or a neighbour) reaches on that face of it. A port:
 *  { tank: {f, n}, cap, accepts(f, face), gives } (machine tanks), or { fluid(), amount(), cap, accepts, gives(face),
 *  insert(f, n, face), extract(n, face) } for holders that keep their liquid otherwise (a column of tanks, a cauldron). */
export const fluidHolders = new Map();
/** typeId -> (block) => { tank, cap, role: "producer"|"consumer"|"storage", takes?() } on the Mercury net */
export const mercuryHolders = new Map();

export function registerFluidHolder(name, fn) {
  fluidHolders.set(id(name), (b, face) => (isAsleep(b) ? [] : fn(b, face))); // a tied load has no ports
}
export function registerMercuryHolder(name, fn) {
  mercuryHolders.set(id(name), (b) => (isAsleep(b) ? undefined : fn(b)));
}

const sides = (b) => {
  const d = store.getKey(posKey(b.dimension, b.location));
  return d && (!d._t || d._t === b.typeId) ? d : null;
};
/** Whether a pipe's side is switched off / pulls (the Wrench's settings, kept in the pipe's block data). */
export const sideOff = (b, dir) => ((sides(b)?.off ?? 0) & BIT[dir]) !== 0;
export const sidePulls = (b, dir) => ((sides(b)?.pull ?? 0) & BIT[dir]) !== 0;

/** The two ends of a fitting: it joins only along the line it was set in (Java's axis, Bedrock's block face). */
function alongAxis(b, dir) {
  if (!FITTINGS.has(b.typeId)) return true;
  const f = state(b, "minecraft:block_face") ?? "up";
  const axis = (d) => (d === "up" || d === "down" ? "y" : d === "north" || d === "south" ? "z" : "x");
  return axis(f) === axis(dir);
}

const TOWER = ["nookworks:distillation_column", "nookworks:distillation_column", "nookworks:condenser"];
/** The Condenser of a whole Vacuum Distiller tower (its outlet), or false. */
export function isTowerCondenser(b) {
  if (b?.typeId !== "nookworks:condenser") return false;
  const base = blockAt(b.dimension, add(b.location, DIRS.down, 3));
  if (base?.typeId !== "nookworks:distiller") return false;
  for (let i = 1; i <= 2; i++) if (blockAt(b.dimension, add(base.location, DIRS.up, i))?.typeId !== TOWER[i - 1]) return false;
  return true;
}

/** Whether a holder joins a pipe of a family on its side `face`. */
export function holderJoins(fam, nb, face) {
  if (!nb) return false;
  if (fam === "hg") return mercuryHolders.has(nb.typeId) || isTowerCondenser(nb);
  const fn = fluidHolders.get(nb.typeId);
  if (!fn) return false;
  try {
    return fn(nb, face).length > 0;
  } catch {
    return false;
  }
}

/** Whether pipe b joins what is beside it on `dir` (nb): the same family's pipe whose side is not off, or a holder
 *  of that family; never on a side switched off; a fitting only along its line. */
export function pipeJoins(b, dir, nb) {
  const fam = PIPE_FAMILY[b.typeId];
  if (!fam || !nb || !alongAxis(b, dir) || sideOff(b, dir)) return false;
  const other = PIPE_FAMILY[nb.typeId];
  if (other) return other === fam && alongAxis(nb, OPPOSITE[dir]) && !sideOff(nb, OPPOSITE[dir]);
  return holderJoins(fam, nb, OPPOSITE[dir]);
}

/** Whether a holder shows a port flange to the pipe on its side `dir` (the pipe there joins it). */
export function pipeJoinsHolder(holder, dir) {
  const nb = blockAt(holder.dimension, add(holder.location, DIRS[dir]));
  return !!nb && PIPES.has(nb.typeId) && pipeJoins(nb, OPPOSITE[dir], holder);
}

function valveShut(b) {
  return b.typeId === "nookworks:valve" && state(b, "open") === false;
}

const blockAtKey = (k) => {
  const { dim, pos } = parseKey(k);
  return blockAt(world.getDimension(dim), pos);
};

// ---- ports
const pAmount = (p) => (p.tank ? p.tank.n : p.amount());
const pFluid = (p) => (p.tank ? (p.tank.n > 0 ? p.tank.f : null) : p.fluid());
const pGives = (p, face) => (typeof p.gives === "function" ? p.gives(face) : !!p.gives);
// a tank with no rule of what it takes, but that gives, is an outlet only (a pump's, a retort's)
const pAccepts = (p, f, face) => (p.accepts ? !!p.accepts(f, face) : !p.gives);
function pInsert(p, f, n, face) {
  if (p.insert) return p.insert(f, n, face);
  return fill(p.tank, p.cap, f, n);
}
function pExtract(p, n, face) {
  if (p.extract) return p.extract(n, face);
  return drain(p.tank, n);
}
/** The ports of a holder seen from its side `face` (null: from within, as a hand or the block under a column). */
export function portsOf(b, face) {
  const fn = fluidHolders.get(b?.typeId);
  if (!fn) return [];
  try {
    return fn(b, face) ?? [];
  } catch {
    return [];
  }
}
export { pAmount as portAmount, pFluid as portFluid, pGives as portGives, pAccepts as portAccepts, pInsert as portInsert, pExtract as portExtract };

/** Puts up to n of fluid f into tank t (cap). Returns amount taken. */
export function fill(t, cap, f, n) {
  if (t.f && t.f !== f && t.n > 0) return 0;
  const k = Math.min(n, cap - t.n);
  if (k <= 0) return 0;
  t.f = f;
  t.n += k;
  return k;
}

export function drain(t, n) {
  const k = Math.min(n, t.n);
  t.n -= k;
  if (t.n <= 0) {
    t.n = 0;
    t.f = null;
  }
  return k;
}

// ---- walking a line
const cache = new Map();
/**
 * The holders a block reaches through the joined pipes of a family, nearest first: { ends: [{k, face, via, dir}],
 * parents, watch, whole }. `faces`: only the origin's sides named; `pipesOnly`: none directly against the origin;
 * `throughShut`: on through shut valves (a line's whole length). Walks only loaded ground (whole = false otherwise).
 */
export function reach(block, fam, { faces, pipesOnly = false, throughShut = false } = {}) {
  const dim = block.dimension;
  const k0 = posKey(dim, block.location);
  const ck = `${k0}|${fam}|${faces?.join(",") ?? ""}|${pipesOnly ? 1 : 0}|${throughShut ? 1 : 0}`;
  const c = cache.get(ck);
  if (c && c.v === worldVersion() && system.currentTick - c.t < 40) return c.r;
  const r = { ends: [], parents: new Map(), watch: new Set(), whole: true, origin: k0 };
  const seen = new Set([k0]);
  const ended = new Set();
  const queue = [];
  const enter = (p, pk, parent) => {
    seen.add(pk);
    r.parents.set(pk, parent);
    if (p.typeId === "nookworks:sight_glass" || p.typeId === "nookworks:experience_pipe") r.watch.add(pk);
    queue.push(p);
  };
  if (PIPE_FAMILY[block.typeId] === fam) {
    r.parents.set(k0, null);
    if (block.typeId === "nookworks:experience_pipe") r.watch.add(k0);
    queue.push(block);
  } else {
    for (const dir of faces ?? SIX) {
      const q = add(block.location, DIRS[dir]);
      const nb = blockAt(dim, q);
      if (!nb) {
        r.whole = false;
        continue;
      }
      const qk = posKey(dim, q);
      if (PIPE_FAMILY[nb.typeId] === fam) {
        if (!seen.has(qk) && pipeJoins(nb, OPPOSITE[dir], block) && (throughShut || !valveShut(nb))) enter(nb, qk, k0);
      } else if (!pipesOnly && !ended.has(qk) && !PIPES.has(nb.typeId) && holderOf(fam, nb, OPPOSITE[dir])) {
        ended.add(qk);
        r.ends.push({ k: qk, face: OPPOSITE[dir], via: null, dir });
      }
    }
  }
  let steps = 0;
  while (queue.length && steps++ < 1024) {
    const p = queue.shift();
    const pk = posKey(dim, p.location);
    for (const dir of SIX) {
      const q = add(p.location, DIRS[dir]);
      const qk = posKey(dim, q);
      if (seen.has(qk) || ended.has(qk)) continue;
      const nb = blockAt(dim, q);
      if (!nb) {
        r.whole = false;
        continue;
      }
      if (!pipeJoins(p, dir, nb)) continue;
      if (PIPE_FAMILY[nb.typeId]) {
        if (throughShut || !valveShut(nb)) enter(nb, qk, pk);
      } else if (!sidePulls(p, dir)) {
        // a side that pulls takes in only: nothing is given back through it
        ended.add(qk);
        r.ends.push({ k: qk, face: OPPOSITE[dir], via: pk, dir });
      }
    }
  }
  if (queue.length) r.whole = false;
  cache.set(ck, { v: worldVersion(), t: system.currentTick, r });
  if (cache.size > 4000) cache.clear();
  return r;
}
function holderOf(fam, nb, face) {
  if (fam === "hg") return mercuryHolders.has(nb.typeId);
  return fluidHolders.has(nb.typeId) && holderJoins(fam, nb, face);
}

// what went through a Sight Glass or an Experience Pipe lately: key -> { f, n, t }
export const flowSeen = new Map();
function marks(r, e, f, n) {
  if (!r.watch.size) return;
  const now = system.currentTick;
  for (let k = e.via; k; k = r.parents.get(k)) {
    if (!r.watch.has(k)) continue;
    const s = flowSeen.get(k);
    if (!s || now - s.t > TICK) flowSeen.set(k, { f, n, t: now });
    else {
      s.n = Math.max(s.n, n);
      s.f = f;
      s.t = now;
    }
  }
}

/**
 * Pushes up to n of fluid f out of block through its family's pipes (and into holders right against it) to the nearest
 * holders that take it; returns the amount moved. Options as reach(), plus `exclude` (a Set of keys never filled) and
 * `whole` (a Copper Tank right above is filled as its whole column, Java's Tanks.above).
 */
export function pushFluid(block, f, n, opts = {}) {
  const fam = familyOf(f);
  if (!fam || fam === "hg" || !(n > 0)) return 0;
  const r = reach(block, fam, opts);
  let moved = 0;
  for (const e of r.ends) {
    if (moved >= n) break;
    if (opts.exclude?.has(e.k)) continue;
    const b = blockAtKey(e.k);
    if (!b) continue;
    const face = opts.whole && !e.via && e.dir === "up" ? null : e.face;
    for (const p of portsOf(b, face)) {
      if (moved >= n) break;
      if (!pAccepts(p, f, face)) continue;
      const got = opts.dry ? dryTake(p, f, n - moved) : pInsert(p, f, n - moved, face);
      if (got > 0 && opts.dry) moved += got;
      else if (got > 0) {
        moved += got;
        store.saveKey(e.k);
        marks(r, e, f, got);
      }
    }
  }
  return moved;
}
/** What a port would take of n (pushFluid's `dry` run): a whole-bucket port (a cauldron) all of its bucket or none. */
function dryTake(p, f, n) {
  const room = wouldTake(p, f) ? (p.room ? p.room(f) : p.cap - p.tank.n) : 0;
  if (p.whole) return n >= p.whole && room >= p.whole ? p.whole : 0;
  return Math.max(0, Math.min(n, room));
}

/** One pipe's pulling sides draw from the holders against them into its line (Java's draw: a bucket a tick). */
export function pipePulls(pipe) {
  const d = sides(pipe);
  if (!d?.pull) return 0;
  const fam = PIPE_FAMILY[pipe.typeId];
  let total = 0;
  for (const dir of SIX) {
    if (!(d.pull & BIT[dir])) continue;
    const nb = blockAt(pipe.dimension, add(pipe.location, DIRS[dir]));
    if (!nb || PIPES.has(nb.typeId) || !pipeJoins(pipe, dir, nb)) continue;
    const face = OPPOSITE[dir];
    const nk = posKey(nb.dimension, nb.location);
    for (const p of portsOf(nb, face)) {
      const f = pFluid(p);
      if (!f || familyOf(f) !== fam || !pGives(p, face) || pAmount(p) <= 0) continue;
      const exclude = new Set([nk]);
      // a cauldron gives its whole bucket or none: only when the line takes all of it
      if (p.whole && (pAmount(p) < p.whole || pushFluid(pipe, f, p.whole, { exclude, dry: true }) < p.whole)) continue;
      const moved = pushFluid(pipe, f, p.whole ?? Math.min(pAmount(p), PIPE_RATE), { exclude });
      if (moved > 0) {
        pExtract(p, moved, face);
        store.saveKey(nk);
        total += moved;
        break;
      }
    }
  }
  return total;
}

/** Whether any end of a line (walked whole) would take some of f; for outlets that need somewhere to go. */
export function lineTakes(block, f, opts = {}) {
  const fam = familyOf(f);
  if (!fam) return false;
  for (const e of reach(block, fam, opts).ends) {
    if (opts.exclude?.has(e.k)) continue;
    const b = blockAtKey(e.k);
    if (b && portsOf(b, e.face).some((p) => pAccepts(p, f, e.face) && wouldTake(p, f))) return true;
  }
  return false;
}
function wouldTake(p, f) {
  if (p.room) return p.room(f) > 0;
  const t = p.tank;
  return !!t && (!t.f || t.n <= 0 || t.f === f) && t.n < p.cap;
}

// ---- the Mercury net (Java's MercuryNetwork)
/** Pushes up to n of a tank's mercury from block to consumers, then storage (never producers); returns moved. */
export function mercuryPush(block, tank, n, { pipesOnly = false } = {}) {
  if (!(tank.n > 0) || tank.f !== "mercury") return 0;
  const r = reach(block, "hg", { pipesOnly });
  let moved = 0;
  for (const role of ["consumer", "storage"])
    for (const e of r.ends) {
      const want = Math.min(n - moved, tank.n);
      if (want <= 0) return moved;
      const b = blockAtKey(e.k);
      const h = b && mercuryHolders.get(b.typeId)?.(b);
      if (!h || h.role !== role || (h.takes && !h.takes())) continue;
      const got = fill(h.tank, h.cap, "mercury", want);
      if (got > 0) {
        drain(tank, got);
        moved += got;
        store.saveKey(e.k);
      }
    }
  return moved;
}
/** Pulls up to n mercury into tank (cap) from storage on the net. */
export function mercuryPull(block, tank, cap, n) {
  const r = reach(block, "hg");
  let moved = 0;
  for (const e of r.ends) {
    const want = Math.min(n - moved, cap - tank.n);
    if (want <= 0) break;
    const b = blockAtKey(e.k);
    const h = b && mercuryHolders.get(b.typeId)?.(b);
    if (!h || h.role !== "storage" || !(h.tank.n > 0)) continue;
    const got = drain(h.tank, want);
    fill(tank, cap, "mercury", got);
    moved += got;
    store.saveKey(e.k);
  }
  return moved;
}

/** A consumer keeps its tank up to `target` from storage: Java pulls 100 mB a tick while it is below (so a beat of TICK
 *  ticks stops at the tick it gets there). */
export function mercuryTopUp(block, tank, cap, target) {
  if (tank.n >= target) return 0;
  return mercuryPull(block, tank, cap, Math.min(MERCURY_RATE, Math.ceil((target - tank.n) / 100) * 100));
}

// ---- the Wrench on a pipe (called by the Wrench's tap; docs/spec/liquids.md D11)
/** Which side of a pipe a click means: an arm's, or on the core the face clicked (Java's PipeSides.sideFromHit).
 *  `hit` is the click point, relative to the block's corner or absolute. */
export function pipeSideFromHit(block, hit, face) {
  face = String(face).toLowerCase();
  let { x, y, z } = hit;
  if (Math.abs(x) > 2 || Math.abs(y) > 2 || Math.abs(z) > 2) {
    x -= block.location.x;
    y -= block.location.y;
    z -= block.location.z;
  }
  x -= 0.5;
  y -= 0.5;
  z -= 0.5;
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  const most = Math.max(ax, ay, az);
  if (most < 0.22) return face;
  if (most === ax) return x > 0 ? "east" : "west";
  if (most === ay) return y > 0 ? "up" : "down";
  return z > 0 ? "south" : "north";
}

function setBits(b, field, dir, on) {
  const d = store.get(b, () => ({}));
  const was = d[field] ?? 0;
  d[field] = on ? was | BIT[dir] : was & ~BIT[dir];
  if (!d.off && !d.pull) store.remove(b);
  else store.save(b);
}

let refreshJoins = () => {};
/** connections.js hands its refresh in (the joins and port flanges worked out again). */
export function setJoinRefresher(fn) {
  refreshJoins = fn;
}

/**
 * A sneak-use of the Wrench on a pipe: the side aimed at goes joined -> pulling -> off -> joined (pulling only against a
 * tank or machine; off between two pipes of a kind is set on both). Returns "on" | "pull" | "off", or null when the
 * block is no pipe with sides (a Valve or Sight Glass turns instead). Plays the turn and shows the message.
 */
export function wrenchPipe(block, player, face, hit) {
  const fam = PIPE_FAMILY[block.typeId];
  if (!fam || FITTINGS.has(block.typeId)) return null;
  const side = hit ? pipeSideFromHit(block, hit, face) : String(face).toLowerCase();
  const nb = blockAt(block.dimension, add(block.location, DIRS[side]));
  let now;
  if (sideOff(block, side)) {
    setOff(block, side, nb, false);
    now = "on";
  } else if (fam !== "hg" && !sidePulls(block, side) && nb && !PIPES.has(nb.typeId) && pipeJoins(block, side, nb)) {
    setBits(block, "pull", side, true);
    now = "pull";
  } else {
    setBits(block, "pull", side, false);
    setOff(block, side, nb, true);
    now = "off";
  }
  bump();
  refreshJoins(block);
  if (nb) refreshJoins(nb);
  play(block, "item.wrench.turn", { volume: 0.6, pitch: now === "off" ? 0.85 : now === "pull" ? 1.0 : 1.12 });
  if (player)
    actionbar(player, tr(now === "off" ? "message.nookworks.wrench.side_off" : now === "pull" ? "message.nookworks.wrench.side_pull" : "message.nookworks.wrench.side_on",
      { translate: `direction.nookworks.${side}` }));
  return now;
}
function setOff(b, side, nb, off) {
  setBits(b, "off", side, off);
  if (nb && nb.typeId === b.typeId) setBits(nb, "off", OPPOSITE[side], off);
}
/** The sides a pipe pulls from (for a readout). */
export function pullingSides(b) {
  return SIX.filter((s) => sidePulls(b, s));
}

// ---- hand pouring on a machine (Java 1.4's bucket-on-block, and a stand-in for 1.5's Liquids tab)
// Fills go only into tanks whose gauge flows in (spec.tanks[t].flow, else "in" for one that takes something); an empty
// bucket or bottle draws from any tank holding enough of a liquid that has such a container.
const REFUSALS = {
  "nookworks:diesel_generator": { other: "message.nookworks.diesel_generator.biodiesel_only", full: "message.nookworks.diesel_generator.full" },
  "nookworks:stirring_tank": { other: "message.nookworks.stirring_tank.will_not_take", full: "message.nookworks.stirring_tank.will_not_take" },
};
// a bottle clicked on these goes into its slot (the screen), not into a tank
const BUCKETS_ONLY = new Set(["nookworks:retort", "nookworks:distiller", "nookworks:stirring_tank", "nookworks:electrolytic_cell"]);
const flowOf = (ts) => ts.flow ?? (ts.accepts ? "in" : "out");

/** Returns true when the click was used (poured, drawn, or refused with a message). */
export function pourByHand(spec, d, player, h) {
  const inHand = fluidIn(h);
  const dim = player.dimension, loc = player.location;
  if (inHand) {
    const [f, n, empty] = inHand;
    const bottle = empty === "minecraft:glass_bottle";
    if (f === "mercury") {
      const ts = spec.tanks.mercury;
      if (!ts) return false;
      if (flowOf(ts) !== "in") {
        actionbar(player, tr("message.nookworks.mercury_bucket.into_tank"));
        return true;
      }
      const t = d.tanks.mercury;
      if (ts.cap - t.n < n) {
        actionbar(player, tr("message.nookworks.mercury_bucket.no_room", t.n, ts.cap));
        return true;
      }
      fill(t, ts.cap, "mercury", n);
      swapHeld(player, h, empty);
      pourSound(dim, loc, f, false, { pitch: 1.2 });
      return true;
    }
    if (bottle && BUCKETS_ONLY.has(spec.typeId)) return false;
    const ins = Object.entries(spec.tanks).filter(([, ts]) => flowOf(ts) === "in" && (!ts.accepts || ts.accepts(f)));
    if (!ins.length) {
      const ref = REFUSALS[spec.typeId];
      if (ref?.other && Object.values(spec.tanks).some((ts) => flowOf(ts) === "in")) {
        actionbar(player, tr(ref.other));
        return true;
      }
      return false;
    }
    for (const [t, ts] of ins) {
      const tank = d.tanks[t];
      if ((tank.f && tank.n > 0 && tank.f !== f) || ts.cap - tank.n < n) continue;
      fill(tank, ts.cap, f, n);
      swapHeld(player, h, empty);
      pourSound(dim, loc, f, bottle, { volume: bottle ? 0.8 : 1 });
      return true;
    }
    actionbar(player, tr(REFUSALS[spec.typeId]?.full ?? "message.nookworks.copper_tank.will_not_take"));
    return true;
  }
  if (h.typeId === "minecraft:bucket" || h.typeId === "minecraft:glass_bottle") {
    for (const [t, ts] of Object.entries(spec.tanks)) {
      const tank = d.tanks[t];
      if (!tank.f || tank.n <= 0 || ts.hand === false) continue;
      const got = containerFor(h.typeId, tank.f);
      if (!got || tank.n < got[1]) continue;
      drain(tank, got[1]);
      swapHeld(player, h, got[0]);
      pourSound(dim, loc, tank.f, h.typeId === "minecraft:glass_bottle", { fill: true, volume: h.typeId === "minecraft:glass_bottle" ? 0.8 : 1 });
      return true;
    }
  }
  return false;
}

// ---- what a tank or machine item carries (Java's item data, its tooltip "Water 4000 mB" a line a liquid). A
// one-a-stack item keeps it as item data; a stackable one (a Retort) in that lore, the first line carrying it as
// arguments its translation never shows. So nothing is left behind in the world, and two stack only when they carry
// the same, as Java's items with alike data do.
const KEPT_MARK = "nwkept";
/** (o, mark) -> lore lines (rawtext) for more an item carries; mark() gives the unseen arguments to put in one. */
export const keptLines = [];
function keptLore(raw, carry) {
  let o = {};
  try {
    o = JSON.parse(raw) ?? {};
  } catch {}
  // Java's tooltip order: power, catalyst left, then a line a liquid; the first line also carries the data, unseen
  const lines = [];
  const mark = () => (carry && !lines.length ? [KEPT_MARK, raw] : []);
  const grouped = (n) => String(Math.floor(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const line = (key, args) => lines.push({ rawtext: [{ text: "§r§7" }, { translate: key, with: [...args, ...mark()] }] });
  if (o.fe > 0) line("tooltip.nookworks.held_energy", [grouped(o.fe)]);
  if (o.catalyst > 0) line("tooltip.nookworks.catalyst_left", [String(o.catalyst)]);
  if (o.brews > 0) line("tooltip.nookworks.brews_left", [String(o.brews)]); // a Spawn Egg Brewer's (machines)
  for (const f of keptLines) lines.push(...f(o, mark)); // other areas' lines (a Spawner Link Receiver's links)
  for (const t of Object.values(o.tanks ?? {})) {
    if (!t?.f || !(t.n > 0)) continue;
    const name = { translate: t.f === "lava" ? "gui.nookworks.tank.lava" : `gui.nookworks.tank.${t.f}`, with: mark() };
    lines.push({ rawtext: [{ text: "§r§7" }, { translate: "tooltip.nookworks.held_fluid", with: { rawtext: [name, { text: String(t.n) }] } }] });
  }
  if (carry && !lines.length) line("tooltip.nookworks.held_energy", ["0"]);
  return lines;
}
/** Only what it carries: tanks with nothing in them are left out (a machine set down makes them again). */
function compact(raw) {
  try {
    const o = JSON.parse(raw);
    if (o?.tanks) for (const [k, t] of Object.entries(o.tanks)) if (!t?.f || !(t.n > 0)) delete o.tanks[k];
    return JSON.stringify(o);
  } catch {
    return raw;
  }
}
export function keepIn(stack, raw) {
  raw = compact(raw);
  const one = stack.maxAmount === 1;
  if (one) stack.setDynamicProperty("contents", raw);
  stack.setLore(keptLore(raw, !one));
}
/** The marked argument in a lore line (rawtext JSON), or null. */
function markedIn(o) {
  if (!o || typeof o !== "object") return null;
  const i = Array.isArray(o.with) ? o.with.indexOf(KEPT_MARK) : -1;
  if (i >= 0) return o.with[i + 1];
  for (const v of Object.values(o))
    for (const x of Array.isArray(v) ? v : [v]) {
      const r = x && typeof x === "object" ? markedIn(x) : null;
      if (r) return r;
    }
  return null;
}
export function keptIn(stack) {
  if (stack.maxAmount === 1) return stack.getDynamicProperty("contents");
  let lore = [];
  try {
    lore = stack.getLore() ?? [];
  } catch {}
  for (const line of lore) {
    if (line.startsWith("§8#")) return world.getDynamicProperty("kept|" + line.slice(3)); // an item of a test world from before
    let j;
    try {
      j = JSON.parse(String(line).trim());
    } catch {
      continue;
    }
    const raw = markedIn(j);
    if (typeof raw === "string") return raw;
  }
  return undefined;
}
/** Items now carry their contents themselves (keepIn): only an item from a test world before that left a world
 *  property, named by a code in its lore, to let go of once it is set down. Safe to call anywhere. */
export function forgetKept(stack) {
  try {
    if (stack.maxAmount === 1) return;
    const line = (stack.getLore() ?? []).find((l) => l.startsWith("§8#"));
    if (line) world.setDynamicProperty("kept|" + line.slice(3), undefined);
  } catch {}
}
/** `more` added to what the item carries (the Wrench's mark); false when it carries nothing. */
export function keepMore(stack, more) {
  const raw = keptIn(stack);
  if (!raw) return false;
  keepIn(stack, JSON.stringify({ ...JSON.parse(raw), ...more }));
  return true;
}

// ---- liquid experience as orbs (Bedrock's xp orb is worth a point: one orb a point)
export function orbs(dim, pos, points, velocity) {
  let n = Math.min(Math.floor(points), 800);
  while (n-- > 0) {
    let e;
    try {
      e = dim.spawnEntity("minecraft:xp_orb", pos);
    } catch {
      break;
    }
    try {
      if (velocity) e.applyImpulse(velocity);
    } catch {}
  }
}
