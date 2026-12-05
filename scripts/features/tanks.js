// Tanks, pipes, valves and experience (docs/spec/liquids.md 1.2-1.5). Pipes carry no stock of their own here: a source
// pushes through the pipes of its family into the holders that take it, and a pipe side set to pull draws from the
// holder against it (lib/fluids.js). Tanks never push into side pipes; a Copper Tank pours down into what is under it.
import { world, system, ItemStack } from "@minecraft/server";
import { defineMachine } from "../lib/machine.js";
import { onBlock, TICK, bump, redstoneIn } from "../lib/blocks.js";
import { DIRS, add, blockAt, held, state, setStates, posKey, tr, actionbar, isCreative, give } from "../lib/util.js";
import { pushFluid, drain, fill, fluidIn, containerFor, fluidName, pourSound, swapHeld, orbs, flowSeen, pipePulls,
  registerFluidHolder, registerMercuryHolder, fluidHolders, COPPER_LINE, BUCKET, BOTTLE } from "../lib/fluids.js";
import { play } from "../lib/sound.js";
import { questNear, quest } from "../lib/moments.js";
import * as store from "../lib/store.js";

const CAP = 16000;
const CONTENT = { water: "water", vegetable_oil: "oil", biodiesel: "biodiesel", methanol: "methanol" };
/** Java's SightGlass.level: a sixth of the way at least while anything is in it. */
export const level6 = (n, cap) => (n <= 0 ? 0 : Math.max(1, Math.min(6, Math.ceil((6 * n) / cap))));
const lineContent = (f, n) => (n > 0 && f ? CONTENT[f] ?? "other" : "empty");

// ---- Copper Tank: 16,000 mB of one liquid of the copper line; stacked ones are one column of up to 16
const COPPER = "nookworks:copper_tank";
const copper = defineMachine("copper_tank", {
  keepsContents: true,
  tanks: { main: { cap: CAP, accepts: (f) => COPPER_LINE.has(f), gives: true } },
  interact({ block, player }) {
    const h = held(player);
    if (!h) readout(block, player);
    else byHand(block, player, h);
    return true; // never the generic form: an item it does nothing with does nothing
  },
  work({ block, d }) {
    const t = d.tanks.main;
    if (t.n > 0 && t.f) pourDown(block, t);
    setStates(block, { content: lineContent(t.f, t.n), level: level6(t.n, CAP) });
    return "idle";
  },
});
const tankOf = (b) => copper.data(b).tanks.main;

/** The column through a Copper Tank, lowest first (Java's CopperTankColumn.tanks): the run of tanks through it that
 *  are empty or hold its liquid, cut into columns of 16 counted from the run's lowest tank. */
export function columnOf(block) {
  const at = (y) => blockAt(block.dimension, { x: block.location.x, y, z: block.location.z });
  const own = tankOf(block);
  let fluid = own.n > 0 ? own.f : null;
  const joins = (b) => {
    if (b?.typeId !== COPPER) return false;
    const t = tankOf(b);
    if (t.n > 0 && fluid && t.f !== fluid) return false;
    if (!fluid && t.n > 0) fluid = t.f;
    return true;
  };
  const run = [];
  for (let y = block.location.y - 1, b = at(y); joins(b); b = at(--y)) run.push(b);
  run.reverse();
  const from = Math.floor(run.length / 16) * 16;
  run.push(block);
  for (let y = block.location.y + 1, b = at(y); run.length < from + 16 && joins(b); b = at(++y)) run.push(b);
  return run.slice(from);
}

/** The column as one tank: filled bottom-up, drawn top-down; from below (`face` "down") it only gives. */
export function columnPort(block, face) {
  const col = columnOf(block);
  const tanks = col.map((b) => [b, tankOf(b)]);
  const fluid = () => tanks.find(([, t]) => t.n > 0)?.[1].f ?? null;
  const amount = () => tanks.reduce((s, [, t]) => s + t.n, 0);
  const cap = CAP * col.length;
  const room = (f) => (fluid() && fluid() !== f ? 0 : cap - amount());
  return {
    column: col, cap, fluid, amount, room,
    accepts: (f, fc) => fc !== "down" && COPPER_LINE.has(f) && room(f) > 0,
    gives: () => true,
    insert(f, n, fc) {
      if (fc === "down" || !COPPER_LINE.has(f) || room(f) <= 0) return 0;
      let taken = 0;
      const piped = !!fc && blockAt(block.dimension, add(block.location, DIRS[fc]))?.typeId === "nookworks:copper_pipe";
      for (const [b, t] of tanks) {
        if (taken >= n) break;
        const was = t.n;
        const k = fill(t, CAP, f, n - taken);
        if (k > 0) {
          taken += k;
          store.save(b);
          if (piped && was < CAP && t.n >= CAP) questNear(b.dimension, b.location, 16, "tank_filled"); // filled to the brim by a pipe
        }
      }
      return taken;
    },
    extract(n) {
      let given = 0;
      for (let i = tanks.length - 1; i >= 0 && given < n; i--) {
        const k = drain(tanks[i][1], n - given);
        if (k > 0) {
          given += k;
          store.save(tanks[i][0]);
        }
      }
      return given;
    },
  };
}
registerFluidHolder("copper_tank", (b, face) => [columnPort(b, face)]);

/** It pours down a bucket a tick: into the Copper Tank under it (that tank itself, not the column), or whatever is
 *  under it that takes the liquid - a pipe line, a machine. */
function pourDown(block, t) {
  const below = blockAt(block.dimension, add(block.location, DIRS.down));
  if (!below) return;
  const n = Math.min(t.n, BUCKET * TICK);
  if (below.typeId === COPPER) {
    const moved = fill(tankOf(below), CAP, t.f, n);
    if (moved > 0) {
      drain(t, moved);
      store.save(below);
    }
    return;
  }
  drain(t, pushFluid(block, t.f, n, { faces: ["down"], exclude: new Set([posKey(block.dimension, block.location)]) }));
}

function readout(block, player) {
  const col = columnPort(block, null);
  const n = col.amount(), size = col.column.length;
  if (size > 1)
    actionbar(player, n <= 0 ? tr("nookworks.copper_tank.column.empty", size, col.cap) : tr("nookworks.copper_tank.column", size, fluidName(col.fluid()), n, col.cap));
  else actionbar(player, n <= 0 ? tr("nookworks.copper_tank.empty", CAP) : tr("nookworks.copper_tank.holds", fluidName(col.fluid()), n, CAP));
}

/** A bucket or bottle on a Copper Tank (Java's CopperTankBlock.useItemOn): whole containers in or out of its column. */
export function byHand(block, player, h) {
  const col = columnPort(block, null);
  const dim = block.dimension, loc = block.center();
  if (h.typeId === "nookworks:mercury_bucket") return void actionbar(player, tr("message.nookworks.mercury_bucket.into_tank"));
  const inHand = fluidIn(h);
  if (inHand) {
    const [f, n, empty] = inHand;
    const bottle = empty === "minecraft:glass_bottle";
    if (!bottle && !COPPER_LINE.has(f)) return void actionbar(player, tr("message.nookworks.copper_tank.cannot_hold", fluidName(f)));
    if (!COPPER_LINE.has(f) || col.room(f) < n) return void actionbar(player, tr("message.nookworks.copper_tank.will_not_take"));
    col.insert(f, n, null);
    swapHeld(player, h, empty);
    pourSound(dim, loc, f, bottle, { volume: bottle ? 0.8 : 1 });
    return;
  }
  if (h.typeId === "minecraft:bucket" || h.typeId === "minecraft:glass_bottle") {
    const f = col.fluid();
    const got = f && containerFor(h.typeId, f);
    if (!got || col.amount() < got[1]) return void actionbar(player, tr("message.nookworks.copper_tank.too_little"));
    col.extract(got[1], null);
    swapHeld(player, h, got[0]);
    pourSound(dim, loc, f, h.typeId === "minecraft:glass_bottle", { fill: true, volume: h.typeId === "minecraft:glass_bottle" ? 0.8 : 1 });
  }
}

// ---- Mercury Tank: 16,000 mB of mercury, the storage of the Mercury net; buckets in and out by hand
const mercury = defineMachine("mercury_tank", {
  keepsContents: true,
  tanks: { main: { cap: CAP, accepts: (f) => f === "mercury", gives: true } },
  interact({ block, player, d }) {
    const h = held(player);
    const t = d.tanks.main;
    if (!h) actionbar(player, tr("nookworks.mercury.amount", t.n, CAP));
    else if (h.typeId === "minecraft:bucket") {
      if (t.n < BUCKET) actionbar(player, tr("message.nookworks.mercury_tank.too_little", t.n, CAP));
      else {
        drain(t, BUCKET);
        swapHeld(player, h, "nookworks:mercury_bucket");
        pourSound(block.dimension, block.center(), "mercury", false, { fill: true, pitch: 1.2 });
      }
    } else if (h.typeId === "nookworks:mercury_bucket") {
      if (CAP - t.n < BUCKET) actionbar(player, tr("message.nookworks.mercury_tank.no_room", t.n, CAP));
      else {
        fill(t, CAP, "mercury", BUCKET);
        swapHeld(player, h, "minecraft:bucket");
        pourSound(block.dimension, block.center(), "mercury", false, { pitch: 1.2 });
      }
    }
    return true;
  },
  work({ block, d }) {
    setStates(block, { level: level6(d.tanks.main.n, CAP) });
    return "idle";
  },
});
fluidHolders.delete("nookworks:mercury_tank"); // no fluid pipe joins it: mercury goes by Mercury Pipe only
registerMercuryHolder("mercury_tank", (b) => ({ tank: mercury.data(b).tanks.main, cap: CAP, role: "storage" }));

// ---- Valve: a click (anything in hand) opens or shuts it; a redstone signal coming on opens, going off shuts
export function turnValve(block, open, player) {
  const was = state(block, "open") !== false;
  setStates(block, { open });
  bump();
  if (was !== open) play(block, "block.valve.turn", { volume: 0.7, pitch: open ? 1.3 : 0.9 });
  if (player) actionbar(player, tr(open ? "message.nookworks.valve.open" : "message.nookworks.valve.shut"));
}
onBlock("valve", {
  placedBy: ({ block }) => setStates(block, { open: true }),
  interact: ({ block, player }) => turnValve(block, state(block, "open") === false, player),
  tick: ({ block }) => {
    const p = redstoneIn(block) > 0;
    const d = store.get(block, () => ({ p })); // the signal it was set down in is where it starts from
    if (p !== d.p) {
      d.p = p;
      store.save(block);
      turnValve(block, p, null);
    }
  },
});

// ---- Sight Glass: what went through it in the last half second, and how much (the peak of the window)
export const glassLevel = (n) => (n <= 0 ? 0 : Math.max(1, Math.min(6, Math.ceil((Math.min(1000, n) * 6) / 1000))));
onBlock("sight_glass", {
  tick: ({ block }) => {
    const s = flowSeen.get(posKey(block.dimension, block.location));
    const live = s && system.currentTick - s.t <= TICK;
    setStates(block, live ? { content: CONTENT[s.f] ?? "other", level: glassLevel(s.n) } : { content: "empty", level: 0 });
  },
});

// ---- pipes: their pulling sides draw (a bucket a tick); an Experience Pipe's glass shows green a second after XP went by
onBlock(["copper_pipe", "experience_pipe"], {
  tick: ({ block }) => {
    pipePulls(block);
    if (block.typeId === "nookworks:experience_pipe") {
      const s = flowSeen.get(posKey(block.dimension, block.location));
      setStates(block, { filled: !!s && system.currentTick - s.t <= 20 + TICK });
    }
  },
});

// ---- Experience Tank: 16,000 mB (20 mB a point); its tap pours 5 points a tick as orbs out of the spout
const XP_CAP = 16000;
const xpTank = defineMachine("experience_tank", {
  tanks: { main: { cap: XP_CAP, accepts: (f) => f === "experience", gives: true } },
  interact({ block, player, d, face, faceLocation }) {
    const h = held(player);
    const t = d.tanks.main;
    const id = h?.typeId;
    const bucket = id === "minecraft:bucket" || id === "nookworks:experience_bucket";
    const bottle = id === "minecraft:glass_bottle" || id === "nookworks:liquid_experience_bottle";
    if (bucket || bottle) {
      const amount = bucket ? BUCKET : BOTTLE;
      const taking = id === "minecraft:bucket" || id === "minecraft:glass_bottle";
      if (taking ? t.n < amount : XP_CAP - t.n < amount) {
        actionbar(player, tr(taking ? "message.nookworks.experience_tank.too_little" : "message.nookworks.experience_tank.no_room", t.n, XP_CAP));
        return true;
      }
      if (taking) drain(t, amount);
      else fill(t, XP_CAP, "experience", amount);
      swapHeld(player, h, taking ? (bucket ? "nookworks:experience_bucket" : "nookworks:liquid_experience_bottle") : bucket ? "minecraft:bucket" : "minecraft:glass_bottle");
      pourSound(block.dimension, block.center(), "experience", bottle, { fill: taking, pitch: 1.2 });
      return true;
    }
    if (onTap(block, face, faceLocation)) {
      const open = !state(block, "open");
      setStates(block, { open });
      play(block, "block.valve.turn", { volume: 0.6, pitch: open ? 1.4 : 1.1 });
      actionbar(player, tr(open ? "nookworks.experience.tap_open" : "nookworks.experience.tap_shut", t.n, XP_CAP));
    } else if (!h) actionbar(player, tr("nookworks.experience.amount", t.n, XP_CAP));
    return true;
  },
  work({ block, d }) {
    const t = d.tanks.main;
    if (state(block, "open") && t.n >= 20) {
      const pts = Math.min(5 * TICK, Math.floor(t.n / 20));
      drain(t, pts * 20);
      const f = DIRS[state(block, "minecraft:cardinal_direction") ?? "north"];
      const out = 0.5 + 2.25 / 16, c = block.center();
      orbs(block.dimension, { x: c.x + f.x * out, y: c.y - 0.5 + 1.5 / 16, z: c.z + f.z * out }, pts,
        { x: f.x * 0.06 + (Math.random() - 0.5) * 0.02, y: -0.02, z: f.z * 0.06 + (Math.random() - 0.5) * 0.02 });
    }
    setStates(block, { level: level6(t.n, XP_CAP) });
    return "idle";
  },
  // broken, it spills what it held as orbs
  broken: ({ d, dim, block }) => orbs(dim ?? block.dimension, block.center(), Math.floor((d.tanks?.main?.n ?? 0) / 20)),
});

/** A click on the Experience Tank's tap: the tap stands out of the front face (px 5-11 across, 2-10 up, Java's tap
 *  box); Bedrock's hit box ends at the block, so a click on that part of the front face counts. */
function onTap(block, face, loc) {
  const facing = state(block, "minecraft:cardinal_direction") ?? "north";
  if (!face || !loc || String(face).toLowerCase() !== facing) return false;
  let { x, y, z } = loc;
  if (Math.abs(x) > 2 || Math.abs(y) > 2 || Math.abs(z) > 2) {
    x -= block.location.x;
    y -= block.location.y;
    z -= block.location.z;
  }
  const m = 0.5 / 16;
  const across = facing === "north" || facing === "south" ? x : z;
  return y >= 2 / 16 - m && y <= 10 / 16 + m && across >= 5 / 16 - m && across <= 11 / 16 + m;
}

// ---- Absorption Pad: draws in orbs within 6 and the experience of players standing on it (every 4 ticks), into its
//      2,000 mB, and pushes it on (500 mB a tick); a redstone signal stops what it draws in, not what it pushes
const PAD = 2000;
defineMachine("absorption_pad", {
  tanks: { main: { cap: PAD, accepts: () => false, gives: true } },
  interact({ player, d }) {
    if (!held(player)) actionbar(player, tr("nookworks.experience.amount", d.tanks.main.n, PAD));
    return true;
  },
  work({ block, d }) {
    const t = d.tanks.main;
    const powered = redstoneIn(block) > 0;
    if (!powered) {
      d.acc = (d.acc ?? 0) + TICK / 4; // 2.5 of Java's 4-tick rounds a call
      const rounds = Math.floor(d.acc);
      d.acc -= rounds;
      intake(block, d, rounds);
    }
    if (t.n > 0) drain(t, pushFluid(block, "experience", Math.min(t.n, 500 * TICK)));
    // machine.js sets the `powered` state from the status: the pad's is its redstone signal
    return powered ? "running" : "idle";
  },
  // broken, it spills what it held as orbs (Java's preRemoveSideEffects)
  broken: ({ d, dim, block }) => orbs(dim ?? block.dimension, block.center(), Math.floor((d.tanks?.main?.n ?? 0) / 20)),
});

function intake(block, d, rounds) {
  const t = d.tanks.main;
  const c = block.center();
  // Java: orbs in the block's box grown by 6 are pulled toward its top (0.12 a round) and swallowed near it
  const top = { x: c.x, y: c.y + 0.5, z: c.z };
  for (const orb of block.dimension.getEntities({ type: "minecraft:xp_orb", location: c, maxDistance: 9.6 })) {
    if (t.n + 20 > PAD) break; // a full pad leaves them lying
    try {
      const l = orb.location;
      if (Math.abs(l.x - c.x) > 6.5 || Math.abs(l.y - c.y) > 6.5 || Math.abs(l.z - c.z) > 6.5) continue;
      const v = { x: top.x - l.x, y: top.y - l.y, z: top.z - l.z };
      const sq = v.x * v.x + v.y * v.y + v.z * v.z;
      // Java swallows within 0.8 (squared) each 4 ticks; checked every 10 here, so a little wider
      if (sq >= 2.25) {
        const k = (0.12 * rounds) / Math.sqrt(sq);
        orb.applyImpulse({ x: v.x * k, y: v.y * k, z: v.z * k });
        continue;
      }
      orb.remove();
    } catch {
      continue;
    }
    fill(t, PAD, "experience", 20);
  }
  const { x, y, z } = block.location;
  for (const p of block.dimension.getPlayers({ location: { x: c.x, y: y + 0.5, z: c.z }, maxDistance: 2 })) {
    const l = p.location;
    // over it, partly too (a player's box is 0.6 wide: standing on its edge), from the plate up (Java's AABB of the block)
    if (l.x <= x - 0.3 || l.x >= x + 1.3 || l.z <= z - 0.3 || l.z >= z + 1.3 || l.y < y || l.y >= y + 1) continue;
    try {
      if (p.getGameMode?.() === "Spectator" || p.getGameMode?.() === "spectator") continue;
      if ((p.getComponent("minecraft:health")?.currentValue ?? 1) <= 0) continue;
    } catch {}
    for (let i = 0; i < rounds; i++) {
      const total = p.getTotalXp();
      const k = Math.min(Math.ceil(p.totalXpNeededForNextLevel / 5), total, Math.floor((PAD - t.n) / 20));
      if (k <= 0) break;
      p.addExperience(-k);
      fill(t, PAD, "experience", k * 20);
      d.drains = (d.drains ?? 0) + 1;
      if (d.drains % 2 === 0) play(block, "block.absorption_pad.drain", { pitch: 0.5 + Math.random() * 0.2 });
    }
  }
}

// ---- Liquid Experience Bottle on an enchanting table: a Bottle o' Enchanting for a lapis lazuli and no levels (Java's
//      EnchantmentMenuMixin; Bedrock: used on the table). Creative needs no lapis; the bottle goes either way.
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.block.typeId !== "minecraft:enchanting_table" || e.itemStack?.typeId !== "nookworks:liquid_experience_bottle") return;
  e.cancel = true;
  const p = e.player;
  system.run(() => {
    const inv = p.getComponent("minecraft:inventory")?.container;
    const eq = p.getComponent("minecraft:equippable");
    const h = eq?.getEquipment("Mainhand");
    if (!inv || h?.typeId !== "nookworks:liquid_experience_bottle") return;
    if (!isCreative(p)) {
      let i = 0;
      while (i < inv.size && inv.getItem(i)?.typeId !== "minecraft:lapis_lazuli") i++;
      if (i >= inv.size) return;
      const s = inv.getItem(i);
      if (s.amount > 1) {
        s.amount--;
        inv.setItem(i, s);
      } else inv.setItem(i, undefined);
    }
    if (h.amount > 1) {
      h.amount--;
      eq.setEquipment("Mainhand", h);
      give(p, new ItemStack("minecraft:experience_bottle", 1));
    } else eq.setEquipment("Mainhand", new ItemStack("minecraft:experience_bottle", 1));
    quest(p, "bottled_enchanting"); // the pack's quest: a bottle of one's own
  });
});

export { orbs };
