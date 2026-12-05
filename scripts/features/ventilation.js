// Ventilation (docs/spec/decor.md X1; Java's ventilation/Ventilation and client/VentilationClient): smoke is drawn off
// only where a mouth takes it. A Range Hood takes what smokes up to 3 blocks under it, a running Ventilation Fan what
// smokes within 6 in front of it, the open bottom of a Flue an open fire up to 3 under it, a Chimney stood straight on an
// open fire that fire. It comes out where the air goes: beyond the mouth (the fan's back, the hood's collar), along the
// Ducts to each open end, up each chimney they reach and out of its pot. Looks only: nothing else changes.
import { system, MolangVariableMap, BlockVolume } from "@minecraft/server";
import { onBlock } from "../lib/blocks.js";
import { DIRS, OPPOSITE, add, blockAt, facing, posKey, safe, state, setStates, isSolidBlock } from "../lib/util.js";
import * as store from "../lib/store.js";
// kitchen_pot.js imports this module too: its bindings are used only once the world runs
import { heated, heatsThrough, isVessel, normalize, plan } from "./kitchen_pot.js";
import { sideSetting } from "./wrench.js";

export const FAN_REACH = 6;
export const HOOD_REACH = 3;
export const FLUE_REACH = 3;
const DUCT_LIMIT = 96;
const OUTLET_MEMORY = 40;
const EVERY = 20; // how often a mouth looks (Java's client: once a second)
const KEEP = EVERY * 2; // a way out keeps smoking this long after
const CHUNKS = 4; // Java's client looks for mouths this many chunks round the player
const SECTIONS = 4; // and this many sections up and down
const PUFF_REACH = 32; // smoke is drawn off what smokes this near a player

const HOOD = "nookworks:range_hood";
const FAN = "nookworks:ventilation_fan";
const DUCT = "nookworks:duct";
const GRILL = "nookworks:grill";
const PAN = "nookworks:frying_pan";
const FLUES = ["brick_flue", "cobblestone_flue", "nether_brick_flue", "stone_brick_flue"];
const CHIMNEYS = ["chimney", "stone_brick_chimney", "nether_brick_chimney", "cobblestone_chimney"];
export const isFlue = (t) => /^nookworks:\w+_flue$/.test(t ?? "");
/** A chimney or a flue (Java's ChimneyBlock, which a FlueBlock is). */
export const isChimneyPart = (t) => /^nookworks:(\w+_)?chimney$/.test(t ?? "") || isFlue(t);

const at = (p, dx = 0.5, dy = 0.5, dz = 0.5) => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
const centre = (p) => at(p);
const shift = (v, dir, n) => ({ x: v.x + DIRS[dir].x * n, y: v.y + DIRS[dir].y * n, z: v.z + DIRS[dir].z * n });
const below = (b, n = 1) => blockAt(b.dimension, add(b.location, DIRS.down, n));

function litCampfire(b) {
  if (b?.typeId !== "minecraft:campfire" && b?.typeId !== "minecraft:soul_campfire") return false;
  try {
    return !b.permutation.getState("extinguished");
  } catch {
    return false;
  }
}
const isFire = (b) => b?.typeId === "minecraft:fire" || b?.typeId === "minecraft:soul_fire";
/** A lit campfire, or fire (Java Ventilation.openFire(state)). */
export const openFire = (b) => litCampfire(b) || isFire(b);
/** An open fire here: one of those, or a Grill astride a lit campfire, or a pot or pan set on that grill. */
export function openFireAt(b) {
  if (!b) return false;
  if (openFire(b)) return true;
  const astride = (b.typeId === GRILL && state(b, "over_fire")) || (isVessel(b.typeId) && state(b, "on_grill"));
  return !!astride && litCampfire(below(b));
}
const LIT_MACHINES = new Set(["nookworks:generator", "nookworks:diesel_generator", "nookworks:electric_furnace"]);
const FURNACES = new Set(["minecraft:lit_furnace", "minecraft:lit_smoker", "minecraft:lit_blast_furnace"]);
/** The kept data of the block here, read only (none when another block left it). */
function dataOf(b) {
  const d = store.getKey(store.keyOf(b));
  return d && (!d._t || d._t === b.typeId) ? d : undefined;
}
/** A pot or pan cooking: heated, with a dish it makes now (Java's COOKING state; water alone is not cooking). */
function potCooking(b) {
  if (!heated(b)) return false;
  const d = dataOf(b);
  return !!d && plan(normalize(JSON.parse(JSON.stringify(d))), b.typeId === PAN).length > 0;
}
/** A grill cooking: hot (astride a lit campfire, or on a hopper over heat), with something on it not yet done (Java
 *  GrillBlock.cooking). */
function grillCooking(b) {
  const under = below(b);
  if (!litCampfire(under) && !(under?.typeId === "minecraft:hopper" && heatsThrough(below(b, 2)))) return false;
  const d = dataOf(b);
  return (d?.slots ?? d?.items ?? []).some((s) => s && !s.done);
}
/** Whether smoke rises off this block now (Java Ventilation.smoking). */
export function smoking(b) {
  if (!b) return false;
  if (openFireAt(b)) return true;
  if (FURNACES.has(b.typeId)) return true;
  if (LIT_MACHINES.has(b.typeId)) return !!state(b, "lit");
  if (isVessel(b.typeId)) return potCooking(b);
  return b.typeId === GRILL && grillCooking(b);
}
const SMOKERS = ["minecraft:campfire", "minecraft:soul_campfire", "minecraft:fire", "minecraft:soul_fire", ...FURNACES, ...LIT_MACHINES,
  "nookworks:iron_pot", "nookworks:frying_pan", GRILL];
// something smoke gathers under (Java: a block with a collision shape)
const blocks = (b) => isSolidBlock(b);

/** The mouth here: { pos, mouth, exit, exitSide }, or null (Java Ventilation.intakeAt). */
export function intakeAt(block) {
  const t = block.typeId, p = block.location;
  if (t === HOOD) return { pos: p, mouth: at(p, 0.5, 0.2, 0.5), exit: add(p, DIRS.up), exitSide: "up" };
  if (t === FAN) {
    if (!state(block, "on")) return null;
    const front = facing(block);
    if (!DIRS[front]) return null;
    return { pos: p, mouth: shift(centre(p), front, 0.55), exit: add(p, DIRS[OPPOSITE[front]]), exitSide: OPPOSITE[front], front };
  }
  if (isChimneyPart(t)) {
    const under = below(block);
    const open = isFlue(t) ? !isChimneyPart(under?.typeId) : openFireAt(under);
    if (open) return { pos: p, mouth: at(p, 0.5, 0.05, 0.5), exit: p, exitSide: "up" };
  }
  return null;
}

/** Whether `p` is in front of a fan at `fan` facing `front`, not behind or beside it. */
function inFront(fan, front, p) {
  const d = DIRS[front];
  return (p.x - fan.x) * d.x + (p.y - fan.y) * d.y + (p.z - fan.z) * d.z > 0.25;
}
/** What the mouth draws smoke off now: the smoking places it takes from (Java Ventilation.drawing). */
export function drawing(dim, intake) {
  const block = blockAt(dim, intake.pos);
  const found = [];
  if (!block) return found;
  if (block.typeId === FAN) {
    const p = intake.pos, r = FAN_REACH;
    let list = [];
    try {
      const vol = dim.getBlocks(new BlockVolume({ x: p.x - r, y: p.y - r, z: p.z - r }, { x: p.x + r, y: p.y + r, z: p.z + r }), { includeTypes: SMOKERS }, true);
      list = [...vol.getBlockLocationIterator()];
    } catch {}
    for (const q of list) {
      const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z;
      if (dx * dx + dy * dy + dz * dz <= r * r && inFront(p, intake.front, q) && smoking(blockAt(dim, q))) found.push(q);
    }
    return found;
  }
  const chimney = isChimneyPart(block.typeId); // a flue's open bottom, or a chimney's foot on a fire
  const reach = isFlue(block.typeId) ? FLUE_REACH : chimney ? 1 : HOOD_REACH;
  for (let dy = 1; dy <= reach; dy++) {
    const q = { x: intake.pos.x, y: intake.pos.y - dy, z: intake.pos.z };
    const b = blockAt(dim, q);
    if (chimney ? openFireAt(b) : smoking(b)) {
      found.push(q);
      break;
    }
    if (blocks(b)) break; // a block between: the smoke stays under it
  }
  return found;
}

/** Whether the Wrench parts and joins this block's sides (Java DuctBlock.partable): a duct, or a chimney but a flue. */
const partable = (t) => t === DUCT || (isChimneyPart(t) && !isFlue(t));
const parted = (b, side) => partable(b.typeId) && sideSetting(b, side) === "off";
/** Whether a duct joins `nb` on its `side` (Java DuctBlock.joinsNow): a duct or a chimney on any side, a flue's top or
 *  bottom, a hood's collar under it, a fan's back, a Barter Terminal; not where either has parted that side with the
 *  Wrench. Its sides' states show the same (features/connections.js). */
export function ductJoins(duct, side, nb) {
  if (!nb) return false;
  const t = nb.typeId;
  let joins;
  if (isFlue(t)) joins = side === "up" || side === "down";
  else if (t === DUCT || isChimneyPart(t)) joins = true;
  else if (t === HOOD) joins = side === "down";
  else if (t === FAN) joins = facing(nb) === side;
  else joins = t === "nookworks:barter_terminal";
  return joins && !parted(duct, side) && !parted(nb, OPPOSITE[side]);
}
/** Whether a chimney shows a collar on its `side` (Java ChimneyBlock.shaped): a duct there, neither parted. */
export function chimneyJoins(chimney, side, nb) {
  return nb?.typeId === DUCT && !parted(chimney, side) && !parted(nb, OPPOSITE[side]);
}
function ductSides(dim, duct) {
  return Object.keys(DIRS).filter((s) => ductJoins(duct, s, blockAt(dim, add(duct.location, DIRS[s]))));
}
/** The top of the chimney `part` is in, where its smoke comes out, or null when a block caps it. */
export function chimneyTop(dim, part) {
  let top = part;
  for (let i = 0; i < 64 && isChimneyPart(blockAt(dim, add(top, DIRS.up))?.typeId); i++) top = add(top, DIRS.up);
  return blocks(blockAt(dim, add(top, DIRS.up))) ? null : at(top, 0.5, 1.05, 0.5);
}
/** Where smoke drawn into the mouth comes out, looked for now (Java Ventilation.findOutlets). */
export function findOutlets(dim, intake) {
  const first = blockAt(dim, intake.exit);
  if (!first) return [];
  if (first.isAir) return [shift(centre(intake.exit), intake.exitSide, -0.3)];
  if (isFlue(first.typeId) && intake.exitSide !== "up" && intake.exitSide !== "down") return []; // a flue's side is walled
  if (isChimneyPart(first.typeId)) {
    const top = chimneyTop(dim, intake.exit);
    return top ? [top] : [];
  }
  // walled up, or the duct parted from it with the Wrench: drawn off all the same, to nowhere
  if (first.typeId !== DUCT || !ductJoins(first, OPPOSITE[intake.exitSide], blockAt(dim, intake.pos))) return [];
  const out = [];
  const seen = new Set([posKey(dim, first.location)]);
  const queue = [first];
  while (queue.length && seen.size <= DUCT_LIMIT) {
    const duct = queue.shift();
    const sides = ductSides(dim, duct);
    for (const s of sides) {
      const next = blockAt(dim, add(duct.location, DIRS[s]));
      if (!next) continue;
      const k = posKey(dim, next.location);
      if (next.typeId === DUCT && !seen.has(k)) {
        seen.add(k);
        queue.push(next);
      } else if (isChimneyPart(next.typeId) && !seen.has(k)) {
        seen.add(k);
        const top = chimneyTop(dim, next.location);
        if (top) out.push(top);
      }
    }
    if (sides.length === 1) {
      // a duct end: it opens on whatever is across from where it is joined
      const open = OPPOSITE[sides[0]];
      if (blockAt(dim, add(duct.location, DIRS[open]))?.isAir) out.push(shift(centre(duct.location), open, 0.55));
    }
  }
  return out;
}
const remembered = new Map(); // mouth key -> { t, outlets }
export function outlets(dim, intake) {
  const k = posKey(dim, intake.pos);
  const now = system.currentTick;
  const known = remembered.get(k);
  if (known && now - known.t < OUTLET_MEMORY) return known.outlets;
  const found = findOutlets(dim, intake);
  remembered.set(k, { t: now, outlets: found });
  return found;
}
/** Whether smoke coming out here comes out of a chimney's pot or a flue's top (a column) or not (a stream). */
export const chimneyOutlet = (dim, p) => isChimneyPart(blockAt(dim, { x: Math.floor(p.x), y: Math.floor(p.y) - 1, z: Math.floor(p.z) })?.typeId);

/** Whether a player at `pl` (a block position) sees to `p` (Java's client looks 4 chunks across and 4 sections up and
 *  down round its player). */
const inView = (pl, p) => Math.abs((pl.x >> 4) - (p.x >> 4)) <= CHUNKS && Math.abs((pl.z >> 4) - (p.z >> 4)) <= CHUNKS && Math.abs((pl.y >> 4) - (p.y >> 4)) <= SECTIONS;
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
/** Blocks whose scripts send their own smoke into the mouth where it is made (smoke() below: kitchen_pot.js's pots and
 *  grills, machines.js's exhausts): no puff of ours off them. */
export const OWN_SMOKE = new Set(["nookworks:iron_pot", PAN, GRILL, ...LIT_MACHINES]);
/** What a mouth does now for players at `near` (block positions): { intake, sources, puffs, outlets }, or null when it
 *  draws nothing. Java draws a fire's or a furnace's smoke off itself, and a campfire's, a pot's, a grill's or a
 *  machine's turns where it is made, into a hood or a fan only (into a flue or a chimney a campfire's own column goes
 *  up): `puffs` are the sources a puff of ours is drawn off (vanilla's smoke can't be turned: GAPS.md), those within 32
 *  of a player. */
export function look(block, near, intake = intakeAt(block)) {
  if (!intake) return null;
  const dim = block.dimension;
  const sources = drawing(dim, intake);
  if (!sources.length) return null;
  const flue = isChimneyPart(block.typeId);
  const puffs = sources.filter((q) => {
    const b = blockAt(dim, q);
    return (flue ? isFire(b) : !OWN_SMOKE.has(b?.typeId)) && near.some((n) => dist2(n, q) < PUFF_REACH * PUFF_REACH);
  });
  return { intake, sources, puffs, outlets: outlets(dim, intake) };
}

// ---- smoke a script makes itself (Java Ventilation.intakeFor / smoke): drawn into a hood over it or the nearest
//      running fan it is in front of, else rising
const intakes = new Map(); // source key -> { t, intake }
/** What draws the smoke rising off `source` (a block): a Range Hood up to 3 over it with nothing between, else the
 *  nearest running fan it is in front of within 6; null if none. Looked for again each second. */
export function intakeFor(source) {
  const dim = source.dimension, p = source.location;
  const k = posKey(dim, p), now = system.currentTick;
  const known = intakes.get(k);
  if (known && now - known.t < EVERY) return known.intake;
  let found = null;
  for (let dy = 1; dy <= HOOD_REACH && !found; dy++) {
    const b = blockAt(dim, add(p, DIRS.up, dy));
    if (b?.typeId === HOOD) found = intakeAt(b);
    else if (blocks(b)) break; // a ceiling between: the smoke stops under it
  }
  if (!found) {
    let fans = [];
    try {
      const r = FAN_REACH;
      fans = [...dim.getBlocks(new BlockVolume({ x: p.x - r, y: p.y - r, z: p.z - r }, { x: p.x + r, y: p.y + r, z: p.z + r }), { includeTypes: [FAN] }, true).getBlockLocationIterator()];
    } catch {}
    let best = Infinity;
    for (const f of fans) {
      const d = dist2(f, p);
      if (d > FAN_REACH * FAN_REACH || d >= best) continue;
      const fan = blockAt(dim, f);
      const it = fan && intakeAt(fan); // null while it is off
      if (it && inFront(f, it.front, p)) {
        found = it;
        best = d;
      }
    }
  }
  intakes.set(k, { t: now, intake: found });
  return found;
}
/** A puff of smoke off `source` at `p`: drawn into what takes it, else rising: the vanilla particle `id`, or for
 *  `white` (steam, Java's white smoke; Bedrock's own white smoke is not Java's rising puff) ours, white, rising at
 *  Java's `rise` (blocks a tick). */
export function smoke(source, id, p, white = false, rise = 0.03) {
  const intake = intakeFor(source);
  const o = ownStart();
  if (!intake) {
    if (!white) return puff(source.dimension, id, p);
    return drawn(source.dimension, p, { x: o.x, y: rise + o.y, z: o.z }, true);
  }
  const v = drawnTowards(intake.mouth, p);
  drawn(source.dimension, p, { x: v.x + o.x, y: v.y + o.y, z: v.z + o.z }, white);
}

// ---- a Barter Terminal blowing the Nether's air into its room through a Ventilation Fan (Java BarterRoom.fan,
//      VentFanBlock.drive)
const DUCT_RUN = 16;
/** The fan the terminal at `terminal` blows into: one whose back is against it, or at the end of the Ducts joined to
 *  it, 16 at most; the first found. Null: none. */
export function fanOf(terminal) {
  const dim = terminal.dimension;
  const seen = new Set([posKey(dim, terminal.location)]);
  const queue = [terminal];
  while (queue.length) {
    const from = queue.shift();
    const first = from === terminal;
    for (const side of Object.keys(DIRS)) {
      const next = blockAt(dim, add(from.location, DIRS[side]));
      if (!next || (!first && !ductJoins(from, side, next))) continue;
      if (next.typeId === FAN && facing(next) === side) return next.location; // its back to us, its guard facing on
      const k = posKey(dim, next.location);
      if (next.typeId === DUCT && seen.size <= DUCT_RUN && !seen.has(k) && ductJoins(next, OPPOSITE[side], from)) {
        seen.add(k);
        queue.push(next);
      }
    }
  }
  return null;
}
/** Sets the fan at `p` turning for a Barter Terminal, or lets it go (its switch and signal still run it). */
export function driveFan(dim, p, driven) {
  const fan = blockAt(dim, p);
  if (fan?.typeId !== FAN || !!state(fan, "driven") === driven) return;
  setStates(fan, { driven, on: driven || !!state(fan, "switched") || !!state(fan, "powered") });
}

// ---- the mouths look every EVERY ticks; their ways out smoke a while after
const smokingNow = new Map(); // key -> { dim, at, chimney, until }
const drawingNow = new Map(); // mouth key -> { dim, mouth, puffs, until }
const looked = new Map(); // mouth key -> tick
/** A mouth's look round: called from its block tick. */
export function mouthTick(block) {
  const dim = block.dimension;
  const k = posKey(dim, block.location);
  const now = system.currentTick;
  if (now - (looked.get(k) ?? -EVERY) < EVERY) return;
  looked.set(k, now);
  const p = block.location;
  const intake = intakeAt(block); // most of a chimney is no mouth
  const near = !intake ? [] : dim.getPlayers().map((pl) => ({ x: Math.floor(pl.location.x), y: Math.floor(pl.location.y), z: Math.floor(pl.location.z) })).filter((pl) => inView(pl, p));
  const d = near.length ? look(block, near, intake) : null;
  if (!d?.puffs.length) drawingNow.delete(k);
  else drawingNow.set(k, { dim, mouth: d.intake.mouth, puffs: d.puffs, until: now + KEEP });
  for (const out of d?.outlets ?? []) {
    const ok = `${dim.id}|${out.x},${out.y},${out.z}`;
    const was = smokingNow.get(ok);
    smokingNow.set(ok, { dim, at: out, chimney: chimneyOutlet(dim, out), until: Math.max(was?.until ?? 0, now + KEEP) });
  }
}
onBlock(["range_hood", ...FLUES, ...CHIMNEYS], { tick: ({ block }) => mouthTick(block) });

/** The speed of smoke drawn into a mouth: faster from further off (blocks a tick). */
export function drawnSpeed(mouth, p) {
  const d = Math.hypot(mouth.x - p.x, mouth.y - p.y, mouth.z - p.z);
  return Math.min(0.14, 0.03 + d * 0.025);
}
/** The velocity of smoke at `p` drawn into a mouth at `mouth` (blocks a tick; Java Ventilation.drawnTowards). */
export function drawnTowards(mouth, p) {
  const to = { x: mouth.x - p.x, y: mouth.y - p.y, z: mouth.z - p.z };
  const v = drawnSpeed(mouth, p) / (Math.hypot(to.x, to.y, to.z) || 1);
  return { x: to.x * v, y: to.y * v, z: to.z * v };
}
const gauss = () => {
  let u = 0;
  while (!u) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
};
/** Java's smoke particle's own start: a little random way (a tenth of a vanilla particle's) and a lift of 0.01. */
function ownStart() {
  const r = { x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random() * 2 - 1 };
  const n = (Math.hypot(r.x, r.y, r.z) || 1) / ((Math.random() + Math.random() + 1) * 0.15 * 0.4 * 0.1);
  return { x: r.x / n, y: r.y / n + 0.01, z: r.z / n };
}
const STEP = 2; // ticks between puffs; Java's chances are a tick's
const per = (p) => 1 - (1 - p) ** STEP;
function puff(dim, id, p, vars) {
  try {
    dim.spawnParticle(id, p, vars);
  } catch {}
}
/** Java's smoke particle (`white`: its white smoke) at `p` with velocity `v` in blocks a tick: nookworks:drawn_smoke
 *  (src_packs/rp/particles), which slows and rises as Java's does. */
function drawn(dim, p, v, white) {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  const vars = new MolangVariableMap();
  vars.setSpeedAndDirection("variable.drawn", len * 20, { x: v.x / len, y: v.y / len, z: v.z / len });
  vars.setFloat("variable.white", white ? 1 : 0);
  puff(dim, "nookworks:drawn_smoke", p, vars);
}
let sinceTidy = 0;
system.runInterval(
  safe(() => {
    const now = system.currentTick;
    for (const [k, s] of smokingNow) {
      if (s.until < now) {
        smokingNow.delete(k);
        continue;
      }
      // a slow column out of a chimney's pot, a thin stream elsewhere
      if (s.chimney) {
        if (Math.random() < per(0.11)) puff(s.dim, "minecraft:campfire_smoke_particle", { x: s.at.x + gauss() * 0.06, y: s.at.y, z: s.at.z + gauss() * 0.06 });
      } else if (Math.random() < per(0.3)) puff(s.dim, "minecraft:basic_smoke_particle", { x: s.at.x + gauss() * 0.08, y: s.at.y, z: s.at.z + gauss() * 0.08 });
    }
    // smoke off what smokes, drawn into the mouth over or before it (the particle moves as Java's smoke: drag, a lift)
    for (const [k, d] of drawingNow) {
      if (d.until < now) {
        drawingNow.delete(k);
        continue;
      }
      for (const src of d.puffs) {
        if (Math.random() >= per(0.25)) continue;
        const p = { x: src.x + 0.5 + gauss() * 0.15, y: src.y + 0.6, z: src.z + 0.5 + gauss() * 0.15 };
        const v = drawnTowards(d.mouth, p), o = ownStart();
        drawn(d.dim, p, { x: v.x + o.x, y: v.y + o.y, z: v.z + o.z }, false);
      }
    }
    // what is no longer looked at is forgotten (mouths broken or out of loaded ground)
    if ((sinceTidy += STEP) >= 100) {
      sinceTidy = 0;
      for (const [k, t] of looked) if (now - t > EVERY * 2) looked.delete(k);
      for (const [k, r] of remembered) if (now - r.t >= OUTLET_MEMORY) remembered.delete(k);
      for (const [k, r] of intakes) if (now - r.t >= EVERY) intakes.delete(k);
    }
  }, "ventilation"),
  STEP
);
