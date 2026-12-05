// Small items with behaviour (docs/java_spec.md §6, §16): quenching Velarium, food poisoning, Soap,
// Fireproof Coating, Oil Can, the Nook Dowsing Rod.
import { world, system, ItemStack, GameMode, BlockVolume } from "@minecraft/server";
import { setting } from "./settings.js";
import { DIRS, add, blockAt, held, setHeld, isCreative, tr, actionbar, safe, setStates, state, give } from "../lib/util.js";
import { DATA } from "../generated/data.js";
import { dataMapLookup } from "../lib/ids.js";
import { onBlock, onAnyBreak, onAnyPlace } from "../lib/blocks.js";
import { getBig, setBig } from "../lib/store.js";
import { isTied } from "./tied_loads.js";
import { tagItems } from "../lib/ids.js";
import { play } from "../lib/sound.js";
import { wearHeld, mayBuild } from "./toolkit.js";
import { moment } from "../lib/moments.js";

const DIMS = () => ["overworld", "nether", "the_end"].map((d) => world.getDimension(d));

// ---- Quenching: a red-hot Velarium Ingot burns whoever holds it, cools after 600 t on the ground, and dropped
//      into a Vegetable Oil Cauldron becomes a Tempered Velarium Ingot (one level of oil a piece).
const HOT = "nookworks:red_hot_velarium_ingot";
const hotSince = new Map(); // player -> tick the ingot they picked up went hot
system.runInterval(
  safe(() => {
    for (const p of world.getAllPlayers()) {
      const inv = p.getComponent("minecraft:inventory")?.container;
      if (!inv) continue;
      for (let i = 0; i < inv.size; i++) {
        const s = inv.getItem(i);
        if (s?.typeId !== HOT) continue;
        if (!p.getEffect("fire_resistance") && !isCreative(p)) {
          p.applyDamage(2, { cause: "fire" });
          inv.setItem(i, undefined);
          const v = p.getViewDirection();
          const e = p.dimension.spawnItem(s, { x: p.location.x + v.x * 1.5, y: p.location.y + 0.5, z: p.location.z + v.z * 1.5 });
          e.setDynamicProperty("hotSince", hotSince.get(p.id) ?? system.currentTick);
        }
      }
    }
    for (const dim of DIMS())
      for (const e of dim.getEntities({ type: "minecraft:item" })) {
        const s = e.getComponent("minecraft:item")?.itemStack;
        if (s?.typeId !== HOT) continue;
        const since = e.getDynamicProperty("hotSince") ?? (e.setDynamicProperty("hotSince", system.currentTick), system.currentTick);
        for (const pl of dim.getPlayers({ location: e.location, maxDistance: 3 })) hotSince.set(pl.id, since);
        const b = blockAt(dim, { x: Math.floor(e.location.x), y: Math.floor(e.location.y), z: Math.floor(e.location.z) });
        if (b?.typeId === "nookworks:vegetable_oil_cauldron") {
          const lvl = state(b, "level");
          dim.spawnItem(new ItemStack("nookworks:tempered_velarium_ingot", s.amount), add(b.location, { x: 0.5, y: 1, z: 0.5 }));
          dim.playSound("random.fizz", b.location);
          if (lvl > 1) setStates(b, { level: lvl - 1 });
          else b.setType("minecraft:cauldron");
          e.remove();
        } else if (system.currentTick - since > 600) {
          dim.spawnItem(new ItemStack("nookworks:velarium_ingot", s.amount), e.location);
          e.remove();
        }
      }
  }, "quench"),
  20
);
// filling and emptying the oil cauldron (and the other liquid cauldrons): cauldrons.js (liquids area)

// ---- Food poisoning (Java FoodPoisoning; kitchen review): raw meat or fish may make you ill one to two minutes later,
//      the stomach turning 20 s before; one thing brews at a time, a worse one taking its place on the same clock; milk
//      settles it; creative and spectators are not troubled; off with rawFoodSickness. Kept on the player.
const ILLS = ["mild", "parasite", "severe"]; // mildest first
const STRIKES = { severe: [["poison", 240], ["nausea", 600], ["hunger", 600]], mild: [["hunger", 400], ["nausea", 160]],
  parasite: [["nausea", 400], ["weakness", 900], ["hunger", 400]] };
const WARNING = 400;
export function brewing(p) {
  try {
    return JSON.parse(p.getDynamicProperty("food_poisoning") ?? "null");
  } catch {
    return null;
  }
}
const setBrewing = (p, b) => p.setDynamicProperty("food_poisoning", b ? JSON.stringify(b) : undefined);
function untroubled(p) {
  try {
    const m = p.getGameMode();
    return m === GameMode.Creative || m === GameMode.Spectator;
  } catch {
    return false;
  }
}
/** What eating `id` does when the dice come up `roll` (Java's ate). */
export function ate(p, id, roll = Math.random()) {
  if (id === "minecraft:milk_bucket") return void setBrewing(p, null);
  const v = dataMapLookup(DATA.dataMaps["item/food_poisoning"], id);
  if (!setting("rawFoodSickness") || !v || !(v.chance > 0) || roll >= v.chance || untroubled(p)) return;
  const now = brewing(p);
  if (!now) setBrewing(p, { left: 1200 + Math.floor(Math.random() * 1201), illness: v.illness, id });
  else if (ILLS.indexOf(v.illness) > ILLS.indexOf(now.illness)) setBrewing(p, { ...now, illness: v.illness, id });
}
/** `dt` ticks of the wait; the warning at 400 left, the illness at the end (Java's tick). */
export function brew(p, dt) {
  const now = brewing(p);
  if (!now) return;
  if (!setting("rawFoodSickness") || untroubled(p)) return void setBrewing(p, null);
  const left = now.left - dt;
  if (left > 0) {
    setBrewing(p, { ...now, left });
    if (now.left > WARNING && left <= WARNING) {
      p.addEffect("hunger", 80, { amplifier: 0 });
      const food = { translate: new ItemStack(now.id ?? "minecraft:chicken").localizationKey };
      actionbar(p, { rawtext: [{ text: "§6" }, tr(`message.nookworks.food_poisoning.warning.${now.illness}`, food)] });
    }
    return;
  }
  setBrewing(p, null);
  for (const [e, t] of STRIKES[now.illness] ?? STRIKES.severe) p.addEffect(e, t, { amplifier: 0 });
  moment(p, "food_poisoning");
}
world.afterEvents.itemCompleteUse.subscribe(safe((e) => ate(e.source, e.itemStack.typeId), "food poisoning"));
system.runInterval(
  safe(() => {
    for (const p of world.getAllPlayers()) brew(p, 20);
  }, "illness"),
  20
);

// ---- the dishes it takes most to make give a few minutes of a boost (ModCooking.meal / bowlFood with an effect)
const BOOSTS = { "nookworks:karaage": ["strength", 2400], "nookworks:tonkatsu": ["haste", 3600], "nookworks:fried_fish": ["water_breathing", 3600],
  "nookworks:udon": ["speed", 3600], "nookworks:cream_stew": ["regeneration", 600] };
world.afterEvents.itemCompleteUse.subscribe(
  safe((e) => {
    const b = BOOSTS[e.itemStack.typeId];
    if (b) e.source.addEffect(b[0], b[1], { amplifier: 0 });
  }, "food boost")
);

// ---- the squares one use covers: both halves of a door (vanilla upper_block_bit, ours nookworks:half), both of a
//      bed (head_piece_bit; Bedrock direction 0 south, 1 west, 2 north, 3 east), one square of anything else
const BED_STEP = [{ x: 0, z: 1 }, { x: -1, z: 0 }, { x: 0, z: -1 }, { x: 1, z: 0 }];
export function parts(block, perm = block.permutation) {
  const p = block.location;
  const get = (n) => {
    try {
      return perm.getState(n);
    } catch {
      return undefined;
    }
  };
  const upper = get("upper_block_bit") ?? (/_door$/.test(perm.type.id) && get("nookworks:half") ? get("nookworks:half") === "upper" : undefined);
  if (upper !== undefined && /door/.test(perm.type.id)) return [p, { x: p.x, y: p.y + (upper ? -1 : 1), z: p.z }];
  const head = get("head_piece_bit");
  if (head !== undefined) {
    const s = BED_STEP[get("direction") ?? 0], k = head ? -1 : 1;
    return [p, { x: p.x + s.x * k, y: p.y, z: p.z + s.z * k }];
  }
  return [p];
}
const pk = (p) => `${p.x},${p.y},${p.z}`;
const say = (player, key) => system.run(() => actionbar(player, tr(key)));
const particles = (dim, p, id, n, spread) => {
  for (let i = 0; i < n; i++)
    try {
      dim.spawnParticle(id, { x: p.x + 0.5 + (Math.random() - 0.5) * spread, y: p.y + 0.6 + (Math.random() - 0.5) * spread, z: p.z + 0.5 + (Math.random() - 0.5) * spread });
    } catch {}
};

// ---- Oil Can (64 uses): a drop on a door, trapdoor, fence gate, piston or Motor (#nookworks:lubricatable) silences
//      its hinge for good; a door takes it on both halves. Kept as world properties "oil|<dim>|x,y,z" (drive.js and
//      vanilla_like.js read them). Bedrock's own doors and pistons cannot be silenced (GAPS.md): ours and the Motor are.
const oilKey = (dimId, p) => `oil|${dimId}|${pk(p)}`;
export const isOiled = (dim, p) => !!world.getDynamicProperty(oilKey(dim.id ?? dim, p));
export function setOiled(dim, p, on) {
  world.setDynamicProperty(oilKey(dim.id ?? dim, p), on ? true : undefined);
}
const lubricatable = (t) => tagItems("block:nookworks:lubricatable").has(t) || /^minecraft:(.*_door|wooden_door|.*trapdoor|.*fence_gate|piston|sticky_piston)$/.test(t) || t === "nookworks:motor";
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.itemStack?.typeId !== "nookworks:oil_can" || !lubricatable(e.block.typeId) || isTied(e.block)) return;
  const { block, player } = e;
  if (isOiled(block.dimension, block.location)) return say(player, "item.nookworks.oil_can.already"); // the door opens
  e.cancel = true;
  const perm = block.permutation;
  system.run(
    safe(() => {
      for (const p of parts(block, perm)) setOiled(block.dimension, p, true);
      particles(block.dimension, block.location, "minecraft:honey_drip_particle", 4, 0.5);
      play(block, "item.oil_can.squirt", { volume: 0.5, pitch: 0.95 + Math.random() * 0.1 });
      wearHeld(player, 1);
    }, "oil can")
  );
});

// ---- Fireproof Coating (64 uses): on a block that can burn, the block never burns. Bedrock's fire cannot be told
//      to spare a block, so fire beside a coated block is put out (GAPS.md): every 5 ticks one look for fire round
//      each 16-block section holding coats. A coat is kept with the block's id ("fc|<dim>" = {"x,y,z": id}, split over
//      several world properties when long) and forgotten when the block is broken, when a block is put down there
//      (Java's onPlace), or when the few coats looked at each pass find another block there (burnt, blown up, pushed).
const WOODS = "oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|dawnwood|poplar";
const FLAMMABLE = [
  new RegExp(`^(minecraft|nookworks):(stripped_)?(${WOODS})_(planks|log|wood|slab|double_slab|stairs|fence|fence_gate|leaves|shelf|support|chair|desk|bench|stool|wall_shelf|block|mosaic|mosaic_slab|mosaic_double_slab|mosaic_stairs)$`),
  /^minecraft:(fence_gate|bookshelf|chiseled_bookshelf|tnt|[a-z_]+_wool|[a-z_]+_carpet|hay_block|target|dried_kelp_block|coal_block|vine|scaffolding|lectern|composter|beehive|bee_nest|azalea|flowering_azalea|azalea_leaves|azalea_leaves_flowered|moss_block|moss_carpet|pale_moss_block|pale_moss_carpet|pale_hanging_moss|big_dripleaf|small_dripleaf_block|hanging_roots|glow_lichen|pink_petals|wildflowers|leaf_litter|mangrove_roots|muddy_mangrove_roots|cave_vines|cave_vines_body_with_berries|cave_vines_head_with_berries|spore_blossom|short_grass|tall_grass|fern|large_fern|deadbush|bush|firefly_bush|short_dry_grass|tall_dry_grass|sweet_berry_bush|bamboo|sunflower|lilac|rose_bush|peony|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|open_eyeblossom|closed_eyeblossom|cactus_flower|weeping_vines|twisting_vines|seagrass)$/,
  /^nookworks:(rice_bale|hanging_planter_green_trail|hanging_planter_pink_trail)$/,
];
export const flammable = (t) => FLAMMABLE.some((re) => re.test(t));
let coats = null;
function coatMap(dimId) {
  coats ??= {};
  if (!coats[dimId]) {
    let raw;
    try {
      raw = JSON.parse(getBig(`fc|${dimId}`) ?? "{}");
    } catch {
      raw = {};
    }
    coats[dimId] = Array.isArray(raw) ? Object.fromEntries(raw.map((k) => [k, null])) : raw; // older saves: a list
  }
  return coats[dimId];
}
const sections = {}; // dim -> the coats' 16-block sections as [{min, max}], made again when the coats change
function saveCoats(dimId) {
  delete sections[dimId];
  const m = coatMap(dimId);
  setBig(`fc|${dimId}`, Object.keys(m).length ? JSON.stringify(m) : "");
}
export function coatSections(dimId) {
  if (sections[dimId]) return sections[dimId];
  const by = new Map();
  for (const k of Object.keys(coatMap(dimId))) {
    const [x, y, z] = k.split(",").map(Number);
    const sk = `${x >> 4},${y >> 4},${z >> 4}`;
    const s = by.get(sk);
    if (!s) by.set(sk, { min: { x, y, z }, max: { x, y, z } });
    else (s.min = { x: Math.min(s.min.x, x), y: Math.min(s.min.y, y), z: Math.min(s.min.z, z) }), (s.max = { x: Math.max(s.max.x, x), y: Math.max(s.max.y, y), z: Math.max(s.max.z, z) });
  }
  return (sections[dimId] = [...by.values()]);
}
export const isCoated = (dim, p) => pk(p) in coatMap(dim.id ?? dim);
export function coat(dim, p, typeId) {
  const dimId = dim.id ?? dim, m = coatMap(dimId);
  if (typeId) m[pk(p)] = typeId;
  else if (pk(p) in m) delete m[pk(p)];
  else return;
  saveCoats(dimId);
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.itemStack?.typeId !== "nookworks:fireproof_coating" || !flammable(e.block.typeId) || isTied(e.block)) return;
  const { block, player } = e;
  if (isCoated(block.dimension, block.location)) return say(player, "item.nookworks.fireproof_coating.already");
  e.cancel = true;
  const t = block.typeId;
  system.run(
    safe(() => {
      coat(block.dimension, block.location, t);
      particles(block.dimension, block.location, "minecraft:wax_particle", 6, 1.1);
      try {
        block.dimension.playSound("copper.wax.on", block.center(), { volume: 1, pitch: 1 });
      } catch {}
      wearHeld(player, 1);
    }, "fireproof coating")
  );
});
const FIRES = ["minecraft:fire", "minecraft:soul_fire"];
const LOOKS = 32; // coats looked at a pass, in turn
const lookAt = {};
/** One pass: fire beside a coat put out (one search per section), and a few coats checked; returns fires put out. */
export function guardCoats(dim) {
  const m = coatMap(dim.id);
  let out = 0;
  for (const s of coatSections(dim.id)) {
    let fires;
    try {
      fires = dim.getBlocks(new BlockVolume({ x: s.min.x - 1, y: s.min.y - 1, z: s.min.z - 1 }, { x: s.max.x + 1, y: s.max.y + 1, z: s.max.z + 1 }), { includeTypes: FIRES }, false);
    } catch {
      continue; // not all loaded
    }
    for (const f of fires.getBlockLocationIterator()) {
      if (!Object.values(DIRS).some((d) => pk(add(f, d)) in m)) continue;
      blockAt(dim, f)?.setType("minecraft:air");
      out++;
    }
  }
  const keys = Object.keys(m);
  let changed = false;
  for (let i = 0, n = Math.min(LOOKS, keys.length), at = (lookAt[dim.id] ?? 0) % Math.max(1, keys.length); i < n; i++) {
    const k = keys[(at + i) % keys.length];
    const [x, y, z] = k.split(",").map(Number);
    const b = blockAt(dim, { x, y, z });
    if (!b) continue; // not loaded
    if (m[k] === null && !b.isAir) (m[k] = b.typeId), (changed = true);
    if (b.isAir || b.typeId !== m[k]) (delete m[k]), (changed = true);
  }
  lookAt[dim.id] = (lookAt[dim.id] ?? 0) + LOOKS;
  if (changed) saveCoats(dim.id);
  return out;
}
system.runInterval(
  safe(() => {
    for (const dim of DIMS()) if (coatSections(dim.id).length) guardCoats(dim);
  }, "fireproof"),
  5
);
// a block put down is new: nothing new is coated (Java Fireproofing.onPlace)
onAnyPlace(({ block, dim }) => {
  for (const p of parts(block)) coat(dim, p, null);
});

// a broken block takes its oil and coat with it (both halves of a door)
onAnyBreak(({ block, dim, perm }) => {
  for (const p of parts(block, perm)) {
    if (isOiled(dim, p)) setOiled(dim, p, false);
    coat(dim, p, null);
  }
});

// ---- Soap (16 uses): washes the dye out of wool, carpet, stained glass and panes, terracotta (concrete and glazed
//      terracotta keep theirs); on anything else it washes off oil and a fireproof coating (both halves of a door or
//      bed). A bed's colour is block-entity data scripts cannot reach: beds are not washed (GAPS.md).
const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
export function washed(id) {
  const m = id.match(/^minecraft:([a-z_]+?)_(wool|carpet|stained_glass_pane|stained_glass|terracotta)$/);
  if (!m || !COLORS.includes(m[1])) return null;
  if (m[1] === "white" && (m[2] === "wool" || m[2] === "carpet")) return null;
  return { wool: "minecraft:white_wool", carpet: "minecraft:white_carpet", stained_glass: "minecraft:glass", stained_glass_pane: "minecraft:glass_pane",
    terracotta: "minecraft:hardened_clay" }[m[2]];
}
/** Washes the block (dye, else marks); returns false when there is nothing to wash. */
export function scrub(block) {
  const dim = block.dimension, to = washed(block.typeId), ps = parts(block);
  if (to) {
    for (const p of ps) blockAt(dim, p)?.setType(to);
  } else {
    if (!ps.some((p) => isOiled(dim, p) || isCoated(dim, p))) return false;
    for (const p of ps) {
      setOiled(dim, p, false);
      coat(dim, p, null);
    }
  }
  particles(dim, block.location, "minecraft:basic_bubble_particle_manual", 8, 0.7);
  try {
    dim.playSound("bucket.empty_water", block.center(), { volume: 0.5, pitch: 1.6 });
  } catch {}
  return true;
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.itemStack?.typeId !== "nookworks:soap" || isTied(e.block)) return; // a tied load is no block
  const { block, player } = e;
  const ps = parts(block);
  if (!washed(block.typeId) && !ps.some((p) => isOiled(block.dimension, p) || isCoated(block.dimension, p))) return;
  if (!mayBuild(player)) return;
  e.cancel = true;
  let occupied = false;
  try {
    occupied = block.permutation.getState("occupied_bit") === true;
  } catch {}
  if (occupied) return say(player, "tile.bed.occupied"); // Bedrock's key for Java's block.minecraft.bed.occupied
  system.run(safe(() => scrub(block) && wearHeld(player, 1), "soap"));
});
// Washing a Lode Pearl back to an ender pearl: the crafting grid works but takes the whole bar (Bedrock recipes
// cannot hand back a worn item); sneak + use the Soap in the air washes one from the inventory for 1 point.
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    const p = e.source;
    if (e.itemStack?.typeId !== "nookworks:soap" || !p.isSneaking) return;
    if (p.getBlockFromViewDirection({ maxDistance: 5 })) return;
    const inv = p.getComponent("minecraft:inventory")?.container;
    if (!inv) return;
    for (let i = 0; i < inv.size; i++) {
      const s = inv.getItem(i);
      if (s?.typeId !== "nookworks:lode_pearl") continue;
      if (s.amount > 1) {
        s.amount--;
        inv.setItem(i, s);
      } else inv.setItem(i, undefined);
      give(p, new ItemStack("minecraft:ender_pearl", 1));
      particles(p.dimension, { x: p.location.x - 0.5, y: p.location.y + 0.4, z: p.location.z - 0.5 }, "minecraft:basic_bubble_particle_manual", 8, 0.7);
      try {
        p.dimension.playSound("bucket.empty_water", p.location, { volume: 0.5, pitch: 1.6 });
      } catch {}
      wearHeld(p, 1);
      return;
    }
  }, "soap pearl")
);

// (Fine Shears: features/flowers.js)

// ---- Nook Dowsing Rod: points to the nearest cinnabar within 32 blocks across and 48 down (Bedrock's biome
//      search is not in the stable API, so it looks for the ore itself, a little each tick)
const dowsing = new Set();
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    if (e.itemStack.typeId !== "nookworks:nook_dowsing_rod" || dowsing.has(e.source.id)) return;
    const p = e.source;
    dowsing.add(p.id);
    p.sendMessage({ rawtext: [tr("message.nookworks.nook_dowsing_rod.searching")] });
    const o = { x: Math.floor(p.location.x), y: Math.floor(p.location.y), z: Math.floor(p.location.z) };
    const dim = p.dimension;
    system.runJob(
      (function* () {
        let found = null;
        for (let r = 0; r <= 32 && !found; r++)
          for (let dx = -r; dx <= r && !found; dx++)
            for (let dz = -r; dz <= r && !found; dz++) {
              if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
              for (let y = o.y + 8; y >= Math.max(o.y - 48, -64); y--) {
                const b = blockAt(dim, { x: o.x + dx, y, z: o.z + dz });
                if (b?.typeId === "minecraft:cinnabar") {
                  found = b.location;
                  break;
                }
              }
              yield;
            }
        dowsing.delete(p.id);
        if (!p.isValid) return;
        if (!found) return void p.sendMessage({ rawtext: [tr("nookworks.bedrock.dowsing_nothing")] });
        const dx = found.x - o.x, dz = found.z - o.z;
        const dist = Math.round(Math.hypot(dx, dz));
        p.sendMessage({ rawtext: [dist < 2 ? tr("message.nookworks.nook_dowsing_rod.below", found.y) : tr("message.nookworks.nook_dowsing_rod.found", dist, found.y)] });
        if (dist >= 2) p.teleport(p.location, { rotation: { x: p.getRotation().x, y: (Math.atan2(-dx, dz) * 180) / Math.PI } });
        if (held(p)?.typeId === "nookworks:nook_dowsing_rod") wearHeld(p, 1);
      })()
    );
  }, "dowsing")
);

// (Rootbound: made at an Enchanting Table, features/tools.js; felling and replanting, features/chain_breaking.js)
