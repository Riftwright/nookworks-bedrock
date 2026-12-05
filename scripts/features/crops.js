// Crops and soil (docs/java_spec.md §13): onions, corn, rice, the Sunflower Seeds' crop and the End Seed's sprout,
// Nourished Soil, hanging planters. Bedrock random-ticks a third as often as Java, so chances are tripled.
import { world, system, ItemStack, BlockPermutation, GameMode } from "@minecraft/server";
import { onBlock, onItemTap, handlers } from "../lib/blocks.js";
import { DIRS, add, blockAt, state, setStates, held, consumeHeld, chance, safe, randInt, isCreative, tr } from "../lib/util.js";
import { DATA } from "../generated/data.js";
import { bedrockId } from "../lib/ids.js";
import { dropLoot, selfDropping } from "./drops.js";
import { breakNaturally, wearHeld } from "./decor.js";
import { isTreated } from "./wood_vinegar.js";

export const RT = 3; // random tick catch-up
/** Java's BoneMealItems: bone meal, Oil Cake, Rice Bran. */
export const BONEMEALS = new Set(["minecraft:bone_meal", "nookworks:oil_cake", "nookworks:rice_bran"]);
const SOIL = "nookworks:nourished_soil", CORN = "nookworks:corn", RICE = "nookworks:rice", PANICLES = "nookworks:rice_panicles";

const below = (b) => blockAt(b.dimension, add(b.location, DIRS.down));
const above = (b) => blockAt(b.dimension, add(b.location, DIRS.up));

/** Java's getRawBrightness(pos, 0): the block's own light or the sky's, whichever is more, by night as by day. */
export function rawLight(dim, pos) {
  try {
    return Math.max(dim.getLightLevel(pos), dim.getSkyLightLevel(pos));
  } catch {
    return 15;
  }
}
/** A farmland's or Nourished Soil's wetness, 0..7. */
function moisture(soil) {
  try {
    if (soil?.typeId === "minecraft:farmland") return soil.permutation.getState("moisturized_amount") ?? 0;
    if (soil?.typeId === SOIL) return state(soil, "moisture") ?? 0;
  } catch {}
  return 0;
}
const tilled = (b) => b?.typeId === SOIL && state(b, "tilled") === true;
/** What a crop stands on: farmland, or Nourished Soil once tilled (Java SUPPORTS_CROPS, FertileSoilBlock.canSustainPlant). */
export const cropBed = (b) => b?.typeId === "minecraft:farmland" || tilled(b);
/** Not in adventure mode (Java: an item used on a block changes it only where the player may build). */
function mayChange(player) {
  try {
    const gm = player.getGameMode();
    return gm !== GameMode.Adventure && gm !== GameMode.Spectator;
  } catch {
    return true;
  }
}
/** Bone meal (or Oil Cake, Rice Bran) in the hand, on a plant that takes it: one used (none in creative), with its
 * sparks and sound. False: nothing such held, or a player who may not change blocks. */
export function useBonemeal(player, b) {
  const h = held(player);
  if (!h || !BONEMEALS.has(h.typeId) || !mayChange(player)) return false;
  consumeHeld(player);
  try {
    b.dimension.spawnParticle("minecraft:crop_growth_emitter", b.center());
  } catch {}
  b.dimension.playSound("item.bone_meal.use", b.location);
  return true;
}

// ---- Oil Cake and Rice Bran on Bedrock's own crops (Java: they are BoneMealItems, bone meal's effect on any plant).
//      Bedrock's bone meal is the engine's and no script can ask for it: the growth is made here by Java's numbers
//      (CropBlock 2-5 stages, BeetrootBlock one 3 times in 4, StemBlock 2-5, SweetBerryBushBlock and CocoaBlock one).
//      Other vanilla plants (saplings, grass, flowers, the torchflower and pitcher crops...) take bone meal only: GAPS.md.
const BEET = [0, 2, 4, 7]; // Bedrock's beetroot grows 0-7, drawn as Java's four stages
function vstate(b, name) {
  try {
    return b.permutation.getState(name);
  } catch {
    return undefined;
  }
}
const growTo = (b, name, v) => () => {
  try {
    b.setPermutation(b.permutation.withState(name, v));
  } catch {}
};
/** What Oil Cake or Rice Bran does to this vanilla plant: a function that grows it, or null (not a plant they act on
 * here, or fully grown). */
export function vanillaGrowth(b) {
  const t = b?.typeId;
  if (t === "minecraft:wheat" || t === "minecraft:carrots" || t === "minecraft:potatoes" || t === "minecraft:melon_stem" || t === "minecraft:pumpkin_stem") {
    const g = vstate(b, "growth");
    return g === undefined || g >= 7 ? null : growTo(b, "growth", Math.min(7, g + randInt(2, 5)));
  }
  if (t === "minecraft:beetroot") {
    const g = vstate(b, "growth");
    return g === undefined || g >= 7 ? null : growTo(b, "growth", chance(3 / 4) ? BEET.find((s) => s > g) : g);
  }
  if (t === "minecraft:sweet_berry_bush") {
    // older bushes are picked by the click, as with an empty hand (Java: only bone meal itself passes it by)
    const g = vstate(b, "growth");
    return g === undefined || g > 1 ? null : growTo(b, "growth", g + 1);
  }
  if (t === "minecraft:cocoa") {
    const a = vstate(b, "age");
    return a === undefined || a >= 2 ? null : growTo(b, "age", a + 1);
  }
  return null;
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const id = e.itemStack?.typeId;
  if (!e.isFirstEvent || !id || id === "minecraft:bone_meal" || !BONEMEALS.has(id) || !vanillaGrowth(e.block)) return;
  e.cancel = true;
  const { block, player } = e;
  system.run(
    safe(() => {
      const grow = block.isValid ? vanillaGrowth(block) : null;
      if (grow && useBonemeal(player, block)) grow();
    }, "fertilizer")
  );
});

/** Java CropBlock.getGrowthSpeed: 1, plus the ground under it (3 wet, 1 dry) and a quarter of the eight round it;
 * halved where the same crop stands in rows both ways, or slantwise. */
export function growthSpeed(block) {
  const dim = block.dimension, { x, y, z } = block.location;
  let speed = 1;
  for (let dx = -1; dx <= 1; dx++)
    for (let dz = -1; dz <= 1; dz++) {
      const s = blockAt(dim, { x: x + dx, y: y - 1, z: z + dz });
      let v = 0;
      if (s?.typeId === "minecraft:farmland") v = moisture(s) > 0 ? 3 : 1;
      else if (s?.typeId === SOIL) v = tilled(s) && moisture(s) > 0 ? 3 : 1;
      speed += dx || dz ? v / 4 : v;
    }
  const same = (dx, dz) => blockAt(dim, { x: x + dx, y, z: z + dz })?.typeId === block.typeId;
  const rows = (same(-1, 0) || same(1, 0)) && (same(0, -1) || same(0, 1));
  if (rows || same(-1, -1) || same(1, -1) || same(1, 1) || same(-1, 1)) speed /= 2;
  return speed;
}
/** A random tick's chance of a stage: Java's 1 in (25 / speed + 1), on Bedrock's fewer ticks. */
export const stageChance = (speed) => Math.min(1, RT / (Math.floor(25 / speed) + 1));

// ---- onions (Java OnionBlock, a CropBlock): 0-7; bone meal 2-5 stages
onBlock("onions", {
  randomTick: ({ block }) => {
    const age = state(block, "age");
    if (age < 7 && rawLight(block.dimension, block.location) >= 9 && chance(stageChance(growthSpeed(block)))) setStates(block, { age: age + 1 });
  },
  interact: ({ block, player }) => {
    const age = state(block, "age");
    if (age < 7 && useBonemeal(player, block)) setStates(block, { age: Math.min(7, age + randInt(2, 5)) });
  },
});

// ---- the Sunflower Seeds' crop and the End Seed's sprout (Java BloomingCropBlock): sprout, young plant, bud, then the
//      plant it opens into; a bud that can't open waits, and takes no bone meal. Bone meal grows it a stage.
function blooming(name, canBloom, bloom) {
  const grow = (block, age) => (age < 3 ? setStates(block, { age }) : bloom(block));
  onBlock(name, {
    randomTick: ({ block }) => {
      // a third of its ticks pass it by, as the torchflower's
      if (chance(1 / 3) || rawLight(block.dimension, block.location) < 9) return;
      if (chance(stageChance(growthSpeed(block)))) grow(block, state(block, "age") + 1);
    },
    interact: ({ block, player }) => {
      const age = state(block, "age");
      if ((age < 2 || canBloom(block)) && useBonemeal(player, block)) grow(block, age + 1);
    },
  });
}
const REPLACEABLE = /^minecraft:(air|short_grass|tall_grass|fern|large_fern|deadbush|vine|glow_lichen|snow_layer|seagrass|fire|short_dry_grass|tall_dry_grass|bush|leaf_litter|water|flowing_water)$/;
/** Room above for a tall plant's top half (Java BloomingCropBlock.roomAbove). */
export function roomAbove(block) {
  const up = above(block);
  return !!up && REPLACEABLE.test(up.typeId);
}
/** Sets a two-block plant down here and above (vanilla's upper_block_bit; our corn's half). */
function placeTall(block, id, states = {}) {
  const half = id === CORN ? (upper) => ({ "nookworks:half": upper ? "upper" : "lower" }) : (upper) => ({ upper_block_bit: upper });
  const up = above(block);
  block.setPermutation(BlockPermutation.resolve(id, { ...states, ...half(false) }));
  up.setPermutation(BlockPermutation.resolve(id, { ...states, ...half(true) }));
}
// Bedrock's own plants won't stand on Nourished Soil but for these (its dirt tag): put down there, any other is given
// dirt under it (Java: the soil is dirt to them, and kept). Bamboo takes no farmland, in Java as here.
const TAKE_SOIL = new Set(["minecraft:bamboo", "minecraft:pink_petals", "minecraft:wildflowers", CORN]);
function groundFor(block, id) {
  const soil = below(block);
  if (soil?.typeId === SOIL && !TAKE_SOIL.has(id)) return "minecraft:dirt";
  if (soil?.typeId === "minecraft:farmland" && id === "minecraft:bamboo") return "minecraft:dirt";
  return null;
}

blooming("sunflower_crop", roomAbove, (b) => {
  if (!roomAbove(b)) return false;
  const ground = groundFor(b, "minecraft:sunflower");
  if (ground) {
    b.setType("minecraft:air"); // the bud first, or the new ground pops it
    below(b).setType(ground);
  }
  placeTall(b, "minecraft:sunflower");
  return true;
});

// End Seed: what the bud opens into is drawn by weight from the end_seed data map (a tall one only with room above)
const TALL = new Set(["minecraft:sunflower", "minecraft:lilac", "minecraft:rose_bush", "minecraft:peony", "minecraft:large_fern", "minecraft:tall_grass", "minecraft:pitcher_plant"]);
/** Java's properties of a plant in the map, as Bedrock's states. */
function endSeedStates(id, props) {
  const out = {};
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === "flower_amount") out.growth = Number(v) - 1; // pink petals, wildflowers
    else if (k === "age" && id === "minecraft:sweet_berry_bush") out.growth = Number(v);
    else if (k === "leaves" && id === "minecraft:bamboo") out.bamboo_leaf_size = { none: "no_leaves", small: "small_leaves", large: "large_leaves" }[v] ?? "no_leaves";
    else if (id.startsWith("nookworks:")) out[`nookworks:${k}`] = /^\d+$/.test(v) ? Number(v) : v === "true" ? true : v === "false" ? false : v;
  }
  return out;
}
const isTall = (e) => TALL.has(e.id) || (e.id === CORN && (e.states["nookworks:age"] ?? 0) >= 3);
/** The plants the sprout here may open into (Java EndSeedPlant.fitting). */
export function endSeedPool(block) {
  const room = roomAbove(block);
  return Object.entries(DATA.dataMaps["block/end_seed"]?.values ?? {})
    .filter(([k]) => !k.startsWith("#"))
    .map(([k, v]) => {
      const id = bedrockId(k);
      return { id, weight: v.weight ?? 1, states: endSeedStates(id, v.properties) };
    })
    .filter((e) => room || !isTall(e));
}
/** Puts the drawn plant in the bud's place, the ground under it turned to dirt where it needs that (Java EndSeedPlant.open). */
export function openInto(block, e) {
  const ground = groundFor(block, e.id);
  const bud = block.permutation, soil = below(block), soilPerm = soil.permutation;
  try {
    block.setType("minecraft:air"); // the bud first, or the new ground pops it
    if (ground) soil.setType(ground);
    if (isTall(e)) placeTall(block, e.id, e.states);
    else block.setPermutation(BlockPermutation.resolve(e.id, e.states));
    return true;
  } catch {
    // not a block in this game: all as it was
    soil.setPermutation(soilPerm);
    block.setPermutation(bud);
    return false;
  }
}
blooming("end_sprout", (b) => endSeedPool(b).length > 0, (b) => {
  const pool = endSeedPool(b);
  while (pool.length) {
    let r = Math.random() * pool.reduce((s, e) => s + e.weight, 0);
    const i = Math.max(0, pool.findIndex((e) => (r -= e.weight) < 0));
    if (openInto(b, pool[i])) {
      for (let k = 0; k < 10; k++)
        try {
          b.dimension.spawnParticle("minecraft:portal_reverse_particle", { x: b.location.x + 0.3 + Math.random() * 0.4, y: b.location.y + 0.2 + Math.random() * 0.4, z: b.location.z + 0.3 + Math.random() * 0.4 });
        } catch {}
      return true;
    }
    pool.splice(i, 1);
  }
  return false;
});

// ---- corn (Java CornBlock): 0-5, two blocks tall from age 3; ripe at 5. Its loot is rolled from the lower half, with
//      the breaker's tool whichever half they broke.
/** The lower half, from either (null: a top that lost its stalk). */
function cornLower(b) {
  if (state(b, "half") === "lower") return b;
  const d = below(b);
  return d?.typeId === CORN && state(d, "half") === "lower" ? d : null;
}
/** Room to grow to `age`: from 3 on it takes the block above. */
function cornCanGrowTo(lower, age) {
  if (age < 3) return true;
  const up = above(lower);
  return !!up && (up.isAir || up.typeId === CORN);
}
/** One stage, reaching into the block above from age 3, if there is room (Java CornBlock.grow). */
export function growCorn(lower) {
  const age = state(lower, "age") + 1;
  if (age > 5 || !cornCanGrowTo(lower, age)) return false;
  setStates(lower, { age });
  if (age >= 3) above(lower).setPermutation(BlockPermutation.resolve(CORN, { "nookworks:half": "upper", "nookworks:age": age }));
  return true;
}
onBlock("corn", {
  randomTick: ({ block }) => {
    if (state(block, "half") === "upper") {
      const lower = cornLower(block);
      if (!lower || state(lower, "age") < 3) block.setType("minecraft:air"); // a top with no stalk under it
      return;
    }
    if (!cropBed(below(block))) return void breakNaturally(block);
    const age = state(block, "age");
    // in good light, twice as fast in wet ground as in dry
    if (age < 5 && rawLight(block.dimension, block.location) >= 8 && chance(stageChance(moisture(below(block)) > 0 ? 5 : 2.5))) growCorn(block);
  },
  interact: ({ block, player }) => {
    const lower = cornLower(block);
    const age = lower ? state(lower, "age") : 5;
    if (age < 5 && cornCanGrowTo(lower, age + 1) && useBonemeal(player, block)) growCorn(lower);
  },
  broken: ({ block, perm, dim, player, item }) => {
    if (perm.getState("nookworks:half") === "upper") {
      // the plant drops as from its lower half, with the tool in hand (none in creative)
      const lower = below(block);
      if (lower?.typeId !== CORN || state(lower, "half") !== "lower") return;
      if (!(player && isCreative(player))) dropLoot(dim, lower.location, CORN, lower.permutation, { item, player });
      lower.setType("minecraft:air");
    } else {
      const up = above(block);
      if (up?.typeId === CORN && state(up, "half") === "upper") up.setType("minecraft:air");
    }
  },
});

// ---- rice (Java RiceBlock, RicePaniclesBlock): stands in a block of water one deep on soil, grows 0-3, heads up into
//      panicles, which ripen and are the harvest; it stays when they are cut. The block is always water.
const RICE_SOIL = /^minecraft:(dirt|coarse_dirt|dirt_with_roots|grass_block|podzol|mycelium|farmland|mud|clay)$|^nookworks:nourished_soil$/;
const riceSoil = (b) => !!b && RICE_SOIL.test(b.typeId);
const hasFluid = (b) => !!b && (b.isLiquid || b.isWaterlogged);
/** Where brown rice may be planted: a water source, open above, on soil (Java getStateForPlacement + canSurvive). */
export function riceSpot(b) {
  if (!b || !/^minecraft:(flowing_)?water$/.test(b.typeId)) return false;
  let depth = 0;
  try {
    depth = b.permutation.getState("liquid_depth") ?? 0;
  } catch {}
  return depth === 0 && riceSoil(below(b)) && !hasFluid(above(b));
}
const FACE = { Up: DIRS.up, Down: DIRS.down, North: DIRS.north, South: DIRS.south, East: DIRS.east, West: DIRS.west };
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId !== "nookworks:brown_rice" || !riceSoil(e.block) || !FACE[e.blockFace]) return;
  if (!riceSpot(blockAt(e.block.dimension, add(e.block.location, FACE[e.blockFace])))) e.cancel = true;
});
function paniclesAway(b) {
  if (b?.typeId !== PANICLES) return;
  dropLoot(b.dimension, b.location, PANICLES, b.permutation);
  b.setType("minecraft:air");
}
/** Drowned or cut off from its soil, it comes away with its loot, and leaves its water. */
function riceAway(block) {
  paniclesAway(above(block));
  dropLoot(block.dimension, block.location, RICE, block.permutation);
  block.setType("minecraft:water");
}
/** One step: a stage of the plant, then heading up, then a stage of the heads (Java RiceBlock.grow). */
export function growRice(block) {
  const age = state(block, "age");
  if (age < 3) return setStates(block, { age: age + 1 });
  const top = above(block);
  if (top?.isAir) {
    top.setType(PANICLES);
    return true;
  }
  return top?.typeId === PANICLES && state(top, "age") < 3 && setStates(top, { age: state(top, "age") + 1 });
}
const riceCanGrow = (block) => state(block, "age") < 3 || !!above(block)?.isAir || (above(block)?.typeId === PANICLES && state(above(block), "age") < 3);
onBlock("rice", {
  randomTick: ({ block }) => {
    if (!riceSoil(below(block)) || hasFluid(above(block))) return void riceAway(block);
    const up = above(block);
    // its own stages, then heading up; the heads ripen on their own ticks
    if (up && rawLight(block.dimension, up.location) >= 9 && (state(block, "age") < 3 || up.isAir) && chance(RT / 5)) growRice(block);
  },
  interact: ({ block, player }) => {
    if (riceCanGrow(block) && useBonemeal(player, block)) growRice(block);
  },
  placedBy: ({ block }) => {
    try {
      block.setWaterlogged(true);
    } catch {}
  },
  broken: ({ block }) => {
    paniclesAway(above(block));
    block.setType("minecraft:water");
  },
});
onBlock("rice_panicles", {
  randomTick: ({ block }) => {
    const plant = below(block);
    if (plant?.typeId !== RICE || state(plant, "age") < 3) return void paniclesAway(block);
    const age = state(block, "age");
    if (age < 3 && rawLight(block.dimension, block.location) >= 9 && chance(RT / 5)) setStates(block, { age: age + 1 });
  },
  interact: ({ block, player }) => {
    const age = state(block, "age");
    if (age < 3 && useBonemeal(player, block)) setStates(block, { age: age + 1 });
  },
});

/** The ground under corn or rice changed (broken, blown up, worn out, trodden): Bedrock doesn't pop them (their loot
 * hangs on their age), so they come away here as in Java, with their loot. */
function groundChanged(dim, pos) {
  const up = blockAt(dim, { x: pos.x, y: pos.y + 1, z: pos.z });
  if (up?.typeId === CORN && state(up, "half") === "lower" && !cropBed(below(up))) breakNaturally(up);
  else if (up?.typeId === RICE && !riceSoil(below(up))) riceAway(up);
}
world.afterEvents.playerBreakBlock.subscribe(safe((e) => groundChanged(e.dimension, e.block.location), "cropGround"));
world.afterEvents.blockExplode.subscribe(safe((e) => groundChanged(e.dimension, e.block.location), "cropGround"));

// ---- Nourished Soil (Java FertileSoilBlock): a hoe tills it; tilled, it is watered or dries as farmland, and gives the
//      plant on it extra growth ticks while wet; it wears out (richness 3..0, then farmland or dirt); treading on it
//      tilled ruins it. Its item keeps what richness is left.
const DECAY = 0.025;
// what keeps a dry bed tilled (Java #maintains_farmland, with the mod's crops)
const MAINTAINS = /^nookworks:(corn|onions|sunflower_crop|end_sprout)$|^minecraft:(wheat|carrots|potatoes|beetroot|(attached_)?(pumpkin|melon)_stem|torchflower_crop|torchflower|pitcher_crop|moving_block|.*fence_gate)$/;
// plants of ours whose random ticks the soil gives more of (Java: a VegetationBlock that ticks)
const BOOSTED = new Set(["nookworks:onions", "nookworks:sunflower_crop", "nookworks:end_sprout", CORN, RICE, "nookworks:dawnwood_sapling"]);
function nearWater(block) {
  const { x, y, z } = block.location;
  for (let dy = 0; dy <= 1; dy++)
    for (let dx = -4; dx <= 4; dx++)
      for (let dz = -4; dz <= 4; dz++) {
        const b = blockAt(block.dimension, { x: x + dx, y: y + dy, z: z + dz });
        if (b && (/^minecraft:(flowing_)?water$/.test(b.typeId) || b.isWaterlogged)) return true;
      }
  return false;
}
function rainingOn(block) {
  try {
    if (block.dimension.id !== "minecraft:overworld" || block.dimension.getWeather() === "Clear") return false;
    const top = block.dimension.getTopmostBlock({ x: block.location.x, z: block.location.z });
    return !top || top.location.y <= block.location.y + 1;
  } catch {
    return false;
  }
}
/** Wets or dries a tilled bed as farmland; dry, with nothing that keeps it, it is untilled (the richness stays). */
function water(soil) {
  const m = state(soil, "moisture");
  if (nearWater(soil) || rainingOn(soil)) {
    if (m < 7) setStates(soil, { moisture: 7 });
  } else if (m > 0) setStates(soil, { moisture: m - 1 });
  else if (!MAINTAINS.test(above(soil)?.typeId ?? "")) setStates(soil, { tilled: false, moisture: 0 });
}
/** The plant above gets its extra growth ticks, more while the soil is fresh (Java FertileSoilBlock.boost). */
export function boost(soil) {
  if (soil.typeId !== SOIL || !tilled(soil) || !state(soil, "moisture")) return;
  const n = Math.max(1, Math.floor((3 * (state(soil, "richness") + 1)) / 4));
  const up = above(soil);
  for (let i = 0; i < n && up && BOOSTED.has(up.typeId); i++) handlers.get(up.typeId)?.randomTick?.({ block: up, dim: up.dimension });
}
/** One step out of the soil; empty, it leaves farmland (as wet as it was) or dirt. */
export function spend(soil) {
  if (soil.typeId !== SOIL) return; // no longer soil (a tree grown on it)
  const r = state(soil, "richness");
  if (r > 0) return void setStates(soil, { richness: r - 1 });
  if (tilled(soil)) soil.setPermutation(BlockPermutation.resolve("minecraft:farmland", { moisturized_amount: state(soil, "moisture") }));
  else soil.setType("minecraft:dirt");
  groundChanged(soil.dimension, soil.location);
}
// small mobs and the young don't trample (Java: width x width x height over 0.512)
const LIGHT_FOOTED = /^minecraft:(chicken|rabbit|bat|cat|ocelot|wolf|fox|parrot|silverfish|endermite|bee|axolotl|frog|tadpole|allay|vex|armadillo|cave_spider|phantom|dolphin|squid|glow_squid|cod|salmon|tropicalfish|pufferfish|turtle)$/;
function tramples(entity) {
  if (!entity?.getComponent("minecraft:health")) return false;
  if (entity.typeId === "minecraft:player") return true;
  let griefing = true;
  try {
    griefing = world.gameRules.mobGriefing;
  } catch {}
  return griefing && !LIGHT_FOOTED.test(entity.typeId) && !entity.getComponent("minecraft:is_baby");
}
// the item's richness: a lore line, its last code keeping the number (fresh soil has none, and stacks with new)
const RICH = /§r§n§(\d)/;
export function soilItem(r) {
  const s = new ItemStack(SOIL, 1);
  if (r < 3)
    try {
      s.setLore([{ rawtext: [tr("nookworks.bedrock.richness", String(r), "3"), { text: `§r§n§${r}` }] }]);
    } catch {
      s.setLore([`§7Richness: ${r}/3§r§n§${r}`]);
    }
  return s;
}
export function richnessOf(s) {
  let lines = [];
  try {
    lines = s.getLore().map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
  } catch {}
  for (const l of lines) {
    const m = RICH.exec(l);
    if (m) return Number(m[1]);
  }
  return 3;
}
selfDropping.add(SOIL);
const lastHeldSoil = new Map();
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId === SOIL) lastHeldSoil.set(e.player.id, { r: richnessOf(e.itemStack), t: system.currentTick });
});
onItemTap("nourished_soil", (s) => s.hasTag("minecraft:is_hoe"));
onBlock("nourished_soil", {
  interact: ({ block, player, face }) => {
    // a hoe turns it over, the rest kept, where the ground above is open (Java Tilling; not from below)
    if (!held(player)?.hasTag("minecraft:is_hoe") || state(block, "tilled") || face === "Down" || !above(block)?.isAir || !mayChange(player)) return;
    setStates(block, { tilled: true });
    block.dimension.playSound("use.gravel", block.location);
    wearHeld(player);
  },
  randomTick: ({ block }) => {
    if (state(block, "tilled")) water(block);
    if (block.typeId !== SOIL) return;
    boost(block);
    // wood vinegar on it (wood_vinegar.js, liquids area): it wears out half as often
    if (chance(DECAY * RT) && !(isTreated(block) && chance(0.5))) spend(block);
  },
  fallOn: ({ block, entity, distance }) => {
    // as farmland: to dirt, the richness and all
    if (!state(block, "tilled") || !(Math.random() < distance - 0.5) || !tramples(entity)) return;
    block.setType("minecraft:dirt");
    groundChanged(block.dimension, block.location);
  },
  placedBy: ({ block, player }) => {
    const h = lastHeldSoil.get(player?.id);
    if (h && system.currentTick - h.t <= 2 && h.r < 3) setStates(block, { richness: h.r });
  },
  broken: ({ block, perm, player, explosion }) => {
    // its loot (Java copy_state richness), dropped here with what is left in it
    if ((player && isCreative(player)) || (explosion && chance(0.5))) return;
    block.dimension.spawnItem(soilItem(perm.getState("nookworks:richness") ?? 3), { x: block.location.x + 0.5, y: block.location.y + 0.4, z: block.location.z + 0.5 });
  },
});

// ---- hanging planters (Java's HangingPlanterBlock / TrailingPlantBlock): a plant trails down up to 3 blocks, 1 in 5
//      random ticks; the Fine Shears trim it (it grows no further by itself), bone meal grows it one; it hangs from
//      what holds a lantern up, or a chain or rope, and its strands from it
export const MAX_TRAIL = 3;
const isPlanter = (b) => /^nookworks:hanging_planter_(green|pink)$/.test(b?.typeId ?? "");
const trailOf = (planter) => `${planter.typeId}_trail`;
/** Where the planter's next strand goes (null: as long as it gets, or something in the way). */
export function growthSpot(planter) {
  if (!isPlanter(planter)) return null;
  let b = below(planter);
  for (let i = 0; i < MAX_TRAIL && b; i++, b = below(b)) if (b.typeId !== trailOf(planter)) return b.isAir ? b : null;
  return null;
}
export function growPlanter(planter) {
  const spot = growthSpot(planter);
  if (!spot) return false;
  spot.setType(trailOf(planter));
  setStates(spot, { tip: true });
  const up = above(spot);
  if (up?.typeId === trailOf(planter)) setStates(up, { tip: false });
  return true;
}
/** The planter a strand hangs from (null: none). */
function planterOver(trail) {
  let b = above(trail);
  for (let i = 0; i < MAX_TRAIL && b?.typeId === trail.typeId; i++) b = above(b);
  return isPlanter(b) && trailOf(b) === trail.typeId ? b : null;
}
/** Strands left hanging from nothing go (they drop nothing). */
function dropStrands(from, trail) {
  let b = below(from);
  for (let i = 0; i < MAX_TRAIL && b?.typeId === trail; i++) {
    const next = below(b);
    b.setType("minecraft:air");
    b = next;
  }
}
const SHEARS = "nookworks:wool_shears";
function tendPlanter(planter, clicked, player) {
  const h = held(player);
  if (!planter || !h) return;
  if (h.typeId === SHEARS) {
    // the Fine Shears alone; changing a block, so not in adventure mode
    if (state(planter, "trimmed") || !mayChange(player)) return;
    setStates(planter, { trimmed: true });
    clicked.dimension.playSound("mob.sheep.shear", clicked.center(), { volume: 1, pitch: 1 });
    wearHeld(player);
  } else if (growthSpot(planter) && useBonemeal(player, clicked)) growPlanter(planter);
}
const holdsPlanter = (b) => !b || /chain|rope|fence|_wall$|iron_bars|_support$|_post$/.test(b.typeId) || (!b.isAir && !b.isLiquid && !/air|water|lava|flower|torch|lantern|sign|button|carpet|vine|_trail$|leaves/.test(b.typeId));
for (const c of ["green", "pink"]) {
  onBlock(`hanging_planter_${c}`, {
    randomTick: ({ block }) => {
      if (state(block, "trimmed") || !chance(RT / 5)) return;
      growPlanter(block);
    },
    tick: ({ block }) => {
      if (!holdsPlanter(above(block))) breakNaturally(block);
    },
    interact: ({ block, player }) => tendPlanter(block, block, player),
    broken: ({ block, typeId }) => dropStrands(block, `${typeId}_trail`),
  });
  onBlock(`hanging_planter_${c}_trail`, {
    interact: ({ block, player }) => tendPlanter(planterOver(block), block, player),
    broken: ({ block, typeId }) => {
      dropStrands(block, typeId);
      const up = above(block);
      if (up?.typeId === typeId) setStates(up, { tip: true });
    },
  });
  onItemTap([`hanging_planter_${c}`, `hanging_planter_${c}_trail`], (s) => s.typeId === SHEARS || BONEMEALS.has(s.typeId));
}
