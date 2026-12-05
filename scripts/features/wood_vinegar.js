// Wood vinegar sprinkled on a field (docs/spec/liquids.md 1.14, D37; Java's WoodVinegarItem, feature/WoodVinegar): a
// bottle used on farmland or tilled Nourished Soil, or on a crop standing on it, treats the 5x5 square about it (at its
// height or one up or down) for three days; treated Nourished Soil wears out half as often.
import { world, system, ItemStack, MolangVariableMap, GameMode } from "@minecraft/server";
import { blockAt, state, held, actionbar, tr, safe } from "../lib/util.js";
import { swapHeld } from "../lib/fluids.js";
import { isTied } from "./tied_loads.js";

export const LASTS = 72000;
const REACH = 2;
const BOTTLE = "nookworks:wood_vinegar";

export const chunkKey = (dim, p) => `nw_wv|${dim.id}|${Math.floor(p.x / 16)},${Math.floor(p.z / 16)}`;
const posOf = (p) => `${p.x},${p.y},${p.z}`;
function readChunk(k) {
  try {
    const raw = world.getDynamicProperty(k);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
const now = () => world.getAbsoluteTime();

/** Whether the ground at p is treated (its three days not run out). A chunk whose squares have all worn off is let go
 *  of (a sprinkle prunes what has worn off where it goes), so nothing is kept for ever. */
export function isTreated(block) {
  if (!block) return false;
  const k = chunkKey(block.dimension, block.location);
  const m = readChunk(k);
  const until = m[posOf(block.location)] ?? 0;
  const t = now();
  if (until && until <= t && Object.values(m).every((u) => u <= t))
    system.run(() => {
      if (Object.values(readChunk(k)).every((u) => u <= now())) world.setDynamicProperty(k, undefined);
    });
  return until > t;
}
/** Ground that takes it: farmland, or tilled Nourished Soil. */
export function takes(b) {
  return !!b && (b.typeId === "minecraft:farmland" || (b.typeId === "nookworks:nourished_soil" && state(b, "tilled") === true));
}
/** Treats the square about `center`; returns how many blocks were treated. */
export function sprinkle(dim, center) {
  const until = now() + LASTS;
  const changed = new Map();
  let treated = 0;
  for (let dx = -REACH; dx <= REACH; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dz = -REACH; dz <= REACH; dz++) {
        const p = { x: center.x + dx, y: center.y + dy, z: center.z + dz };
        if (!takes(blockAt(dim, p))) continue;
        const k = chunkKey(dim, p);
        let m = changed.get(k);
        if (!m) {
          m = readChunk(k);
          const t = now();
          for (const [q, u] of Object.entries(m)) if (u <= t) delete m[q]; // what has worn off
          changed.set(k, m);
        }
        m[posOf(p)] = until;
        treated++;
        dust(dim, p);
      }
  for (const [k, m] of changed) world.setDynamicProperty(k, Object.keys(m).length ? JSON.stringify(m) : undefined);
  return treated;
}
function dust(dim, p) {
  // Java's dust of colour 0x6E4A2A, four to a block
  let vars;
  try {
    vars = new MolangVariableMap();
    vars.setColorRGB("variable.color", { red: 0x6e / 255, green: 0x4a / 255, blue: 0x2a / 255 });
  } catch {
    vars = undefined;
  }
  for (let i = 0; i < 4; i++) {
    const at = { x: p.x + 0.5 + (Math.random() - 0.5) * 0.6, y: p.y + 1.05, z: p.z + 0.5 + (Math.random() - 0.5) * 0.6 };
    try {
      dim.spawnParticle("minecraft:redstone_wire_dust_particle", at, vars);
    } catch {}
  }
}
/** The ground a click means: the block itself, or what a crop stands on (two down from a tall crop's top). */
export function groundFor(block) {
  if (takes(block)) return block;
  const top = state(block, "half") === "upper";
  const g = blockAt(block.dimension, { x: block.location.x, y: block.location.y - (top ? 2 : 1), z: block.location.z });
  return takes(g) ? g : null;
}

world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || e.itemStack?.typeId !== BOTTLE) return;
  if (isTied(e.block)) return; // a tied load: the click is the rope's (tied_loads.js)
  const ground = groundFor(e.block);
  if (!ground) return;
  const player = e.player;
  try {
    if (player.getGameMode() === GameMode.Adventure) return; // Java: not in adventure mode (mayUseItemAt)
  } catch {}
  e.cancel = true;
  const loc = { ...ground.location };
  const dim = ground.dimension;
  system.run(
    safe(() => {
      const treated = sprinkle(dim, loc);
      try {
        dim.playSound("bottle.empty", { x: loc.x + 0.5, y: loc.y + 0.5, z: loc.z + 0.5 }, { volume: 0.8, pitch: 0.9 }); // Java WoodVinegarItem: BOTTLE_EMPTY
      } catch {}
      const h = held(player);
      if (h?.typeId === BOTTLE) swapHeld(player, h, new ItemStack("minecraft:glass_bottle", 1));
      actionbar(player, tr("message.nookworks.wood_vinegar.sprinkled", treated));
    }, "woodVinegar")
  );
});
