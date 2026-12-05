// Loading far ground for a moment (Java loads a chunk by reading it; Bedrock only reads what is loaded):
//   await loadAround(dim, pos, 1)   // the chunks round pos ticking until the block there can be read; true if it can
// A ticking area of the pack's own, removed again after a while; with none to be had, the tickingarea command.
import { world, system } from "@minecraft/server";

let seq = 0;
const wait = (t) => new Promise((r) => system.runTimeout(r, t));
const readable = (dim, p) => {
  try {
    return !!dim.getBlock(p);
  } catch {
    return false;
  }
};

/** Keeps the chunks within r chunks of pos loaded for `hold` ticks; resolves once pos can be read (false: it never could). */
export async function loadAround(dim, pos, r = 1, hold = 100) {
  if (readable(dim, pos)) return true;
  const id = `nw_load_${system.currentTick}_${seq++}`;
  const from = { x: Math.floor(pos.x) - 16 * r, y: Math.floor(pos.y), z: Math.floor(pos.z) - 16 * r };
  const to = { x: Math.floor(pos.x) + 16 * r, y: Math.floor(pos.y), z: Math.floor(pos.z) + 16 * r };
  let made = null;
  try {
    const m = world.tickingAreaManager;
    if (m && (!m.hasCapacity || m.hasCapacity({ dimension: dim, from, to }))) {
      const p = m.createTickingArea(id, { dimension: dim, from, to });
      made = "api";
      await Promise.race([p, wait(200)]);
    }
  } catch {
    made = null;
  }
  if (!made) {
    try {
      dim.runCommand(`tickingarea add ${from.x} ${from.y} ${from.z} ${to.x} ${to.y} ${to.z} ${id} true`);
      made = "cmd";
    } catch {}
  }
  for (let i = 0; i < 40 && !readable(dim, pos); i++) await wait(5);
  const ok = readable(dim, pos);
  system.runTimeout(() => {
    try {
      if (made === "api") world.tickingAreaManager.removeTickingArea(id);
      else if (made === "cmd") dim.runCommand(`tickingarea remove ${id}`);
    } catch {}
  }, ok ? hold : 1);
  return ok;
}
