// Block drops that depend on states or tools (Java loot tables in DATA.blockLoot, evaluated here): crops' ages,
// silk touch, shears... Those blocks have an empty Bedrock loot table; a block whose Java table only drops itself
// keeps Bedrock's own drop (tools/convert.py simple_self_drop).
import { ItemStack } from "@minecraft/server";
import { onAnyBreak } from "../lib/blocks.js";
import { roll } from "../lib/loot.js";
import { DATA } from "../generated/data.js";
import { world, system } from "@minecraft/server";
import { isCreative, safe, blockAt } from "../lib/util.js";

export function statesOf(perm) {
  const out = {};
  for (const [k, v] of Object.entries(perm.getAllStates())) {
    const name = k.replace(/^nookworks:/, "");
    out[name] = v;
    if (k === "minecraft:cardinal_direction" || k === "minecraft:facing_direction") out.facing = v;
    if (k === "minecraft:vertical_half") out.half = v;
  }
  return out;
}

export function dropLoot(dim, pos, typeId, perm, ctx = {}) {
  const b = typeId.slice(10);
  const table = DATA.blockLoot[b];
  if (!table) return false;
  const tool = ctx.item;
  const silk = !!tool?.getComponent("minecraft:enchantable")?.getEnchantment("silk_touch");
  const fortune = tool?.getComponent("minecraft:enchantable")?.getEnchantment("fortune")?.level ?? 0;
  const out = roll(table, { tool, silk, fortune, states: statesOf(perm), explosion: ctx.explosion, player: ctx.player });
  for (const o of out) {
    let n = o.n;
    while (n > 0) {
      let s;
      try {
        s = new ItemStack(o.id, Math.min(n, 64));
      } catch {
        break;
      }
      n -= s.amount;
      dim.spawnItem(s, { x: pos.x + 0.5, y: pos.y + 0.4, z: pos.z + 0.5 });
    }
  }
  return true;
}

/** Blocks whose own script drops their item with what it keeps (a machine's power, a tank's liquid, a crate's load):
 * their Java table is not rolled here as well, or they would drop twice. */
export const selfDropping = new Set();

/**
 * A block dug by a script (felling, vein mining, a hammer, the wand's Replace) rather than by the game: one of ours by
 * its Java table where the script rolls it, anything else by Bedrock's own table through /loot (a vanilla block; one of
 * ours whose Java table only drops itself, such as a Dawnwood log; a plant's plain pools; a wall form's standing item),
 * which `run` sends with the tool ("mainhand" run as the player, or an item id). One of ours whose own script drops it
 * gets nothing here (selfDropping).
 */
export function dropDug(dim, pos, typeId, perm, ctx, run, tool = "") {
  const ours = typeId.startsWith("nookworks:");
  if (ours && (dropLoot(dim, pos, typeId, perm, ctx) || selfDropping.has(typeId))) return;
  const { x, y, z } = pos;
  try {
    run(`loot spawn ${x} ${y} ${z} mine ${x} ${y} ${z} ${tool}`.trim());
  } catch {}
}

onAnyBreak(({ block, dim, perm, player, item, typeId }) => {
  if (!typeId.startsWith("nookworks:") || !DATA.blockLoot[typeId.slice(10)] || selfDropping.has(typeId)) return;
  if (player && isCreative(player)) return;
  dropLoot(dim, block.location, typeId, perm, { item, player });
});

/** A blast took one of ours: the table's own survives_explosion / explosion_decay decide (lib/loot.js), as Java's; a
 * table without them drops all. */
export function blastDrops(e) {
  const t = e.explodedBlockPermutation.type.id;
  if (t.startsWith("nookworks:") && DATA.blockLoot[t.slice(10)] && !selfDropping.has(t))
    dropLoot(e.dimension, e.block.location, t, e.explodedBlockPermutation, { explosion: true });
}
world.afterEvents.blockExplode.subscribe(safe(blastDrops, "explodeDrops"));

// Our plants on a placement filter (tools/behaviors.py PLACED_ON) are popped by Bedrock when their ground goes, with
// what Bedrock's own table holds: their plain pools (behaviors.py NATIVE_LOOT, written by convert.py convert_loot).
// Java's updateShape rolls the whole table. Only the Onions' table holds more (the ripe extra, left in DATA.blockLoot);
// the Sunflower Crop's, End Sprout's and Dawnwood Sapling's are all plain, so nothing more is rolled for them here
// (they stay listed should their tables hold more one day).
// The ground broken by a player (beforeEvents.playerBreakBlock), the rest is rolled once the plant is gone a tick
// later. Popped another way (trampled farmland or tilled soil, a blast under it, a piston), the rest is not: GAPS.md.
// (Corn and rice have no placement filter: crops.js takes them away itself, with their whole loot.)
const STANDS_ON = new Set(["nookworks:onions", "nookworks:sunflower_crop", "nookworks:end_sprout", "nookworks:dawnwood_sapling"]);
/** The ground at `pos` going: a plant of ours on it that is gone a tick later drops its loot. */
export function groundGoing(dim, pos) {
  const up = blockAt(dim, { x: pos.x, y: pos.y + 1, z: pos.z });
  if (!up || !STANDS_ON.has(up.typeId)) return;
  const typeId = up.typeId, perm = up.permutation, at = up.location;
  system.run(
    safe(() => {
      if (blockAt(dim, at)?.typeId !== typeId) dropLoot(dim, at, typeId, perm);
    }, "uprooted")
  );
}
world.beforeEvents.playerBreakBlock.subscribe((e) => groundGoing(e.block.dimension, e.block.location));
