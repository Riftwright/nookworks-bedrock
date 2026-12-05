// What the tools share: wear as Java's hurtAndBreak (Unbreaking), faces, place sounds, and the facts about blocks
// Bedrock gives scripts no way to ask (hardness, a full cube, a block entity, what a tool mines).
import { world, system, ItemStack, EquipmentSlot } from "@minecraft/server";
import { held, setHeld, isCreative, blockAt, DIRS, add, actionbar } from "../lib/util.js";
import { tagItems } from "../lib/ids.js";
import { handlers } from "../lib/blocks.js";
import { invs } from "../lib/invent.js";
import { DATA } from "../generated/data.js";
import { setting } from "./settings.js";

export const FACE = { Up: "up", Down: "down", North: "north", South: "south", East: "east", West: "west" };
export const AXIS = { up: "y", down: "y", north: "z", south: "z", east: "x", west: "x" };

/** A setting, or its default while settings.js does not know it. */
export function opt(name, dflt) {
  const v = setting(name);
  return v === undefined ? dflt : v;
}

/** Points Unbreaking lets through of n (Bedrock's own chance per point). */
export function rollWear(stack, n) {
  const dur = stack?.getComponent("minecraft:durability");
  if (!dur) return 0;
  const lvl = stack.getComponent("minecraft:enchantable")?.getEnchantment("unbreaking")?.level ?? 0;
  let took = 0;
  for (let i = 0; i < n; i++) if (Math.random() * 100 < dur.getDamageChance(lvl)) took++;
  return took;
}

/** Wears the item in the main hand n points as Java's hurtAndBreak (none in creative); returns the points taken. */
export function wearHeld(player, n = 1) {
  if (n <= 0 || isCreative(player)) return 0;
  const s = held(player);
  const dur = s?.getComponent("minecraft:durability");
  if (!dur) return 0;
  const took = rollWear(s, n);
  if (!took) return 0;
  if (dur.damage + took >= dur.maxDurability) {
    setHeld(player, undefined);
    player.playSound("random.break");
  } else {
    dur.damage += took;
    setHeld(player, s);
  }
  return took;
}

/** Points left before the item breaks (Infinity when it does not wear). */
export function usesLeft(stack) {
  const dur = stack?.getComponent("minecraft:durability");
  return dur ? dur.maxDurability - dur.damage : Infinity;
}

export function offhand(player) {
  return player.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Offhand);
}
export function setOffhand(player, stack) {
  player.getComponent("minecraft:equippable")?.setEquipment(EquipmentSlot.Offhand, stack);
}

/** A red overlay message, as Java's refusals. */
export function refuse(player, key, ...args) {
  const with_ = args.length ? { with: { rawtext: args.map((a) => (typeof a === "object" ? a : { text: String(a) })) } } : {};
  actionbar(player, { rawtext: [{ text: "§c" }, { translate: key, ...with_ }] });
}
export function say(player, key, ...args) {
  const with_ = args.length ? { with: { rawtext: args.map((a) => (typeof a === "object" ? a : { text: String(a) })) } } : {};
  actionbar(player, { translate: key, ...with_ });
}
export const dirName = (d) => ({ translate: `direction.nookworks.${d}` });

/** May this player change blocks (Java mayBuild: not adventure or spectator). */
export function mayBuild(player) {
  try {
    const m = String(player.getGameMode()).toLowerCase();
    return m !== "adventure" && m !== "spectator";
  } catch {
    return true;
  }
}

/** Is nothing in block reach where the player looks (Java's "use at the air"). */
export function lookingAtAir(player, reach = 5) {
  try {
    return !player.getBlockFromViewDirection({ maxDistance: reach, includeLiquidBlocks: false, includePassableBlocks: true });
  } catch {
    return true;
  }
}

// ---- sounds of blocks (Bedrock's "use.<material>" place sounds, "dig.<material>" break, "hit.<material>")
const MATERIAL = [
  [/wool|carpet/, "cloth"], [/(^|:)(sand|red_sand)$|concrete_powder|suspicious_sand/, "sand"], [/gravel|dirt|farmland|podzol|mycelium|clay$|grass_path|dirt_path|stony_dirt/, "gravel"],
  [/snow/, "snow"], [/leaves|grass|sapling|flower|tulip|orchid|allium|bluet|daisy|poppy|dandelion|cornflower|lily|fern|bush|hay|vine|kelp|seagrass|moss|azalea|crop|wheat|planter|petals|rose$|peony|lilac|sunflower/, "grass"],
  [/ladder/, "ladder"], [/planks|_log$|_wood$|_stem$|hyphae|fence|door|sign|chest|barrel|bookshelf|crafting_table|_stairs|_slab|bench|desk|chair|stool|shelf|support|lectern|loom|composter|note_?block|jukebox|cartography|fletching|smithing|beehive|bee_nest|bamboo|scaffolding|crate|tray/, "wood"],
];
export function material(typeId) {
  if (/(stone|brick|deepslate|blackstone|copper|iron|gold|tuff)_.*(stairs|slab)/.test(typeId)) return "stone";
  for (const [re, m] of MATERIAL) if (re.test(typeId)) return m;
  return "stone";
}
export function placeSound(dim, pos, typeId, volume = 1, pitch = 1) {
  try {
    dim.playSound(`use.${material(typeId)}`, pos, { volume, pitch });
  } catch {}
}
export function breakSound(dim, pos, typeId, volume = 1, pitch = 1) {
  try {
    dim.playSound(`dig.${material(typeId)}`, pos, { volume, pitch });
  } catch {}
}
export function hitSound(dim, pos, typeId, volume = 1, pitch = 1) {
  try {
    dim.playSound(`hit.${material(typeId)}`, pos, { volume, pitch });
  } catch {}
}

// ---- what Bedrock does not tell scripts about blocks

/** Java's destroy time (hardness) of a block; ours come from the converter (DATA.hardness). */
const HARD = [
  [/^minecraft:(bedrock|barrier|(chain_|repeating_)?command_block|structure_(block|void)|jigsaw|end_portal|end_portal_frame|end_gateway|portal|light_block.*|reinforced_deepslate|moving_block|allow|deny|border_block|invisible_bedrock|trial_spawner|vault)$/, -1],
  [/^minecraft:(obsidian|crying_obsidian|respawn_anchor|netherite_block)$/, 50], [/^minecraft:ancient_debris$/, 30], [/^minecraft:ender_chest$/, 22.5],
  [/^minecraft:(enchanting_table|anvil|chipped_anvil|damaged_anvil|iron_block|diamond_block|emerald_block|redstone_block|coal_block|iron_bars|iron_door|iron_trapdoor|raw_(iron|copper|gold)_block|mob_spawner|bell|lodestone)$/, 5],
  [/^minecraft:deepslate_.*_ore$|^minecraft:lit_deepslate_redstone_ore$/, 4.5], [/^minecraft:(cobweb|web)$/, 4],
  [/^minecraft:(cobbled_deepslate|polished_deepslate|deepslate_(bricks|tiles)|cracked_deepslate_(bricks|tiles)|chiseled_deepslate|furnace|lit_furnace|blast_furnace|lit_blast_furnace|smoker|lit_smoker|dispenser|dropper|stonecutter_block)$|^minecraft:(cobbled_deepslate|polished_deepslate|deepslate_brick|deepslate_tile)_(stairs|slab|double_slab|wall)$/, 3.5],
  [/_ore$|^minecraft:lit_redstone_ore$|^minecraft:(deepslate|end_stone|end_bricks|end_stone_brick.*|gold_block|lapis_block|hopper|observer|beacon|conduit|copper_bulb|.*copper$|.*cut_copper.*|copper_block|.*copper_(grate|door|trapdoor|bulb))$/, 3],
  [/^minecraft:blue_ice$/, 2.8], [/^minecraft:(crafting_table|chest|trapped_chest|barrel|cartography_table|fletching_table|smithing_table|loom)$/, 2.5],
  [/_log$|_wood$|_stem$|hyphae|planks|^minecraft:(.*_fence|fence_gate|.*_fence_gate|bone_block|bricks|brick_block|nether_brick|red_nether_brick|cobblestone|mossy_cobblestone|polished_blackstone|smooth_stone|smooth_sandstone|smooth_red_sandstone|jukebox|campfire|soul_campfire|lectern|bookshelf_?|grindstone|bamboo_block)$|cobblestone_(stairs|slab|wall)|brick_(stairs|slab|wall)/, 2],
  [/concrete$/, 1.8],
  [/^minecraft:(stone|granite|diorite|andesite|polished_(granite|diorite|andesite)|stone_bricks|mossy_stone_bricks|cracked_stone_bricks|chiseled_stone_bricks|tuff|.*tuff.*|blackstone|gilded_blackstone|polished_blackstone_bricks|dripstone_block|amethyst_block|budding_amethyst|amethyst_cluster|prismarine|dark_prismarine|prismarine_bricks|purpur_block|purpur_pillar|piston|sticky_piston|bookshelf|mud_bricks|crafter|stonecutter)$/, 1.5],
  [/glazed_terracotta$/, 1.4], [/terracotta$|^minecraft:hardened_clay$/, 1.25], [/basalt$/, 1.25],
  [/^minecraft:(packed_mud|pumpkin|carved_pumpkin|lit_pumpkin|melon_block)$/, 1],
  [/sandstone/, 0.8], [/^minecraft:(quartz_block|quartz_bricks|quartz_pillar|chiseled_quartz_block|note_?block|noteblock)$|wool$/, 0.8],
  [/^minecraft:(calcite|monster_egg|infested_.*)$/, 0.75],
  [/^minecraft:(clay|gravel|grass_block|grass|mycelium|farmland|grass_path|dirt_path|sponge|wet_sponge)$/, 0.6],
  [/^minecraft:(dirt|coarse_dirt|podzol|sand|red_sand|soul_sand|soul_soil|mud|rooted_dirt|dirt_with_roots|magma|ice|packed_ice|hay_block|.*concrete_powder|cake|frosted_ice)$/, 0.5],
  [/^minecraft:netherrack$|nylium$/, 0.4], [/glass|^minecraft:(glowstone|sea_lantern|redstone_lamp|lit_redstone_lamp)$/, 0.3],
  [/leaves|^minecraft:(snow|sculk|sculk_vein|.*bed)$/, 0.2],
  [/^minecraft:(snow_layer|air)$|flower|sapling|torch|grass$|fern|bush|vine|rail|button|lever|redstone_wire|carpet|tulip|orchid|allium|bluet|daisy|poppy|dandelion|cornflower|lily|crop|wheat|carrots|potatoes|beetroot|kelp|seagrass|fire$|sugar_cane|reeds|mushroom$|fungus|roots|sprouts|petals|pressure_plate|candle$|flower_pot/, 0],
];
export function hardness(typeId) {
  if (typeId.startsWith("nookworks:")) return DATA.hardness?.[typeId.slice(10)] ?? 1.5;
  for (const [re, h] of HARD) if (re.test(typeId)) return h;
  return 1.5;
}

/** Shapes that do not fill their square (Java's isCollisionShapeFullBlock false); ours from the converter. */
const NOT_FULL = /slab$|stairs|fence|_wall$|^minecraft:(cobblestone_wall|border_block)$|pane|iron_bars|door|carpet|button|lever|torch|sign|banner|pressure_plate|rail|flower|tulip|orchid|allium|bluet|daisy|poppy|dandelion|cornflower|lily|sapling|bed$|cake|candle|lantern|chain$|ladder|vine|snow_layer|skull|_head$|flower_pot|cactus|soul_sand|mud$|honey_block|farmland|grass_path|dirt_path|anvil|hopper|cauldron|brewing_stand|enchanting_table|end_portal_frame|lectern|grindstone|stonecutter|bell$|campfire|composter|scaffolding|daylight_detector|sculk_sensor|sculk_shrieker|conduit|amethyst_cluster|_bud$|pointed_dripstone|azalea$|dripleaf|chest$|trapped_chest|ender_chest|shulker_box|repeater|comparator|leaves$|^minecraft:(air|water|lava|flowing_water|flowing_lava|fire|soul_fire|cobweb|web|light_block.*|structure_void|bubble_column|kelp|seagrass|short_grass|tall_grass|fern|large_fern|deadbush|sweet_berry_bush|bamboo|bamboo_sapling|sugar_cane|reeds|cocoa|frog_spawn|turtle_egg|sniffer_egg|sea_pickle|decorated_pot|calibrated_sculk_sensor|lightning_rod|end_rod|heavy_core|chorus_plant|chorus_flower|piston_arm_collision|sticky_piston_arm_collision|moving_block|tripwire|tripwire_hook|redstone_wire|wither_rose|spore_blossom|hanging_roots|glow_lichen|sculk_vein|small_dripleaf_block|big_dripleaf|mangrove_propagule|pink_petals|creaking_heart_x)$/;
export function fullCubeType(t) {
  if (t.startsWith("nookworks:")) return !!DATA.fullCube?.includes(t.slice(10));
  if (/double_slab$/.test(t)) return true;
  if (/leaves$/.test(t)) return true; // leaves fill their square in Java's collision
  return !NOT_FULL.test(t);
}
export function fullCube(block) {
  if (!block || block.isAir || block.isLiquid) return false;
  return fullCubeType(block.typeId);
}

/** Java blocks with a block entity (Bedrock keeps its own list: a flower pot has one there, not in Java). */
const BE = /chest$|barrel|furnace|smoker|hopper|dispenser|dropper|shulker_box|brewing_stand|beacon|enchanting_table|jukebox|lectern|sign$|_sign|banner|skull|_head$|bed$|^minecraft:bell$|campfire|beehive|bee_nest|spawner|conduit|end_gateway|structure_block|command_block|comparator|daylight_detector|sculk_sensor|sculk_catalyst|sculk_shrieker|chiseled_bookshelf|decorated_pot|crafter|vault|creaking_heart|moving_block|piston_arm|^minecraft:end_portal$|jigsaw|_shelf$|^minecraft:shelf$|brushable|suspicious_(sand|gravel)|test_block/;
export function hasBlockEntityType(t) {
  if (t.startsWith("nookworks:")) return !!(handlers.get(t)?.tick || invs.has(t) || DATA.blockEntities?.includes(t.slice(10)));
  return BE.test(t);
}
export function hasBlockEntity(block) {
  if (hasBlockEntityType(block.typeId)) return true;
  if (block.typeId.startsWith("nookworks:")) return false;
  try {
    return !!block.getComponent("minecraft:inventory");
  } catch {
    return false;
  }
}

/** Squares a block may be placed into (Java canBeReplaced, #minecraft:replaceable). */
const REPLACEABLE = /^minecraft:(air|water|flowing_water|lava|flowing_lava|short_grass|tallgrass|tall_grass|fern|large_fern|deadbush|seagrass|fire|soul_fire|vine|glow_lichen|resin_clump|structure_void|crimson_roots|warped_roots|nether_sprouts|hanging_roots|leaf_litter|short_dry_grass|tall_dry_grass|bush|bubble_column|light_block.*)$/;
export function replaceable(block) {
  if (!block) return false;
  if (block.isAir || block.isLiquid) return true;
  if (block.typeId === "minecraft:snow_layer") return (block.permutation.getState("height") ?? 0) === 0;
  return REPLACEABLE.test(block.typeId);
}

/** Java's mineable/<tool> tags, as Bedrock ids (a double slab is its slab). */
export function mineable(block, tool) {
  const t = block.typeId.replace(/_double_slab$/, "_slab");
  if (tagItems(`block:minecraft:mineable/${tool}`).has(t)) return true;
  try {
    return block.hasTag(`minecraft:is_${tool}_item_destructible`);
  } catch {
    return false;
  }
}

/** Ores (Java #c:ores, #minecraft:ores): the vein they belong to, or null. */
export function oreKind(typeId) {
  if (typeId === "minecraft:ancient_debris") return "netherite_scrap";
  const m = typeId.match(/^minecraft:(?:lit_)?(?:deepslate_|nether_)?([a-z]+)_ore$/);
  if (!m) return null;
  return m[1] === "quartz" ? "quartz" : m[1];
}

/** XP an ore lets out when mined without Silk Touch (Java's ExperienceDropping ranges). */
const ORE_XP = { coal: [0, 2], diamond: [3, 7], emerald: [3, 7], lapis: [2, 5], redstone: [1, 5], quartz: [2, 5] };
export function oreXp(typeId) {
  if (typeId === "minecraft:nether_gold_ore") return [0, 1];
  return ORE_XP[oreKind(typeId)] ?? null;
}

const TIERS = ["wooden", "golden", "stone", "copper", "iron", "diamond", "netherite"];
export function toolTier(item) {
  for (let i = TIERS.length - 1; i >= 0; i--) if (item.hasTag(`minecraft:${TIERS[i]}_tier`)) return TIERS[i];
  if (item.typeId.startsWith("nookworks:velarium")) return "netherite";
  return "wooden";
}
/** Whether the tool's tier is enough to get drops of the block (Bedrock's tier tags on the block). */
export function tierEnough(block, item) {
  const t = TIERS.indexOf(toolTier(item));
  for (const need of ["netherite", "diamond", "iron", "copper", "stone"])
    if (block.hasTag(`minecraft:${need}_tier_destructible`)) return t >= TIERS.indexOf(need);
  return true;
}

export { world, system, ItemStack, blockAt, DIRS, add };
