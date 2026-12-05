// The Wrench (Java WrenchItem, WrenchMode, WrenchRecovery, JoinOverrides, TurnedPlanks). Two modes, kept on the stack
// (sneak-use at the air switches them):
// - Adjust: turns blocks (sneak: the other way); sneaking it parts or joins a side of a pipe, cable, duct, chimney,
//   fence, wall, pane or desk, keeps a bench or wall shelf apart from the one beside it, and lowers/raises a fence
//   gate; planks and wooden slabs turn their grain either way. Benches and wall shelves join here too (Java's blocks).
// - Recover: takes a machine or fitting (#nookworks:wrench_pickup) up into the inventory at once.
import { world, system, BlockPermutation, ItemStack } from "@minecraft/server";
import { DIRS, OPPOSITE, add, blockAt, held, setHeld, isCreative, give, safe, isSolidBlock, posKey, state } from "../lib/util.js";
import * as store from "../lib/store.js";
import { onAnyBreak, onAnyPlace, breakByPlayer, bump } from "../lib/blocks.js";
import { tagItems } from "../lib/ids.js";
import { play } from "../lib/sound.js";
import { wrenchPipe, pipeSideFromHit, PIPE_FAMILY, keepMore } from "../lib/fluids.js";
import { sideOverrides, changed, refresh, connectors, reshapers } from "./connect.js";
import { DATA } from "../generated/data.js";
import { isOperator } from "./settings.js";
import { FACE, wearHeld, say, dirName, mayBuild, lookingAtAir, placeSound } from "./toolkit.js";
import { isTied } from "./tied_loads.js";

export const WRENCH = "nookworks:wrench";
const CABLE = "nookworks:energy_cable";
const CW = ["north", "east", "south", "west"];
const SIX = ["north", "east", "south", "west", "down", "up"]; // Java's round for a facing that can point up or down
const FD = ["down", "up", "north", "south", "west", "east"]; // Bedrock's facing_direction numbers
const DIR4 = ["south", "west", "north", "east"]; // Bedrock's "direction" numbers
const WEIRDO = ["east", "west", "south", "north"]; // stairs' weirdo_direction, trapdoors' direction
const AXES = ["x", "z", "y"];
const AXIS_OF = { east: "x", west: "x", up: "y", down: "y", north: "z", south: "z" };
const AXIS_FACE = { x: "east", y: "up", z: "south" };
const step = (list, v, back) => list[(list.indexOf(v) + (back ? list.length - 1 : 1)) % list.length];

// ---- the mode, on the stack
export const wrenchMode = (s) => (s?.typeId === WRENCH && s.getDynamicProperty("mode") === "recover" ? "recover" : "adjust");
function setMode(s, m) {
  s.setDynamicProperty("mode", m === "recover" ? "recover" : undefined);
  s.setLore([{ translate: "tooltip.nookworks.wrench.mode", with: { rawtext: [{ translate: `message.nookworks.wrench.mode.${m}` }] } }]);
}
/** Adjust <-> Recover for the wrench in the main hand; returns the new mode. */
export function switchMode(player) {
  const s = held(player);
  if (s?.typeId !== WRENCH) return null;
  const m = wrenchMode(s) === "recover" ? "adjust" : "recover";
  setMode(s, m);
  setHeld(player, s);
  play(player.dimension, player.location, "item.wrench.turn", { volume: 0.5, pitch: m === "recover" ? 1.15 : 1.0 });
  say(player, "message.nookworks.wrench.mode", { translate: `message.nookworks.wrench.mode.${m}` });
  return m;
}
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    if (e.itemStack?.typeId !== WRENCH || !e.source.isSneaking || !lookingAtAir(e.source)) return;
    switchMode(e.source);
  }, "wrench mode")
);

// ---- sides and gates set by hand (Java JoinOverrides), kept in the block's data: wj = { s: {dir: "on"|"off"}, g: bool }
/** A side the Wrench set: "on" | "off", or undefined (as the block works it out). */
export function sideSetting(block, dir) {
  return store.get(block)?.wj?.s?.[dir];
}
function setSide(block, dir, v) {
  const d = store.get(block, () => ({}));
  d.wj ??= {};
  d.wj.s ??= {};
  if (v) d.wj.s[dir] = v;
  else delete d.wj.s[dir];
  tidy(block, d);
  bump(); // energy networks walk again (lib/energy.js skips a parted side)
}
function setGateMark(block, v) {
  const d = store.get(block, () => ({}));
  d.wj ??= {};
  d.wj.g = v;
  tidy(block, d);
}
function tidy(block, d) {
  if (d.wj && !Object.keys(d.wj.s ?? {}).length && d.wj.g === undefined) delete d.wj;
  if (Object.keys(d).every((k) => k === "_t")) store.remove(block);
  else store.save(block);
}
// our connecting blocks (cables, ducts, chimneys, desks, Dawnwood fence) ask here
sideOverrides.push((block, dir, v) => {
  const s = typeof v === "boolean" ? sideSetting(block, dir) : undefined;
  return s === undefined ? undefined : s === "on";
});

// vanilla walls, fences, panes and gates shape themselves on any neighbour change: set again after one
const GATE = (t) => t === "minecraft:fence_gate" || t.endsWith("_fence_gate");
const gateKey = (t) => (t.startsWith("nookworks:") ? "nookworks:in_wall" : "in_wall_bit");
function joinKind(block) {
  const t = block.typeId;
  if (connectors.has(t) && t.endsWith("_fence")) return "ours";
  const st = block.permutation.getAllStates();
  if ("wall_connection_type_north" in st) return "wall";
  if ("minecraft:connection_north" in st) return "fence";
  return null;
}
function joinValue(perm, kind, dir, on, block) {
  if (kind === "wall") {
    const above = blockAt(block.dimension, add(block.location, DIRS.up));
    return perm.withState(`wall_connection_type_${dir}`, on ? (isSolidBlock(above) ? "tall" : "short") : "none");
  }
  return perm.withState(`minecraft:connection_${dir}`, on);
}
function isJoined(block, kind, dir) {
  if (kind === "wall") return block.permutation.getState(`wall_connection_type_${dir}`) !== "none";
  if (kind === "fence") return state(block, `minecraft:connection_${dir}`) === true;
  return state(block, `nookworks:${dir}`) === true;
}
function reapply(block) {
  if (!block || block.typeId.startsWith("nookworks:")) return;
  const w = store.getKey(posKey(block.dimension, block.location))?.wj;
  if (!w) return;
  const d = store.get(block);
  if (!d?.wj) return; // another block stands there now
  let perm = block.permutation;
  try {
    if (w.g !== undefined && GATE(block.typeId)) perm = perm.withState(gateKey(block.typeId), w.g);
    const kind = joinKind(block);
    if (kind) for (const [dir, v] of Object.entries(w.s ?? {})) perm = joinValue(perm, kind, dir, v === "on", block);
    if (!perm.matches(block.typeId, block.permutation.getAllStates())) block.setPermutation(perm);
  } catch {}
}
function around(dim, pos) {
  system.run(
    safe(() => {
      reapply(blockAt(dim, pos));
      for (const d of Object.values(DIRS)) reapply(blockAt(dim, add(pos, d)));
    }, "wrench joins")
  );
}
onAnyPlace(({ block, dim }) => around(dim, block.location));
onAnyBreak(({ block, dim, typeId }) => {
  if (!typeId.startsWith("nookworks:")) {
    const k = posKey(dim, block.location);
    const d = store.getKey(k);
    if (d?.wj) {
      delete d.wj;
      if (Object.keys(d).every((x) => x === "_t")) store.removeKey(k);
      else store.saveKey(k);
    }
  }
  around(dim, block.location);
});

// ---- which side a click means
const rel = (block, hit) => {
  let { x, y, z } = hit ?? { x: 0.5, y: 0.5, z: 0.5 };
  if (Math.abs(x) > 2 || Math.abs(y) > 2 || Math.abs(z) > 2) (x -= block.location.x), (y -= block.location.y), (z -= block.location.z);
  return { x, y, z };
};
/** The horizontal side facing the player (Java: a click on the top or bottom). */
function towardPlayer(block, player) {
  const l = player?.location ?? block.location;
  const dx = l.x - (block.location.x + 0.5), dz = l.z - (block.location.z + 0.5);
  return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? "east" : "west") : dz > 0 ? "south" : "north";
}
/** Fence/wall/pane: a hit on an arm is that arm; on the post the face hit; its top or bottom the side facing the player. */
function joinSide(block, hit, face, player, kind) {
  const r = rel(block, hit);
  const x = r.x - 0.5, z = r.z - 0.5;
  const post = kind === "wall" ? 0.25 : /pane|bars/.test(block.typeId) ? 0.07 : 0.13;
  if (Math.max(Math.abs(x), Math.abs(z)) > post) return Math.abs(x) > Math.abs(z) ? (x > 0 ? "east" : "west") : z > 0 ? "south" : "north";
  return CW.includes(face) ? face : towardPlayer(block, player);
}

// ---- Benches and wall shelves (Java BenchBlock / WallShelfBlock): joined to one beside them along their run, unless
//      kept apart (a Wrench mark on both, "off" in the sides above, cleared once that one no longer joins). A bench
//      joins a bench turned along the same line, a shelf a shelf facing the same way.
const RUN = /^nookworks:.*_(bench|wall_shelf)$/;
const isBench = (t) => RUN.test(t) && t.endsWith("_bench");
const facingOf = (b) => b?.permutation.getState("minecraft:cardinal_direction");
const leftOf = (f) => CW[(CW.indexOf(f) + 1) % 4]; // Java facing.getClockWise()
function joinsRun(block, side) {
  const nb = blockAt(block.dimension, add(block.location, DIRS[side]));
  if (!nb || !RUN.test(nb.typeId) || isBench(nb.typeId) !== isBench(block.typeId)) return false;
  return isBench(block.typeId) ? AXIS_OF[facingOf(nb)] === AXIS_OF[facingOf(block)] : facingOf(nb) === facingOf(block);
}
/** Its left / right joined (Java joined()); a mark left on a side that no longer joins is cleared. */
export function runJoins(block) {
  const left = leftOf(facingOf(block));
  const out = {};
  for (const side of CW) {
    const name = side === left ? "left" : side === OPPOSITE[left] ? "right" : null;
    const joins = !!name && joinsRun(block, side);
    const apart = sideSetting(block, side) === "off";
    if (apart && !joins) setSide(block, side, undefined);
    if (name) out[name] = joins && !apart;
  }
  return out;
}
for (const k of Object.keys(DATA.blockStates)) if (/_(bench|wall_shelf)$/.test(k)) reshapers.set(`nookworks:${k}`, runJoins);
/** The end nearer the hit, if one it joins (or is kept apart from) is there (Java apartSide). */
function runSide(block, hit) {
  const left = leftOf(facingOf(block));
  const r = rel(block, hit);
  const along = (r.x - 0.5) * DIRS[left].x + (r.z - 0.5) * DIRS[left].z;
  const side = along >= 0 ? left : OPPOSITE[left];
  return joinsRun(block, side) ? side : null;
}
/** A bench set down not sneaking faces as a bench beside it running across that side: the one it was set against,
 *  else the first, or one facing as it would itself (Java BenchBlock.getStateForPlacement). */
export function benchFacing(block, own, against) {
  let taken = null;
  for (const side of CW) {
    const nb = blockAt(block.dimension, add(block.location, DIRS[side]));
    if (!nb || !isBench(nb.typeId)) continue;
    const theirs = facingOf(nb);
    if (AXIS_OF[theirs] === AXIS_OF[side]) continue;
    if (side === against || taken === null || (theirs === own && taken !== own)) taken = theirs;
    if (side === against) break;
  }
  return taken ?? own;
}
const SET_AGAINST = new Map(); // player id -> { at, side }: where the bench in hand would go, and the block it is set against
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const face = FACE[e.blockFace];
  if (!e.isFirstEvent || !isBench(e.itemStack?.typeId ?? "")) return;
  if (!CW.includes(face)) return void SET_AGAINST.delete(e.player.id);
  SET_AGAINST.set(e.player.id, { at: posKey(e.block.dimension, add(e.block.location, DIRS[face])), side: OPPOSITE[face] });
});
onAnyPlace(({ block, player }) => {
  if (!isBench(block.typeId)) return;
  const a = player && SET_AGAINST.get(player.id);
  if (player) SET_AGAINST.delete(player.id);
  if (player?.isSneaking) return;
  const own = facingOf(block);
  const f = benchFacing(block, own, a?.at === posKey(block.dimension, block.location) ? a.side : null);
  if (f !== own) block.setPermutation(block.permutation.withState("minecraft:cardinal_direction", f));
});

// ---- Turned planks (Java TurnedPlanks): grain turned a quarter, and back
const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "pale_oak", "mangrove", "cherry", "bamboo", "crimson", "warped", "poplar", "dawnwood"];
const plainOf = (w) => (w === "dawnwood" ? "nookworks:dawnwood_planks" : `minecraft:${w}_planks`);
/** The permutation a planks block or wooden slab swaps to, or null. */
export function plankSwap(block) {
  const t = block.typeId;
  let m;
  const half = (v) => (v === "top" ? "top" : "bottom");
  try {
    if ((m = t.match(/^nookworks:turned_([a-z_]+)_planks$/))) return BlockPermutation.resolve(plainOf(m[1]));
    if ((m = t.match(/^nookworks:turned_([a-z_]+)_slab$/))) {
      const type = state(block, "nookworks:type") ?? "bottom";
      if (m[1] === "dawnwood") return BlockPermutation.resolve("nookworks:dawnwood_slab", { "nookworks:type": type });
      if (type === "double") return BlockPermutation.resolve(`minecraft:${m[1]}_double_slab`);
      return BlockPermutation.resolve(`minecraft:${m[1]}_slab`, { "minecraft:vertical_half": half(type) });
    }
    if ((m = t.match(/^(?:minecraft|nookworks):([a-z_]+)_planks$/)) && WOODS.includes(m[1]) && !t.startsWith("nookworks:turned"))
      return BlockPermutation.resolve(`nookworks:turned_${m[1]}_planks`);
    if (t === "nookworks:dawnwood_slab") return BlockPermutation.resolve("nookworks:turned_dawnwood_slab", { "nookworks:type": state(block, "nookworks:type") ?? "bottom" });
    if ((m = t.match(/^minecraft:([a-z_]+)_double_slab$/)) && WOODS.includes(m[1])) return BlockPermutation.resolve(`nookworks:turned_${m[1]}_slab`, { "nookworks:type": "double" });
    if ((m = t.match(/^minecraft:([a-z_]+)_slab$/)) && WOODS.includes(m[1]))
      return BlockPermutation.resolve(`nookworks:turned_${m[1]}_slab`, { "nookworks:type": half(state(block, "minecraft:vertical_half")) });
  } catch {}
  return null;
}

// ---- turning (Java: the block's own rotate, or N, E, S, W, Down, Up for a facing that can point up or down)
const SIX_WAY = /piston|dispenser|dropper|observer|barrel|hopper|end_rod|lightning_rod|amethyst_cluster|_bud$|button|command_block/;
const ON_WALL = /ladder|wall_sign|wall_banner|tripwire_hook|button|lever|torch|amethyst_cluster|_bud$|skull|_head$|^nookworks:.*(wall_|sconce)/;
const PISTON_ARM = /piston_arm_collision/;
/** Half of a pair (a door, a bed, a tall plant, our two-high blocks), an extended piston, a double chest: never turned. */
function pairPart(block, st) {
  if ("upper_block_bit" in st || "head_piece_bit" in st || "nookworks:half" in st) return true;
  const t = block.typeId;
  if (/^minecraft:(sticky_)?piston$/.test(t)) {
    // extended: its head stands beside it
    for (const d of Object.values(DIRS)) if (PISTON_ARM.test(blockAt(block.dimension, add(block.location, d))?.typeId ?? "")) return true;
    return false;
  }
  if (t === "minecraft:chest" || t === "minecraft:trapped_chest") {
    const f = st["minecraft:cardinal_direction"];
    for (const d of CW) {
      if (d === f || d === OPPOSITE[f]) continue;
      const nb = blockAt(block.dimension, add(block.location, DIRS[d]));
      if (nb?.typeId === t && nb.permutation.getState("minecraft:cardinal_direction") === f) return true;
    }
  }
  return false;
}
/** The block turned a quarter (back: the other way): { perm, support } or "fail" (it cannot stand so) or null. */
export function turned(block, back, player) {
  const t = block.typeId;
  if (tagItems("block:nookworks:wrench_ignores").has(t) || /^minecraft:(portal|end_portal|end_gateway|moving_block|rail|.*_rail)$/.test(t)) return null;
  if (/command_block|structure_block|jigsaw/.test(t) && !(player && isOperator(player))) return null;
  const perm = block.permutation;
  const st = perm.getAllStates();
  if (pairPart(block, st)) return null;
  let next = null;
  let facing = null; // the way it faces afterwards (its wall is behind it)
  const w = (k, v) => perm.withState(k, v);
  if ("pillar_axis" in st) next = w("pillar_axis", step(AXES, st.pillar_axis, back));
  else if (t.startsWith("nookworks:") && "minecraft:block_face" in st) next = w("minecraft:block_face", AXIS_FACE[step(AXES, AXIS_OF[st["minecraft:block_face"]], back)]);
  else if (t === "minecraft:crafter" && "orientation" in st) {
    const [f, u] = String(st.orientation).split("_");
    next = w("orientation", f === "up" || f === "down" ? `${f}_${step(CW, u, back)}` : `${step(CW, f, back)}_${u}`);
  } else if ("attachment" in st && /^(side|multiple|wall)$/.test(st.attachment)) return null;
  else if (/hanging_sign/.test(t) && "hanging" in st) {
    if (!st.hanging) return null; // on a wall: Java's own survival test is not ours to make
    if (st.attached_bit) next = w("ground_sign_direction", (st.ground_sign_direction + (back ? 12 : 4)) % 16);
    else next = w("facing_direction", FD.indexOf(step(CW, FD[st.facing_direction] ?? "north", back)));
  } else if ("minecraft:cardinal_direction" in st) next = w("minecraft:cardinal_direction", (facing = step(CW, st["minecraft:cardinal_direction"], back)));
  else if ("minecraft:facing_direction" in st) {
    const list = t === "minecraft:hopper" ? SIX.filter((d) => d !== "up") : SIX;
    next = w("minecraft:facing_direction", (facing = step(list, st["minecraft:facing_direction"], back)));
  } else if ("minecraft:block_face" in st) next = w("minecraft:block_face", (facing = step(SIX, st["minecraft:block_face"], back)));
  else if ("facing_direction" in st && typeof st.facing_direction === "number") {
    const cur = FD[st.facing_direction];
    if (SIX_WAY.test(t)) {
      const list = t === "minecraft:hopper" ? SIX.filter((d) => d !== "up") : SIX;
      facing = step(list, cur, back);
    } else if (CW.includes(cur)) facing = step(CW, cur, back);
    else return null; // a skull on the floor turns by its block entity
    next = w("facing_direction", FD.indexOf(facing));
  } else if ("weirdo_direction" in st) next = w("weirdo_direction", WEIRDO.indexOf(step(CW, WEIRDO[st.weirdo_direction], back)));
  else if ("direction" in st && typeof st.direction === "number") {
    if (/cocoa/.test(t)) return null;
    const names = /trapdoor/.test(t) ? WEIRDO : DIR4;
    next = w("direction", names.indexOf((facing = step(CW, names[st.direction], back))));
    if (/trapdoor/.test(t)) facing = null; // hangs from its hinge side, not a wall behind
  } else if ("ground_sign_direction" in st) next = w("ground_sign_direction", (st.ground_sign_direction + (back ? 12 : 4)) % 16);
  else if ("nookworks:rotation" in st) next = w("nookworks:rotation", (st["nookworks:rotation"] + (back ? 12 : 4)) % 16);
  else if ("torch_facing_direction" in st) {
    // named by the side it is fixed to
    const side = st.torch_facing_direction;
    if (!CW.includes(side)) return null;
    const to = step(CW, side, back);
    next = w("torch_facing_direction", to);
    if (!isSolidBlock(blockAt(block.dimension, add(block.location, DIRS[to])))) return "fail";
    return { perm: next };
  } else if ("lever_direction" in st) {
    const v = st.lever_direction;
    const SWAP = { up_east_west: "up_north_south", up_north_south: "up_east_west", down_east_west: "down_north_south", down_north_south: "down_east_west" };
    next = w("lever_direction", SWAP[v] ?? (facing = step(CW, v, back)));
  }
  if (!next || next.matches(t, st)) return null;
  // a block on a wall must still have one behind it
  if (facing && ON_WALL.test(t)) {
    const behind = blockAt(block.dimension, add(block.location, DIRS[OPPOSITE[facing]]));
    if (!isSolidBlock(behind)) return "fail";
  }
  return { perm: next };
}

// ---- what a click does
const isChimney = (t) => t.endsWith("chimney");
const SHEET = /corrugated_sheet$/;
/** Desks (joined on four sides), benches and wall shelves (along their run): the side next to another one a click means. */
function apartSide(block, hit, face) {
  const t = block.typeId;
  if (RUN.test(t)) return runSide(block, hit);
  if (!connectors.has(t) || !t.endsWith("_desk")) return null;
  const same = (d) => blockAt(block.dimension, add(block.location, DIRS[d]))?.typeId === t;
  if (CW.includes(face) && same(face)) return face;
  const r = rel(block, hit);
  const x = r.x - 0.5, z = r.z - 0.5;
  const d = Math.abs(x) > Math.abs(z) ? (x > 0 ? "east" : "west") : z > 0 ? "south" : "north";
  return same(d) ? d : null;
}

/** What a click with the Wrench does: a function that does it (the click is taken), or null (it passes). Reads only. */
export function wrenchPlan(player, block, face, hit, mode = "adjust") {
  const t = block.typeId;
  const sneak = !!player?.isSneaking;
  face = FACE[face] ?? String(face ?? "up").toLowerCase();
  if (mode === "recover") {
    if (!tagItems("block:nookworks:wrench_pickup").has(t)) return null;
    return () => mayBuild(player) && recover(player, block);
  }
  if (tagItems("block:nookworks:wrench_ignores").has(t)) return null;
  if (!mayBuild(player)) return () => false;
  const planks = plankSwap(block);
  if (planks) return () => swapPlanks(player, block, planks);
  if (sneak) {
    if (GATE(t)) return () => toggleGate(player, block);
    const kind = joinKind(block);
    if (kind) return () => toggleJoin(player, block, kind, joinSide(block, hit, face, player, kind));
    if (t === "nookworks:duct" || isChimney(t)) {
      let side = pipeSideFromHit(block, rel(block, hit), face);
      if (isChimney(t) && (side === "up" || side === "down")) side = towardPlayer(block, player);
      // a duct or chimney on that side is set with it, whichever was clicked (Java DuctBlock.toggleSide, partable)
      return () => toggleSide(player, block, side, (nb) => nb.typeId === "nookworks:duct" || isChimney(nb.typeId));
    }
    if (t === CABLE) return () => toggleSide(player, block, pipeSideFromHit(block, rel(block, hit), face), (nb) => nb.typeId === CABLE);
    if (PIPE_FAMILY[t]) {
      const then = turned(block, sneak, player);
      return () => {
        if (wrenchPipe(block, player, face, rel(block, hit))) {
          wearHeld(player, 1);
          return true;
        }
        return then && then !== "fail" ? doTurn(player, block, then.perm) : false;
      };
    }
    if (SHEET.test(t)) return null; // features/decor2.js moves it to the middle and back
    const side = apartSide(block, hit, face);
    if (side) return () => toggleApart(player, block, side);
  }
  const r = turned(block, sneak, player);
  if (!r) return null;
  if (r === "fail") return () => false;
  return () => doTurn(player, block, r.perm);
}

function doTurn(player, block, perm) {
  block.setPermutation(perm);
  play(block, "item.wrench.turn", { volume: 0.6, pitch: 1.05 });
  wearHeld(player, 1);
  changed(block);
  return true;
}

function swapPlanks(player, block, perm) {
  if (block.isWaterlogged) return false; // our turned slabs hold no water
  block.setPermutation(perm);
  placeSound(block.dimension, block.center(), perm.type.id, 0.8, 1.1);
  wearHeld(player, 1);
  return true;
}

function toggleGate(player, block) {
  const k = gateKey(block.typeId);
  const low = !block.permutation.getState(k);
  block.setPermutation(block.permutation.withState(k, low));
  setGateMark(block, low);
  placeSound(block.dimension, block.center(), block.typeId, 0.8, low ? 0.8 : 1.2);
  say(player, low ? "message.nookworks.wrench.gate_low" : "message.nookworks.wrench.gate_high");
  wearHeld(player, 1);
  return true;
}

function toggleJoin(player, block, kind, side) {
  const on = !isJoined(block, kind, side);
  if (kind !== "ours") {
    try {
      block.setPermutation(joinValue(block.permutation, kind, side, on, block));
    } catch {
      return false;
    }
  }
  setSide(block, side, on ? "on" : "off");
  if (kind === "ours") refresh(block);
  placeSound(block.dimension, block.center(), block.typeId, 0.8, on ? 1.2 : 0.8);
  say(player, on ? "message.nookworks.wrench.join_on" : "message.nookworks.wrench.join_off", dirName(side));
  wearHeld(player, 1);
  return true;
}

/** A duct's, chimney's or cable's side off or on again, and the same on the one across it. */
function toggleSide(player, block, side, same) {
  const off = sideSetting(block, side) !== "off";
  setSide(block, side, off ? "off" : undefined);
  const nb = blockAt(block.dimension, add(block.location, DIRS[side]));
  if (nb && same(nb)) setSide(nb, OPPOSITE[side], off ? "off" : undefined);
  refresh(nb); // reshaped whatever it is (a chimney's collar, a hood's), as Java's updateFromNeighbourShapes on both
  refresh(block);
  play(block, "item.wrench.turn", { volume: 0.6, pitch: off ? 0.85 : 1.12 });
  say(player, off ? "message.nookworks.wrench.side_off" : "message.nookworks.wrench.side_on", dirName(side));
  wearHeld(player, 1);
  return true;
}

function toggleApart(player, block, side) {
  const apart = sideSetting(block, side) !== "off";
  const nb = blockAt(block.dimension, add(block.location, DIRS[side]));
  setSide(block, side, apart ? "off" : undefined);
  if (nb) setSide(nb, OPPOSITE[side], apart ? "off" : undefined);
  refresh(block);
  if (nb) refresh(nb);
  placeSound(block.dimension, block.center(), block.typeId, 0.8, apart ? 0.8 : 1.2);
  say(player, apart ? "message.nookworks.wrench.furniture_apart" : "message.nookworks.wrench.furniture_joined");
  wearHeld(player, 1);
  return true;
}

// ---- Recover: the block comes out as if mined, and what drops near it goes into the inventory
const CATCH = 2.0;
/** Takes a #wrench_pickup block up into the player's inventory; returns whether it came out. */
export function recover(player, block) {
  const dim = block.dimension;
  const c = block.center();
  const typeId = block.typeId;
  if (!tagItems("block:nookworks:wrench_pickup").has(typeId)) return false; // gone (or changed) since the click
  let own;
  try {
    own = block.getItemStack(1, false)?.typeId;
  } catch {}
  own ??= typeId;
  const known = new Set(dim.getEntities({ location: c, maxDistance: CATCH + 1, type: "minecraft:item" }).map((e) => e.id));
  breakByPlayer(block, player);
  if (blockAt(dim, block.location)?.typeId === typeId) return false;
  const creative = isCreative(player);
  let ownCaught = false;
  const catchDrops = () => {
    const got = dim.getEntities({ location: c, maxDistance: CATCH, type: "minecraft:item" }).filter((e) => !known.has(e.id));
    // the block's own item first, then what it held
    got.sort((a, b) => (b.getComponent("minecraft:item")?.itemStack.typeId === typeId) - (a.getComponent("minecraft:item")?.itemStack.typeId === typeId));
    for (const e of got) {
      known.add(e.id);
      const s = e.getComponent("minecraft:item")?.itemStack;
      if (s?.typeId === typeId && !/^nookworks:(copper|mercury|experience)_tank$/.test(typeId)) keepMore(s, { recovered: true }); // a machine taken up with what it held: set down again, the quest moved_machine
      if (s?.typeId === own) ownCaught = true;
      e.remove();
      if (s) give(player, s);
    }
    return got.length;
  };
  catchDrops();
  // creative drops no block item (what it held still falls): handed over all the same (Java dropResources)
  if (creative && !ownCaught) {
    try {
      give(player, new ItemStack(own, 1));
    } catch {}
  }
  system.run(safe(catchDrops, "wrench catch"));
  wearHeld(player, 1);
  return true;
}

// ---- the clicks
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.itemStack?.typeId !== WRENCH || isTied(e.block)) return; // a tied load: tied_loads.js
  const plan = wrenchPlan(e.player, e.block, e.blockFace, e.faceLocation, wrenchMode(e.itemStack));
  if (!plan) return;
  e.cancel = true;
  system.run(safe(plan, "wrench"));
});
// machines are covered by their inventory entity: the click lands on it
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  if (e.itemStack?.typeId !== WRENCH || !e.target.typeId.startsWith("nookworks:inv_")) return;
  const l = e.target.location;
  const block = blockAt(e.target.dimension, { x: Math.floor(l.x), y: Math.floor(l.y + 0.1), z: Math.floor(l.z) });
  if (!block || isTied(block)) return;
  let face = "Up", hit;
  try {
    const r = e.player.getBlockFromViewDirection({ maxDistance: 8 });
    const b = r?.block.location;
    if (b && b.x === block.location.x && b.y === block.location.y && b.z === block.location.z) (face = r.face), (hit = r.faceLocation);
  } catch {}
  const plan = wrenchPlan(e.player, block, face, hit, wrenchMode(e.itemStack));
  if (!plan) return;
  e.cancel = true;
  system.run(safe(plan, "wrench"));
});
