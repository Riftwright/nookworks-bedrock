// Rope, Thin Rope and Thin Chain (docs/java_spec.md §14).
// - Rope hangs from a ceiling and is climbed (Bedrock: jump to go up, sneak to hold, else slide down slowly); it comes
//   down when what it hangs from is broken. Thin Rope used on a post's underside hangs from it the same way.
// - Thin Rope / Thin Chain used on one post then another (within 16) strings a span between them (an entity drawn as
//   a straight line), 1 item per block. Hit a span to take it down.
// - Filament Bulbs and lanterns used on a span (anywhere along it) hang there and light it (an invisible light block);
//   raw fish and kelp hung there dry in the sun. An empty hand takes things down; sneak + empty hand switches the lights.
import { world, system, ItemStack, BlockPermutation, GameMode } from "@minecraft/server";
import { onBlock, onAnyBreak } from "../lib/blocks.js";
import { DIRS, add, blockAt, held, setHeld, isCreative, give, tr, actionbar, safe, state, setStates, consumeHeld, isSolidBlock } from "../lib/util.js";
import { DATA } from "../generated/data.js";
import { dataMapLookup, bedrockId, tagItems } from "../lib/ids.js";
import { play } from "../lib/sound.js";
import { moment, quest } from "../lib/moments.js";
import { posKey } from "../lib/util.js";
import { loadAt, heldBy, canMove, ropeMoved } from "./tied_loads.js";
import { refuse, mayBuild, replaceable, wearHeld } from "./toolkit.js";

// ---- Rope / Thin Rope hanging down (Java RopeBlock): Rope in hand on any segment lets it down a block (a tied load
//      right under its end goes down with it), an empty hand pulls the end segment up (and the load with it).
//      Thin Rope holds no load. Sounds are heard at the far end, or where the player stands when that is over 12 away.
const heardAt = (player, end) => {
  const l = player.location, c = { x: end.x + 0.5, y: end.y + 0.5, z: end.z + 0.5 };
  return Math.hypot(l.x - c.x, l.y - c.y, l.z - c.z) < 12 ? c : l;
};
const ropeSound = (dim, at, s, pitch) => {
  try {
    dim.playSound(s, at, { volume: 1, pitch });
  } catch {}
};
for (const name of ["rope", "thin_rope"]) {
  const holdsLoads = name === "rope";
  onBlock(name, {
    interact: ({ block, player }) => {
      const h = held(player);
      if (h && h.typeId !== block.typeId) return; // a torch in hand is used as on any block
      if (!mayBuild(player)) return; // an adventure map's ropes stay as they are
      const dim = block.dimension;
      let bottom = block;
      for (let i = 0; i < 512 && blockAt(dim, add(bottom.location, DIRS.down))?.typeId === block.typeId; i++) bottom = blockAt(dim, add(bottom.location, DIRS.down));
      if (h) {
        // let down: the cell under the end, or the load standing there going a row lower
        const target = add(bottom.location, DIRS.down);
        const load = loadAt(dim, target);
        const free = load ? holdsLoads && canMove(load, -1) : target.y >= dim.heightRange.min && replaceable(blockAt(dim, target));
        if (!free) return refuse(player, "message.nookworks.rope.no_lower"); // never silent
        if (load) ropeMoved(load, -1);
        const cell = blockAt(dim, target);
        if (!cell) return;
        cell.setType(block.typeId);
        consumeHeld(player);
        ropeSound(dim, heardAt(player, target), "use.cloth", 0.9);
        return;
      }
      // pull up: the end segment comes off, a load hanging from it comes up a row
      const load = holdsLoads ? heldBy(dim, bottom.location) : undefined;
      if (load) {
        if (blockAt(dim, add(bottom.location, DIRS.up))?.typeId !== block.typeId) return refuse(player, "message.nookworks.tied_load.at_top");
        if (!canMove(load, 1, { allow: posKey(dim, bottom.location) })) return refuse(player, "message.nookworks.tied_load.no_room");
      }
      const at = { ...bottom.location };
      bottom.setType("minecraft:air");
      if (load) ropeMoved(load, 1), quest(player, "load_lifted"); // the pack's quest: a load hoisted
      ropeSound(dim, heardAt(player, at), "dig.cloth", 1.1);
      if (!isCreative(player)) give(player, new ItemStack(block.typeId, 1));
    },
    // set down by hand: as far up as it reaches to what it hangs from, Thin Rope's fitting on its top segment (Java
    // getStateForPlacement); with nothing above to hang from it is not set down (Java canSurvive), the item back
    placedBy: ({ block, player }) => {
      const tie = tieOf(block.dimension, block.location, block.typeId);
      if (tie < 0) {
        const id = block.typeId;
        block.setType("minecraft:air");
        if (!isCreative(player)) give(player, new ItemStack(id, 1));
        return;
      }
      if (name === "thin_rope") setStates(block, { anchored: blockAt(block.dimension, add(block.location, DIRS.up))?.typeId !== block.typeId, tie });
      else if (tie > 0) setStates(block, { tie }); // Bedrock's Rope has no tie 0: flush is its first value
    },
    broken: ({ block, dim }) => {
      // what hung below it falls
      let p = add(block.location, DIRS.down);
      for (let i = 0; i < 256; i++) {
        const b = blockAt(dim, p);
        if (b?.typeId !== `nookworks:${name}`) break;
        dim.runCommand(`setblock ${p.x} ${p.y} ${p.z} air destroy`);
        p = add(p, DIRS.down);
      }
    },
  });
}
const ROPES = new Set(["nookworks:rope", "nookworks:thin_rope"]);
const TOP_SLAB = (b) => {
  const st = b.permutation.getAllStates();
  return /slab/.test(b.typeId) && (st["minecraft:vertical_half"] === "top" || st["nookworks:type"] === "top" || st.top_slot_bit === true);
};
/** How far up (pixels) a rope at `pos` reaches to hang from what is above (Java RopeBlock.tie): 0 from more rope or a
 *  flat underside (a fence's or bars' too), 8 from a top slab's; -1 with nothing above to hang from. Other shapes count
 *  as flat (the Script API has no block shapes). */
export function tieOf(dim, pos, typeId) {
  const above = blockAt(dim, add(pos, DIRS.up));
  if (!above || above.typeId === typeId) return 0;
  if (!isSolidBlock(above)) return -1;
  return TOP_SLAB(above) ? 8 : 0;
}
/** The rope at `p` and the rest below it, with nothing left above to hang from, come down a segment a tick, each
 *  dropping (Java RopeBlock: updateShape schedules the break, so a long rope unravels). */
export function unravel(dim, p, typeId) {
  const b = blockAt(dim, p);
  if (b?.typeId !== typeId || tieOf(dim, p, typeId) >= 0) return;
  dim.runCommand(`setblock ${p.x} ${p.y} ${p.z} air destroy`);
  system.runTimeout(safe(() => unravel(dim, add(p, DIRS.down), typeId), "rope unravel"), 1);
}
// what a rope hangs from broken by a player or blown away (Bedrock tells custom blocks of no neighbour change: a
// piston moving it away is not seen, GAPS.md)
function ceilingGone(dim, pos) {
  const below = blockAt(dim, add(pos, DIRS.down));
  if (below && ROPES.has(below.typeId)) unravel(dim, below.location, below.typeId);
}
onAnyBreak(({ block, dim }) => {
  const at = { ...block.location };
  system.run(safe(() => ceilingGone(dim, at), "rope ceiling"));
});
world.afterEvents.blockExplode.subscribe(safe((e) => ceilingGone(e.dimension, e.block.location), "rope ceiling"));
// climbing a Rope
system.runInterval(
  safe(() => {
    for (const p of world.getAllPlayers()) {
      const l = p.location;
      const b = blockAt(p.dimension, { x: Math.floor(l.x), y: Math.floor(l.y + 0.5), z: Math.floor(l.z) });
      if (b?.typeId !== "nookworks:rope") continue;
      if (p.isJumping) p.addEffect("levitation", 4, { amplifier: 2, showParticles: false });
      else p.addEffect("slow_falling", 6, { amplifier: 0, showParticles: false });
    }
  }, "rope climb"),
  2
);

// ---- spans
// Java #nookworks:rope_posts (fences, bars, lightning rods, the end rod, the Hook, supports) - a support only as a
// bracket (RopeSpans.isPost); not walls, gates or chains
export const isPost = (b) => !!b && tagItems("block:nookworks:rope_posts").has(b.typeId) && (!b.typeId.endsWith("_support") || state(b, "nookworks:shape") === "bracket");
const SPAN_ITEM = { "nookworks:thin_rope": "nookworks:rope_span", "nookworks:thin_chain": "nookworks:chain_span" };
const pending = new Map(); // player id -> {pos, dim, item, tick}
const isChain = (item) => item === "nookworks:thin_chain";
// Java SpanMaterial: a rope ties with a lead's sound, a chain with its own
const tieSound = (dim, at, item, untie, vol, pitch) => {
  if (isChain(item)) return play(dim, at, untie ? "entity.thin_chain.untie" : "entity.thin_chain.tie", { volume: vol, pitch });
  try {
    dim.playSound(untie ? "leashknot.break" : "leashknot.place", at, { volume: vol, pitch });
  } catch {}
};
const lineKey = (item, k) => `message.nookworks.${isChain(item) ? "chain" : "rope"}.${k}`;

/** Thin Rope used on a post's underside hangs from it as from a ceiling (Java ThinRopeItem.hangsUnder): not a hook's
 *  or a rod's (tied from any side), and a bracket's only on its beam, above the block's middle; Thin Chain, no block,
 *  ties from any side. */
export function hangsUnder(post, item, face, faceLocation) {
  if (item !== "nookworks:thin_rope" || face !== "Down") return false;
  if (post.typeId === "nookworks:hook" || /^minecraft:(lightning_rod|end_rod)$|^minecraft:.*_lightning_rod$/.test(post.typeId)) return false;
  return !post.typeId.endsWith("_support") || (faceLocation?.y ?? 0) > 0.5;
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!e.isFirstEvent || !s || !SPAN_ITEM[s.typeId] || !isPost(e.block)) return;
  if (hangsUnder(e.block, s.typeId, e.blockFace, e.faceLocation)) return; // set down under it as a block
  e.cancel = true;
  const { player, block } = e;
  system.run(safe(() => tie(player, block, s.typeId), "tie"));
});

function tie(player, block, item) {
  if (!mayBuild(player)) return;
  const p = pending.get(player.id);
  const here = { x: block.location.x + 0.5, y: block.location.y + 0.75, z: block.location.z + 0.5 };
  if (!p || p.item !== item || system.currentTick - p.tick > 600 || p.dim !== block.dimension.id) {
    pending.set(player.id, { pos: here, dim: block.dimension.id, item, tick: system.currentTick });
    actionbar(player, tr("nookworks.bedrock.rope_started"));
    tieSound(block.dimension, here, item, false, 0.8, 1.3);
    return;
  }
  pending.delete(player.id);
  const a = p.pos, b = here;
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len < 0.5) return void tieSound(block.dimension, here, item, true, 0.8, 1.3); // the post it came from: let go
  if (len > 16) return refuse(player, lineKey(item, "too_far"), 16);
  const cost = Math.max(1, Math.ceil(len));
  if (!isCreative(player) && !takeItems(player, item, cost)) return refuse(player, lineKey(item, "needs"), cost);
  const span = block.dimension.spawnEntity(SPAN_ITEM[item], a);
  span.setRotation({ x: 0, y: (Math.atan2(-dx, dz) * 180) / Math.PI });
  span.setProperty("nookworks:length", len);
  span.setProperty("nookworks:pitch", (Math.asin(dy / len) * 180) / Math.PI); // Bedrock x rotation is the negated Java one: positive tilts +z upward
  span.setDynamicProperty("ends", JSON.stringify([a, b]));
  span.setDynamicProperty("cost", cost);
  span.setDynamicProperty("item", item);
  span.setDynamicProperty("hung", "[]");
  tieSound(block.dimension, b, item, false, 1, 1);
}

function takeItems(player, id, n) {
  const inv = player.getComponent("minecraft:inventory").container;
  let have = 0;
  for (let i = 0; i < inv.size; i++) if (inv.getItem(i)?.typeId === id) have += inv.getItem(i).amount;
  if (have < n) return false;
  for (let i = 0; i < inv.size && n > 0; i++) {
    const s = inv.getItem(i);
    if (s?.typeId !== id) continue;
    const k = Math.min(n, s.amount);
    n -= k;
    if (s.amount > k) {
      s.amount -= k;
      inv.setItem(i, s);
    } else inv.setItem(i, undefined);
  }
  return true;
}

export function pointAt(span, t) {
  const [a, b] = JSON.parse(span.getDynamicProperty("ends"));
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t - 0.25, z: a.z + (b.z - a.z) * t };
}

// hanging things on a span, taking them down, switching lights (Java HungItemEntity). What hangs as a lantern (Java
// #hangs_as_lantern), a Filament Bulb, glow berries (Java's cave vine) or what dries there (the drying data map).
const hangsAsLantern = (id) => tagItems("nookworks:hangs_as_lantern").has(id);
const isVine = (id) => id === "minecraft:glow_berries";
/** What a lever on its post switches (and a sneak click by hand): a Filament Bulb or a lit lantern of vanilla's. */
export const LIGHTS = { test: (id) => id === "nookworks:filament_bulb" || (hangsAsLantern(id) && id.startsWith("minecraft:")) };
/** The light a hung thing gives where it hangs (Java glow): a bulb 13, a lantern as its block (a soul one 10), glow
 *  berries 14 while the vine's top piece bears; nothing switched off or put out. */
export function glowOf(h) {
  if (isVine(h.id)) return (h.vine?.b ?? 0) & 1 ? GLOW_BERRY_LIGHT : 0;
  if (!LIGHTS.test(h.id) || h.lit === false) return 0;
  return h.id === "nookworks:filament_bulb" ? 13 : h.id === "minecraft:soul_lantern" ? 10 : 15;
}
const GLOW_BERRY_LIGHT = 14;
const cellOf = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const sameCell = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
const hungOf = (span) => {
  try {
    return JSON.parse(span.getDynamicProperty("hung") ?? "[]");
  } catch {
    return [];
  }
};
/** Each place a span's hung things light: [cell, level] (a vine's grown pieces that bear, a block down each). */
export function lightsOf(span, hung = hungOf(span)) {
  const out = [];
  for (const h of hung) {
    const p = pointAt(span, h.t), g = glowOf(h);
    if (g) out.push([cellOf(p), g]);
    if (isVine(h.id))
      for (let i = 1; i < (h.vine?.n ?? 1); i++) if (h.vine.b & (1 << i)) out.push([pieceCell(span, h, i), GLOW_BERRY_LIGHT]);
  }
  return out;
}
const LIGHT_BLOCK = /^minecraft:light_block_(\d+)$/;
/** The cell's light as bright as the brightest hung thing lighting it (two in one cell: the brighter), else gone. */
export function relight(dim, cell) {
  const b = blockAt(dim, cell);
  if (!b) return;
  let best = 0;
  for (const span of dim.getEntities({ families: ["nookworks_span"], location: { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 }, maxDistance: 24 }))
    for (const [c, g] of lightsOf(span)) if (sameCell(c, cell)) best = Math.max(best, g);
  const m = b.typeId.match(LIGHT_BLOCK);
  if (best > 0 && (b.isAir || m) && Number(m?.[1]) !== best) b.setPermutation(BlockPermutation.resolve(`minecraft:light_block_${best}`));
  else if (!best && m) b.setType("minecraft:air");
}
const isSpan = (e) => (e.typeId === "nookworks:rope_span" || e.typeId === "nookworks:chain_span") && !e.getDynamicProperty("belt");
const endsOf = (span) => {
  try {
    return JSON.parse(span.getDynamicProperty("ends") ?? "[]");
  } catch {
    return [];
  }
};
/** What hangs on a span (Java HungItemEntity.hangs): a lantern, a bulb, glow berries, something that dries. */
const hangs = (id) => LIGHTS.test(id) || hangsAsLantern(id) || isVine(id) || !!dataMapLookup(DATA.dataMaps["item/drying"], id);
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  const span = e.target;
  if (!isSpan(span)) return;
  e.cancel = true;
  const player = e.player;
  const s = e.itemStack;
  system.run(
    safe(() => {
      if (!mayBuild(player)) return; // an adventure map's lines stay as they are
      const [a, b] = endsOf(span);
      if (!a || !b) return;
      if (s && SPAN_ITEM[s.typeId]) {
        // a line used on the knot ties at its post (Java RopeKnotEntity.interact)
        const post = blockAt(span.dimension, { x: Math.floor(a.x), y: Math.floor(a.y), z: Math.floor(a.z) });
        if (isPost(post)) tie(player, post, s.typeId);
        return;
      }
      // the point on the span nearest where the player looks
      const eye = player.getHeadLocation(), v = player.getViewDirection();
      let best = 0.5, bd = 1e9;
      for (let i = 1; i < 20; i++) {
        const t = i / 20, q = pointAt(span, t);
        const w = { x: q.x - eye.x, y: q.y - eye.y, z: q.z - eye.z };
        const along = w.x * v.x + w.y * v.y + w.z * v.z;
        const d2 = w.x * w.x + w.y * w.y + w.z * w.z - along * along;
        if (d2 < bd) (bd = d2), (best = t);
      }
      useSpan(player, span, s, best);
    }, "span use")
  );
});

/** A click on the span `t` of the way along with `s` in hand (or none): a vine there tended, something hung, the
 *  nearest thing taken down or switched. False when it did nothing. */
export function useSpan(player, span, s, best) {
  const hung = hungOf(span);
  const touched = [];
  const nearest = () => hung.slice().sort((x, y) => Math.abs(x.t - best) - Math.abs(y.t - best))[0];
  const h0 = hung.length ? nearest() : null;
  const len = Math.max(1, span.getProperty("nookworks:length"));
  const vine = h0 && isVine(h0.id) && Math.abs(h0.t - best) * len < 1 ? h0 : null;
  if (vine && tendVine(player, span, vine, s, vineLooked(span, vine, player.getHeadLocation(), player.getViewDirection()))) touched.push(vine);
  else if (s && hangs(s.typeId)) {
    if (hung.some((h) => Math.abs(h.t - best) < 0.4 / len)) return void refuse(player, "message.nookworks.rope.too_near");
    const h = { t: best, id: s.typeId, at: world.getAbsoluteTime(), lit: true, dried: 0 };
    // glow berries hang as a cave vine set down: one piece, no berries yet, a random age under 25 (Java)
    if (isVine(s.typeId)) h.vine = { n: 1, b: 0, age: Math.floor(Math.random() * 25) };
    hung.push(h);
    consumeHeld(player);
    moment(player, "rope");
    touched.push(h);
  } else if (!s && h0) {
    if (player.isSneaking && LIGHTS.test(h0.id)) h0.lit = !h0.lit;
    else {
      hung.splice(hung.indexOf(h0), 1);
      give(player, takenDown(h0));
    }
    touched.push(h0);
  } else return false;
  span.setDynamicProperty("hung", JSON.stringify(hung));
  // every place the touched ones could light, lit as bright as what still lights it
  for (const h of touched) for (const [c] of lightsOf(span, [{ ...h, lit: true, vine: h.vine && { ...h.vine, b: 31 } }])) relight(span.dimension, c);
  return true;
}

// ---- a span clicked along its length (Java RopeSpans.pick on a click at the air or at a block: RopeHanging): the
//      span entity's own box is only at its first post. The line by Java's radius within the player's reach and nearer
//      than the block looked at; a hung thing (Java: an entity of its own) where it hangs under the line. A bare hand
//      at the air sends no event: there only the first post's box takes it.
const PICK_RADIUS = 0.2, HUNG_RADIUS = 0.3, MAX_SPAN = 16;
const reachOf = (player) => (isCreative(player) ? 5 : 4.5); // Java blockInteractionRange
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
/** The span point the player looks at, { span, t, along, hung } (hung: the thing hanging there, if one), or null. */
export function pickSpan(player, spans) {
  const reach = reachOf(player);
  const eye = player.getHeadLocation(), v = player.getViewDirection();
  let limit = reach;
  try {
    const hit = player.getBlockFromViewDirection({ maxDistance: reach });
    if (hit) {
      const q = { x: hit.block.location.x + hit.faceLocation.x, y: hit.block.location.y + hit.faceLocation.y, z: hit.block.location.z + hit.faceLocation.z };
      limit = Math.sqrt(dot(sub(q, eye), sub(q, eye)));
    }
  } catch {}
  spans ??= player.dimension.getEntities({ families: ["nookworks_span"], location: eye, maxDistance: reach + MAX_SPAN + 1 });
  // a hung thing looked at comes first, as Java's entity under the crosshair takes the click before the line is looked for
  let line = null, thing = null;
  const consider = (span, t, p, radius, hung) => {
    const w = sub(p, eye), d = dot(w, v), was = hung ? thing : line;
    if (d <= 0 || d > limit || dot(w, w) - d * d >= radius * radius || (was && d >= was.along)) return;
    if (hung) thing = { span, t, along: d, hung };
    else line = { span, t, along: d, hung: null };
  };
  for (const span of spans) {
    if (!isSpan(span)) continue;
    const [a, b] = endsOf(span);
    if (!a || !b) continue;
    const steps = Math.max(8, Math.ceil(Math.sqrt(dot(sub(b, a), sub(b, a))) * 8));
    for (let i = 1; i < steps; i++) consider(span, i / steps, lerp(a, b, i / steps), PICK_RADIUS, null);
    for (const h of hungOf(span)) {
      const p = pointAt(span, h.t);
      consider(span, h.t, p, HUNG_RADIUS, h);
      for (let i = 1; isVine(h.id) && i < (h.vine?.n ?? 1); i++) consider(span, h.t, { x: p.x, y: pieceCell(span, h, i).y + 0.5, z: p.z }, HUNG_RADIUS, h);
    }
  }
  return thing ?? line;
}
/** Whether a click picked on a span does something there (read only): something to hang hangs on the line; a vine
 *  is tended, and a hung thing taken down or switched by a bare hand, only where it hangs. */
export function spanTakes(s, pick) {
  if (s && SPAN_ITEM[s.typeId]) return false; // a line ties at a post or its knot
  if (s && hangs(s.typeId)) return true;
  if (!pick.hung) return false;
  if (isVine(pick.hung.id)) return !s || s.typeId === "minecraft:bone_meal" || isShears(s);
  return !s;
}
const lastAlong = new Map(); // player id -> tick: one click is one use, whichever events it comes by
world.afterEvents.playerLeave.subscribe((e) => lastAlong.delete(e.playerId));
function clickAlong(e, player, s) {
  if (!mayBuild(player)) return;
  const pick = pickSpan(player);
  if (!pick || !spanTakes(s, pick)) return;
  e.cancel = true;
  if (lastAlong.get(player.id) === system.currentTick) return;
  lastAlong.set(player.id, system.currentTick);
  const span = pick.span;
  system.run(safe(() => span.isValid && useSpan(player, span, s, pick.t), "span use"));
}
world.beforeEvents.itemUse.subscribe((e) => clickAlong(e, e.source, e.itemStack));
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.isFirstEvent) clickAlong(e, e.player, e.itemStack);
});

const isShears = (s) => !!s && (s.typeId === "minecraft:shears" || tagItems("c:tools/shear").has(s.typeId) || /shears$/.test(s.typeId));
/** The cell of a vine's piece `i`: a block down from the rope each (piece 0 where it hangs). */
const pieceCell = (span, h, i) => {
  const p = pointAt(span, h.t);
  return cellOf({ x: p.x, y: p.y - i, z: p.z });
};
/** Which of a vine's pieces the player looks at: the one whose middle is nearest the line of sight (Java: clicked). */
function vineLooked(span, vine, eye, v) {
  let best = 0, bd = 1e9;
  for (let i = 0; i < (vine.vine?.n ?? 1); i++) {
    const c = pieceCell(span, vine, i), p = pointAt(span, vine.t);
    const w = { x: p.x - eye.x, y: c.y + 0.5 - eye.y, z: p.z - eye.z };
    const along = w.x * v.x + w.y * v.y + w.z * v.z;
    const d2 = w.x * w.x + w.y * w.y + w.z * w.z - along * along;
    if (d2 < bd) (bd = d2), (best = i);
  }
  return best;
}
/** What a hung thing gives back taken down: itself (dried if it has), and a vine's berries, one a bearing piece. */
export function takenDown(h) {
  if (isVine(h.id)) {
    let n = 1;
    for (let i = 0; i < (h.vine?.n ?? 1); i++) if ((h.vine?.b ?? 0) & (1 << i)) n++;
    return new ItemStack(h.id, n);
  }
  return new ItemStack(dried(h) ?? h.id, 1);
}
/** A glow-berry vine tended piece by piece (Java tendVine): an empty hand picks the piece's berries, bone meal gives a
 *  bare piece berries, shears on the tip stop its growing for good (age 25), worn a use. False when it is none of these. */
export function tendVine(player, span, vine, s, piece) {
  const v = vine.vine ?? (vine.vine = { n: 1, b: 0, age: 0 });
  const bears = !!(v.b & (1 << piece));
  const c = pieceCell(span, vine, piece), at = { x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5 };
  if (!s && bears) {
    v.b &= ~(1 << piece);
    span.dimension.spawnItem(new ItemStack("minecraft:glow_berries", 1), at);
    try {
      span.dimension.playSound("pick_berries.cave_vines", at, { volume: 1, pitch: 0.8 + Math.random() * 0.4 });
    } catch {}
    return true;
  }
  if (s?.typeId === "minecraft:bone_meal" && !bears) {
    v.b |= 1 << piece;
    consumeHeld(player);
    try {
      span.dimension.spawnParticle("minecraft:crop_growth_emitter", at);
    } catch {}
    return true;
  }
  if (isShears(s) && piece === v.n - 1 && v.age < 25) {
    v.age = 25;
    try {
      span.dimension.playSound("mob.sheep.shear", at, { volume: 1, pitch: 1 }); // Java block.growing_plant.crop: Bedrock has none
    } catch {}
    wearHeld(player, 1);
    return true;
  }
  return false;
}
/** A random tick of the vine's tip (Java growVine): a piece further down where the block is clear, under 5 pieces and
 *  age 25, bearing berries at 0.11. */
export function growVine(dim, span, h, random = Math.random) {
  const v = h.vine;
  if (!v || v.age >= 25 || v.n >= 5) return false;
  const c = pieceCell(span, h, v.n);
  if (c.y < dim.heightRange.min) return false;
  const b = blockAt(dim, c);
  if (!b || !(b.isAir || LIGHT_BLOCK.test(b.typeId))) return false;
  if (random() < 0.11) v.b |= 1 << v.n;
  v.n++;
  v.age++;
  return true;
}

/** What it dried into, or null (Java dries only in the sun: `dried` counts those ticks; older ones by the clock). */
function dried(h) {
  const v = dataMapLookup(DATA.dataMaps["item/drying"], h.id);
  if (!v) return null;
  const done = h.dried !== undefined ? h.dried >= v.ticks : world.getAbsoluteTime() - h.at >= v.ticks;
  return done ? bedrockId(v.result) : null;
}
/** Out in daylight under the open sky and not rained on (Java inTheSun): the Overworld's day, nothing above it. */
export function inTheSun(dim, p, time = world.getTimeOfDay()) {
  if (dim.id !== "minecraft:overworld") return false; // a fixed sky: never bright outside
  if (time > 12500 && time < 23500) return false;
  try {
    if (String(dim.getWeather?.() ?? "Clear") !== "Clear") return false;
  } catch {}
  try {
    const top = dim.getTopmostBlock({ x: Math.floor(p.x), z: Math.floor(p.z) });
    return !top || top.y < Math.floor(p.y) || top.isAir || LIGHT_BLOCK.test(top.typeId);
  } catch {
    return false; // not loaded there
  }
}

/** A hung light switched or taken away: lit or dark at once as asked, then a tick later (the caller saves what hangs
 *  after) as bright as what lights the place. */
export function setLight(dim, p, on) {
  const c = cellOf(p), b = blockAt(dim, c);
  if (b && on && b.isAir) b.setPermutation(BlockPermutation.resolve("minecraft:light_block_13"));
  else if (b && !on && LIGHT_BLOCK.test(b.typeId)) b.setType("minecraft:air");
  system.run(safe(() => relight(dim, c), "relight"));
}

/** A second of hanging (Java HungItemEntity, every 20 ticks): what dries, dries in the sun and becomes what it dries
 *  into; a glow-berry vine has as many chances of a random tick as the second holds; lights gone come back. */
export function hangASecond(dim, span, random = Math.random, sun = inTheSun) {
  const raw = span.getDynamicProperty("hung");
  if (!raw || raw === "[]") return;
  const hung = hungOf(span);
  let dirty = false;
  // Java's chance a second at its random tick speed 3, here 3 a step of Bedrock's (default 1)
  const speed = 3 * Math.max(0, Number(world.gameRules?.randomTickSpeed ?? 1) || 0);
  for (const h of hung) {
    const v = dataMapLookup(DATA.dataMaps["item/drying"], h.id);
    if (v) {
      if (h.dried === undefined) (h.dried = Math.max(0, world.getAbsoluteTime() - (h.at ?? 0))), (dirty = true); // hung by the clock before
      if (sun(dim, pointAt(span, h.t))) {
        h.dried += 20;
        if (h.dried >= v.ticks) (h.id = bedrockId(v.result)), (h.dried = 0);
        dirty = true;
      }
    }
    if (isVine(h.id) && random() < (20 * speed) / 4096 * 0.1 && growVine(dim, span, h, random)) dirty = true;
  }
  if (dirty) span.setDynamicProperty("hung", JSON.stringify(hung));
  for (const [c, g] of lightsOf(span, hung)) {
    const b = blockAt(dim, c), m = b?.typeId.match(LIGHT_BLOCK);
    if (b && (b.isAir || (m && Number(m[1]) < g))) relight(dim, c);
  }
}
system.runInterval(
  safe(() => {
    for (const dim of ["overworld", "nether", "the_end"].map((d) => world.getDimension(d)))
      for (const span of dim.getEntities({ families: ["nookworks_span"] })) hangASecond(dim, span);
  }, "hung things"),
  20
);

world.afterEvents.entityHitEntity.subscribe(
  safe((e) => {
    const span = e.hitEntity;
    if (span.typeId !== "nookworks:rope_span" && span.typeId !== "nookworks:chain_span") return;
    if (span.getDynamicProperty("belt")) return; // a drive belt comes off at its wheel
    const by = e.damagingEntity;
    if (by?.typeId === "minecraft:player" && !mayBuild(by)) return; // not in adventure (Java RopeKnotEntity.skipAttackInteraction)
    removeSpan(span, by);
  }, "span hit")
);

function removeSpan(span, player) {
  const creative = player && isCreative(player);
  const hung = JSON.parse(span.getDynamicProperty("hung") ?? "[]");
  const lit = lightsOf(span, hung);
  for (const h of hung) if (!creative) span.dimension.spawnItem(takenDown(h), pointAt(span, h.t));
  for (const [c] of lit) system.run(safe(() => relight(span.dimension, c), "relight"));
  if (!creative && span.getDynamicProperty("item")) {
    let n = span.getDynamicProperty("cost") ?? 1;
    while (n > 0) {
      const k = Math.min(64, n);
      span.dimension.spawnItem(new ItemStack(span.getDynamicProperty("item"), k), span.location);
      n -= k;
    }
  }
  span.remove();
}

// a span whose post is gone comes down, snapping (Java RopeKnotEntity.check: SpanMaterial.snapped, 1 / 1 at the middle)
system.runInterval(
  safe(() => {
    for (const dim of ["overworld", "nether", "the_end"].map((d) => world.getDimension(d)))
      for (const span of dim.getEntities({ families: ["nookworks_span"] })) {
        const ends = span.getDynamicProperty("ends");
        if (!ends) continue;
        for (const e of JSON.parse(ends)) {
          const b = blockAt(dim, { x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) });
          if (b && !isPost(b)) {
            const mid = pointAt(span, 0.5), chain = span.typeId === "nookworks:chain_span";
            removeSpan(span);
            if (chain) play(dim, mid, "entity.thin_chain.break", { volume: 1, pitch: 1 });
            else
              try {
                dim.playSound("leashknot.break", mid, { volume: 1, pitch: 1 });
              } catch {}
            break;
          }
        }
      }
  }, "span posts"),
  40
);

// ---- a chain span rattles when someone or something goes through it, once a touch, at most every 10 ticks (Java
//      RopeKnotEntity.feelChains / ChainSway: 0.9, a projectile 0.6, pitch 0.9-1.15, at the nearest point)
const FORGET = 10, COOLDOWN = 10;
const sways = new Map(); // span id -> { touching: Map(entity id -> tick), last }
const sub = (p, q) => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
const dot = (p, q) => p.x * q.x + p.y * q.y + p.z * q.z;
const along = (p, d, s) => ({ x: p.x + d.x * s, y: p.y + d.y * s, z: p.z + d.z * s });
/** The nearest points of segments p0-p1 and q0-q1, and how far apart: [onP, onQ, distance]. */
export function closest(p0, p1, q0, q1) {
  const d1 = sub(p1, p0), d2 = sub(q1, q0), r = sub(p0, q0);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s = 0, t = 0;
  if (a < 1e-12 && e < 1e-12) s = t = 0;
  else if (a < 1e-12) t = Math.min(1, Math.max(0, f / e));
  else {
    const c = dot(d1, r);
    if (e < 1e-12) s = Math.min(1, Math.max(0, -c / a));
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) (t = 0), (s = Math.min(1, Math.max(0, -c / a)));
      else if (t > 1) (t = 1), (s = Math.min(1, Math.max(0, (b - c) / a)));
    }
  }
  const P = along(p0, d1, s), Q = along(q0, d2, t);
  return [P, Q, Math.sqrt(dot(sub(P, Q), sub(P, Q)))];
}
const VEHICLE = /minecart|boat$|^minecraft:chest_boat$/;
/** Whether `e` moving can set a chain swinging (Java ChainSway.moves): a living thing, a projectile, a cart or boat. */
const mover = (e) => {
  if (!e?.isValid || e.typeId.startsWith("nookworks:")) return null;
  if (e.typeId === "minecraft:player" && e.getGameMode?.() === GameMode.Spectator) return null;
  if (e.getComponent("minecraft:projectile")) return "shot";
  return e.getComponent("minecraft:health") || VEHICLE.test(e.typeId) ? "body" : null;
};
/** Where `e` goes through the chain a-b this tick, or null (Java ChainSway.touches: moving; a projectile by its path). */
export function touchAt(a, b, e, kind) {
  const v = e.getVelocity();
  if (v.x * v.x + v.y * v.y + v.z * v.z < 1e-5) return null; // standing in it
  const l = e.location;
  const [onChain, , d] = kind === "shot" ? closest(a, b, sub(l, v), l) : closest(a, b, l, e.getHeadLocation());
  return d < (kind === "shot" ? 0.125 : 0.3) + 1 / 16 ? onChain : null;
}
system.runInterval(
  safe(() => {
    const now = system.currentTick;
    for (const dim of ["overworld", "nether", "the_end"].map((d) => world.getDimension(d)))
      for (const span of dim.getEntities({ type: "nookworks:chain_span" })) {
        const ends = span.getDynamicProperty("ends");
        if (!ends) continue;
        const [a, b] = JSON.parse(ends);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
        const half = Math.sqrt(dot(sub(b, a), sub(b, a))) / 2;
        for (const e of dim.getEntities({ location: mid, maxDistance: half + 3 })) {
          const kind = mover(e);
          const at = kind && touchAt(a, b, e, kind);
          if (!at) continue;
          let s = sways.get(span.id);
          if (!s) sways.set(span.id, (s = { touching: new Map(), last: -99 }));
          const seen = s.touching.get(e.id);
          s.touching.set(e.id, now);
          if (seen !== undefined && now - seen <= FORGET) continue; // the same touch
          if (now - s.last < COOLDOWN) continue;
          s.last = now;
          play(dim, at, "entity.thin_chain.rattle", { volume: kind === "shot" ? 0.6 : 0.9, pitch: 0.9 + Math.random() * 0.25 });
        }
      }
    for (const [id, s] of sways) {
      for (const [k, t] of s.touching) if (now - t > FORGET) s.touching.delete(k);
      if (!s.touching.size && now - s.last > COOLDOWN) sways.delete(id);
    }
  }, "chain rattle"),
  2
);
