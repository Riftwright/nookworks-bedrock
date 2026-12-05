// Printing Press, posters and labels (docs/java_spec.md §2, §15; Java's poster/*).
// A poster is an item per design; used on a wall it hangs a poster entity of its size where Java's PosterItem hangs
// one, as a painting: centred on the block in front of the face, an even width or height straddling a block line to
// the right and up; only where the wall behind holds all of it, no block fills its place and no other picture lies
// there. Hit it, shoot it or blow it up to take it down. Labels hang a small plaque that shows the label item's name
// (rename it at an anvil).
import { world, system, ItemStack } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { defineMachine, useEnergy, putOut } from "../lib/machine.js";
import { TICK, handlers, itemTaps } from "../lib/blocks.js";
import { DATA } from "../generated/data.js";
import { takeFromSlot } from "../lib/inv.js";
import { held, consumeHeld, isCreative, tr, safe, blockAt, isSolidBlock, give } from "../lib/util.js";
import { setting } from "./settings.js";
import { moment } from "../lib/moments.js";
import { isAdventure } from "./decor.js";
import { fullCube } from "./toolkit.js";
import { isTied } from "./tied_loads.js";

const P = DATA.posterIndex;
const INKS = ["minecraft:cyan_dye", "minecraft:magenta_dye", "minecraft:yellow_dye", "minecraft:black_dye"];
// Fine Paper only (Java PrintingPressBlockEntity.accepts): vanilla paper is not taken
const PAPER = "nookworks:fine_paper";
/** The ink a copy of `design` takes from each ink slot (1..4): a design's own list (Java PosterVariant.inks, item ids),
 * else one of each process ink; null for a design naming an ink the press has no slot for (it can't be printed here). */
export function inkNeed(design) {
  const inks = design === "label" ? null : P[design]?.inks;
  if (!Array.isArray(inks) || !inks.length) return { 1: 1, 2: 1, 3: 1, 4: 1 };
  const out = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const id of inks) {
    const slot = INKS.indexOf(String(id)) + 1;
    if (!slot) return null;
    out[slot]++;
  }
  return out;
}

defineMachine("printing_press", {
  slots: 6, inputs: [0, 1, 2, 3, 4], outputs: [5], energy: { cap: 10000, in: true },
  progressMax: () => 60,
  sound: "block.printing_press.run", // Java's workSound while it runs
  accepts: (d, p, i) => (i === 0 ? p.id === PAPER : p.id === INKS[i - 1]),
  lines: ({ d }) => [d.job ? { rawtext: [tr("gui.nookworks.printing_press.printing", Math.floor(((d.progress ?? 0) * 100) / 60)), { text: " " }, d.job === "label" ? tr("item.nookworks.label") : tr(`poster.nookworks.${d.job}`)] } : tr("gui.nookworks.printing_press.none")],
  buttons: [
    { label: { rawtext: [tr("gui.nookworks.printing_press.print"), { text: "…" }] }, run: ({ block, player, d }) => system.run(() => pick(block, player, d)) },
    { label: { rawtext: [tr("gui.nookworks.printing_press.stop")] }, when: ({ d }) => !!d.job, run: ({ d }) => ((d.job = null), (d.progress = 0)) },
  ],
  work({ d }) {
    if (!d.job) return "idle";
    const need = inkNeed(d.job);
    // a job short of paper or ink is dropped, not kept waiting (Java); vanilla paper left in from before is no paper
    if (!need || d.slots[0]?.id !== PAPER || [1, 2, 3, 4].some((i) => need[i] && (d.slots[i]?.n ?? 0) < need[i])) {
      d.job = null;
      d.progress = 0;
      return "idle";
    }
    const out = d.job === "label" ? { id: "nookworks:label", n: 8 } : { id: `nookworks:poster_${d.job}`, n: 1 };
    if (d.slots[5] && (d.slots[5].id !== out.id || d.slots[5].n + out.n > 16)) return "blocked";
    if (!useEnergy(d, Math.ceil(20 * setting("machineEnergy")) * TICK)) return "no_power";
    d.progress += TICK;
    if (d.progress >= 60) {
      d.progress = 0;
      takeFromSlot(d.slots, 0, 1);
      for (const i of [1, 2, 3, 4]) if (need[i]) takeFromSlot(d.slots, i, need[i]);
      putOut(d, 5, out);
      d.job = null; // one copy per Print, as in Java
    }
    return "running";
  },
});

async function pick(block, player, d) {
  const names = Object.keys(P).sort((a, b) => P[a].w * P[a].h - P[b].w * P[b].h || (a < b ? -1 : 1));
  const f = new ActionFormData().title({ rawtext: [tr("block.nookworks.printing_press")] });
  f.button({ rawtext: [tr("item.nookworks.label"), { text: " x8" }] });
  for (const n of names) f.button({ rawtext: [tr(`poster.nookworks.${n}`), { text: `  §8${P[n].w}×${P[n].h}` }] }, `textures/nookworks/poster/${n}`);
  const r = await f.show(player);
  if (r.canceled || r.selection === undefined) return;
  d.job = r.selection === 0 ? "label" : names[r.selection - 1];
  d.progress = 0;
}

// ---- hanging (Java's PosterItem#useOn and HangingEntity#survives)
const FACE_YAW = { North: 180, South: 0, East: 270, West: 90 };
const YAW_FACE = { 180: "North", 0: "South", 270: "East", 90: "West" };
const FACE_OFF = { North: [0, 0, -1], South: [0, 0, 1], East: [1, 0, 0], West: [-1, 0, 0] };
// to the right of someone facing the wall (Java's direction.getCounterClockWise())
const FACE_RIGHT = { North: [-1, 0, 0], South: [1, 0, 0], East: [0, 0, -1], West: [0, 0, 1] };
const HUNG = /^nookworks:(poster_\d+x\d+|label)$/;
const DIMS = ["overworld", "nether", "the_end"];

/** A hung thing's size in blocks: a poster's from its entity type, a label's plaque. */
function sizeOf(typeId) {
  const m = /poster_(\d+)x(\d+)$/.exec(typeId);
  return m ? [+m[1], +m[2]] : [0.5, 0.375];
}
/** The face of the wall it hangs on (kept since 1.11; before, read from how it is turned). */
export function faceOf(ent) {
  return ent.getDynamicProperty("face") ?? YAW_FACE[(((Math.round(ent.getRotation().y / 90) * 90) % 360) + 360) % 360];
}
/** Where a poster w x h goes on `face` of `block`: the middle of its bottom edge, 0.03 out from the wall. */
export function hangAt(block, face, w, h) {
  const c = block.center(), o = FACE_OFF[face], r = FACE_RIGHT[face];
  const even = w % 2 ? 0 : 0.5;
  return { x: c.x + o[0] * 0.53 + r[0] * even, y: block.location.y - Math.floor((h - 1) / 2), z: c.z + o[2] * 0.53 + r[2] * even };
}
/** The blocks behind a picture w x h whose bottom middle is at `loc` on `face` (its wall), and the blocks it lies in. */
export function cellsOf(loc, w, h, face) {
  const o = FACE_OFF[face], n = o[0] ? "x" : "z", a = o[0] ? "z" : "x", out = o[0] || o[2];
  const wall = Math.round(loc[n] - out * 0.03) - (out > 0 ? 1 : 0);
  const back = [], front = [];
  for (let i = Math.floor(loc[a] - w / 2 + 1e-3); i < Math.ceil(loc[a] + w / 2 - 1e-3); i++)
    for (let y = Math.floor(loc.y + 1e-3); y < Math.ceil(loc.y + h - 1e-3); y++) {
      back.push({ [a]: i, y, [n]: wall });
      front.push({ [a]: i, y, [n]: wall + out });
    }
  return { back, front };
}
/** Java's survives(), for the blocks: the wall behind holds it everywhere (anything solid; a repeater or comparator
 * too) and no whole block lies where it does. Null: not all of it is loaded. */
export function wallHolds(dim, loc, w, h, face) {
  const { back, front } = cellsOf(loc, w, h, face);
  for (const p of back) {
    const b = blockAt(dim, p);
    if (!b) return null;
    if (!isSolidBlock(b)) return false;
  }
  for (const p of front) {
    const b = blockAt(dim, p);
    if (!b) return null;
    if (fullCube(b)) return false;
  }
  return true;
}
/** Java's canCoexist: no poster or label on the same face overlaps where one w x h would hang. */
function crowded(dim, loc, w, h, face) {
  const n = FACE_OFF[face][0] ? "x" : "z", a = n === "x" ? "z" : "x";
  for (const e of dim.getEntities({ location: { x: loc.x, y: loc.y + h / 2, z: loc.z }, maxDistance: 8 })) {
    if (!HUNG.test(e.typeId) || faceOf(e) !== face) continue;
    const l = e.location, [ew, eh] = sizeOf(e.typeId);
    if (Math.abs(l[n] - loc[n]) > 0.1) continue;
    if (l[a] - ew / 2 < loc[a] + w / 2 - 1e-3 && loc[a] - w / 2 < l[a] + ew / 2 - 1e-3 && l.y < loc.y + h - 1e-3 && loc.y < l.y + eh - 1e-3) return true;
  }
  return false;
}
/** Hangs the poster `info` (DATA.posterIndex) on `face` of `block` if it fits there: the entity, or null. */
export function hangPoster(block, face, info) {
  const dim = block.dimension, pos = hangAt(block, face, info.w, info.h);
  if (wallHolds(dim, pos, info.w, info.h, face) !== true || crowded(dim, pos, info.w, info.h, face)) return null;
  const ent = dim.spawnEntity(info.entity, pos);
  ent.setProperty("nookworks:design", info.design);
  ent.setRotation({ x: 0, y: FACE_YAW[face] });
  ent.setDynamicProperty("face", face);
  ent.setDynamicProperty("wall", JSON.stringify(block.location));
  return ent;
}

// what takes the click itself (as in Java the block's use comes before the item's, unless sneaking): our blocks with a
// tap, and vanilla's that open, switch or are used
const USES = /door|fence_gate|button|lever|chest|barrel|shulker_box|furnace|smoker|hopper|dispenser|dropper|brewing_stand|beacon|crafter|crafting_table|anvil|enchanting_table|loom|stonecutter|grindstone|cartography_table|smithing_table|lectern|^minecraft:bell$|noteblock|jukebox|repeater|comparator|daylight_detector|bed$|cake$|sign$|chiseled_bookshelf|command_block|structure_block|respawn_anchor|dragon_egg/;
export const usesClick = (t) => (t.startsWith("nookworks:") ? !!handlers.get(t)?.interact && !itemTaps.has(t) : USES.test(t) && !/iron_(trap)?door$/.test(t));

world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!e.isFirstEvent || !s || !FACE_YAW.hasOwnProperty(e.blockFace)) return;
  const isPoster = s.typeId.startsWith("nookworks:poster_");
  const isLabel = s.typeId === "nookworks:label";
  if (!isPoster && !isLabel) return;
  const { block, player, blockFace } = e;
  // Java: a player who may not build hangs nothing; a block that uses the click keeps it
  if (isAdventure(player) || isTied(block) || (!player.isSneaking && usesClick(block.typeId))) return; // tied: a load, not a wall
  e.cancel = true;
  const typeId = s.typeId;
  const fl = e.faceLocation;
  system.run(
    safe(() => {
      if (!player.isValid || !block.isValid) return;
      const h = held(player);
      if (h?.typeId !== typeId) return; // the hand changed since the click
      let ent;
      if (isPoster) {
        const info = P[typeId.slice("nookworks:poster_".length)];
        if (!info || !(ent = hangPoster(block, blockFace, info))) return;
        moment(player, "poster");
      } else {
        // a label sits where it was clicked (sneak: centred on the face)
        const o = FACE_OFF[blockFace], c = block.center(), l = block.location;
        // faceLocation comes relative to the block (taken as in the world if it isn't)
        const hit = fl && ([fl.x, fl.y, fl.z].every((v) => v >= -0.01 && v <= 1.01) ? { x: l.x + fl.x, y: l.y + fl.y, z: l.z + fl.z } : fl);
        const at = player.isSneaking || !hit ? { x: c.x, y: l.y + 0.31, z: c.z } : { x: hit.x, y: hit.y - 0.19, z: hit.z };
        ent = block.dimension.spawnEntity("nookworks:label", { x: o[0] ? c.x + o[0] * 0.505 : at.x, y: at.y, z: o[2] ? c.z + o[2] * 0.505 : at.z });
        if (h.nameTag) ent.nameTag = h.nameTag;
        ent.setRotation({ x: 0, y: FACE_YAW[blockFace] });
        ent.setDynamicProperty("wall", JSON.stringify(block.location));
      }
      ent.setDynamicProperty("item", typeId);
      if (h.nameTag) ent.setDynamicProperty("name", h.nameTag);
      consumeHeld(player);
      block.dimension.playSound("block.itemframe.place", ent.location, { pitch: 1.2 });
    }, "hang")
  );
});

// ---- frames (Java's poster.PictureFrames): an item frame used on a poster frames it, one whatever its size; a frame of
//      another kind takes the old one's place (the old one dropped); sneaking with an empty hand takes it off
// in the order of the posters' nookworks:frame property (tools/convert_posters.py FRAMES)
export const FRAMES = ["minecraft:frame", "minecraft:glow_frame", "nookworks:dark_oak_item_frame", "nookworks:dark_oak_glow_item_frame",
  "nookworks:brass_item_frame", "nookworks:brass_glow_item_frame"];
const POSTER = /^nookworks:poster_\d+x\d+$/;
/** Frames the poster with a frame item (null: unframed). */
export function setFrame(ent, id) {
  ent.setProperty("nookworks:frame", id ? FRAMES.indexOf(id) + 1 : 0);
  ent.setDynamicProperty("frame", id ?? undefined);
}
export const frameOf = (ent) => ent.getDynamicProperty("frame") ?? null;
/** What a click with `stack` (sneaking or not) does to a poster's frame: a plan, or null (not for frames). The plan
 * runs a tick later: it reads the frame and the hand again then, so two clicks in one tick take one frame off once. */
export function framePlan(ent, player, stack, sneaking) {
  const creative = !!player && isCreative(player);
  if (stack && FRAMES.includes(stack.typeId) && stack.typeId !== frameOf(ent)) {
    const id = stack.typeId;
    return () => {
      const current = frameOf(ent);
      if (current === id) return;
      if (player && !creative) {
        if (held(player)?.typeId !== id) return; // the hand changed since the click
        consumeHeld(player);
      }
      if (current && !creative) ent.dimension.spawnItem(new ItemStack(current, 1), ent.location);
      setFrame(ent, id);
      ent.dimension.playSound("block.itemframe.place", ent.location);
    };
  }
  if (!stack && sneaking && frameOf(ent)) {
    return () => {
      const current = frameOf(ent);
      if (!current) return;
      setFrame(ent, null);
      if (player && !creative) give(player, new ItemStack(current, 1));
      ent.dimension.playSound("block.itemframe.remove_item", ent.location);
    };
  }
  return null;
}
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  if (!POSTER.test(e.target.typeId) || isAdventure(e.player)) return; // Java: only a player who may build
  const plan = framePlan(e.target, e.player, e.itemStack, e.player.isSneaking);
  if (!plan) return;
  e.cancel = true;
  system.run(safe(() => e.target.isValid && plan(), "poster frame"));
});

const rule = (name) => {
  try {
    return world.gameRules[name] !== false;
  } catch {
    return true;
  }
};
/** Takes it down (Java's dropItem): with entity drops on, the break sound and its item and frame, unless a player in
 * creative did it. */
export function takeDown(ent, by) {
  if (rule("doEntityDrops")) {
    if (!(by?.typeId === "minecraft:player" && isCreative(by))) {
      const item = ent.getDynamicProperty("item");
      if (item) {
        const s = new ItemStack(item, 1);
        const n = ent.getDynamicProperty("name");
        if (n) s.nameTag = n;
        ent.dimension.spawnItem(s, ent.location);
      }
      const frame = frameOf(ent);
      if (frame) ent.dimension.spawnItem(new ItemStack(frame, 1), ent.location);
    }
    ent.dimension.playSound("block.itemframe.break", ent.location, { pitch: 1.2 });
  }
  ent.remove();
}
/** Java's hurtServer: whatever hurts it takes it down, but not a mob with mob griefing off. */
export function knock(ent, by) {
  if (!ent?.isValid || !HUNG.test(ent.typeId)) return;
  let mob = false;
  try {
    mob = !!by && by.typeId !== "minecraft:player" && by.matches({ families: ["mob"] });
  } catch {}
  if (mob && !rule("mobGriefing")) return;
  takeDown(ent, by);
}
world.afterEvents.entityHitEntity.subscribe(safe((e) => knock(e.hitEntity, e.damagingEntity), "poster hit"));
// shot (the shooter is who did it), or blown up (the poster's damage sensor sends nookworks:blown_down)
world.afterEvents.projectileHitEntity?.subscribe(safe((e) => knock(e.getEntityHit()?.entity, e.source), "poster shot"));
const blown = safe((e) => e.eventId === "nookworks:blown_down" && knock(e.entity), "poster blown");
try {
  world.afterEvents.dataDrivenEntityTrigger.subscribe(blown, { eventTypes: ["nookworks:blown_down"] });
} catch {
  world.afterEvents.dataDrivenEntityTrigger?.subscribe(blown);
}

/** Java's check every hundred ticks: a poster whose wall no longer holds it (or with a block put in its place) falls.
 * One hung before 1.11 and a label: the block it was stuck to. */
export function checkWall(ent) {
  const face = ent.getDynamicProperty("face");
  if (face && ent.typeId !== "nookworks:label") {
    const [w, h] = sizeOf(ent.typeId);
    if (wallHolds(ent.dimension, ent.location, w, h, face) === false) takeDown(ent);
    return;
  }
  const at = ent.getDynamicProperty("wall");
  const b = at && blockAt(ent.dimension, JSON.parse(at));
  if (b && !isSolidBlock(b)) takeDown(ent);
}
system.runInterval(
  safe(() => {
    for (const dim of DIMS.map((d) => world.getDimension(d))) {
      for (const ent of dim.getEntities({ families: ["nookworks_poster"] })) checkWall(ent);
      for (const ent of dim.getEntities({ type: "nookworks:label" })) checkWall(ent);
    }
  }, "poster walls"),
  40
);
