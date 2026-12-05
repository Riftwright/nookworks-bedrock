// Generic machine: slots, energy, fluid tanks, progress, the form that stands in for Java's screen, hopper input
// and output into the container below.
//
// defineMachine("crusher", {
//   slots: 2, inputs: [0], outputs: [1],
//   energy: { cap: 10000, in: true },            // or { cap, out: 40 } for a generator
//   tanks: { main: { cap: 4000, accepts: (fluid) => bool } },
//   accepts(d, packed, slot) -> bool,            // what may go into an input slot
//   work(ctx) -> a status key of Java's MachineStatus ("running", "idle", "no_power", "output_blocked", ...; the
//                older "blocked" and "no_fluid" still mean output_blocked and no_reagent)   // called every TICK
//   lines(ctx) -> [rawtext]                      // extra status lines for the form
//   buttons: [{ label, run(ctx) }]               // extra form buttons
//   redstone: false | "own"                      // default: a machine with energy stops (and holds its outputs) as
//                                                // its redstone mode says; "own": work() reads ctx.allowed itself
//   sound: "block.crusher.run" | { event, steady } | (ctx) => event   // work sound now and then while lit
//   deliver(ctx, packed) -> left                 // where outputs go instead of deliverBelow
//   alerts(status) -> bool                       // narrows which statuses sound the stop alert
// })
// ctx for work(): { block, d, spec, dt, now, allowed, holds }; work may set ctx.lit (lamp state when not "running").
// spec.ambient(ctx): called each beat while lit (Java's client animateTick: smoke, flames).
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { onBlock, TICK } from "./blocks.js";
import * as store from "./store.js";
import * as energy from "./energy.js";
import { addToSlots, deliverBelow, pullFromHoppers, dropSlots, takeFromSlot, acceptors, popOut } from "./inv.js";
import { held, setHeld, give, setStates, id, short, tr, isCreative, safe, posKey } from "./util.js";
import { packItem, unpackItem } from "./store.js";
import { ItemStack, world, system } from "@minecraft/server";
import { FLUIDS, FILLED, filledOf, fill, drain, fluidName, registerFluidHolder, pourByHand, keepIn, keptIn, forgetKept } from "./fluids.js";
import { DATA } from "../generated/data.js";
import { registerInv, invs, entityOf, readSlots, writeSlots, dropAndRemove, title } from "./invent.js";
import { play, soundPrefs } from "./sound.js";
import { quest } from "./moments.js";
import { selfDropping, statesOf } from "../features/drops.js";
import { roll } from "./loot.js";

export { tuning, payWork } from "./energy.js";

// ---- Java's MachineStatus (lang gui.nookworks.machine.status.<key>) and its tones
const LEGACY = { blocked: "output_blocked", no_fluid: "no_reagent" };
const BAD = new Set(["no_power", "incomplete", "no_fan", "room_open", "room_size", "nether_floor"]);
const WARN = new Set(["output_blocked", "no_reagent", "no_mercury", "mercury_full", "no_space", "no_water", "no_experience",
  "tank_full", "protected", "too_many_cables", "low_water", "crowded", "room_protected", "low_oil", "low_methanol"]);
/** Whether a status is one a player is told of (stop alert, Machine Bell): a warning or a fault, or out of fuel. */
export function alerts(status) {
  return WARN.has(status) || BAD.has(status) || status === "no_fuel";
}
/** The status text in Japanese, for the inventory entity's name (a name tag cannot take a translation). */
export function statusJa(status) {
  return DATA.langJa?.[`gui.nookworks.machine.status.${status}`] ?? status;
}

// ---- Java's RedstoneMode: ALWAYS, WITH_SIGNAL, WITHOUT_SIGNAL (the default), NEVER; d.rs is the index
export const REDSTONE_MODES = ["always", "with_signal", "without_signal", "never"];
export function redstoneAllows(block, rs = 2) {
  if (rs === 0) return true;
  if (rs === 3) return false;
  const on = signalAt(block);
  return rs === 1 ? on : !on;
}
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** A redstone signal beside a machine (Java's hasNeighborSignal); a Machine Bell gives none toward a machine. */
export function signalAt(block) {
  const l = block.location;
  for (const [x, y, z] of SIDES) {
    try {
      const n = block.dimension.getBlock({ x: l.x + x, y: l.y + y, z: l.z + z });
      if (!n || n.typeId === BELL) continue;
      if ((n.getRedstonePower() ?? 0) > 0 && !bellOnly(n, l)) return true;
    } catch {}
  }
  return false;
}
const BELL = "nookworks:machine_bell";
/** A block Bedrock reports powered whose only power is a ringing Machine Bell beside it. Java's bell gives a weak
 *  signal (MachineBellBlock.getSignal, no direct one): a block beside it passes nothing on to a machine. */
function bellOnly(n, from) {
  let bell = false;
  const l = n.location;
  for (const [x, y, z] of SIDES) {
    const q = { x: l.x + x, y: l.y + y, z: l.z + z };
    if (q.x === from.x && q.y === from.y && q.z === from.z) continue;
    const m = n.dimension.getBlock(q);
    if (!m) continue;
    if (m.typeId === BELL) bell ||= !!(m.permutation.getState("nookworks:powered") && m.permutation.getState("nookworks:signal"));
    else if ((m.getRedstonePower() ?? 0) > 0) return false; // something else may power it
  }
  return bell;
}
function usesRedstone(spec) {
  if (spec.redstone !== undefined) return spec.redstone;
  return !!spec.energy;
}
/** The redstone mode as a form button, cycling on a press. */
export function redstoneButton(d) {
  return {
    label: { rawtext: [tr("gui.nookworks.redstone"), { text: ": " }, tr(`gui.nookworks.redstone.${REDSTONE_MODES[d.rs ?? 2]}`)] },
    run: () => (d.rs = ((d.rs ?? 2) + 1) % 4),
  };
}
/** Hooks that hold a hand machine's output (a Motor stopped by redstone against it): (block) -> bool. */
export const handHolds = [];

/** The block that holds a machine's data: itself, or for a part (a Recycler's intake) the body it belongs to
 * (spec.part(block) -> body block or null when the block is the body); undefined when the body is gone. */
function bodyOf(spec, block) {
  if (!spec.part) return block;
  const body = spec.part(block);
  if (!body) return block;
  return body.typeId === spec.typeId ? body : undefined;
}

/** The slots live in the block's inventory entity (the screen the player sees): read them in before a change... */
function slotsIn(spec, block, d) {
  if (!invs.has(spec.typeId)) return;
  if (!entityOf(block, false)) {
    // none yet (just placed, or lost): make it holding what the data holds, rather than reading an empty one
    entityOf(block, true);
    writeSlots(block, d.slots);
    return;
  }
  const s = readSlots(block, spec.slots);
  if (s) d.slots = s;
}

/** For code outside the machine that changes its slots (a Motor turning it, another machine...). */
export function withSlots(spec, block, fn) {
  const d = spec.data(block);
  slotsIn(spec, block, d);
  const r = fn(d);
  slotsOut(spec, block, d);
  store.save(block);
  return r;
}
/** ...and write them back after. */
function slotsOut(spec, block, d) {
  if (invs.has(spec.typeId)) writeSlots(block, d.slots);
}

export const machines = new Map();
const carried = new Map(); // player -> contents of the tank item they are setting down
// the face last clicked with one of our block items: placement facing Java reads from the click
const lastClick = new Map();
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId.startsWith("nookworks:")) lastClick.set(e.player.id, { face: String(e.blockFace).toLowerCase(), t: system.currentTick });
});
/** The face clicked to set a block down ("up" = on top of the block clicked, so the new block's support is below). */
export function clickedFace(player) {
  const f = lastClick.get(player.id);
  return f && system.currentTick - f.t <= 2 ? f.face : undefined;
}
/** The player's horizontal facing (Java's getHorizontalDirection, from the yaw). */
export function lookHorizontal(player) {
  const yaw = player.getRotation().y;
  return ["south", "west", "north", "east"][((Math.floor(yaw / 90 + 0.5) % 4) + 4) % 4];
}
/** The direction the player looks most along (Java's getNearestLookingDirection). */
export function lookNearest(player) {
  const v = player.getViewDirection();
  const ax = Math.abs(v.x), ay = Math.abs(v.y), az = Math.abs(v.z);
  if (ay >= ax && ay >= az) return v.y > 0 ? "up" : "down";
  return ax >= az ? (v.x > 0 ? "east" : "west") : v.z > 0 ? "south" : "north";
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!s || !machines.get(s.typeId)?.keepsItem) return;
  const raw = keptIn(s); // fluids.js: item data, or its lore
  if (raw) carried.set(e.player.id, { ...JSON.parse(raw), t: system.currentTick, id: s.typeId, raw, lore: s.getLore(), forget: () => forgetKept(s) });
  else carried.delete(e.player.id); // an empty one in hand now: a full one's contents are never handed to it
});

/** The machine's item as it drops, carrying what Java keeps in it (held_energy, held_fluids): its power, the
 * liquids of the tanks spec.heldTanks names (a tank machine's all of them), and the data spec.keeps names (a catalyst
 * begun, a brewer's brews left). Plain when it holds none of those. */
export function machineItem(spec, d) {
  const s = new ItemStack(spec.typeId, 1);
  const tanks = {};
  for (const t of spec.heldTanks ?? []) if (d?.tanks?.[t]?.n > 0) tanks[t] = d.tanks[t];
  const fe = spec.keepsEnergy && d?.fe > 0 ? Math.floor(d.fe) : 0;
  const more = {};
  for (const k of spec.keeps ?? []) if (d?.[k] !== undefined && d[k] !== null && d[k] !== 0) more[k] = d[k];
  if (!Object.keys(tanks).length && !fe && !Object.keys(more).length) return s;
  keepIn(s, JSON.stringify({ tanks, fe, ...more })); // its lore says what it holds
  return s;
}
/** Whether a blast leaves the machine's item: its Java table rolled for a blast gives it. */
function survivesBlast(typeId, perm) {
  const table = DATA.blockLoot[typeId.slice(10)];
  if (!table) return true;
  return roll(table, { explosion: true, states: perm ? statesOf(perm) : {} }).some((o) => o.id === typeId);
}
/** The item given back when setting it down is refused (no room for a Recycler's intake): as it was in hand. */
function refusedItem(typeId, kept) {
  const s = new ItemStack(typeId, 1);
  if (kept?.id === typeId && kept.raw) keepIn(s, kept.raw);
  return s;
}

export function defineMachine(name, spec) {
  const typeId = id(name);
  spec.typeId = typeId;
  spec.inputs ??= [];
  spec.outputs ??= [];
  machines.set(typeId, spec);
  // broken, it drops itself keeping its power (any machine with a store of its own: Java's held_energy) and the
  // liquids of spec.heldTanks (Java's held_fluids; a tank machine's every tank); the Java loot table is not rolled too
  spec.heldTanks ??= spec.keepsContents ? Object.keys(spec.tanks ?? {}) : [];
  spec.keepsEnergy ??= !!spec.energy;
  spec.keepsItem = !!spec.keepsContents || spec.keepsEnergy || spec.heldTanks.length > 0 || !!spec.keeps?.length;
  if (spec.keepsItem) selfDropping.add(typeId);
  if (spec.energy) energy.registerHolder(name, spec.energy);
  if (spec.tanks)
    registerFluidHolder(name, (block) => {
      const d = spec.data(block);
      return Object.entries(spec.tanks).map(([t, ts]) => ({ tank: d.tanks[t], cap: ts.cap, accepts: ts.accepts, gives: ts.gives }));
    });
  const init = () => {
    const d = { slots: new Array(spec.slots ?? 0).fill(null), fe: 0, progress: 0 };
    if (spec.tanks) {
      d.tanks = {};
      for (const t of Object.keys(spec.tanks)) d.tanks[t] = { f: null, n: 0 };
    }
    spec.init?.(d);
    return d;
  };
  spec.data = (block) => {
    const d = store.get(block, init);
    if (spec.tanks && !d.tanks) d.tanks = {};
    for (const t of Object.keys(spec.tanks ?? {})) d.tanks[t] ??= { f: null, n: 0 };
    d.slots ??= [];
    while (d.slots.length < (spec.slots ?? 0)) d.slots.push(null); // a machine given more slots since it was saved
    return d;
  };
  acceptors.set(typeId, (block, p) => {
    block = bodyOf(spec, block);
    if (!block) return p.n;
    const d = spec.data(block);
    slotsIn(spec, block, d);
    const slots = spec.inputs.filter((i) => !spec.accepts || spec.accepts(d, p, i));
    const left = addToSlots(d.slots, slots, p, spec.limit);
    if (left !== p.n) {
      slotsOut(spec, block, d);
      store.save(block);
    }
    return left;
  });
  if ((spec.slots ?? 0) > 0 && !spec.noInv)
    registerInv(name, {
      size: spec.slots,
      beforeOpen: spec.beforeOpen, // (a lid's sounds: the Repair Box)
      afterClose: spec.afterClose,
      // what a tap with this in hand does instead of opening the screen
      // Java 1.4: a click opens the screen whatever is held; only buckets and bottles pour by a click. The hand machines
      // (clickIn) still take what they work on by a click.
      claims: (player, h, block) => (h ? (!!spec.tanks && (!!FILLED[h.typeId] || h.typeId === "minecraft:bucket" || h.typeId === "minecraft:glass_bottle")) || !!spec.claimsItem?.(h, player, block) || (!!spec.clickIn && !!spec.accepts && spec.inputs.some((i) => spec.accepts(spec.data(block), { id: h.typeId, n: 1 }, i))) : !!spec.claimsEmpty?.(player)),
      use: (player, block) => interact(spec, { block, player, viaEntity: true }),
      form: spec.noForm ? undefined : (player, block) => {
        const d = spec.data(block);
        slotsIn(spec, block, d);
        openForm(spec, block, player);
      },
    });
  onBlock(name, {
    tick: (ctx) => {
      if (!spec.part?.(ctx.block)) tick(spec, ctx);
    },
    interact: (ctx) => {
      const body = bodyOf(spec, ctx.block);
      if (body) interact(spec, { ...ctx, block: body });
    },
    placedBy: ({ block, player }) => {
      const refused = spec.placedBy?.({ block, player, spec }) === false;
      let kept = carried.get(player.id);
      carried.delete(player.id);
      if (kept && (kept.id !== typeId || kept.t !== system.currentTick && kept.t !== system.currentTick - 1)) kept = undefined;
      if (refused) {
        // not set down (Java's getStateForPlacement null): the item back as it was, what it carries with it
        if (!isCreative(player)) give(player, refusedItem(typeId, kept));
        return;
      }
      if (!block.isValid || block.typeId !== typeId) return;
      if (!spec.keepsItem || !kept) return;
      const d = spec.data(block);
      for (const [t, v] of Object.entries(kept.tanks ?? {})) if (v && d.tanks && spec.tanks?.[t]) d.tanks[t] = v;
      if (kept.fe) d.fe = Math.min(kept.fe, spec.energy?.cap ?? kept.fe); // held to what its store holds (Java)
      for (const k of spec.keeps ?? []) if (kept[k] !== undefined) d[k] = kept[k]; // more it carries (a catalyst begun)
      store.save(block);
      kept.forget?.(); // (an item from before that left its contents in the world)
      if (kept.recovered) quest(player, "moved_machine"); // taken up full by the Wrench and set down again
    },
    broken: (ctx) => {
      if (spec.part && ctx.perm && spec.part({ permutation: ctx.perm, location: ctx.block.location, dimension: ctx.dim ?? ctx.block.dimension })) return;
      const d = store.getKey(store.keyOf(ctx.block));
      // its item (none in creative, as Java's loot; a tank with liquid in it all the same, as a shulker box)
      // in a blast, only if its Java table's survives_explosion lets it (as drops.js rolls the others)
      if (spec.keepsItem && !(ctx.player && isCreative(ctx.player) && !spec.heldTanks.some((t) => d?.tanks?.[t]?.n > 0)) &&
        (!ctx.explosion || survivesBlast(typeId, ctx.perm)))
        (ctx.dim ?? ctx.block.dimension).spawnItem(machineItem(spec, d), ctx.block.center());
      if (invs.has(typeId)) dropAndRemove(ctx.block, ctx.dim);
      else if (d) dropSlots(ctx.dim ?? ctx.block.dimension, ctx.block.location, d.slots);
      if (d) spec.broken?.({ ...ctx, d, spec });
    },
    place: (ctx) => {
      if (spec.part?.(ctx.block)) return;
      if (invs.has(typeId)) entityOf(ctx.block);
      spec.place?.({ ...ctx, d: spec.data(ctx.block), spec });
    },
    randomTick: spec.randomTick,
  });
  return spec;
}

function tick(spec, { block }) {
  const d = spec.data(block);
  slotsIn(spec, block, d);
  const now = system.currentTick;
  if (spec.accepts)
    for (const i of spec.inputs) {
      const p = d.slots[i];
      if (p && !spec.accepts(d, p, i, true)) {
        // put in through the screen where it does not go: out on top
        popOut(block.dimension, block.location, p);
        d.slots[i] = null;
      }
    }
  for (const i of spec.outputs) if (d.slots[i] && !d.slots[i].id) d.slots[i] = null;
  const rs = usesRedstone(spec);
  const allowed = !rs || redstoneAllows(block, d.rs ?? 2);
  const ctx = { block, d, spec, dt: TICK, now, allowed, holds: !allowed };
  if (spec.crank && handHolds.some((f) => f(block))) ctx.holds = true;
  // hoppers feed the inputs
  if (spec.inputs.length && spec.hopperIn !== false) {
    const take = (p) => {
      const slots = spec.inputs.filter((i) => !spec.accepts || spec.accepts(d, p, i));
      return p.n - addToSlots(d.slots, slots, p, spec.limit);
    };
    pullFromHoppers(block, take, spec.hopperRate ?? 1);
    for (const part of spec.partsOf?.(block) ?? []) pullFromHoppers(part, take, spec.hopperRate ?? 1);
  }
  // generators push their energy on first
  if (spec.energy?.out && d.fe > 0) d.fe -= energy.push(block, Math.min(d.fe, energy.extractCap(spec.energy.out) * TICK));
  // what it made goes on before it works (Java's flush), unless redstone holds it
  flush(spec, ctx);
  let status = rs && rs !== "own" && !allowed ? "redstone" : spec.work ? spec.work(ctx) : "idle";
  status = LEGACY[status] ?? status;
  if (ctx.holds && (status === "output_blocked" || (status === "idle" && spec.outputs.some((i) => d.slots[i])))) status = "redstone";
  d.status = status;
  flush(spec, ctx); // and what it has just made, at once
  // the lamp: on while it works, and a moment after (Java's LAMP_HOLD), so it does not flicker
  const lit = ctx.lit ?? status === "running";
  if (lit) d.litAt = now;
  const on = lit || (d.litAt !== undefined && now - d.litAt >= 0 && now - d.litAt < (spec.lampHold ?? 20));
  setStates(block, { running: on, lit: on, powered: on });
  if (on && spec.sound) {
    const s = typeof spec.sound === "function" ? spec.sound(ctx) : spec.sound;
    if (s) workSound(block, s, now);
  }
  if (on) spec.ambient?.(ctx); // Java's animateTick while lit (smoke, flames)
  watchStop(block, spec, status, now);
  slotsOut(spec, block, d);
  if (invs.has(spec.typeId)) {
    // the screen's title and the name shown when looked at: what it is doing
    const e = entityOf(block);
    let t = title(spec.typeId) + "  " + statusJa(status);
    if (spec.energy) t += `  ⚡${energy.fmt(d.fe ?? 0)}/${energy.fmt(spec.energy.cap)}`;
    const max = typeof spec.progressMax === "function" ? spec.progressMax(ctx) : spec.progressMax;
    if (max && d.progress) t += `  ${Math.floor((100 * d.progress) / max)}%`;
    for (const [k, tank] of Object.entries(d.tanks ?? {})) if (tank.n) t += `  ${tank.n}mB`;
    if (e && e.nameTag !== t) e.nameTag = t;
  }
  store.save(block);
}

/** Outputs go on (below, or as the machine says); after a try that moved nothing, the next waits a hopper's beat
 * (Java's OutputRetry: 8 ticks, so the next beat here). Nothing goes while redstone holds it. */
function flush(spec, ctx) {
  const { block, d, now } = ctx;
  if (!spec.outputs.length || spec.autoOut === false || ctx.holds) return;
  if (d.retryAt > now && d.retryAt - now <= 8) return;
  let tried = false;
  let moved = false;
  for (const i of spec.outputs) {
    const p = d.slots[i];
    if (!p) continue;
    tried = true;
    const left = spec.deliver ? spec.deliver(ctx, p) : deliverBelow(block, p, { noDrop: !!spec.keepOutputs });
    if (left !== p.n) moved = true;
    d.slots[i] = left > 0 ? { ...p, n: left } : null;
  }
  d.retryAt = tried && !moved ? now + 8 : undefined;
}

/** The status of the machine at this block (for a Machine Bell), or undefined for none. */
export function statusAt(block) {
  const spec = machines.get(block?.typeId);
  if (!spec) return undefined;
  const d = store.getKey(store.keyOf(block));
  return d?.status;
}
/** Whether the machine at this block has stopped short of something (Java's MachineAlerts.stopped). */
export function stoppedAt(block) {
  const spec = machines.get(block?.typeId);
  const s = statusAt(block);
  return !!s && (spec.alerts ? spec.alerts(s) : alerts(s));
}

// ---- stop alert (Java's MachineAlerts): a machine that was running and stops short of something sounds once
const SETTLE = 40;
const COOLDOWN = 600;
const NEAR = 8;
const watched = new Map(); // block key -> { ran, stoppedAt, cuedAt }
let recentCues = []; // { dim, p, t }
function watchStop(block, spec, status, now) {
  const k = posKey(block.dimension, block.location);
  let w = watched.get(k);
  if (!w) watched.set(k, (w = { ran: false, stoppedAt: -1, cuedAt: -1e9 }));
  if (status === "running") {
    w.ran = true;
    w.stoppedAt = -1;
    return;
  }
  if (!(spec.alerts ? spec.alerts(status) : alerts(status))) {
    w.ran = false; // idle, held by redstone, full: as meant
    w.stoppedAt = -1;
    return;
  }
  if (!w.ran) return;
  if (w.stoppedAt < 0 || w.stoppedAt > now) {
    w.stoppedAt = now;
    return;
  }
  if (now - w.stoppedAt < SETTLE) return;
  w.ran = false;
  w.stoppedAt = -1;
  if (now - w.cuedAt < COOLDOWN && now >= w.cuedAt) return;
  if (heardNear(block, now)) return;
  w.cuedAt = now;
  const at = block.center();
  for (const p of block.dimension.getPlayers({ location: at, maxDistance: 16 }))
    if (soundPrefs(p).stop !== false) play(block.dimension, at, "block.machine.stop", { player: p });
}
function heardNear(block, now) {
  recentCues = recentCues.filter((c) => now - c.t <= SETTLE && now >= c.t);
  const l = block.location;
  for (const c of recentCues)
    if (c.dim === block.dimension.id && (c.p.x - l.x) ** 2 + (c.p.y - l.y) ** 2 + (c.p.z - l.z) ** 2 < NEAR * NEAR) return true;
  recentCues.push({ dim: block.dimension.id, p: { ...l }, t: now });
  return false;
}
system.runInterval(() => {
  // forget machines no longer there
  if (watched.size > 4096) watched.clear();
}, 6000);

// ---- work sounds (Java's MachineBlock.soundNowAndThen + WorkSounds): the client's animate tick visits a block near
// the player at random (vanilla: 667 tries a tick within 16 and within 32 blocks, nearer more often); each visit to a
// working machine sounds with chance 0.1 times the player's "how often"; at most 3 start in a second for a player
const WORK_CHANCE = 0.1;
const startsOf = new Map(); // player id -> { t: [3 ticks], next }
function tri(r, d) {
  d = Math.abs(d);
  return d >= r ? 0 : (r - d) / (r * r);
}
function mayStart(pid, now) {
  let s = startsOf.get(pid);
  if (!s) startsOf.set(pid, (s = { t: [-1e9, -1e9, -1e9], next: 0 }));
  const since = now - s.t[s.next];
  if (since >= 0 && since < 20) return false;
  s.t[s.next] = now;
  s.next = (s.next + 1) % 3;
  return true;
}
export function workSound(block, s, now = system.currentTick) {
  const event = typeof s === "string" ? s : s.event;
  const steady = typeof s === "object" && !!s.steady;
  const c = block.center();
  const l = block.location;
  for (const p of block.dimension.getPlayers({ location: c, maxDistance: 32 })) {
    const pr = soundPrefs(p);
    if (!(pr.volume > 0)) continue;
    const dx = Math.floor(p.location.x) - l.x, dy = Math.floor(p.location.y) - l.y, dz = Math.floor(p.location.z) - l.z;
    const visit = Math.min(1, 667 * (tri(16, dx) * tri(16, dy) * tri(16, dz) + tri(32, dx) * tri(32, dy) * tri(32, dz)));
    const chance = 1 - Math.pow(1 - visit * WORK_CHANCE * (pr.often ?? 1), TICK);
    if (Math.random() >= chance || !mayStart(p.id, now)) continue;
    play(block.dimension, c, event, { player: p, volume: pr.volume, pitch: steady ? 1 : 0.9 + Math.random() * 0.2 });
  }
}

/** The Java screen as a form: status, slots and buttons. */
async function interact(spec, ctx) {
  const { block, player } = ctx;
  const d = spec.data(block);
  slotsIn(spec, block, d);
  try {
    await interactInner(spec, ctx, d);
  } finally {
    slotsOut(spec, block, d);
  }
}

async function interactInner(spec, ctx, d) {
  const { block, player } = ctx;
  if (invs.has(spec.typeId) && !ctx.viaEntity) entityOf(block); // a block reached before its entity was made
  const h = held(player);
  if (spec.interact && spec.interact({ ...ctx, d, spec }) === true) {
    store.save(block);
    return;
  }
  if (h && spec.tanks && pourContainer(spec, d, player, h)) {
    store.save(block);
    return;
  }
  // held item that fits an input goes straight in (hand machines only, as in Java since 1.4)
  if (h && !player.isSneaking && spec.clickIn) {
    const p = packItem(h);
    const slots = spec.inputs.filter((i) => !spec.accepts || spec.accepts(d, p, i));
    if (slots.length) {
      const left = addToSlots(d.slots, slots, p, spec.limit);
      if (left !== p.n) {
        if (!isCreative(player)) {
          if (left > 0) {
            h.amount = left;
            setHeld(player, h);
          } else setHeld(player, undefined);
        }
        store.save(block);
        return;
      }
    }
  }
  openForm(spec, block, player);
}

/** A bucket or bottle used on a machine with tanks pours in, or an empty one draws out. */
function pourContainer(spec, d, player, h) {
  return pourByHand(spec, d, player, h); // the liquids area's rules (fluids.js): which tanks, refusals, sounds
}

function swapHeld(player, h, newId) {
  if (h.amount > 1) {
    h.amount -= 1;
    setHeld(player, h);
    give(player, new ItemStack(newId, 1));
  } else setHeld(player, new ItemStack(newId, 1));
}

export function statusLines(spec, ctx) {
  const { d } = ctx;
  const lines = [];
  if (d.status) {
    const s = LEGACY[d.status] ?? d.status;
    lines.push(tr(`gui.nookworks.machine.status.${s}`), { text: "\n" });
    // a hint where Java's lang has one for it (this machine's own first)
    const own = `gui.nookworks.machine.status.${short(spec.typeId)}.${s}.detail`;
    const gen = `gui.nookworks.machine.status.${s}.detail`;
    const k = DATA.langJa?.[own] !== undefined ? own : DATA.langJa?.[gen] !== undefined && !DATA.langJa[gen].includes("%") ? gen : null;
    if (k && s !== "running") lines.push({ text: "§7" }, tr(k), { text: "§r\n" });
  }
  if (usesRedstone(spec)) lines.push(tr("gui.nookworks.redstone"), { text: ": " }, tr(`gui.nookworks.redstone.${REDSTONE_MODES[d.rs ?? 2]}`), { text: "\n" });
  if (spec.energy) lines.push(tr("nookworks.bedrock.energy", `${energy.fmt(d.fe ?? 0)} / ${energy.fmt(spec.energy.cap)} FE`), { text: "\n" });
  if (spec.progressMax) {
    const max = typeof spec.progressMax === "function" ? spec.progressMax(ctx) : spec.progressMax;
    if (max) lines.push(tr("nookworks.bedrock.progress", `${Math.floor((100 * (d.progress ?? 0)) / max)}%`), { text: "\n" });
  }
  for (const [t, tank] of Object.entries(d.tanks ?? {})) {
    const cap = spec.tanks[t]?.cap ?? 0;
    lines.push({ text: "§3" }, tank.f ? fluidName(tank.f) : tr("nookworks.bedrock.empty"), { text: `§r ${tank.n} / ${cap} mB\n` });
  }
  for (const l of spec.lines?.(ctx) ?? []) lines.push(l, { text: "\n" });
  return lines;
}

export async function openForm(spec, block, player) {
  const d = spec.data(block);
  const ctx = { block, d, spec, player };
  const form = new ActionFormData().title({ rawtext: [{ translate: `block.nookworks.${short(spec.typeId)}` }] });
  const body = statusLines(spec, ctx);
  const slotIdx = [];
  (d.slots ?? []).forEach((p, i) => {
    if (p) slotIdx.push(i);
  });
  body.push({ text: "\n" });
  form.body({ rawtext: body.length ? body : [{ text: " " }] });
  const actions = [];
  for (const i of slotIdx) {
    const p = d.slots[i];
    const role = spec.outputs.includes(i) ? "§2▶ " : spec.inputs.includes(i) ? "§9◀ " : "§7■ ";
    form.button({ rawtext: [{ text: role }, itemText(p.id), { text: ` §rx${p.n}` }] });
    actions.push(() => {
      if (d.slots[i]?.id !== p.id) return; // taken meanwhile (a hopper, another player): not something else instead
      const t = takeFromSlot(d.slots, i, p.n);
      if (t) give(player, unpackItem(t));
      store.save(block);
    });
  }
  const h = held(player);
  if (h && spec.inputs.length) {
    form.button({ rawtext: [tr("nookworks.bedrock.put_in"), { text: " " }, itemText(h.typeId)] });
    actions.push(() => {
      // what is in hand now (dropped or changed while the screen came up: no dupe from the old stack)
      const h = held(player);
      if (!h) return;
      const p = packItem(h);
      const slots = spec.inputs.filter((i) => !spec.accepts || spec.accepts(d, p, i));
      const left = addToSlots(d.slots, slots, p, spec.limit);
      if (left === p.n) player.sendMessage({ rawtext: [tr("nookworks.bedrock.not_accepted")] });
      else if (!isCreative(player)) {
        if (left) {
          h.amount = left;
          setHeld(player, h);
        } else setHeld(player, undefined);
      }
      store.save(block);
    });
  }
  for (const b of spec.buttons ?? []) {
    if (b.when && !b.when(ctx)) continue;
    form.button(typeof b.label === "function" ? b.label(ctx) : b.label);
    actions.push(() => b.run(ctx));
  }
  if (usesRedstone(spec)) {
    // Java's redstone tab: the mode cycles on a press, and the screen comes back to show it
    const b = redstoneButton(d);
    form.button(b.label);
    actions.push(() => {
      b.run();
      system.run(() => openForm(spec, block, player));
    });
  }
  form.button({ rawtext: [tr("gui.done")] });
  const res = await form.show(player);
  if (res.canceled || res.selection === undefined) return;
  const a = actions[res.selection];
  if (a) {
    if (!block.isValid || block.typeId !== spec.typeId || store.getKey(store.keyOf(block)) !== d) return;
    slotsIn(spec, block, d);
    safe(a, "form action")();
    slotsOut(spec, block, d);
    store.save(block);
  }
}

const nameKeys = new Map();
/** rawtext for an item's name, from the game's own localization key. */
export function itemText(typeId) {
  let k = nameKeys.get(typeId);
  if (k === undefined && typeId.startsWith("nookworks:")) k = DATA.nameKeys[typeId.slice(10)] ?? null;
  if (k === undefined) {
    try {
      k = new ItemStack(typeId, 1).localizationKey;
    } catch {
      k = null;
    }
    nameKeys.set(typeId, k);
  }
  return k ? { translate: k } : { text: typeId };
}

// ---- small helpers for work() functions

export function useEnergy(d, n) {
  if ((d.fe ?? 0) < n) return false;
  d.fe -= n;
  return true;
}

export function spaceFor(d, slot, p) {
  const cur = d.slots[slot];
  if (!cur) return true;
  return cur.id === p.id && cur.n + p.n <= store.maxStack(p.id);
}

export function putOut(d, slots, p) {
  return addToSlots(d.slots, [].concat(slots), p);
}

/** Would all of outs fit into these slots? (tried on a copy) */
export function fits(d, slots, outs) {
  const copy = d.slots.map((s) => (s ? { ...s } : null));
  for (const o of outs) if (o && o.n > 0 && addToSlots(copy, [].concat(slots), o) > 0) return false;
  return true;
}
