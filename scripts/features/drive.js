// Motor, Drive Wheels and belts (Java's MotorBlockEntity, MotorBlock.shaftFor, drive/DriveNetwork, Belts,
// DriveWheelBlockEntity). A powered Motor runs until redstone stops it: 2 FE/t on its own, 20 FE/t for each machine
// with work that it turns, a turn every time(10) ticks. It turns the hand machine on its shaft (from a side that
// machine is driven from), or every machine a Drive Wheel there reaches by belts and shared axles: up to 32 wheels and
// 8 machines, at both ends of each wheel's axle. One Motor turns a machine; another stands by.
// Belts: Rope (8 blocks) or Thin Chain (16) used on one wheel, then on another in line with it; 2 items per block.
// Sneak + empty hand on a wheel takes its belts off.
import { world, system, ItemStack } from "@minecraft/server";
import { defineMachine, machines, withSlots, payWork, tuning, redstoneAllows, handHolds, clickedFace, lookHorizontal, lookNearest } from "../lib/machine.js";
import { onBlock, onAnyPlace, TICK } from "../lib/blocks.js";
import { holders, CABLE } from "../lib/energy.js";
import * as store from "../lib/store.js";
import { DIRS, OPPOSITE, add, blockAt, held, isCreative, tr, actionbar, setStates, state, posKey, parseKey, isSolidBlock, itemName, give } from "../lib/util.js";
import { loopSound } from "../lib/sound.js";
import { momentOwner } from "../lib/moments.js";

const MOTOR = "nookworks:motor";
const WHEEL = "nookworks:drive_wheel";
const FE_PER_TICK = 20;
const IDLE_FE_PER_TICK = 2;
const TICKS_PER_TURN = 10;
const MOST_WHEELS = 32;
const MOST_MACHINES = 8;
// a motor's claim on a machine, or its reach, counts for the beat it was made in and the tick after (Java: this tick
// or the last)
const RECENT = TICK + 1;

const AXIS = { north: "z", south: "z", east: "x", west: "x", up: "y", down: "y" };
const ENDS = { x: ["east", "west"], y: ["up", "down"], z: ["south", "north"] }; // positive end first, as Java's
const SIDES = ["down", "up", "north", "south", "west", "east"]; // Java's Direction.values()
const facingOf = (b) => state(b, "minecraft:facing_direction") ?? "north";
const axisOf = (b) => AXIS[facingOf(b)];
const keyOf = (b) => posKey(b.dimension, b.location);
const next = (b, dir) => blockAt(b.dimension, add(b.location, DIRS[dir]));
function blockOfKey(k) {
  const { dim, pos } = parseKey(k);
  return blockAt(world.getDimension(dim), pos);
}

// ---- what a motor turns (Java's Crankable)
function crankable(block) {
  const spec = block && machines.get(block.typeId);
  return spec?.crank ? spec : undefined;
}
/** Whether a drive on the machine's `side` turns it: spec.drivenFrom(side), else from a side (the Hand Quern, whose
 * stone turns on an upright spindle, from above or below). */
export function drivenFrom(spec, side) {
  if (spec.drivenFrom) return spec.drivenFrom(side);
  return spec.typeId === "nookworks:hand_quern" ? AXIS[side] === "y" : AXIS[side] !== "y";
}
/** Whether a turn now would do anything: spec.wantsTurn(block, d), else something in its input. */
function wantsTurn(spec, block) {
  return withSlots(spec, block, (md) => (spec.wantsTurn ? !!spec.wantsTurn(block, md) : !!md.slots?.[0]));
}

// ---- drive network (Java's DriveNetwork)
function wheelData(b) {
  const d = store.get(b, () => ({ belts: [] }));
  d.belts ??= [];
  d.wid ??= Math.floor(Math.random() * 2 ** 31) + 1;
  return d;
}
const beltsOf = (b) => store.getKey(keyOf(b))?.belts ?? [];
const hasBelt = (b, k) => beltsOf(b).some((x) => x.to === k);

/** The wheels turning with `root`: belted to it (both ends knowing the belt) or end to end on its axle. */
function wheelsFrom(root) {
  const found = [root];
  const seen = new Set([keyOf(root)]);
  const queue = [root];
  const take = (w) => {
    if (found.length >= MOST_WHEELS || seen.has(keyOf(w))) return;
    seen.add(keyOf(w));
    found.push(w);
    queue.push(w);
  };
  while (queue.length && found.length < MOST_WHEELS) {
    const w = queue.shift();
    const wk = keyOf(w);
    for (const belt of beltsOf(w)) {
      const far = blockOfKey(belt.to);
      if (far?.typeId === WHEEL && hasBelt(far, wk)) take(far);
    }
    for (const dir of ENDS[axisOf(w)]) {
      const n = next(w, dir);
      if (n?.typeId === WHEEL && axisOf(n) === axisOf(w)) take(n);
    }
  }
  return found;
}
/** The machines the wheels turn: at either end of each one's axle, driven from that side, up to MOST_MACHINES. */
function machinesOf(wheels, turnable = () => true) {
  const out = [];
  const seen = new Set();
  for (const w of wheels)
    for (const toward of ENDS[axisOf(w)]) {
      const m = next(w, toward);
      const spec = crankable(m);
      if (!spec || !drivenFrom(spec, OPPOSITE[toward]) || seen.has(keyOf(m)) || !turnable(m, spec)) continue;
      seen.add(keyOf(m));
      out.push({ block: m, spec, key: keyOf(m) });
      if (out.length >= MOST_MACHINES) return out;
    }
  return out;
}

// ---- one motor to a machine (TURNED_BY), and the motors that reach each (REACHED_BY, for holdsHandOut)
const TURNED_BY = new Map(); // machine key -> { motor, t }
const REACHED_BY = new Map(); // machine key -> Map(motor key -> t)
const drivenAt = new Map(); // wheel key -> tick a lit motor last drove it

function noteReach(motor, found, wheels, now) {
  if (REACHED_BY.size > 4096) REACHED_BY.clear();
  const reached = new Set(found.map((m) => m.key));
  if (wheels.length) for (const m of machinesOf(wheels)) reached.add(m.key);
  const mk = keyOf(motor);
  for (const k of reached) {
    let r = REACHED_BY.get(k);
    if (!r) REACHED_BY.set(k, (r = new Map()));
    r.set(mk, now);
  }
}
const motorAllows = (m) => redstoneAllows(m, store.getKey(keyOf(m))?.rs ?? 2);

/** The motors set against a machine: on its shaft, or at a wheel on an axle or belt with one set against it. */
function motorsAround(machine) {
  const spec = crankable(machine);
  if (!spec) return [];
  const motors = new Map();
  for (const side of SIDES) {
    if (!drivenFrom(spec, side)) continue;
    const n = next(machine, side);
    if (n?.typeId === MOTOR && facingOf(n) === OPPOSITE[side]) motors.set(keyOf(n), n);
    else if (n?.typeId === WHEEL && axisOf(n) === AXIS[side])
      for (const w of wheelsFrom(n))
        for (const toward of ENDS[axisOf(w)]) {
          const e = next(w, toward);
          if (e?.typeId === MOTOR && facingOf(e) === OPPOSITE[toward]) motors.set(keyOf(e), e);
        }
  }
  return [...motors.values()];
}

/** Whether a hand machine keeps what it made in: a motor stopped by redstone stands against it and none that may run
 * does (Java's MotorBlockEntity.holdsHandOut). Turned by hand alone, or by a motor short of power, it never holds. */
export function holdsHandOut(machine) {
  const now = system.currentTick;
  const k = keyOf(machine);
  let motors = [];
  const reached = REACHED_BY.get(k);
  if (reached) {
    for (const [mk, t] of reached) if (t < now - RECENT) reached.delete(mk);
    for (const mk of reached.keys()) {
      const m = blockOfKey(mk);
      if (m?.typeId === MOTOR) motors.push(m);
    }
  }
  if (!motors.length) motors = motorsAround(machine); // none noted yet (just loaded, or just set down)
  let holds = false;
  for (const m of motors) {
    if (motorAllows(m)) return false; // one that may run turns it
    holds = true;
  }
  return holds;
}
handHolds.push(holdsHandOut);

// ---- placement: the shaft into what it can drive, never into power, not into a solid face (Java's shaftFor)
function drives(there, side) {
  const spec = crankable(there);
  if (spec) return drivenFrom(spec, OPPOSITE[side]);
  if (there?.typeId === WHEEL) return axisOf(there) === AXIS[side];
  return false; // the tag #nookworks:motor_drives is empty in Nookworks itself
}
function shaftScore(block, side) {
  const there = next(block, side);
  if (!there) return 0;
  if (drives(there, side)) return 100;
  if (there.typeId === CABLE || holders.has(there.typeId)) return -100;
  return isSolidBlock(there) ? -20 : 0;
}
export function shaftFor(block, clicked, look) {
  let best = clicked;
  let bestScore = -Infinity;
  for (const side of SIDES) {
    let score = shaftScore(block, side);
    if (score > -100 && side === clicked) score += 3;
    if (side === look) score += 2;
    if (AXIS[side] !== "y") score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = side;
    }
  }
  return best;
}
/** Into the block clicked (Java's clicked face, opposite). */
function intoClicked(player) {
  const f = clickedFace(player);
  return f ? OPPOSITE[f] : lookNearest(player);
}
function setFacing(block, dir) {
  try {
    block.setPermutation(block.permutation.withState("minecraft:facing_direction", dir));
  } catch {}
}
/** A cable joined on a side off the shaft's line shows a socket. */
function sockets(block, facing) {
  const s = {};
  for (const side of SIDES) {
    const n = next(block, side);
    s[`socket_${side}`] = AXIS[side] !== AXIS[facing] && n?.typeId === CABLE && state(n, OPPOSITE[side]) === true;
  }
  setStates(block, s);
}
const oiled = (b) => !!world.getDynamicProperty(`oil|${b.dimension.id}|${b.location.x},${b.location.y},${b.location.z}`);

// ---- the Motor
/** What `count` machines' tick of work costs now, with the fraction carried (Java's workCost). */
const due = (d, base) => Math.floor((d.owed ?? 0) + tuning.workExact(base) + 1e-9);

defineMachine("motor", {
  energy: { cap: 10000, in: true, insert: 200 },
  redstone: "own",
  placedBy({ block, player }) {
    const dir = shaftFor(block, intoClicked(player), lookHorizontal(player));
    setFacing(block, dir);
    sockets(block, dir);
  },
  work(ctx) {
    const { block, d, now, allowed } = ctx;
    const facing = facingOf(block);
    sockets(block, facing);
    const target = next(block, facing);
    let found = [];
    let wheels = [];
    const tspec = crankable(target);
    if (tspec && drivenFrom(tspec, OPPOSITE[facing])) {
      found.push({ block: target, spec: tspec, key: keyOf(target) });
      found[0].wants = wantsTurn(tspec, target);
    } else if (target?.typeId === WHEEL && axisOf(target) === AXIS[facing]) {
      wheels = wheelsFrom(target);
      found = machinesOf(wheels, (m, spec) => wantsTurn(spec, m)); // only those with work take a place of the eight
      for (const m of found) m.wants = true;
    }
    noteReach(block, found, wheels, now);
    const mk = keyOf(block);
    let spun = false;
    let status = "idling";
    d.progress ??= 0;
    // tick by tick through the beat, as Java's server tick
    for (let t = 0; t < TICK; t++) {
      const wanting = [];
      let another = false;
      for (const m of found) {
        if (!m.wants) continue;
        const by = TURNED_BY.get(m.key);
        if (by && by.motor !== mk && by.t >= now - RECENT) another = true; // another motor has it, and keeps it
        else wanting.push(m);
      }
      let affordable = 0;
      while (allowed && affordable < wanting.length && due(d, FE_PER_TICK * (affordable + 1)) <= (d.fe ?? 0)) affordable++;
      const spins = allowed && (affordable > 0 || (!wanting.length && due(d, IDLE_FE_PER_TICK) <= (d.fe ?? 0)));
      status = !allowed ? "stopped" : affordable > 0 ? "running" : !spins || wanting.length ? "no_power" : another ? "another_motor" : "idling";
      if (!spins) continue;
      spun = true;
      const served = wanting.slice(0, affordable);
      for (const m of served) TURNED_BY.set(m.key, { motor: mk, t: now });
      if (!served.length) {
        payWork(d, IDLE_FE_PER_TICK, 1);
        continue; // the turn counts only the ticks it turns a machine on
      }
      payWork(d, FE_PER_TICK * served.length, 1);
      if (++d.progress >= tuning.time(TICKS_PER_TURN)) {
        d.progress = 0;
        for (const m of served) {
          if (m.block.isValid && m.block.typeId === m.spec.typeId) withSlots(m.spec, m.block, (md) => m.spec.crank(m.block, md));
          m.wants = m.block.isValid && wantsTurn(m.spec, m.block);
        }
        if (wheels.some((w) => beltsOf(w).length)) momentOwner(block, "motor"); // a belt, not the shaft alone
      }
    }
    if (TURNED_BY.size > 4096) for (const [k, v] of TURNED_BY) if (v.t < now - RECENT) TURNED_BY.delete(k);
    // its coil lit a moment after it last turned (machine.js keeps it 20 ticks): the wheels and their belts go with it
    ctx.lit = spun;
    const lit = spun || (d.litAt !== undefined && now - d.litAt >= 0 && now - d.litAt < 20);
    if (lit) {
      for (const w of wheels) {
        drivenAt.set(keyOf(w), now);
        setStates(w, { turning: true });
      }
      if (!oiled(block)) loopSound(block, "block.motor.run"); // its hum while it runs; an oiled one is quiet
    }
    return status;
  },
});

// ---- Drive Wheel
const COAST = 2;
const CHECK_EVERY = 20;
const checkAt = new Map(); // wheel key -> next belt check
const LOADED = new Set(); // keys of wheels with belts, seen ticking (for blocks set down in a belt's way)

// belts (Java's BeltKind): Rope 8 blocks, Thin Chain 16; tied with a wool or chain sound, snapped with its break
const KIND = { "nookworks:rope": "rope", "nookworks:thin_chain": "chain" };
const MAX_LENGTH = { rope: 8, chain: 16 };
const TIE_SOUND = { rope: "use.cloth", chain: "armor.equip_chain" };
const SNAP_SOUND = { rope: "dig.cloth", chain: "block.lantern.break" };
const LAPSES_AFTER = 600;
const RADIUS = 5.5 / 16;
const kindOf = (belt) => belt.kind ?? (belt.item === "nookworks:thin_chain" ? "chain" : "rope");
const countOf = (belt) => belt.count ?? belt.cost ?? 0;
/** The end that settles a belt when the other is away (Java's owns: the lower position). */
const owns = (k, other) => k < other;
const middle = (a, b) => ({ x: (a.x + b.x) / 2 + 0.5, y: (a.y + b.y) / 2 + 0.5, z: (a.z + b.z) / 2 + 0.5 });
const sound = (dim, at, name, pitch = 1) => {
  try {
    dim.playSound(name, at, { volume: 1, pitch });
  } catch {}
};

onBlock("drive_wheel", {
  // set down facing into the block clicked
  placedBy: ({ block, player }) => setFacing(block, intoClicked(player)),
  tick: ({ block }) => {
    const now = system.currentTick;
    const k = keyOf(block);
    // turning while a motor drives it, coasting a moment after
    if (state(block, "turning")) {
      if (now - (drivenAt.get(k) ?? -100) > TICK + COAST) setStates(block, { turning: false });
      else loopSound(block, "block.drive_wheel.turn");
    }
    const belts = beltsOf(block);
    if (belts.length) LOADED.add(k);
    else LOADED.delete(k);
    if (belts.length && now >= (checkAt.get(k) ?? 0)) {
      checkAt.set(k, now + CHECK_EVERY);
      check(block);
    }
  },
  interact: ({ block, player }) => {
    const h = held(player);
    if (!h) {
      if (player.isSneaking && mayBuild(player) && beltsOf(block).length) takeOff(block, player);
      return;
    }
    const kind = KIND[h.typeId];
    if (kind) use(block, player, h, kind);
  },
  broken: ({ block, dim }) => {
    const k = keyOf(block);
    const d = store.getKey(k);
    for (const belt of d?.belts ?? []) {
      const far = blockOfKey(belt.to);
      removeSpan(belt);
      if (!far) {
        if (owns(k, belt.to)) dropBelt(dim, block.center(), belt); // the far end, loaded again, lets go of it quietly
        continue; // else the far end, owning it, gives it back when it is next loaded
      }
      if (givesBack(k, belt, far)) dropBelt(dim, block.center(), belt, far, k);
      if (far.typeId === WHEEL) letGo(far, k);
    }
    if (d) d.belts = [];
    LOADED.delete(k);
    checkAt.delete(k);
    drivenAt.delete(k);
  },
});

function mayBuild(player) {
  try {
    const m = String(player.getGameMode()).toLowerCase();
    return m !== "adventure" && m !== "spectator";
  } catch {
    return true;
  }
}

/** Whether the belt's far end, as it stands, still holds it tied to this wheel. */
function tiedTo(belt, far) {
  if (far?.typeId !== WHEEL) return false;
  const fd = store.getKey(keyOf(far));
  return !belt.far || belt.far === fd?.wid;
}
/** Whether this end gives the belt back as it lets go: the far end still holds it, or this end owns it. */
function givesBack(k, belt, far) {
  if (tiedTo(belt, far)) return hasBelt(far, k);
  return owns(k, belt.to);
}
function backFor(belt, far, k) {
  // a belt tied before both ends knew its count (older worlds kept it at one end)
  const fb = far && beltsOf(far).find((x) => x.to === k);
  return Math.max(countOf(belt), fb ? countOf(fb) : 0);
}
function dropBelt(dim, at, belt, far, k) {
  let n = backFor(belt, far, k ?? "");
  const item = belt.item ?? (kindOf(belt) === "chain" ? "nookworks:thin_chain" : "nookworks:rope");
  while (n > 0) {
    const c = Math.min(64, n);
    try {
      dim.spawnItem(new ItemStack(item, c), at);
    } catch {}
    n -= c;
  }
}
function removeSpan(belt) {
  try {
    if (belt.span) world.getEntity(belt.span)?.remove();
  } catch {}
}
/** This wheel lets go of its belt to `other`. */
function letGo(wheel, other) {
  const d = store.getKey(keyOf(wheel));
  if (!d?.belts?.some((x) => x.to === other)) return;
  d.belts = d.belts.filter((x) => x.to !== other);
  store.saveKey(keyOf(wheel));
}

/** Every 20 ticks: a belt whose far wheel is gone is let go of, and one askew or with a block in its way snaps. */
function check(block) {
  const k = keyOf(block);
  for (const belt of [...beltsOf(block)]) {
    const far = blockOfKey(belt.to);
    if (!far) continue; // not loaded
    if (!tiedTo(belt, far)) {
      // the far wheel was broken while this end was away: if this end owns the belt, it gives it back
      if (owns(k, belt.to)) dropBelt(block.dimension, middle(block.location, parseKey(belt.to).pos), belt);
      removeSpan(belt);
      letGo(block, belt.to);
      continue;
    }
    if (!hasBelt(far, k)) {
      letGo(block, belt.to); // let go of at the far end, its rope given back there
      continue;
    }
    const axis = axisOf(block);
    const askew = axisOf(far) !== axis || far.location[axis] !== block.location[axis];
    if (askew || (owns(k, belt.to) && blocker(block.dimension, block.location, far.location, axis))) snap(block, belt, far);
  }
}
function snap(block, belt, far) {
  const k = keyOf(block);
  const mid = middle(block.location, far.location);
  dropBelt(block.dimension, mid, belt, far, k);
  sound(block.dimension, mid, SNAP_SOUND[kindOf(belt)], 0.8);
  removeSpan(belt);
  letGo(far, k);
  letGo(block, belt.to);
}

function takeOff(block, player) {
  const k = keyOf(block);
  for (const belt of [...beltsOf(block)]) {
    const far = blockOfKey(belt.to);
    // left on while the end that owns it is away: that end settles it when it loads
    if (!far && !owns(k, belt.to)) continue;
    const owed = !far || givesBack(k, belt, far);
    if (owed && !isCreative(player)) {
      let n = backFor(belt, far, k);
      const item = belt.item ?? (kindOf(belt) === "chain" ? "nookworks:thin_chain" : "nookworks:rope");
      while (n > 0) {
        const c = Math.min(64, n);
        give(player, new ItemStack(item, c));
        n -= c;
      }
    }
    if (far?.typeId === WHEEL) letGo(far, k);
    removeSpan(belt);
    letGo(block, belt.to);
    sound(block.dimension, block.center(), SNAP_SOUND[kindOf(belt)], 1);
  }
}

/** The first block (other than the two wheels) in the belt's way, along its middle and both its runs (Java's
 * Belts.blocker; a block counts whole here: Bedrock gives scripts no collision shapes). */
function blocker(dim, from, to, axis, solid = (b) => isSolidBlock(b)) {
  const a = { x: from.x + 0.5, y: from.y + 0.5, z: from.z + 0.5 };
  const v = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-6) return undefined;
  const u = { x: v.x / len, y: v.y / len, z: v.z / len };
  const p = { x: axis === "x" ? 1 : 0, y: axis === "y" ? 1 : 0, z: axis === "z" ? 1 : 0 };
  // the axle's positive direction x the belt's: across it, a wheel's radius out
  const across = { x: (p.y * u.z - p.z * u.y) * RADIUS, y: (p.z * u.x - p.x * u.z) * RADIUS, z: (p.x * u.y - p.y * u.x) * RADIUS };
  const steps = Math.ceil(len * 16);
  const seen = new Set();
  for (const s of [0, 1, -1])
    for (let i = 1; i < steps; i++) {
      const f = i / steps;
      const pos = {
        x: Math.floor(a.x + v.x * f + across.x * s),
        y: Math.floor(a.y + v.y * f + across.y * s),
        z: Math.floor(a.z + v.z * f + across.z * s),
      };
      const pk = `${pos.x},${pos.y},${pos.z}`;
      if (seen.has(pk)) continue;
      seen.add(pk);
      if ((pos.x === from.x && pos.y === from.y && pos.z === from.z) || (pos.x === to.x && pos.y === to.y && pos.z === to.z)) continue;
      const b = blockAt(dim, pos);
      if (b && solid(b, pos)) return pos;
    }
  return undefined;
}

// ---- tying (Java's Belts.use / tie)
const started = new Map(); // player id -> { key, t }
function use(block, player, h, kind) {
  const now = system.currentTick;
  const k = keyOf(block);
  let s = started.get(player.id);
  if (s && now - s.t > LAPSES_AFTER) s = undefined; // started long ago and forgotten
  if (s && s.key === k) {
    started.delete(player.id);
    return actionbar(player, tr("block.nookworks.drive_wheel.let_go"));
  }
  const first = s && blockOfKey(s.key);
  if (!first || first.typeId !== WHEEL) {
    if (beltsOf(block).length >= 2) return actionbar(player, tr("block.nookworks.drive_wheel.full"));
    started.set(player.id, { key: k, t: now });
    return actionbar(player, tr("block.nookworks.drive_wheel.started"));
  }
  started.delete(player.id);
  actionbar(player, tie(first, block, kind, player, h) ?? tr("block.nookworks.drive_wheel.tied"));
}

/** Ties a belt between two wheels; returns why not, or undefined. */
export function tie(a, b, kind, player, h) {
  const K = "block.nookworks.drive_wheel.";
  const ak = keyOf(a), bk = keyOf(b);
  if (beltsOf(a).length >= 2 || beltsOf(b).length >= 2) return tr(K + "full");
  if (hasBelt(a, bk) || hasBelt(b, ak)) return tr(K + "already");
  const axis = axisOf(a);
  if (axis !== axisOf(b)) return tr(K + "not_parallel");
  if (a.location[axis] !== b.location[axis]) return tr(K + "not_in_line");
  const len = Math.hypot(a.location.x - b.location.x, a.location.y - b.location.y, a.location.z - b.location.z);
  if (len > MAX_LENGTH[kind]) return tr(K + "too_long", MAX_LENGTH[kind]);
  if (blocker(a.dimension, a.location, b.location, axis)) return tr(K + "in_the_way");
  const count = 2 * Math.max(1, Math.ceil(len));
  const free = !player || isCreative(player);
  const item = h?.typeId ?? (kind === "chain" ? "nookworks:thin_chain" : "nookworks:rope");
  if (player && !free && countIn(player, item) < count) return tr(K + "not_enough", count, itemName(item));
  if (player && !free) take(player, item, count);
  const paid = free ? 0 : count;
  // drawn as a span between the wheel centres
  let span;
  try {
    const ca = a.center(), cb = b.center();
    const e = a.dimension.spawnEntity(kind === "chain" ? "nookworks:chain_span" : "nookworks:rope_span", ca);
    const dx = cb.x - ca.x, dy = cb.y - ca.y, dz = cb.z - ca.z;
    e.setRotation({ x: 0, y: (Math.atan2(-dx, dz) * 180) / Math.PI });
    e.setProperty("nookworks:length", len);
    e.setProperty("nookworks:pitch", (Math.asin(dy / len) * 180) / Math.PI);
    e.setDynamicProperty("belt", true);
    span = e.id;
  } catch {}
  // both ends know what it took: whichever lets it go gives it back, and the other only lets go of it
  const da = wheelData(a), db = wheelData(b);
  da.belts.push({ to: bk, kind, item, count: paid, far: db.wid, span });
  db.belts.push({ to: ak, kind, item, count: paid, far: da.wid, span });
  store.save(a);
  store.save(b);
  LOADED.add(ak);
  LOADED.add(bk);
  sound(a.dimension, middle(a.location, b.location), TIE_SOUND[kind], 1);
  return undefined;
}

function countIn(player, id) {
  const inv = player.getComponent("minecraft:inventory").container;
  let have = 0;
  for (let i = 0; i < inv.size; i++) if (inv.getItem(i)?.typeId === id) have += inv.getItem(i).amount;
  return have;
}
/** Takes n from the hand first, then the rest of the inventory. */
function take(player, id, n) {
  const inv = player.getComponent("minecraft:inventory").container;
  const hand = player.selectedSlotIndex ?? 0;
  const order = [hand, ...Array.from({ length: inv.size }, (_, i) => i).filter((i) => i !== hand)];
  for (const i of order) {
    if (n <= 0) break;
    const s = inv.getItem(i);
    if (s?.typeId !== id) continue;
    const k = Math.min(n, s.amount);
    n -= k;
    if (s.amount > k) {
      s.amount -= k;
      inv.setItem(i, s);
    } else inv.setItem(i, undefined);
  }
}

// a block set down in a belt's way is refused (Java's Belts.onPlace), and comes back to hand
onAnyPlace(({ block, player, dim }) => {
  if (!LOADED.size || !isSolidBlock(block)) return;
  const here = block.location;
  for (const wk of LOADED) {
    const { dim: dn, pos: from } = parseKey(wk);
    if (dn !== dim.id) continue;
    const wheel = blockAt(dim, from);
    if (wheel?.typeId !== WHEEL) continue;
    for (const belt of beltsOf(wheel)) {
      if (!owns(wk, belt.to)) continue; // each belt once, from its owning end
      const to = parseKey(belt.to).pos;
      if (here.x < Math.min(from.x, to.x) - 1 || here.x > Math.max(from.x, to.x) + 1 || here.y < Math.min(from.y, to.y) - 1 ||
        here.y > Math.max(from.y, to.y) + 1 || here.z < Math.min(from.z, to.z) - 1 || here.z > Math.max(from.z, to.z) + 1) continue;
      const hit = blocker(dim, from, to, axisOf(wheel), (b, pos) => pos.x === here.x && pos.y === here.y && pos.z === here.z);
      if (!hit) continue;
      let back;
      try {
        back = block.getItemStack(1);
      } catch {}
      block.setType("minecraft:air");
      if (player && back && !isCreative(player)) give(player, back);
      if (player) actionbar(player, tr("block.nookworks.drive_wheel.belt_here"));
      return;
    }
  }
});
