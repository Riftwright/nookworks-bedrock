// Tree felling (axe on a grown log) and vein mining (pickaxe on an ore), as Java ChainBreaking: up to 256 logs / 64
// ore blocks over all 26 neighbours, nearest first, when the settings' Activation lets the sneaking state through.
// Logs a player placed are never taken (a cabin against a tree stays up). A felled tree's leaves fall within seconds
// (FastLeafDecay); a Silk Touch axe with Leaf Gathering on takes them as leaves. An axe marked Rootbound (the Java
// enchantment's stand-in, made at an Enchanting Table: features/tools.js) plants the tree again. breakAll is the hammers' too.
import { world, system, ItemStack, BlockPermutation } from "@minecraft/server";
import { onAnyBreak, onAnyPlace } from "../lib/blocks.js";
import { blockAt, safe, isCreative, held, setHeld, state } from "../lib/util.js";
import { tagItems, dataMapLookup, bedrockId } from "../lib/ids.js";
import { DATA } from "../generated/data.js";
import { setting, activates } from "./settings.js";
import { dropDug } from "./drops.js";
import { isTied } from "./tied_loads.js";
import { rollWear, mayBuild, lookingAtAir, offhand, say, breakSound, placeSound, oreKind, oreXp, tierEnough, toolTier } from "./toolkit.js";

const isLog = (t) => tagItems("block:minecraft:logs").has(t);
const isLeaves = (t) => tagItems("block:minecraft:leaves").has(t);
const vstate = (b, k) => {
  try {
    return b.permutation.getState(k);
  } catch {
    return undefined;
  }
};
const persistent = (b) => vstate(b, "persistent_bit") === true || vstate(b, "nookworks:persistent") === true;
/** A crown block nobody placed (Java #nookworks:tree_crowns, not persistent). */
const naturalCrown = (b) => !!b && tagItems("block:nookworks:tree_crowns").has(b.typeId) && !persistent(b);
const naturalLeaves = (b) => !!b && isLeaves(b.typeId) && !persistent(b);
const STOPS_DECAY = (t) => isLog(t) || t === "minecraft:creaking_heart";

let busy = false;

// ---- logs players placed (per chunk, saved)
const placedCache = new Map();
const chunkKey = (dim, p) => `pl|${dim}|${Math.floor(p.x / 16)},${Math.floor(p.z / 16)}`;
function placedSet(dim, p) {
  const k = chunkKey(dim, p);
  let s = placedCache.get(k);
  if (!s) {
    const raw = world.getDynamicProperty(k);
    s = new Set(raw ? JSON.parse(raw) : []);
    placedCache.set(k, s);
  }
  return [k, s];
}
function markPlaced(dim, p, on) {
  const [k, s] = placedSet(dim, p);
  const pk = `${p.x},${p.y},${p.z}`;
  if (on === s.has(pk)) return;
  on ? s.add(pk) : s.delete(pk);
  world.setDynamicProperty(k, s.size ? JSON.stringify([...s]) : undefined);
}
export function isPlacedLog(dim, p) {
  return placedSet(dim, p)[1].has(`${p.x},${p.y},${p.z}`);
}
export { markPlaced };
onAnyPlace(({ block, dim }) => {
  if (isLog(block.typeId)) markPlaced(dim.id, block.location, true);
});

/** Out from `origin` (itself left out) over all 26 neighbours, nearest first (Java ChainBreaking.search). */
export function search(dim, origin, takes, limit) {
  const found = [];
  const seen = new Set([`${origin.x},${origin.y},${origin.z}`]);
  const queue = [origin];
  for (let qi = 0; qi < queue.length && found.length < limit; qi++) {
    const c = queue[qi];
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (found.length >= limit) return found;
          const p = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
          const k = `${p.x},${p.y},${p.z}`;
          if (seen.has(k)) continue;
          seen.add(k);
          const b = blockAt(dim, p);
          if (b && takes(b, p)) {
            found.push(p);
            queue.push(p);
          }
        }
  }
  return found;
}

/** A real tree has a natural crown touching one of its logs. */
export function looksLikeTree(dim, logs) {
  for (const l of logs)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) if (naturalCrown(blockAt(dim, { x: l.x + dx, y: l.y + dy, z: l.z + dz }))) return true;
  return false;
}

export { toolTier };
/** Whether the tool's tier gets drops of the block. */
export const canHarvest = (block, item) => tierEnough(block, item);

/**
 * Breaks blocks as the player's main-hand tool would (its enchantments apply, ores give their XP), wearing it a point
 * a block (Unbreaking), stopping when the tool is gone from the hand or would break: Java keeps 1 point (2 with
 * protectTools) for the block clicked, mined after its handlers; here that block is mined (and the tool worn for it,
 * `before` being the tool as it was) before this runs, so one point fewer is kept - without protectTools the last
 * extra block may break the tool, as the block clicked would in Java. The nearest `effects` sound as they go.
 * Returns how many broke.
 */
export function breakAll(player, dim, targets, { effects = 0, before } = {}) {
  busy = true;
  let n = 0;
  try {
    const creative = isCreative(player);
    const inv = player.getComponent("minecraft:inventory").container;
    const slot = player.selectedSlotIndex;
    const kind = before?.typeId ?? inv.getItem(slot)?.typeId;
    const was = before?.getComponent("minecraft:durability")?.damage;
    const nowDur = inv.getItem(slot)?.getComponent("minecraft:durability");
    // the block clicked took its point already (or the tool broke on it): Java's margin less that point
    const paid = was === undefined || !nowDur || nowDur.damage > was;
    const keep = (setting("protectTools") ? 2 : 1) - (paid ? 1 : 0);
    const pl = player.location;
    const d2 = (p) => (p.x + 0.5 - pl.x) ** 2 + (p.y + 0.5 - pl.y) ** 2 + (p.z + 0.5 - pl.z) ** 2;
    const loud = new Set([...targets].sort((a, b) => d2(a) - d2(b)).slice(0, effects).map((p) => `${p.x},${p.y},${p.z}`));
    for (const p of targets) {
      const tool = inv.getItem(slot);
      // broken on the block clicked or on an extra one, or no longer in hand: the rest is not dug by a bare hand
      if (!creative && (!tool || tool.typeId !== kind)) break;
      const dur = tool?.getComponent("minecraft:durability");
      if (!creative && dur && dur.maxDurability - dur.damage <= keep) break;
      const b = blockAt(dim, p);
      if (!b || b.isAir || isTied(b)) continue; // a tied load is not a block to mine
      const typeId = b.typeId;
      const { x, y, z } = p;
      if (!creative) {
        // ours by its Java table, or Bedrock's own (a Dawnwood log has no scripted table: it drops itself)
        dropDug(dim, p, typeId, b.permutation, { item: tool, player }, (c) => player.runCommand(c), "mainhand");
        const xp = oreXp(typeId);
        if (xp && !tool?.getComponent("minecraft:enchantable")?.getEnchantment("silk_touch"))
          for (let k = xp[0] + Math.floor(Math.random() * (xp[1] - xp[0] + 1)); k > 0; k--) dim.spawnEntity("minecraft:xp_orb", { x: x + 0.5, y: y + 0.5, z: z + 0.5 });
      }
      dim.runCommand(`setblock ${x} ${y} ${z} air`);
      if (loud.has(`${x},${y},${z}`)) breakSound(dim, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }, typeId);
      markPlaced(dim.id, p, false);
      n++;
      if (!creative && dur && rollWear(tool, 1)) {
        if (dur.damage + 1 >= dur.maxDurability) {
          inv.setItem(slot, undefined);
          player.playSound?.("random.break");
        } else {
          dur.damage += 1;
          inv.setItem(slot, tool);
        }
      }
    }
  } finally {
    busy = false;
  }
  return n;
}

onAnyBreak(({ block, dim, perm, player, item, typeId }) => {
  const wasPlaced = isPlacedLog(dim.id, block.location);
  markPlaced(dim.id, block.location, false);
  if (busy || !player || !item || isCreative(player)) return;
  const origin = block.location;
  const shim = { typeId, hasTag: (t) => perm.hasTag(t) };
  if (isLog(typeId) && item.hasTag("minecraft:is_axe") && activates("timber", player)) {
    if (wasPlaced) return; // a log someone put there is building, not tree
    const logs = search(dim, origin, (b, p) => p.y >= origin.y && b.typeId === typeId && !isPlacedLog(dim.id, p), setting("timberMax"));
    const tree = [...logs, origin];
    if (!looksLikeTree(dim, tree)) return;
    // read while the crown is still there
    fastLeafDecay(dim, tree, player, item);
    rootbound(player, item, dim, origin, logs, typeId);
    breakAll(player, dim, logs, { before: item });
  } else if (oreKind(typeId) && item.hasTag("minecraft:is_pickaxe") && !item.hasTag("nookworks:hammer") && tierEnough(shim, item) && activates("vein", player)) {
    const kind = oreKind(typeId);
    const ores = search(dim, origin, (b) => b.typeId === typeId || oreKind(b.typeId) === kind, setting("veinMax")).filter((p) => tierEnough(blockAt(dim, p), item));
    breakAll(player, dim, ores, { before: item });
  }
});

// ---- fast leaf decay (Java FastLeafDecay): the leaves joined to a felled tree that no log holds any more
const DELAY = 4, PER_TICK = 12, INSTANT_PER_TICK = 256, MAX_LEAVES = 2048, SILK_LEAVES_PER_POINT = 4;
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** The natural leaves joined (6 ways) to those touching the logs, at most 2048. */
export function connectedLeaves(dim, logs) {
  const seen = new Set();
  const queue = [];
  for (const l of logs)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const p = { x: l.x + dx, y: l.y + dy, z: l.z + dz };
          const k = `${p.x},${p.y},${p.z}`;
          if (seen.has(k)) continue;
          seen.add(k);
          if (naturalLeaves(blockAt(dim, p))) queue.push(p);
        }
  for (let i = 0; i < queue.length && queue.length < MAX_LEAVES; i++) {
    const c = queue[i];
    for (const [x, y, z] of SIDES) {
      const p = { x: c.x + x, y: c.y + y, z: c.z + z };
      const k = `${p.x},${p.y},${p.z}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (naturalLeaves(blockAt(dim, p))) queue.push(p);
    }
  }
  return queue.slice(0, MAX_LEAVES);
}
/** Vanilla's rule: a leaf stays while a log is at most 6 leaf steps away. */
export function anchored(dim, start) {
  const seen = new Set([`${start.x},${start.y},${start.z}`]);
  let front = [start];
  for (let depth = 1; front.length; depth++) {
    const next = [];
    for (const c of front)
      for (const [x, y, z] of SIDES) {
        const p = { x: c.x + x, y: c.y + y, z: c.z + z };
        const k = `${p.x},${p.y},${p.z}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const b = blockAt(dim, p);
        if (!b) continue;
        if (STOPS_DECAY(b.typeId)) return true;
        if (depth < 6 && isLeaves(b.typeId)) next.push(p);
      }
    front = next;
  }
  return false;
}
// ---- Leaf Gathering: a Silk Touch axe's switch (on unless switched off), kept on the axe
const silky = (s) => !!s?.getComponent("minecraft:enchantable")?.getEnchantment("silk_touch");
const anAxe = (s) => !!s && s.hasTag("minecraft:is_axe") && /^(minecraft|nookworks):/.test(s.typeId);
export const gathers = (s) => s?.getDynamicProperty("gathers_leaves") !== false;
/** The axe's lore: Rootbound, Leaf Gathering. */
export function axeLore(s) {
  const lines = [];
  if (s.getDynamicProperty("rootbound")) lines.push({ rawtext: [{ text: "§7" }, { translate: "enchantment.nookworks.rootbound" }] });
  if (silky(s)) lines.push({ rawtext: [{ text: "§7" }, { translate: "tooltip.nookworks.leaf_gathering", with: { rawtext: [{ translate: `tooltip.nookworks.leaf_gathering.${gathers(s) ? "on" : "off"}` }] } }] });
  s.setLore(lines);
}
const lastToggle = new Map();
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    const p = e.source, s = e.itemStack;
    if (!p.isSneaking || !anAxe(s) || !silky(s) || !setting("timber") || !setting("fastLeafDecay")) return;
    const o = offhand(p);
    if (o && !/bone_meal/.test(o.typeId)) {
      let block = false;
      try {
        block = !!BlockPermutation.resolve(o.typeId);
      } catch {}
      if (!block) return;
    }
    if (!lookingAtAir(p) || p.getEntitiesFromViewDirection({ maxDistance: 3 }).length) return;
    const now = system.currentTick;
    if (now - (lastToggle.get(p.id) ?? -99) < 10) return;
    lastToggle.set(p.id, now);
    const h = held(p);
    if (!h) return;
    const on = !gathers(h);
    h.setDynamicProperty("gathers_leaves", on ? undefined : false);
    axeLore(h);
    setHeld(p, h);
    try {
      p.dimension.playSound("hit.grass", p.location, { volume: 0.8, pitch: on ? 1.2 : 0.8 });
    } catch {}
    say(p, on ? "message.nookworks.leaf_gathering.on" : "message.nookworks.leaf_gathering.off");
  }, "leaf gathering")
);

/** A felled tree's leaves fall a few a tick, after 4 ticks; a Silk Touch axe still in hand takes them as leaves. */
export function fastLeafDecay(dim, logs, player, tool) {
  if (!setting("fastLeafDecay")) return null;
  const leaves = connectedLeaves(dim, logs);
  if (!leaves.length) return null;
  for (let i = leaves.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [leaves[i], leaves[j]] = [leaves[j], leaves[i]];
  }
  const instant = !!setting("instantLeafDecay");
  const job = { leaves, next: 0, silk: !!tool && silky(tool) && gathers(tool), taken: 0, tag: null };
  if (job.silk && player) {
    job.tag = Math.random().toString(36).slice(2, 10);
    const h = held(player);
    if (h) {
      h.setDynamicProperty("felling", job.tag);
      setHeld(player, h);
    }
  }
  let wait = instant ? 1 : DELAY;
  const run = system.runInterval(
    safe(() => {
      if (wait-- > 0) return;
      if (player && !player.isValid) return void system.clearRun(run);
      const per = instant ? INSTANT_PER_TICK : PER_TICK;
      for (let i = 0; i < per && job.next < job.leaves.length; i++) decayOne(dim, job.leaves[job.next++], player, job);
      if (job.next >= job.leaves.length) system.clearRun(run);
    }, "leaf decay"),
    1
  );
  return job;
}
function silkHeld(player, job) {
  if (!job.silk || !player?.isValid) return null;
  const h = held(player);
  if (!h || h.getDynamicProperty("felling") !== job.tag) return null;
  const dur = h.getComponent("minecraft:durability");
  if (setting("protectTools") && dur && dur.maxDurability - dur.damage <= 1) return null;
  return h;
}
function decayOne(dim, p, player, job) {
  const b = blockAt(dim, p);
  if (!naturalLeaves(b) || anchored(dim, p) || (player && !mayBuild(player))) return;
  const axe = silkHeld(player, job);
  const { x, y, z } = p;
  if (axe) {
    try {
      dim.spawnItem(b.getItemStack(1) ?? new ItemStack(b.typeId), { x: x + 0.5, y: y + 0.5, z: z + 0.5 });
    } catch {}
    dim.runCommand(`setblock ${x} ${y} ${z} air`);
    if (job.taken++ % SILK_LEAVES_PER_POINT === 0 && !isCreative(player)) {
      const dur = axe.getComponent("minecraft:durability");
      if (dur && rollWear(axe, 1)) {
        if (dur.damage + 1 >= dur.maxDurability) {
          setHeld(player, undefined);
          player.playSound("random.break");
        } else {
          dur.damage += 1;
          setHeld(player, axe);
        }
      }
    }
  } else dim.runCommand(`setblock ${x} ${y} ${z} air destroy`);
}

// ---- Rootbound (Java Rootbound; on Bedrock an axe's mark): the felled tree planted again from the player's saplings
const SAPLING_BLOCK = { "nookworks:rare_seed": "nookworks:dawnwood_sapling" };
const FALLBACK = { "minecraft:mangrove_leaves": "minecraft:mangrove_propagule" };
/** What the crown replants with: its data map entry, else <wood>_leaves' <wood>_sapling. */
export function replantOf(crown) {
  const e = dataMapLookup(DATA.dataMaps["block/replants"], crown);
  if (e && !e["neoforge:conditions"]) return e;
  if (FALLBACK[crown]) return { sapling: FALLBACK[crown] };
  const m = crown.match(/^(.+)_leaves$/);
  if (!m) return null;
  try {
    BlockPermutation.resolve(`${m[1]}_sapling`);
    return { sapling: `${m[1]}_sapling` };
  } catch {
    return null;
  }
}
/** The kind the tree's crown votes for: each crown block touching a log one vote, an outvoting kind over the rest. */
export function crownKind(dim, tree) {
  const inTree = new Set(tree.map((p) => `${p.x},${p.y},${p.z}`));
  const counted = new Set();
  const votes = new Map();
  for (const l of tree)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const k = `${l.x + dx},${l.y + dy},${l.z + dz}`;
          if (inTree.has(k) || counted.has(k)) continue;
          counted.add(k);
          const b = blockAt(dim, { x: l.x + dx, y: l.y + dy, z: l.z + dz });
          if (naturalCrown(b) && replantOf(b.typeId)) votes.set(b.typeId, (votes.get(b.typeId) ?? 0) + 1);
        }
  const best = [...votes].sort((a, b) => !!replantOf(b[0]).outvotes - !!replantOf(a[0]).outvotes || b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return best ? replantOf(best[0]) : null;
}
/** Where the saplings go, at the cut's height: the trunk's foot from the two lowest layers, else the lowest (Java places). */
export function places(tree, cut, kind) {
  const at = foot(tree, cut, kind, 2);
  return at.length ? at : foot(tree, cut, kind, 1);
}
function foot(tree, cut, kind, layers) {
  const cols = new Set();
  let minX = cut.x, maxX = cut.x, minZ = cut.z, maxZ = cut.z;
  for (const l of tree)
    if (l.y >= cut.y && l.y < cut.y + layers) {
      cols.add(`${l.x},${l.z}`);
      minX = Math.min(minX, l.x), maxX = Math.max(maxX, l.x), minZ = Math.min(minZ, l.z), maxZ = Math.max(maxZ, l.z);
    }
  const w = maxX - minX + 1, d = maxZ - minZ + 1;
  if (w !== d) return [];
  if (w === 1 && kind.four_only) return [];
  const all = [];
  for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) all.push({ x, y: cut.y, z });
  if (w === 1 || (w === 2 && cols.size === 4)) return all;
  if (w === 3) {
    const cx = minX + 1, cz = minZ + 1;
    const plus = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]].every(([a, b]) => cols.has(`${cx + a},${cz + b}`));
    if (kind.three_wide === "middle" && plus) return [{ x: cx, y: cut.y, z: cz }];
    if (kind.three_wide === "nine" && cols.size === 9) return all;
  }
  return [];
}
const SOIL = /grass_block|dirt|podzol|mycelium|moss_block|mud$|muddy_mangrove_roots|farmland|rooted_dirt|dirt_with_roots|pale_moss_block/;
const FUNGUS_SOIL = /nylium|soul_soil|grass_block|dirt|podzol|mycelium|moss_block|mud$|farmland/;
function takesSapling(dim, pos, block, tree) {
  const below = blockAt(dim, { x: pos.x, y: pos.y - 1, z: pos.z });
  if (!below || tree.has(`${pos.x},${pos.y - 1},${pos.z}`)) return false;
  return (/fungus$/.test(block) ? FUNGUS_SOIL : SOIL).test(below.typeId);
}
const countOf = (inv, id) => {
  let n = 0;
  for (let i = 0; i < inv.size; i++) if (inv.getItem(i)?.typeId === id) n += inv.getItem(i).amount;
  return n;
};
export const isRootbound = (s) => !!s?.getDynamicProperty?.("rootbound");
/** Read at the felling, planted one tick after the tree is down: every sapling, or none. Returns the places, or null. */
export function rootbound(player, item, dim, cut, logs, logType) {
  if (!isRootbound(item) || logs.length >= setting("timberMax")) return null;
  if (isLog(blockAt(dim, { x: cut.x, y: cut.y - 1, z: cut.z })?.typeId ?? "")) return null; // cut higher up than its bottom log
  const tree = [...logs, cut];
  const kind = crownKind(dim, tree);
  if (!kind) return null;
  const at = places(tree, cut, kind);
  const sapling = bedrockId(kind.sapling);
  const block = SAPLING_BLOCK[sapling] ?? sapling;
  const inv = player.getComponent("minecraft:inventory").container;
  const creative = isCreative(player);
  if (!at.length || (!creative && countOf(inv, sapling) < at.length)) return null;
  const inTree = new Set(tree.map((p) => `${p.x},${p.y},${p.z}`));
  for (const p of at) if (!takesSapling(dim, p, block, inTree)) return null;
  system.runTimeout(
    safe(() => {
      if (!player.isValid || player.dimension.id !== dim.id) return;
      for (const l of tree) if (blockAt(dim, l)?.typeId === logType) return; // not all of it came down
      for (const p of at) {
        const b = blockAt(dim, p);
        if (!b || !b.isAir || !takesSapling(dim, p, block, new Set())) return;
      }
      if (!creative) {
        if (countOf(inv, sapling) < at.length) return;
        let left = at.length;
        for (let i = 0; i < inv.size && left > 0; i++) {
          const s = inv.getItem(i);
          if (s?.typeId !== sapling) continue;
          const k = Math.min(left, s.amount);
          left -= k;
          if (s.amount > k) {
            s.amount -= k;
            inv.setItem(i, s);
          } else inv.setItem(i, undefined);
        }
      }
      for (const p of at) blockAt(dim, p).setType(block);
      placeSound(dim, { x: at[0].x + 0.5, y: at[0].y, z: at[0].z + 0.5 }, block, 1, 0.8);
    }, "rootbound"),
    1
  );
  return at;
}
// a Rootbound axe strips no logs (bone meal in the other hand grows the new tree without the axe stripping it)
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (isRootbound(e.itemStack) && e.itemStack.hasTag("minecraft:is_axe") && isLog(e.block.typeId)) e.cancel = true;
});
