// Cauldrons of our liquids (docs/spec/liquids.md 1.6, D35; Java's LiquidCauldrons, LiquidCauldronBlock): a bucket of
// ours fills any cauldron, an empty bucket takes a full one of ours back (bottles never: a level is a third of a
// bucket); pipes fill an empty cauldron and draw a full one a whole bucket at a time (the mercury one by hand only);
// mercury and liquid experience hurt what is in them. They break to a plain Cauldron.
import { system, BlockPermutation, ItemStack, GameMode } from "@minecraft/server";
import { onBlock, onItemTap } from "../lib/blocks.js";
import { registerFluidHolder, pourSound, swapHeld, familyOf, BUCKET } from "../lib/fluids.js";
import { state, held, isCreative } from "../lib/util.js";

export const CAULDRONS = {
  "nookworks:vegetable_oil_cauldron": { f: "vegetable_oil", bucket: "nookworks:vegetable_oil_bucket" },
  "nookworks:biodiesel_cauldron": { f: "biodiesel", bucket: "nookworks:biodiesel_bucket" },
  "nookworks:methanol_cauldron": { f: "methanol", bucket: "nookworks:methanol_bucket" },
  "nookworks:wood_vinegar_cauldron": { f: "wood_vinegar", bucket: "nookworks:wood_vinegar_bucket" },
  "nookworks:liquid_experience_cauldron": { f: "experience", bucket: "nookworks:experience_bucket" },
  "nookworks:mercury_cauldron": { f: "mercury", bucket: "nookworks:mercury_bucket" },
};
const OF_BUCKET = new Map(Object.entries(CAULDRONS).map(([b, c]) => [c.bucket, c.f]));
const OF_FLUID = new Map(Object.entries(CAULDRONS).map(([b, c]) => [c.f, b]));
// vanilla's buckets on one of ours replace what is in it (its default interactions)
const VANILLA = { "minecraft:water_bucket": "water", "minecraft:lava_bucket": "lava", "minecraft:powder_snow_bucket": "powder_snow" };
const isCauldron = (t) => t === "minecraft:cauldron" || !!CAULDRONS[t];

/** Sets a cauldron's contents: full of one of our liquids, full of water/lava/powder snow, or empty (null). */
export function setCauldron(block, f) {
  if (!f) block.setPermutation(BlockPermutation.resolve("minecraft:cauldron"));
  else if (VANILLA_LIQUID.has(f)) block.setPermutation(BlockPermutation.resolve("minecraft:cauldron", { fill_level: 6, cauldron_liquid: f }));
  else block.setPermutation(BlockPermutation.resolve(OF_FLUID.get(f), { "nookworks:level": 3 }));
}
const VANILLA_LIQUID = new Set(["water", "lava", "powder_snow"]);

/** What a held item does on a cauldron: "fill" (a bucket of ours on any; vanilla's on ours), "take" (an empty bucket
 *  on a full one of ours), or null. */
export function handAction(block, id) {
  if (!block || !isCauldron(block.typeId)) return null;
  if (OF_BUCKET.has(id)) return "fill";
  if (!CAULDRONS[block.typeId]) return null;
  if (VANILLA[id]) return "fill";
  if (id === "minecraft:bucket" && state(block, "level") === 3) return "take";
  return null;
}
/** Does it (the logic below the click); returns what the bucket becomes, or null. */
export function useOnCauldron(block, id) {
  const act = handAction(block, id);
  const at = block?.center?.() ?? block?.location;
  if (act === "fill") {
    const f = OF_BUCKET.get(id) ?? VANILLA[id];
    setCauldron(block, f);
    if (f === "powder_snow") {
      try {
        block.dimension.playSound("bucket.empty_powder_snow", at);
      } catch {}
    } else pourSound(block.dimension, at, f, false);
    return "minecraft:bucket";
  }
  if (act === "take") {
    const c = CAULDRONS[block.typeId];
    setCauldron(block, null);
    pourSound(block.dimension, at, c.f, false, { fill: true });
    return c.bucket;
  }
  return null;
}
const tapNames = ["minecraft:cauldron", ...Object.keys(CAULDRONS)];
// a vanilla cauldron is ours to handle only with a bucket of ours; ours with any bucket
onItemTap("minecraft:cauldron", (stack) => OF_BUCKET.has(stack.typeId));
onItemTap(Object.keys(CAULDRONS), (stack) => OF_BUCKET.has(stack.typeId) || !!VANILLA[stack.typeId] || stack.typeId === "minecraft:bucket");
onBlock(tapNames, {
  interact: ({ block, player }) => {
    const h = held(player);
    if (!h) return;
    const result = useOnCauldron(block, h.typeId);
    if (result) swapHeld(player, h, new ItemStack(result, 1));
  },
});

// ---- pipes: whole bucket or nothing; fill only an empty one, draw only a full one (Java's cauldron fluid content)
/** What a cauldron holds as a liquid: { f, full, empty }. */
function contentOf(b) {
  const ours = CAULDRONS[b.typeId];
  if (ours) return { f: ours.f, full: state(b, "level") === 3, empty: false, level: state(b, "level") ?? 0 };
  const lvl = b.permutation.getState("fill_level") ?? 0;
  if (lvl <= 0) return { f: null, full: false, empty: true, level: 0 };
  return { f: b.permutation.getState("cauldron_liquid") ?? "water", full: lvl >= 6, empty: false, level: Math.round(lvl / 2) };
}
// what pipes may fill a cauldron with (the mercury one is by hand only)
const PIPED = (f) => (familyOf(f) === "copper" || familyOf(f) === "exp") && (f === "water" || OF_FLUID.has(f));
function cauldronPort(b) {
  let now = contentOf(b);
  return {
    whole: BUCKET, cap: BUCKET,
    fluid: () => now.f,
    amount: () => (now.full ? BUCKET : now.f ? Math.round((BUCKET * now.level) / 3) : 0),
    accepts: (f) => now.empty && PIPED(f),
    gives: () => now.full && PIPED(now.f),
    room: (f) => (now.empty && PIPED(f) ? BUCKET : 0),
    insert(f, n) {
      if (!now.empty || n < BUCKET || !PIPED(f)) return 0;
      setCauldron(b, f);
      now = { f, full: true, empty: false, level: 3 };
      return BUCKET;
    },
    extract(n) {
      if (!now.full || n < BUCKET || !PIPED(now.f)) return 0;
      setCauldron(b, null);
      now = { f: null, full: false, empty: true, level: 0 };
      return BUCKET;
    },
  };
}
for (const t of tapNames) if (t !== "nookworks:mercury_cauldron") registerFluidHolder(t, (b) => [cauldronPort(b)]);

// ---- what is in them: mercury poisons, liquid experience burns (Java's MercuryBlock.poison, LiquidExperienceBlock.burn)
const VILLAGERS = new Set(["minecraft:villager", "minecraft:villager_v2", "minecraft:wandering_trader"]);
function exempt(e) {
  if (e.typeId !== "minecraft:player") return false;
  try {
    const m = e.getGameMode();
    return m === GameMode.Creative || m === GameMode.Spectator;
  } catch {
    return false;
  }
}
/** The living things in a cauldron below its liquid's top (Java: Y under pos.y + (6 + 3 * level) / 16). */
export function soaking(block) {
  const lvl = state(block, "level") ?? 3;
  const top = block.location.y + (6 + 3 * lvl) / 16;
  let list = [];
  try {
    list = block.dimension.getEntitiesAtBlockLocation(block.location);
  } catch {}
  return list.filter((e) => {
    try {
      return e.isValid && e.location.y < top && !!e.getComponent("minecraft:health") && e.typeId !== "minecraft:item" && !exempt(e);
    } catch {
      return false;
    }
  });
}
// every 20 ticks: every other beat
const hurtBeat = () => Math.floor(system.currentTick / 10) % 2 === 0;
function topUp(e, effect, ticks) {
  const cur = e.getEffect(effect);
  if (!cur || cur.duration <= 20) e.addEffect(effect, ticks, { amplifier: 0, showParticles: true });
}
export function poison(e, hurt = hurtBeat()) {
  try {
    topUp(e, "poison", 100);
    topUp(e, "nausea", 200);
    if (hurt) e.applyDamage(1, { cause: "magic" });
  } catch {}
}
/** The nearest other player within 32, credited with a kill; none for a player, a villager or trader, a named mob or a
 *  pet (Java's nearestPlayer). */
function creditFor(e) {
  if (e.typeId === "minecraft:player" || VILLAGERS.has(e.typeId) || e.nameTag) return undefined;
  try {
    if (e.getComponent("minecraft:is_tamed")) return undefined;
  } catch {}
  try {
    return e.dimension.getPlayers({ location: e.location, maxDistance: 32, closest: 1, excludeGameModes: [GameMode.Spectator] })[0];
  } catch {
    return undefined;
  }
}
export function burn(e, hurt = hurtBeat()) {
  if (!hurt) return;
  try {
    const by = creditFor(e);
    e.applyDamage(2, by ? { cause: "magic", damagingEntity: by } : { cause: "magic" });
  } catch {}
}
onBlock("mercury_cauldron", { tick: ({ block }) => soaking(block).forEach((e) => poison(e)) });
onBlock("liquid_experience_cauldron", { tick: ({ block }) => soaking(block).forEach((e) => burn(e)) });

/** Whether a plain Cauldron drops (Java's loot: a cauldron; requiresCorrectToolForDrops - mined with a pickaxe). */
export function dropsCauldron(player, item) {
  if (!player) return true; // blown up
  if (isCreative(player)) return false;
  try {
    return !!item?.hasTag("minecraft:is_pickaxe");
  } catch {
    return false;
  }
}
// they break to a plain Cauldron (their own loot is none)
onBlock(Object.keys(CAULDRONS), {
  broken: ({ block, dim, player, item }) => {
    if (!dropsCauldron(player, item)) return;
    try {
      (dim ?? block.dimension).spawnItem(new ItemStack("minecraft:cauldron", 1), { x: block.location.x + 0.5, y: block.location.y + 0.5, z: block.location.z + 0.5 });
    } catch {}
  },
});
