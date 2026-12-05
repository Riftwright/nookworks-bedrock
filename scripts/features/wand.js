// Building Wand and Reinforced Building Wand (Java BuildingWandItem, WandMode, WandBox, WandWork).
// - Spread: the clicked block copied into the free squares in front of the flat face of identical blocks (32 at most).
// - Reinforced only: Replace (that surface becomes the block in the off hand), Box filled / walls / edges (three clicks:
//   two corners, then fill, 256 blocks a tick from the bottom up). Sneak + use on a block steps the mode (Java: sneak +
//   scroll, which Bedrock does not have).
// - Sneak-use at the air: lets go of a box being marked, else takes the last use back (once, until the player leaves).
// The wand wears a point a block (Unbreaking applies) and stops with one point left.
// Held and aimed at a block, it shows what a click would do in dots only the holder sees (Java draws an outline).
import * as mc from "@minecraft/server";
import { world, system, BlockPermutation, ItemStack, EquipmentSlot } from "@minecraft/server";
import { DIRS, add, blockAt, held, setHeld, isCreative, give, safe, isSolidBlock } from "../lib/util.js";
import { play, playTo } from "../lib/sound.js";
import { changed } from "./connect.js";
import { dropDug } from "./drops.js";
import { setting } from "./settings.js";
import { isTied } from "./tied_loads.js";
import { FACE, AXIS, rollWear, say, mayBuild, lookingAtAir, placeSound, hardness, fullCubeType, hasBlockEntityType, replaceable, mineable, oreKind, tierEnough } from "./toolkit.js";

export const WAND = "nookworks:building_wand";
export const REINFORCED = "nookworks:reinforced_building_wand";
export const MAX_BLOCKS = 32, MAX_VISITED = 256, MAX_REACH = 8, MAX_SIDE = 32, MAX_VOLUME = 4096, PER_TICK = 256;
export const MODES = ["spread", "replace", "fill", "hollow", "frame"];
const HARDEST = 3.5; // cobbled deepslate's destroy time: Replace takes out nothing harder
const isWand = (s) => s?.typeId === WAND || s?.typeId === REINFORCED;

// ---- the stack: mode, the box being marked, which wand it is (for taking a use back)
export const modeOf = (s) => (s?.typeId === REINFORCED && MODES.includes(s.getDynamicProperty("mode")) ? s.getDynamicProperty("mode") : "spread");
const isBox = (m) => m === "fill" || m === "hollow" || m === "frame";
function boxOf(s) {
  try {
    return JSON.parse(s.getDynamicProperty("box") ?? "null");
  } catch {
    return null;
  }
}
const setBox = (s, b) => s.setDynamicProperty("box", b ? JSON.stringify(b) : undefined);
function wandId(s) {
  let id = s.getDynamicProperty("wid");
  if (!id) s.setDynamicProperty("wid", (id = Math.random().toString(36).slice(2, 10)));
  return id;
}
function showMode(s) {
  if (s.typeId === REINFORCED) s.setLore([{ translate: "item.nookworks.building_wand.mode", with: { rawtext: [{ translate: `item.nookworks.building_wand.mode.${modeOf(s)}` }] } }]);
}

// ---- which blocks the wand copies, and how
const ORIENTATION = ["pillar_axis", "minecraft:block_face", "minecraft:facing_direction", "minecraft:cardinal_direction", "facing_direction", "direction",
  "weirdo_direction", "ground_sign_direction", "nookworks:rotation", "upside_down_bit", "minecraft:vertical_half", "top_slot_bit", "nookworks:type", "nookworks:axis"];
const PAIRED = ["upper_block_bit", "head_piece_bit", "nookworks:half"];
/** Java canCopy: no block entity, not half of a taller thing, not a bucket's or a shared item's block. */
export function canCopyPerm(perm) {
  const t = perm.type.id;
  // a lit lamp or ore is its unlit block's state in Java (the jack o'lantern, Bedrock's lit_pumpkin, is a block of its own)
  if (/^minecraft:(air|water|flowing_water|lava|flowing_lava|powder_snow|.*cauldron|fire|soul_fire|moving_block|.*piston_arm_collision)$|^minecraft:lit_(?!pumpkin$)|^minecraft:unlit_/.test(t)) return false;
  if (hasBlockEntityType(t)) return false;
  const st = perm.getAllStates();
  if (PAIRED.some((k) => k in st)) return false;
  let item;
  try {
    item = perm.getItemStack(1);
  } catch {}
  return !!item && !/bucket/.test(item.typeId);
}
export const canCopy = (block) => !!block && !block.isAir && !block.isLiquid && canCopyPerm(block.permutation);
/** A fresh block of `type` turned the way `from` is (only how it sits is taken across). */
export function oriented(from, type) {
  let p = BlockPermutation.resolve(type);
  const st = from.getAllStates();
  for (const k of ORIENTATION) {
    if (!(k in st)) continue;
    try {
      p = p.withState(k, st[k]);
    } catch {}
  }
  return p;
}
export const toPlace = (perm) => oriented(perm, perm.type.id);
const cost = (perm) => (/_double_slab$/.test(perm.type.id) || perm.getAllStates()["nookworks:type"] === "double" ? 2 : 1);
const itemOf = (perm) => {
  try {
    return perm.getItemStack(1)?.typeId;
  } catch {
    return undefined;
  }
};
/** What a box fills with: the block in the off hand, if the wand can place it; else `fallback`. */
function fillBlock(player, fallback) {
  const o = offhand(player);
  if (o) {
    let p;
    try {
      p = BlockPermutation.resolve(o.typeId);
    } catch {}
    if (p && canCopyPerm(p)) return fallback && fallback.type.id === p.type.id ? fallback : p;
  }
  return fallback;
}
const offhand = (player) => player.getComponent?.("minecraft:equippable")?.getEquipment(EquipmentSlot.Offhand);

// ---- the squares a click reaches
const key = (p) => `${p.x},${p.y},${p.z}`;
const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
const sameState = (b, perm) => !!b && b.typeId === perm.type.id && b.permutation.matches(perm.type.id, perm.getAllStates());
function walk(dim, clicked, face, template, take) {
  const seen = new Set([key(clicked)]);
  const queue = [clicked];
  const out = [];
  const steps = Object.entries(DIRS).filter(([n]) => AXIS[n] !== AXIS[face]).map(([, d]) => d);
  for (let i = 0; i < queue.length && i < MAX_VISITED && out.length < MAX_BLOCKS; i++) {
    const cur = queue[i];
    if (!sameState(blockAt(dim, cur), template)) continue;
    take(cur, out);
    for (const s of steps) {
      const next = add(cur, s);
      if (cheb(next, clicked) > MAX_REACH || seen.has(key(next))) continue;
      seen.add(key(next));
      if (sameState(blockAt(dim, next), template)) queue.push(next);
    }
  }
  return out;
}
/** Spread: the free squares in front of the blocks like the clicked one, across its face (Java BuildingWandItem.plan). */
export function plan(dim, clicked, face, template) {
  return walk(dim, clicked, face, template, (cur, out) => {
    const front = add(cur, DIRS[face]);
    if (replaceable(blockAt(dim, front))) out.push(front);
  });
}
/** Replace: the blocks themselves (Java WandWork.surface). */
export function surface(dim, clicked, face, template) {
  return walk(dim, clicked, face, template, (cur, out) => out.push(cur));
}
export const boxSize = (a, b) => [Math.abs(a.x - b.x) + 1, Math.abs(a.y - b.y) + 1, Math.abs(a.z - b.z) + 1];
export function fits(a, b) {
  const s = boxSize(a, b);
  return s[0] <= MAX_SIDE && s[1] <= MAX_SIDE && s[2] <= MAX_SIDE && s[0] * s[1] * s[2] <= MAX_VOLUME;
}
/** The squares a box mode fills, bottom layer up (Java WandBox.cells). */
export function boxCells(a, b, mode) {
  const lo = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) };
  const hi = { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) };
  const out = [];
  for (let y = lo.y; y <= hi.y; y++)
    for (let z = lo.z; z <= hi.z; z++)
      for (let x = lo.x; x <= hi.x; x++) {
        const faces = (x === lo.x || x === hi.x ? 1 : 0) + (y === lo.y || y === hi.y ? 1 : 0) + (z === lo.z || z === hi.z ? 1 : 0);
        if (mode === "hollow" ? faces >= 1 : mode === "frame" ? faces >= 2 : true) out.push({ x, y, z });
      }
  return out;
}

// ---- materials: the inventory, then the off hand (none in creative)
function slots(player) {
  const out = [];
  const inv = player.getComponent?.("minecraft:inventory")?.container;
  for (let i = 0; inv && i < inv.size; i++) out.push({ get: () => inv.getItem(i), set: (s) => inv.setItem(i, s) });
  const eq = player.getComponent?.("minecraft:equippable");
  if (eq) out.push({ get: () => eq.getEquipment(EquipmentSlot.Offhand), set: (s) => eq.setEquipment(EquipmentSlot.Offhand, s) });
  return out;
}
const count = (player, id) => slots(player).reduce((n, s) => n + (s.get()?.typeId === id ? s.get().amount : 0), 0);
function take(player, id, n) {
  for (const s of slots(player)) {
    const st = s.get();
    if (n <= 0 || st?.typeId !== id) continue;
    const k = Math.min(n, st.amount);
    n -= k;
    if (st.amount > k) {
      st.amount -= k;
      s.set(st);
    } else s.set(undefined);
  }
}

// ---- placing one block as a hand would
const NEEDS_FLOOR = /carpet|pressure_plate|rail$|sapling|flower|tulip|orchid|allium|bluet|daisy|poppy|dandelion|cornflower|lily_of|wither_rose|torchflower|eyeblossom|fern|short_grass|tall_grass|deadbush|bush$|mushroom$|fungus|roots|redstone_wire|repeater|comparator|snow_layer|candle$|_sign$|standing_banner|wheat|carrots|potatoes|beetroot|seagrass|kelp|propagule|petals|wildflowers|leaf_litter/;
const BLOCKERS = (e) => !/^minecraft:(item|xp_orb|arrow|snowball|egg|ender_pearl|fishing_hook|lightning_bolt|area_effect_cloud)$/.test(e.typeId) && !e.typeId.startsWith("nookworks:");
function blocked(dim, pos, perm) {
  if (!fullCubeType(perm.type.id) && !/fence|wall|pane|bars|slab|stairs/.test(perm.type.id)) return false;
  return dim.getEntities({ location: pos, volume: { x: 1, y: 1, z: 1 } }).some(BLOCKERS);
}
/** Puts `perm` at `pos` if a hand could (free square, something under what needs it, nobody in the way). */
export function placeAt(player, dim, pos, perm) {
  const b = blockAt(dim, pos);
  if (!b || !replaceable(b) || !mayBuild(player)) return false;
  if (NEEDS_FLOOR.test(perm.type.id) && !isSolidBlock(blockAt(dim, add(pos, DIRS.down)))) return false;
  if (blocked(dim, pos, perm)) return false;
  const water = b.typeId === "minecraft:water" && (b.permutation.getState("liquid_depth") ?? 0) === 0;
  const st = perm.getAllStates();
  if ("persistent_bit" in st) perm = perm.withState("persistent_bit", true);
  if ("nookworks:persistent" in st) perm = perm.withState("nookworks:persistent", true);
  b.setPermutation(perm);
  if (water && cost(perm) === 1) {
    try {
      if (perm.canContainLiquid(mc.LiquidType?.Water ?? "Water")) b.setWaterlogged(true);
    } catch {}
  }
  if (perm.type.id.startsWith("nookworks:")) changed(b);
  return true;
}

// ---- the last use of each player's wand, to take back once
const LAST = new Map(); // player id -> { dim, done: [{ pos, placed, before, material, n, given }], wid, wear }
const JOBS = new Map(); // player id -> running box
world.afterEvents.playerLeave.subscribe((e) => {
  LAST.delete(e.playerId);
  const j = JOBS.get(e.playerId);
  if (j) system.clearRun(j.run);
  JOBS.delete(e.playerId);
});
function begin(player, wand) {
  finishJob(player);
  const last = { dim: player.dimension.id, done: [], wid: wandId(wand), wear: 0 };
  LAST.set(player.id, last);
  return last;
}
function budget(player, wand) {
  const dur = wand.getComponent("minecraft:durability");
  if (isCreative(player) || !dur) return Infinity;
  return Math.max(0, dur.maxDurability - dur.damage - 1);
}
/** Wears the wand a point a block (Unbreaking), never its last point; remembered for taking the use back. */
function wear(player, wand, blocks, last) {
  if (blocks <= 0 || isCreative(player)) return;
  const dur = wand.getComponent("minecraft:durability");
  if (!dur) return;
  const took = Math.min(rollWear(wand, blocks), dur.maxDurability - 1 - dur.damage);
  dur.damage += Math.max(0, took);
  last.wear += Math.max(0, took);
}
/** One block from the player's materials; "placed" | "skipped" | "no_blocks". */
function placeOne(player, dim, pos, template, last) {
  const before = blockAt(dim, pos);
  if (!before || !replaceable(before)) return "skipped";
  const n = cost(template);
  const id = itemOf(template);
  const free = isCreative(player);
  if (!free && (!id || count(player, id) < n)) return "no_blocks";
  const was = before.permutation;
  if (!placeAt(player, dim, pos, template)) return "skipped";
  if (!free) take(player, id, n);
  last.done.push({ pos, placed: blockAt(dim, pos).permutation, before: was, material: free ? null : id, n, given: [] });
  return "placed";
}
const failSound = (dim, at) => play(dim, at, "item.building_wand.fail", { volume: 0.6 });

/** Spread from `clicked` across `face` (Java WandWork.spread); returns the number placed. */
export function spread(player, wand, clicked, face) {
  const dim = clicked.dimension;
  const template = toPlace(clicked.permutation);
  const targets = plan(dim, clicked.location, face, clicked.permutation);
  const last = begin(player, wand);
  const left = budget(player, wand);
  let placed = 0, stop = null;
  for (const t of targets) {
    if (placed >= left) break;
    const r = placeOne(player, dim, t, template, last);
    if (r === "no_blocks") {
      stop = r;
      break;
    }
    if (r === "placed") placed++;
  }
  wear(player, wand, placed, last);
  if (placed > 0) placeSound(dim, clicked.center(), template.type.id, 1, 1);
  else failSound(dim, clicked.center());
  if (placed >= left && left < targets.length) say(player, "message.nookworks.wand.worn", placed);
  else if (stop && placed < targets.length) say(player, "message.nookworks.wand.out_of_blocks", placed);
  return placed;
}

// ---- Replace
const TOOLS = [["pickaxe", "minecraft:is_pickaxe"], ["axe", "minecraft:is_axe"], ["shovel", "minecraft:is_shovel"], ["hoe", "minecraft:is_hoe"]];
/** The slot of a tool the player would dig the block with; { none: true } when a hand does; null when it needs one they lack. */
function toolFor(player, block) {
  const inv = player.getComponent?.("minecraft:inventory")?.container;
  for (let i = 0; inv && i < inv.size; i++) {
    const s = inv.getItem(i);
    if (!s) continue;
    for (const [kind, tag] of TOOLS) if (s.hasTag(tag) && mineable(block, kind) && tierEnough(block, s)) return { slot: i, inv, stack: s };
  }
  return mineable(block, "pickaxe") ? null : { none: true };
}
/** Why Replace will not take the clicked block (a message key's last part), or null (Java WandWork.replaceRefusal). */
export function replaceRefusal(player, block) {
  const o = offhand(player);
  let p;
  try {
    p = o && BlockPermutation.resolve(o.typeId);
  } catch {}
  if (!p || !canCopyPerm(p)) return "need_block";
  if (p.type.id === block.typeId) return "same_block";
  if (!fullCubeType(p.type.id)) return "not_full_block";
  if (!canCopy(block) || isTied(block)) return "cannot_replace";
  if (oreKind(block.typeId) || /_ore$/.test(block.typeId)) return "ore";
  const h = hardness(block.typeId);
  if (h < 0 || h > HARDEST) return "too_hard";
  return toolFor(player, block) ? null : "no_tool";
}
// Java rolls a square's drops with a seed fixed by the world, the place and the block, so Replace, take back, Replace
// gives the same again: here the first roll for a place, block and tool is kept (in memory, the latest 1024).
const ROLLS = new Map();
const ROLLS_MAX = 1024;
/** What digging the block gives, caught as items: rolled with that kind of tool (Bedrock's loot takes an item name). */
export function digDrops(player, block, tool) {
  const dim = block.dimension;
  const { x, y, z } = block.location;
  const k = `${dim.id}|${x},${y},${z}|${block.typeId}|${tool?.stack?.typeId ?? ""}`;
  const kept = ROLLS.get(k);
  if (kept) return kept.map((s) => s.clone());
  const out = roll(player, block, tool);
  if (ROLLS.size >= ROLLS_MAX) ROLLS.delete(ROLLS.keys().next().value);
  ROLLS.set(k, out.map((s) => s.clone()));
  return out;
}
function roll(player, block, tool) {
  const dim = block.dimension;
  const c = block.center();
  const known = new Set(dim.getEntities({ location: c, maxDistance: 1.5, type: "minecraft:item" }).map((e) => e.id));
  // ours by its Java table, or Bedrock's own (a Dawnwood log has no scripted table: it drops itself)
  dropDug(dim, block.location, block.typeId, block.permutation, { item: tool?.stack, player }, (cmd) => dim.runCommand(cmd), tool?.stack?.typeId ?? "");
  const out = [];
  for (const e of dim.getEntities({ location: c, maxDistance: 1.5, type: "minecraft:item" })) {
    if (known.has(e.id)) continue;
    const s = e.getComponent("minecraft:item")?.itemStack;
    e.remove();
    if (s) out.push(s);
  }
  return out;
}
export function replace(player, wand, clicked, face) {
  const dim = clicked.dimension;
  const why = replaceRefusal(player, clicked);
  if (why) {
    failSound(dim, clicked.center());
    say(player, `message.nookworks.wand.${why}`);
    return 0;
  }
  const old = clicked.permutation;
  const tool = toolFor(player, clicked);
  const template = oriented(old, BlockPermutation.resolve(offhand(player).typeId).type.id);
  const squares = surface(dim, clicked.location, face, old);
  const last = begin(player, wand);
  const left = budget(player, wand);
  const free = isCreative(player);
  const n = cost(template);
  const id = itemOf(template);
  let replaced = 0, ranOut = false;
  for (const pos of squares) {
    if (replaced >= left) break;
    if (!free && (!id || count(player, id) < n)) {
      ranOut = true;
      break;
    }
    const b = blockAt(dim, pos);
    if (!b || !sameState(b, old) || !mayBuild(player)) continue;
    const drops = free ? [] : digDrops(player, b, tool);
    b.setPermutation(template);
    if (template.type.id.startsWith("nookworks:")) changed(b);
    if (!free) take(player, id, n);
    for (const d of drops) give(player, d.clone());
    last.done.push({ pos, placed: b.permutation, before: old, material: free ? null : id, n, given: drops });
    replaced++;
    if (tool?.stack && !free) {
      // dug, as a hand digging it would wear the tool
      const s = tool.inv.getItem(tool.slot);
      const dur = s?.getComponent("minecraft:durability");
      if (dur && rollWear(s, 1)) {
        if (dur.damage + 1 >= dur.maxDurability) {
          tool.inv.setItem(tool.slot, undefined);
          player.playSound?.("random.break");
          break;
        }
        dur.damage += 1;
        tool.inv.setItem(tool.slot, s);
      }
    }
  }
  wear(player, wand, replaced, last);
  if (replaced > 0) {
    placeSound(dim, clicked.center(), template.type.id, 1, 1);
    say(player, `message.nookworks.wand.${ranOut ? "out_of_blocks" : replaced >= left && left < squares.length ? "worn" : "replaced"}`, replaced);
  } else {
    failSound(dim, clicked.center());
    if (ranOut) say(player, "message.nookworks.wand.no_blocks");
  }
  return replaced;
}

// ---- boxes
const mark = (player, pitch) => playTo(player, "item.building_wand.mark", { volume: 0.5, pitch });
/** A box mode's click on a block: first corner, second corner, then fill. */
export function corner(player, wand, clicked, face) {
  const at = add(clicked.location, DIRS[face]);
  const mode = modeOf(wand);
  let box = boxOf(wand);
  if (box && box.dim !== clicked.dimension.id) box = null;
  if (!box) {
    const tpl = fillBlock(player, canCopy(clicked) ? toPlace(clicked.permutation) : null);
    if (!tpl) return say(player, "message.nookworks.wand.need_block");
    setBox(wand, { dim: clicked.dimension.id, a: at, tpl: { type: tpl.type.id, states: tpl.getAllStates() } });
    say(player, "message.nookworks.wand.first_corner");
    return mark(player, 1.0);
  }
  if (!box.b) {
    if (!fits(box.a, at)) return say(player, "message.nookworks.wand.too_big", MAX_SIDE, MAX_VOLUME);
    box.b = at;
    setBox(wand, box);
    const s = boxSize(box.a, at);
    say(player, "message.nookworks.wand.second_corner", s[0], s[1], s[2], boxCells(box.a, at, mode).length);
    return mark(player, 1.15);
  }
  fill(player, wand, box);
}
function fill(player, wand, box) {
  let tpl = null;
  try {
    const p = BlockPermutation.resolve(box.tpl.type, box.tpl.states);
    if (canCopyPerm(p)) tpl = toPlace(p);
  } catch {}
  const block = fillBlock(player, tpl);
  setBox(wand, null);
  if (!block || !box.b) return;
  if (box.dim !== player.dimension.id || !fits(box.a, box.b)) return say(player, "message.nookworks.wand.too_big", MAX_SIDE, MAX_VOLUME);
  startBox(player, wand, box.a, box.b, modeOf(wand), block);
}
function holds(player, wid) {
  for (const s of slots(player)) if (isWand(s.get()) && s.get().getDynamicProperty("wid") === wid) return s;
  return null;
}
/** Fills the box a share a tick (PER_TICK), from the bottom layer up. Returns the job. */
export function startBox(player, wand, a, b, mode, block) {
  if (!fits(a, b)) return null;
  const last = begin(player, wand);
  const dim = player.dimension;
  const job = { cells: boxCells(a, b, mode), next: 0, placed: 0, last, dim: dim.id, wid: last.wid, block, end: null };
  placeSound(dim, a, block.type.id, 1, 1);
  const tick = () => {
    const end = work(player, job);
    if (!end) return;
    system.clearRun(job.run);
    JOBS.delete(player.id);
    job.end = end;
    say(player, `message.nookworks.wand.${end}`, job.placed);
    if (job.placed > 0 && player.isValid) placeSound(player.dimension, player.location, block.type.id, 1, 1);
  };
  job.run = system.runInterval(safe(tick, "wand box"), 1);
  JOBS.set(player.id, job);
  return job;
}
function work(player, job) {
  if (!player.isValid || player.dimension.id !== job.dim) return "stopped";
  const slot = holds(player, job.wid);
  if (!slot) return "stopped";
  const wand = slot.get();
  const left = budget(player, wand);
  let placed = 0, end = null;
  while (placed < PER_TICK && job.next < job.cells.length) {
    if (placed >= left) {
      end = "worn";
      break;
    }
    const r = placeOne(player, player.dimension, job.cells[job.next], job.block, job.last);
    if (r === "no_blocks") {
      end = "out_of_blocks";
      break;
    }
    job.next++;
    if (r === "placed") placed++;
  }
  wear(player, wand, placed, job.last);
  slot.set(wand);
  job.placed += placed;
  if (!end && job.next >= job.cells.length) end = "done";
  return end;
}
function finishJob(player) {
  const j = JOBS.get(player.id);
  if (!j) return;
  system.clearRun(j.run);
  JOBS.delete(player.id);
  if (j.placed > 0) say(player, "message.nookworks.wand.stopped", j.placed);
}

// ---- taking the last use back
const SHAPES = /^(minecraft:connection_|wall_connection_type_|wall_post_bit|minecraft:corner|nookworks:(north|east|south|west|up|down|left|right|top|shape)$)/;
function unchanged(b, placed) {
  if (!b || b.typeId !== placed.type.id) return false;
  const a = b.permutation.getAllStates(), p = placed.getAllStates();
  return Object.keys(p).every((k) => SHAPES.test(k) || a[k] === p[k]);
}
function takeBack(player, stacks) {
  const want = new Map();
  for (const s of stacks) want.set(s.typeId, (want.get(s.typeId) ?? 0) + s.amount);
  for (const [id, n] of want) if (count(player, id) < n) return false;
  for (const [id, n] of want) take(player, id, n);
  return true;
}
/** Sneak-use at the air: the last use back; returns the number of squares put back. */
export function undo(player) {
  finishJob(player);
  const last = LAST.get(player.id);
  const dim = player.dimension;
  if (!last || !last.done.length || last.dim !== dim.id) {
    failSound(dim, player.location);
    say(player, "message.nookworks.wand.nothing_to_undo");
    return 0;
  }
  LAST.delete(player.id);
  let undone = 0;
  for (let i = last.done.length - 1; i >= 0; i--) {
    const d = last.done[i];
    const b = blockAt(dim, d.pos);
    if (!b || !unchanged(b, d.placed) || !mayBuild(player)) continue;
    if (d.given.length && !takeBack(player, d.given)) continue;
    b.setPermutation(d.before);
    if (d.material) give(player, new ItemStack(d.material, d.n));
    undone++;
  }
  const slot = holds(player, last.wid);
  if (undone > 0 && slot && last.wear > 0) {
    const w = slot.get();
    const dur = w.getComponent("minecraft:durability");
    dur.damage = Math.max(0, dur.damage - Math.floor((last.wear * undone) / last.done.length));
    slot.set(w);
  }
  if (undone > 0) {
    try {
      dim.playSound("random.pop", player.location, { volume: 0.6, pitch: 0.8 });
    } catch {}
    say(player, "message.nookworks.wand.undone", undone);
  } else {
    failSound(dim, player.location);
    say(player, "message.nookworks.wand.nothing_to_undo");
  }
  return undone;
}

/** Reinforced: sneak + use on a block steps the mode (Java: sneak + scroll), letting go of a box being marked. */
export function stepMode(player, wand, steps = 1) {
  if (wand.typeId !== REINFORCED) return null;
  const m = MODES[(MODES.indexOf(modeOf(wand)) + steps + MODES.length) % MODES.length];
  wand.setDynamicProperty("mode", m);
  setBox(wand, null);
  showMode(wand);
  say(player, "message.nookworks.wand.mode", { translate: `item.nookworks.building_wand.mode.${m}` });
  mark(player, 1.3);
  return m;
}

// ---- the clicks
/** What a click on a block does: a function (the click is taken) or null (it passes). Reads only. */
export function wandPlan(player, wand, block, face) {
  const mode = modeOf(wand);
  if (wand.typeId === REINFORCED && player.isSneaking) return (w) => stepMode(player, w);
  if (isTied(block)) return null; // a tied load is no block (in Java the click meets its entity)
  if (isBox(mode)) return (w) => corner(player, w, block, face);
  if (mode === "replace") return (w) => replace(player, w, block, face);
  if (!canCopy(block) || !plan(block.dimension, block.location, face, block.permutation).length) return null;
  return (w) => spread(player, w, block, face);
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || !isWand(e.itemStack) || !setting("buildingWand")) return;
  const { player, block } = e;
  const run = wandPlan(player, e.itemStack, block, FACE[e.blockFace]);
  if (!run) return;
  e.cancel = true;
  system.run(
    safe(() => {
      const w = held(player);
      if (!isWand(w)) return;
      run(w);
      setHeld(player, w);
    }, "wand")
  );
});
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    const player = e.source;
    if (!isWand(e.itemStack) || !setting("buildingWand") || !lookingAtAir(player)) return;
    const w = held(player);
    if (!isWand(w)) return;
    const box = boxOf(w);
    if (player.isSneaking && !(box && w.typeId === REINFORCED)) return void undo(player); // mends the wand where it lies
    if (player.isSneaking) {
      setBox(w, null);
      say(player, "message.nookworks.wand.cancelled");
    } else if (box?.b && isBox(modeOf(w)) && box.dim === player.dimension.id) fill(player, w, box);
    else return;
    setHeld(player, w);
  }, "wand air")
);

// ---- the outline (Java WandClient): what a click would do, in dots only the holder sees - a brass rim round a spread
//      on the face clicked, copper round a surface to replace (brick red where Replace would refuse), a box's edges
//      (brick red when too big). Worked out again when the aim, the wand or the off hand changes, else once a second.
export const OUTLINE = "nookworks:wand_outline";
export const OUTLINE_EVERY = 5, OUTLINE_DOTS = 240, OUTLINE_REACH = 5;
// WorkOutline's edge colours
export const WORK = { red: 0.85, green: 0.71, blue: 0.42 }, COPPER = { red: 0.82, green: 0.54, blue: 0.35 }, REFUSED = { red: 0.82, green: 0.42, blue: 0.32 };
const LIFT = 0.02;
const XYZ = ["x", "y", "z"];
const others = (w) => XYZ.filter((a) => a !== w);
/** The rim round the cells' faces toward `face`: each unit edge with no cell beyond it, as [from, to]. */
function rim(cells, face) {
  const set = new Set(cells.map(key));
  const w = AXIS[face];
  const out = DIRS[face][w] > 0;
  const [u, v] = others(w);
  const segs = [];
  for (const c of cells) {
    const plane = c[w] + (out ? 1 + LIFT : -LIFT);
    for (const [a, b] of [[u, v], [v, u]])
      for (const s of [-1, 1]) {
        if (set.has(key({ ...c, [a]: c[a] + s }))) continue;
        const from = { [w]: plane, [a]: c[a] + (s > 0 ? 1 : 0), [b]: c[b] };
        segs.push([from, { ...from, [b]: c[b] + 1 }]);
      }
  }
  return segs;
}
/** A box's eight corners ([corner]) and twelve edges in unit steps ([from, to]). */
function edges(a, b) {
  const lo = {}, hi = {};
  for (const w of XYZ) (lo[w] = Math.min(a[w], b[w]) - LIFT), (hi[w] = Math.max(a[w], b[w]) + 1 + LIFT);
  const segs = [];
  for (const x of [lo.x, hi.x]) for (const y of [lo.y, hi.y]) for (const z of [lo.z, hi.z]) segs.push([{ x, y, z }]);
  for (const w of XYZ) {
    const [u, v] = others(w);
    const n = Math.max(1, Math.round(hi[w] - lo[w]));
    for (const cu of [lo[u], hi[u]])
      for (const cv of [lo[v], hi[v]])
        for (let i = 0; i < n; i++) {
          const at = (t) => ({ [w]: lo[w] + ((hi[w] - lo[w]) * t) / n, [u]: cu, [v]: cv });
          segs.push([at(i), at(i + 1)]);
        }
  }
  return segs;
}
/** The dots for an outline: every corner, and up to `cap` along the edges (1-4 a unit edge, or every few edges). */
export function dotsOf(segs, cap = OUTLINE_DOTS) {
  const dots = segs.filter((s) => s.length === 1).map((s) => s[0]);
  const lines = segs.filter((s) => s.length === 2);
  if (!lines.length) return dots;
  const k = Math.max(1, Math.min(4, Math.floor(cap / lines.length)));
  const every = Math.max(1, Math.ceil(lines.length / cap));
  for (let i = 0; i < lines.length; i += every) {
    const [a, b] = lines[i];
    for (let j = 0; j < k; j++) {
      const t = (j + 0.5) / k;
      dots.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  return dots;
}
/** What the wand would show aimed at `block`'s `face`: { colour, segs }, or null (Java WandClient.preview). */
export function outlineOf(player, wand, block, face) {
  if (!block || !DIRS[face]) return null;
  const dim = block.dimension;
  const mode = modeOf(wand);
  if (isBox(mode)) {
    const aim = add(block.location, DIRS[face]);
    const box = boxOf(wand);
    if (!box || box.dim !== dim.id) return { colour: WORK, segs: edges(aim, aim) };
    const second = box.b ?? aim;
    return { colour: fits(box.a, second) ? WORK : REFUSED, segs: edges(box.a, second) };
  }
  if (block.isAir) return null;
  if (mode === "replace") {
    const why = replaceRefusal(player, block);
    if (why === "need_block" || why === "same_block") return null;
    const cells = surface(dim, block.location, face, block.permutation);
    return cells.length ? { colour: why ? REFUSED : COPPER, segs: rim(cells, face) } : null;
  }
  if (!canCopy(block)) return null;
  const cells = plan(dim, block.location, face, block.permutation);
  return cells.length ? { colour: WORK, segs: rim(cells, face) } : null;
}
const SHOWN = new Map(); // player id -> { k, colour, dots }
world.afterEvents.playerLeave.subscribe((e) => SHOWN.delete(e.playerId));
system.runInterval(
  safe(() => {
    if (!setting("buildingWand")) return;
    for (const p of world.getAllPlayers()) {
      const w = held(p);
      if (!isWand(w) || String(p.getGameMode()).toLowerCase() === "spectator") {
        SHOWN.delete(p.id);
        continue;
      }
      let hit;
      try {
        hit = p.getBlockFromViewDirection({ maxDistance: OUTLINE_REACH, includeLiquidBlocks: false, includePassableBlocks: true });
      } catch {}
      if (!hit?.block) continue;
      const face = FACE[hit.face];
      const b = hit.block;
      const k = [p.dimension.id, key(b.location), face, b.typeId, w.typeId, modeOf(w), w.getDynamicProperty("box") ?? "", offhand(p)?.typeId ?? "", Math.floor(system.currentTick / 20)].join("|");
      let s = SHOWN.get(p.id);
      if (s?.k !== k) {
        const o = outlineOf(p, w, b, face);
        s = { k, colour: o?.colour, dots: o ? dotsOf(o.segs) : [] };
        SHOWN.set(p.id, s);
      }
      if (!s.dots.length) continue;
      const vars = new mc.MolangVariableMap();
      vars.setColorRGB("variable.color", s.colour);
      for (const d of s.dots)
        try {
          p.spawnParticle(OUTLINE, d, vars);
        } catch {
          break;
        }
    }
  }, "wand outline"),
  OUTLINE_EVERY
);
