// Lode Pearl (Java pearl/LodePearlItem, LodePearls, ThrownLodePearl, LodestoneNames).
// An ender pearl used on a lodestone is bound to it, one a click; thrown, it takes its thrower to that lodestone in
// any dimension, set down on top of it or beside it as a respawn anchor would. Stand-in for the flight: the trip
// is made 10 ticks after the throw, wherever the pearl would have landed. Lodestones are named after where they stand
// ("Plains", "Plains 2") or by their anvil name; an empty-handed click renames one.
import { world, system, ItemStack, GameMode, EquipmentSlot } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { held, setHeld, isCreative, give, safe, blockAt, tr, actionbar, isSolidBlock, posKey } from "../lib/util.js";
import { onAnyPlace, onAnyBreak } from "../lib/blocks.js";
import { anchored } from "./decor.js";
import { moment } from "../lib/moments.js";
import { loadAround } from "../lib/area.js";
import { getBig, setBig } from "../lib/store.js";
import { play } from "../lib/sound.js";

const PEARL = "nookworks:lode_pearl";
const LODESTONE = "minecraft:lodestone";
const FLIGHT = 10;

// ---- the binding: the lodestone a pearl is bound to, kept on the stack
export function target(stack) {
  try {
    const raw = stack?.getDynamicProperty("target");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const DIM_KEY = { "minecraft:overworld": "overworld", "minecraft:nether": "the_nether", "minecraft:the_end": "the_end" };
/** "the Overworld" as the pearl's line says it */
export function dimName(dimId) {
  const k = DIM_KEY[dimId] ?? DIM_KEY["minecraft:" + dimId];
  return k ? { translate: `item.nookworks.lode_pearl.dimension.${k}` } : { text: dimId };
}

/** A Lode Pearl bound to the lodestone at t {dim, x, y, z}; its line says where (the lodestone's name as it is now). */
export function boundPearl(t) {
  const s = new ItemStack(PEARL, 1);
  s.setDynamicProperty("target", JSON.stringify(t));
  const name = nameOf(t);
  const at = [{ text: String(t.x) }, { text: String(t.y) }, { text: String(t.z) }, dimName(t.dim)];
  try {
    s.setLore([{ rawtext: [{ text: "§r§7" }, name ? tr("item.nookworks.lode_pearl.bound_named", ...at, name) : tr("item.nookworks.lode_pearl.bound", ...at)] }]);
  } catch {
    s.setLore([`§7${t.x}, ${t.y}, ${t.z}`]);
  }
  return s;
}

const mayBuild = (player) => {
  try {
    const m = player.getGameMode();
    return m !== GameMode.Spectator && m !== GameMode.Adventure && m !== "spectator" && m !== "adventure";
  } catch {
    return true;
  }
};

// a pearl used on a lodestone: bound there (an ender pearl, one a click; a Lode Pearl bound elsewhere, bound here)
// an empty hand: the box to rename it
const KEPT_IN_OFFHAND = /^minecraft:(shield|totem_of_undying|empty_map|filled_map|map|clock|spyglass)$/;
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.block.typeId !== LODESTONE) return;
  const { player, block } = e;
  const id = e.itemStack?.typeId;
  if (!id) {
    if (!mayBuild(player)) return;
    e.cancel = true;
    system.run(() => {
      const off = player.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Offhand);
      if (off && !KEPT_IN_OFFHAND.test(off.typeId)) return;
      renameBox(player, block);
    });
    return;
  }
  if (id !== "minecraft:ender_pearl" && id !== PEARL) return;
  if (!mayBuild(player)) return;
  e.cancel = true;
  system.run(
    safe(() => {
      const here = { dim: block.dimension.id, x: block.location.x, y: block.location.y, z: block.location.z };
      const h = held(player);
      if (!h || (h.typeId !== "minecraft:ender_pearl" && h.typeId !== PEARL)) return;
      const t = target(h);
      if (t && t.dim === here.dim && t.x === here.x && t.y === here.y && t.z === here.z) return; // bound here already
      ensureName(block);
      const bound = boundPearl(here);
      if (isCreative(player)) give(player, bound); // Java's consume takes nothing in creative: the pearl stays in hand
      else if (h.amount > 1) {
        h.amount--;
        setHeld(player, h);
        give(player, bound);
      } else setHeld(player, bound);
      block.dimension.playSound("lodestone_compass.link_compass_to_lodestone", block.center(), { volume: 1, pitch: 1 });
      actionbar(player, tr("message.nookworks.lode_pearl.bound", nameOf(here) ?? { translate: "tile.lodestone.name" }));
    }, "bind pearl")
  );
});

// ---- the throw
world.beforeEvents.itemUse.subscribe((e) => {
  if (e.itemStack?.typeId !== PEARL || target(e.itemStack)) return;
  e.cancel = true; // not bound: not thrown
  const p = e.source;
  system.run(() => actionbar(p, tr("item.nookworks.lode_pearl.unbound")));
});
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    const s = e.itemStack;
    if (s?.typeId !== PEARL) return;
    const t = target(s);
    if (!t) return;
    const player = e.source;
    const pearl = s.clone();
    pearl.amount = 1;
    player.dimension.playSound("random.bow", player.location, { volume: 0.5, pitch: 0.4 / (Math.random() * 0.4 + 0.8) });
    if (!isCreative(player)) {
      const h = held(player);
      if (h?.typeId === PEARL) {
        if (h.amount > 1) {
          h.amount--;
          setHeld(player, h);
        } else setHeld(player, undefined);
      }
    }
    const from = { dim: player.dimension, loc: { ...player.location } };
    system.runTimeout(() => arrive(player, pearl, from), FLIGHT);
  }, "lode pearl")
);

/** The pearl has landed: the trip, or the pearl back (still bound, or a plain ender pearl when its lodestone is gone). */
async function arrive(player, pearl, from) {
  if (!player.isValid) {
    try {
      from.dim.spawnItem(pearl, from.loc); // its thrower left meanwhile: it lies where it fell, still bound
    } catch {}
    return;
  }
  let trip;
  try {
    trip = await send(player, pearl);
  } catch (err) {
    console.warn("[nookworks] lode pearl: " + err);
    trip = "refused";
  }
  if (trip === "home" || !player.isValid) return;
  actionbar(player, tr(`item.nookworks.lode_pearl.${trip}`));
  const keeps = trip === "refused" || trip === "no_room" || trip === "anchored" || trip === "beyond_border";
  const back = keeps ? pearl : new ItemStack("minecraft:ender_pearl", 1);
  const inv = player.getComponent("minecraft:inventory")?.container;
  const rest = inv ? inv.addItem(back) : back;
  if (rest) {
    try {
      player.dimension.spawnItem(rest, player.location);
    } catch {}
  }
}

/** Java ThrownLodePearl.send: "home" or why not (unbound, no_lodestone, no_room, anchored, refused). */
export async function send(player, pearl) {
  const t = target(pearl);
  if (!t) return "unbound";
  let there;
  try {
    there = world.getDimension(t.dim);
  } catch {
    return "no_lodestone";
  }
  const pos = { x: t.x, y: t.y, z: t.z };
  // Java loads the chunk to look; not loaded here, the lodestone is not known gone: no fault of the pearl's, it stays bound
  if (!(await loadAround(there, pos, 1))) return "refused";
  if (!player.isValid) return "refused";
  const lode = blockAt(there, pos);
  if (lode?.typeId !== LODESTONE) {
    forget(there, pos);
    return "no_lodestone";
  }
  const spot = standingSpot(there, pos);
  if (!spot) return "no_room";
  if (anchored(player.dimension.id, player.location) || anchored(there.id, spot)) {
    warpStopped(player);
    return "anchored";
  }
  const fromDim = player.dimension, fromLoc = { ...player.location };
  try {
    player.teleport(spot, { dimension: there, keepVelocity: false });
  } catch {
    return "refused";
  }
  try {
    player.clearVelocity();
  } catch {}
  try {
    fromDim.playSound("mob.endermen.portal", fromLoc, { volume: 1, pitch: 1 });
    there.playSound("mob.endermen.portal", { x: pos.x + 0.5, y: pos.y + 1.5, z: pos.z + 0.5 }, { volume: 1, pitch: 1 });
  } catch {}
  sparkle(there, spot, 24);
  moment(player, "lode_pearl");
  return "home";
}

/** Java WarpAnchors.stopped: a puff, the anchor's sound, its line. */
function warpStopped(player) {
  sparkle(player.dimension, player.location, 12);
  play(player.dimension, player.location, "block.warp_anchor.stop", { volume: 0.35, pitch: 1.8 });
}

export function sparkle(dim, at, n) {
  for (let i = 0; i < n; i++) {
    try {
      dim.spawnParticle("minecraft:portal_reverse_particle", { x: at.x + (Math.random() - 0.5) * 0.6, y: at.y + 0.4 + Math.random() * 1.2, z: at.z + (Math.random() - 0.5) * 0.6 });
    } catch {
      return;
    }
  }
}

// ---- where to stand: on top of the lodestone, else round it as a respawn anchor sets you down
// Java Elevators.harmful: fire, lava, portals, sweet berry bush, wither rose, powder snow, cobweb
const HARMFUL = /^minecraft:(fire|soul_fire|lava|flowing_lava|portal|end_portal|end_gateway|sweet_berry_bush|wither_rose|powder_snow|web)$/;
const DANGER_FLOOR = /^minecraft:(magma|campfire|soul_campfire|lava|flowing_lava|fire|soul_fire|cactus|sweet_berry_bush|wither_rose|powder_snow)$/;
export const harmful = (b) => !!b && HARMFUL.test(b.typeId);
const open = (b) => !!b && !isSolidBlock(b) && !b.isLiquid;

function fits(dim, c, safe) {
  const a = blockAt(dim, c), b = blockAt(dim, { x: c.x, y: c.y + 1, z: c.z }), below = blockAt(dim, { x: c.x, y: c.y - 1, z: c.z });
  if (!open(a) || !open(b) || !below || !isSolidBlock(below)) return false;
  if (safe && (harmful(a) || harmful(b) || DANGER_FLOOR.test(below.typeId))) return false;
  return true;
}

// RespawnAnchorBlock: the 8 round it, the 8 a block down, the 8 a block up, then straight up; safe spots first
const RING = [[0, -1], [-1, 0], [0, 1], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];
const OFFSETS = [...RING.map(([x, z]) => [x, 0, z]), ...RING.map(([x, z]) => [x, -1, z]), ...RING.map(([x, z]) => [x, 1, z]), [0, 1, 0]];

export function standingSpot(dim, pos) {
  const up1 = blockAt(dim, { x: pos.x, y: pos.y + 1, z: pos.z }), up2 = blockAt(dim, { x: pos.x, y: pos.y + 2, z: pos.z });
  if (open(up1) && open(up2) && !harmful(up1) && !harmful(up2)) return { x: pos.x + 0.5, y: pos.y + 1, z: pos.z + 0.5 };
  for (const safe of [true, false])
    for (const [dx, dy, dz] of OFFSETS) {
      const c = { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz };
      if (fits(dim, c, safe)) return { x: c.x + 0.5, y: c.y, z: c.z + 0.5 };
    }
  return null;
}

// ---- lodestones' names (world property "lodestones": key -> {c: custom text} or {b: biome, n: number})
// Bedrock's biome ids, as Java names them (biome.minecraft.<path>, in the pack's lang)
const BIOME = {
  plains: "plains", sunflower_plains: "sunflower_plains", ice_plains: "snowy_plains", ice_plains_spikes: "ice_spikes", desert: "desert",
  desert_hills: "desert", desert_mutated: "desert", swampland: "swamp", swampland_mutated: "swamp", mangrove_swamp: "mangrove_swamp",
  forest: "forest", forest_hills: "forest", flower_forest: "flower_forest", birch_forest: "birch_forest", birch_forest_hills: "birch_forest",
  birch_forest_mutated: "old_growth_birch_forest", birch_forest_hills_mutated: "old_growth_birch_forest", roofed_forest: "dark_forest",
  roofed_forest_mutated: "dark_forest", mega_taiga: "old_growth_pine_taiga", mega_taiga_hills: "old_growth_pine_taiga",
  redwood_taiga_mutated: "old_growth_spruce_taiga", redwood_taiga_hills_mutated: "old_growth_spruce_taiga", taiga: "taiga", taiga_hills: "taiga",
  taiga_mutated: "taiga", cold_taiga: "snowy_taiga", cold_taiga_hills: "snowy_taiga", cold_taiga_mutated: "snowy_taiga", savanna: "savanna",
  savanna_plateau: "savanna_plateau", savanna_mutated: "windswept_savanna", savanna_plateau_mutated: "windswept_savanna",
  extreme_hills: "windswept_hills", extreme_hills_edge: "windswept_hills", extreme_hills_mutated: "windswept_gravelly_hills",
  extreme_hills_plus_trees: "windswept_forest", extreme_hills_plus_trees_mutated: "windswept_gravelly_hills", jungle: "jungle",
  jungle_hills: "jungle", jungle_mutated: "jungle", jungle_edge: "sparse_jungle", jungle_edge_mutated: "sparse_jungle",
  bamboo_jungle: "bamboo_jungle", bamboo_jungle_hills: "bamboo_jungle", mesa: "badlands", mesa_bryce: "eroded_badlands",
  mesa_plateau: "badlands", mesa_plateau_mutated: "badlands", mesa_plateau_stone: "wooded_badlands", mesa_plateau_stone_mutated: "wooded_badlands",
  meadow: "meadow", cherry_grove: "cherry_grove", pale_garden: "pale_garden", grove: "grove", snowy_slopes: "snowy_slopes",
  frozen_peaks: "frozen_peaks", jagged_peaks: "jagged_peaks", stony_peaks: "stony_peaks", river: "river", frozen_river: "frozen_river",
  beach: "beach", cold_beach: "snowy_beach", stone_beach: "stony_shore", ocean: "ocean", deep_ocean: "deep_ocean", warm_ocean: "warm_ocean",
  deep_warm_ocean: "warm_ocean", lukewarm_ocean: "lukewarm_ocean", deep_lukewarm_ocean: "deep_lukewarm_ocean", cold_ocean: "cold_ocean",
  deep_cold_ocean: "deep_cold_ocean", frozen_ocean: "frozen_ocean", deep_frozen_ocean: "deep_frozen_ocean", legacy_frozen_ocean: "frozen_ocean",
  mushroom_island: "mushroom_fields", mushroom_island_shore: "mushroom_fields", dripstone_caves: "dripstone_caves", lush_caves: "lush_caves",
  deep_dark: "deep_dark", hell: "nether_wastes", crimson_forest: "crimson_forest", warped_forest: "warped_forest",
  soulsand_valley: "soul_sand_valley", basalt_deltas: "basalt_deltas", the_end: "the_end",
};

let names = null;
function table() {
  if (!names)
    try {
      names = JSON.parse(getBig("lodestones") ?? "{}");
    } catch {
      names = {};
    }
  return names;
}
const saveNames = () => setBig("lodestones", JSON.stringify(names)); // past one property's 32767 characters too
const keyOf = (dimId, p) => posKey(dimId, p);

function render(e) {
  if (!e) return null;
  if (e.c) return { text: e.c };
  const place = e.b ? { translate: `biome.minecraft.${e.b}` } : { translate: "tile.lodestone.name" };
  return e.n > 1 ? tr("lodestone.nookworks.numbered", place, e.n) : place;
}

/** The lodestone at t {dim, x, y, z}'s name as a raw message, or null for one never named. */
export function nameOf(t) {
  return render(table()[keyOf(t.dim, t)]);
}

function biomeOf(block) {
  try {
    const id = block.dimension.getBiome(block.location)?.id ?? "";
    return BIOME[id.replace("minecraft:", "")] ?? null;
  } catch {
    return null;
  }
}

/** Named after where it stands: the biome's own name for the first, then the lowest number no other lodestone has. */
function autoName(block, except) {
  const b = biomeOf(block);
  const taken = new Set();
  for (const [k, e] of Object.entries(table())) if (!e.c && k !== except && (e.b ?? null) === b) taken.add(e.n ?? 1);
  let n = 1;
  while (taken.has(n)) n++;
  return { b, n };
}

export function ensureName(block) {
  const k = keyOf(block.dimension.id, block.location);
  if (!table()[k]) {
    names[k] = autoName(block, k);
    saveNames();
  }
  return render(names[k]);
}

function forget(dim, p) {
  const k = keyOf(dim.id ?? dim, p);
  if (table()[k]) {
    delete names[k];
    saveNames();
  }
}

onAnyPlace(({ block, player }) => {
  if (block.typeId !== LODESTONE) return;
  const given = player ? held(player)?.nameTag : undefined; // the name it was given at an anvil
  const k = keyOf(block.dimension.id, block.location);
  table()[k] = given ? { c: given.slice(0, 50) } : autoName(block, k);
  saveNames();
});
onAnyBreak(({ block, dim, typeId }) => {
  if (typeId === LODESTONE) forget(dim, block.location);
});

async function renameBox(player, block) {
  const k = keyOf(block.dimension.id, block.location);
  ensureName(block);
  const cur = table()[k];
  const r = await new ModalFormData()
    .title({ rawtext: [{ translate: "gui.nookworks.lodestone_name.title" }] })
    .textField({ rawtext: [{ translate: "gui.nookworks.lodestone_name.hint" }] }, { rawtext: [render(cur)] }, { defaultValue: cur?.c ?? "" })
    .show(player);
  if (r.canceled || !r.formValues) return;
  if (!block.isValid || block.typeId !== LODESTONE) return;
  const text = String(r.formValues[0] ?? "").replace(/§./g, "").trim().slice(0, 50);
  const had = table()[k];
  const next = text ? { c: text } : had && !had.c ? had : autoName(block, k);
  if (JSON.stringify(next) === JSON.stringify(had)) return;
  names[k] = next;
  saveNames();
  block.dimension.playSound("lodestone_compass.link_compass_to_lodestone", block.center(), { volume: 0.6, pitch: 1.4 });
}
