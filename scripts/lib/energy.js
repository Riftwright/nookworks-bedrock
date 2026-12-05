// Energy (Java's Forge Energy, here "FE" kept in block data): generators push into the machines their Energy
// Cables (or a face) reach. Networks are found by a walk over cables, cached until any of our blocks changes.
// Numbers are Java's per tick; a beat here is TICK (10) ticks, so what moves in a beat is ten ticks' worth.
import { DIRS, OPPOSITE, add, blockAt, posKey, parseKey, id } from "./util.js";
import { worldVersion, TICK, isAsleep } from "./blocks.js";
import * as store from "./store.js";
import { world, system } from "@minecraft/server";
import { setting } from "../features/settings.js";

export const CABLE = id("energy_cable");
/** typeId -> {cap, in, out, insert} for every block holding energy (insert: Java's base insert cap per tick) */
export const holders = new Map();

export function registerHolder(name, spec) {
  holders.set(id(name), spec);
}

// ---- Java's MachineTuning (server settings: energy use, work time, generator output)
export function scale(base, f) {
  return f === 1 ? base : Math.max(1, Math.round(base * f));
}
export const tuning = {
  energy: (b) => scale(b, setting("machineEnergy")),
  time: (b) => scale(b, setting("machineTime")),
  generated: (b) => scale(b, setting("generatorOutput")),
  workEnergy: (b) => scale(b, setting("machineEnergy") / setting("machineTime")),
  workExact: (b) => (b * setting("machineEnergy")) / setting("machineTime"),
};
/** What a machine of base insert `base` takes in a tick at the settings now. */
export function insertCap(base) {
  return base ? Math.max(base, tuning.energy(base), tuning.workEnergy(base)) : 0;
}
/** What a generator of base output `base` gives out a tick. */
export function extractCap(base) {
  return base ? Math.max(base, tuning.generated(base)) : 0;
}

/** Pays for up to `ticks` ticks of a job's work at `base` FE/t (Java's workCost/payWork with its fractional carry);
 * returns the ticks paid for, each one whole. */
export function payWork(d, base, ticks = TICK) {
  const exact = tuning.workExact(base);
  let owed = d.owed ?? 0;
  let paid = 0;
  for (; paid < ticks; paid++) {
    const due = Math.floor(owed + exact + 1e-9);
    if ((d.fe ?? 0) < due) break;
    d.fe -= due;
    owed = owed + exact - due;
  }
  d.owed = owed;
  return paid;
}

const cache = new Map(); // key -> {v, t, list, cut}

/** A side parted with the Wrench (features/wrench.js sideSetting, kept in the block's data as wj.s): no power
 * crosses it, from either block of the pair (Java's JoinOverrides). */
const parted = (dim, p, dir) => store.getKey(posKey(dim, p))?.wj?.s?.[dir] === "off";

/** Energy holders (other than `block`) reached from it through cables or touching it, not across a parted side. The
 * walk follows at most `energyCableReach` cables (Java's setting); a network running on past it is cut short. */
export function walk(block) {
  const k = posKey(block.dimension, block.location);
  const c = cache.get(k);
  if (c && c.v === worldVersion() && system.currentTick - c.t < 40) return c;
  const dim = block.dimension;
  const seen = new Set([k]);
  const out = [];
  const queue = [block.location];
  const max = setting("energyCableReach");
  let cables = 0;
  let partial = false;
  let first = true;
  while (queue.length) {
    const p = queue.shift();
    if (!first && ++cables > max) break;
    first = false;
    for (const [dir, d] of Object.entries(DIRS)) {
      const q = add(p, d);
      const qk = posKey(dim, q);
      if (seen.has(qk)) continue;
      if (parted(dim, p, dir) || parted(dim, q, OPPOSITE[dir])) continue; // (another way round may still reach it)
      seen.add(qk);
      const b = blockAt(dim, q);
      if (!b) {
        partial = true; // part of it unloaded: walk again next time
        continue;
      }
      if (b.typeId === CABLE) queue.push(q);
      else if (holders.has(b.typeId) && !isAsleep(b)) out.push(qk); // a tied load is reached by no cable
    }
  }
  const r = { v: worldVersion(), t: system.currentTick, list: out, cut: queue.length > 0 };
  if (!partial) cache.set(k, r);
  return r;
}

export function reach(block) {
  return walk(block).list;
}

/** Whether the cables from this block run on past the reach (Java's TOO_MANY_CABLES). */
export function cutShort(block) {
  return walk(block).cut;
}

export function data(block) {
  const d = store.get(block, () => ({}));
  if (d.fe === undefined) d.fe = 0;
  return d;
}

/** The least a machine is sent at once (Java's MIN_SHARE, per tick). */
const MIN_SHARE = 50;

/** Sends up to `amount` FE from `block` into what it reaches; returns how much went. An even share first to as many
 * as get MIN_SHARE (the turn starts further along each beat), then the rest to whoever still takes it; each machine
 * takes no more than its insert cap (Java's pushEnergy/share). */
export function push(block, amount) {
  if (amount <= 0) return 0;
  const list = reach(block);
  if (!list.length) return 0;
  const hungry = [];
  const h = Math.abs(block.location.x * 31 + block.location.y * 17 + block.location.z * 7);
  const start = (Math.floor(system.currentTick / TICK) + h) % list.length;
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    let k = list[(start + i) % list.length];
    const { dim, pos } = parseKey(k);
    let b = blockAt(world.getDimension(dim), pos);
    if (!b) continue;
    const spec = holders.get(b.typeId);
    if (!spec || !spec.in) continue;
    if (spec.body) {
      // a part (a Recycler's intake): its body takes the power
      b = spec.body(b);
      if (!b) continue;
      k = posKey(b.dimension, b.location);
    }
    if (seen.has(k)) continue; // one store reached through two blocks takes one share
    seen.add(k);
    const d = store.getKey(k, () => ({ fe: 0 }));
    const room = (spec.cap ?? 0) - (d.fe ?? 0);
    const cap = spec.insert ? insertCap(spec.insert) * TICK : Infinity;
    if (room > 0) hungry.push({ k, d, left: Math.min(room, cap) });
  }
  if (!hungry.length) return 0;
  let sent = 0;
  const give = (t, n) => {
    n = Math.min(n, t.left);
    if (n <= 0) return 0;
    t.d.fe = (t.d.fe ?? 0) + n;
    t.left -= n;
    store.saveKey(t.k);
    return n;
  };
  const many = Math.max(1, Math.min(hungry.length, Math.floor(amount / (MIN_SHARE * TICK))));
  const share = Math.floor(amount / many);
  for (let i = 0; i < many && sent < amount; i++) sent += give(hungry[i], Math.min(share, amount - sent));
  for (const t of hungry) {
    if (sent >= amount) break;
    sent += give(t, amount - sent);
  }
  return sent;
}

export function fmt(n) {
  return n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : `${Math.floor(n)}`;
}
