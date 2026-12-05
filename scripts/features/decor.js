// Lights and small decor (docs/spec/decor.md 1.5, 1.6; docs/java_spec.md §14, §11 warp anchor / dark matter).
import { world, system, ItemStack, BlockPermutation, GameMode } from "@minecraft/server";
import { onBlock, onAnyPlace, redstoneIn, handlers } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { DIRS, add, blockAt, held, setHeld, consumeHeld, state, setStates, isCreative, give, tr, actionbar, safe, isSolidBlock, chance } from "../lib/util.js";
import { play } from "../lib/sound.js";
import { DATA } from "../generated/data.js";
import { dropLoot } from "./drops.js";
import { setting } from "./settings.js";

// ---- shared bits for the decor files

export function isAdventure(player) {
  try {
    const m = player.getGameMode();
    return m === GameMode.Adventure || m === GameMode.Spectator;
  } catch {
    return false;
  }
}

/** Wears the held item by n, as Java's hurtAndBreak (Unbreaking spares it; none in creative; broken at the end). */
export function wearHeld(player, n = 1) {
  if (isCreative(player)) return;
  const h = held(player);
  const dur = h?.getComponent("minecraft:durability");
  if (!dur) return;
  let level = 0;
  try {
    level = h.getComponent("minecraft:enchantable")?.getEnchantment("unbreaking")?.level ?? 0;
  } catch {}
  for (let i = 0; i < n; i++) if (!level || Math.random() < 1 / (level + 1)) dur.damage = Math.min(dur.maxDurability + 1, dur.damage + 1);
  if (dur.damage > dur.maxDurability) {
    setHeld(player, undefined);
    player.dimension.playSound("random.break", player.location);
  } else setHeld(player, h);
}

/** Puts a filled result in place of one of the held item (Java's ItemUtils.createFilledResult). */
export function swapHeld(player, result) {
  const h = held(player);
  if (isCreative(player)) {
    const inv = player.getComponent("minecraft:inventory")?.container;
    let has = false;
    for (let i = 0; inv && i < inv.size && !has; i++) has = inv.getItem(i)?.typeId === result.typeId;
    if (!has) give(player, result);
    return;
  }
  if (!h || h.amount <= 1) setHeld(player, result);
  else {
    h.amount--;
    setHeld(player, h);
    give(player, result);
  }
}

// FIRESTARTER_LIGHT: flint and steel (worn 1) and fire charges (one used), with their own sounds
const IGNITERS = new Set(["minecraft:flint_and_steel", "minecraft:fire_charge"]);
export const isIgniter = (stack) => !!stack && IGNITERS.has(stack.typeId);
/** steady: Java's Lanterns.useLighter plays the sounds at pitch 1 (the items' own use on a candle or sconce varies it). */
export function useIgniter(player, block, steady = false) {
  const h = held(player);
  if (!isIgniter(h)) return false;
  if (h.typeId === "minecraft:fire_charge") {
    consumeHeld(player);
    block.dimension.playSound("item.firecharge.use", block.center(), { pitch: steady ? 1 : 1 + (Math.random() - Math.random()) * 0.2 });
  } else {
    wearHeld(player, 1);
    block.dimension.playSound("fire.ignite", block.center(), { pitch: steady ? 1 : 0.8 + Math.random() * 0.4 });
  }
  return true;
}

/** Java's canSupportCenter: a full face, or a post, wall, fence, chain or rope there. */
export function holdsUp(b) {
  if (!b) return true; // not loaded: leave it be
  return isSolidBlock(b) || /fence|_wall$|cobblestone_wall|chain|iron_bars|_support$|rope|_post$/.test(b.typeId);
}

/** Breaks a block of ours as its support going would: what it holds and its drops fall, then it is gone. */
export function breakNaturally(block) {
  const perm = block.permutation, typeId = block.typeId, dim = block.dimension, loc = block.location;
  if (typeId.startsWith("nookworks:") && DATA.blockLoot[typeId.slice(10)]) dropLoot(dim, loc, typeId, perm);
  const h = handlers.get(typeId);
  if (h?.broken) safe(h.broken, "broken")({ block, dim, perm, typeId, natural: true });
  store.remove(block);
  dim.runCommand(`setblock ${loc.x} ${loc.y} ${loc.z} air destroy`);
}

const smoke = (dim, p, n = 1, spread = 0) => {
  for (let i = 0; i < n; i++) {
    try {
      dim.spawnParticle("minecraft:basic_smoke_particle", { x: p.x + (Math.random() - 0.5) * 2 * spread, y: p.y + (Math.random() - 0.5) * 2 * spread, z: p.z + (Math.random() - 0.5) * 2 * spread });
    } catch {}
  }
};
// Java's animateTick reaches a block near a player about 0.0229 times a tick: once in 4.4 of our 10-tick ticks
const DISPLAY_TICKS = 667 / 32 ** 3 + 667 / 64 ** 3;
const shown = (p) => chance(1 - (1 - DISPLAY_TICKS * p) ** 10);
const nearPlayer = (block, r = 32) => block.dimension.getPlayers({ location: block.center(), maxDistance: r }).length > 0;

// ---- lanterns: sneak + empty main hand puts a lit one out (it becomes our unlit block); an igniter lights it again
const LANTERNS = ["lantern", "soul_lantern", "copper_lantern", "exposed_copper_lantern", "weathered_copper_lantern",
  "oxidized_copper_lantern", "waxed_copper_lantern", "waxed_exposed_copper_lantern", "waxed_weathered_copper_lantern",
  "waxed_oxidized_copper_lantern"];
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || isAdventure(e.player)) return;
  const t = e.block.typeId;
  const name = t.replace(/^(minecraft|nookworks):(unlit_)?/, "");
  if (!LANTERNS.includes(name)) return;
  const block = e.block, player = e.player;
  if (t === `minecraft:${name}` && player.isSneaking && !e.itemStack) {
    e.cancel = true;
    system.run(() => {
      const hanging = !!block.permutation.getState("hanging");
      block.setPermutation(BlockPermutation.resolve(`nookworks:unlit_${name}`, { "nookworks:hanging": hanging }));
      block.dimension.playSound("extinguish.candle", block.center());
      smoke(block.dimension, block.center(), 4, 0.1);
    });
  } else if (t === `nookworks:unlit_${name}` && isIgniter(e.itemStack)) {
    e.cancel = true;
    system.run(() => {
      const hanging = !!state(block, "hanging");
      useIgniter(player, block, true);
      try {
        block.setPermutation(BlockPermutation.resolve(`minecraft:${name}`, { hanging }));
      } catch {
        block.setType(`minecraft:${name}`);
      }
    });
  }
});

// ---- sconce / wall sconce: placed unlit, lit by an igniter or a burning arrow; an empty main hand snuffs it
const SCONCE_FLAME = { "nookworks:sconce": [0.5, 10 / 16, 0.5] };
function flameOf(block) {
  if (block.typeId === "nookworks:wall_sconce") {
    // candle 4.5 px out from the wall, flame 13.5 px up (the wall is behind the way it faces)
    const f = DIRS[state(block, "minecraft:cardinal_direction") ?? "north"];
    return { x: block.location.x + 0.5 - f.x * (3.5 / 16), y: block.location.y + 13.5 / 16, z: block.location.z + 0.5 - f.z * (3.5 / 16) };
  }
  const o = SCONCE_FLAME[block.typeId] ?? [0.5, 0.6, 0.5];
  return { x: block.location.x + o[0], y: block.location.y + o[1], z: block.location.z + o[2] };
}
function snuff(block, flame) {
  setStates(block, { lit: false });
  smoke(block.dimension, flame);
  block.dimension.playSound("extinguish.candle", block.center());
}
onBlock(["sconce", "wall_sconce"], {
  interact: ({ block, player }) => {
    if (state(block, "lit")) {
      if (!held(player) && !isAdventure(player)) snuff(block, flameOf(block));
    } else if (!isAdventure(player) && useIgniter(player, block)) setStates(block, { lit: true }); // an item's use: not in adventure
  },
  tick: ({ block }) => {
    if (!state(block, "lit") || !shown(1) || !nearPlayer(block, 24)) return;
    const f = flameOf(block);
    try {
      block.dimension.spawnParticle("minecraft:candle_flame_particle", f);
      if (chance(1 / 3)) smoke(block.dimension, { x: f.x, y: f.y + 0.05, z: f.z });
    } catch {}
  },
});

// ---- oil lamp: oil in half bottles, two bottles fill the dish; half a bottle burns 6,000 t in 10 steps
const OIL_FULL = 4, OIL_BOTTLE = 2, STEPS = 10, STEP = 600;
function lampFlame(block) {
  const f = DIRS[state(block, "minecraft:cardinal_direction") ?? "north"];
  return { x: block.location.x + 0.5 + f.x * (4.3 / 16), y: block.location.y + 7 / 16, z: block.location.z + 0.5 + f.z * (4.3 / 16) };
}
/** Pours a bottle in (true), or says why not. */
export function oilLampPour(block, player) {
  const oil = state(block, "oil");
  if (oil > OIL_FULL - OIL_BOTTLE) {
    if (player) actionbar(player, tr("message.nookworks.oil_lamp.full"));
    return false;
  }
  setStates(block, { oil: oil + OIL_BOTTLE });
  if (player) swapHeld(player, new ItemStack("minecraft:glass_bottle", 1));
  block.dimension.playSound("bottle.empty", block.center(), { volume: 0.6, pitch: 0.8 });
  return true;
}
/** Lights it if there is oil (true); a dry wick only chars. */
export function oilLampLight(block, player) {
  if (state(block, "lit")) return false;
  if (state(block, "oil") === 0) {
    if (player) actionbar(player, tr("message.nookworks.oil_lamp.dry"));
    return false;
  }
  const d = store.get(block, () => ({ burnt: 0, t: 0 }));
  d.t = 0; // a step part burnt is lost, as Java's tick scheduled anew
  store.save(block);
  setStates(block, { lit: true });
  return true;
}
/** Ten ticks of burning: a step of 600, the tenth step of a half bottle lowers the oil, the last puts it out. */
export function oilLampBurn(block, ticks = 10) {
  if (!state(block, "lit")) return;
  const d = store.get(block, () => ({ burnt: 0, t: 0 }));
  d.t = (d.t ?? 0) + ticks;
  while (d.t >= STEP && state(block, "lit")) {
    d.t -= STEP;
    d.burnt = (d.burnt ?? 0) + 1;
    if (d.burnt >= STEPS) {
      d.burnt = 0;
      const oil = state(block, "oil") - 1;
      if (oil <= 0) {
        setStates(block, { oil: 0 });
        d.t = 0;
        snuff(block, lampFlame(block));
      } else setStates(block, { oil });
    }
  }
  store.save(block);
}
onBlock("oil_lamp", {
  interact: ({ block, player }) => {
    const h = held(player);
    if (h?.typeId === "nookworks:vegetable_oil_bottle") return void oilLampPour(block, player);
    if (!h && state(block, "lit")) {
      if (!isAdventure(player)) snuff(block, lampFlame(block));
    } else if (isIgniter(h) && !state(block, "lit") && !isAdventure(player)) {
      if (oilLampLight(block, player)) useIgniter(player, block);
    }
  },
  tick: ({ block }) => {
    if (!holdsUp(blockAt(block.dimension, add(block.location, DIRS.down)))) return breakNaturally(block);
    if (!state(block, "lit")) return;
    oilLampBurn(block, 10);
    if (state(block, "lit") && shown(1 / 8) && nearPlayer(block, 24)) smoke(block.dimension, lampFlame(block));
  },
  placedBy: ({ block, player }) => {
    // the dish keeps its oil in the item (lore: "Oil: n/4"), read back from the stack just set down
    const o = lastHeldOil.get(player.id);
    if (o && system.currentTick - o.t <= 2 && o.oil) {
      setStates(block, { oil: o.oil });
      store.set(block, { burnt: o.burnt ?? 0, t: 0 });
    }
  },
  broken: ({ block, dim, perm, player, explosion }) => {
    // its loot (drops.js) drops a plain lamp (a blast's a tick later, if it survives): with oil in the dish, that one
    // is swapped for one holding it (Java's table copies oil and burnt); none dropped, none given
    const oil = perm.getState("nookworks:oil") ?? 0;
    if (!oil || (player && isCreative(player))) return;
    const burnt = store.getKey(store.keyOf(block))?.burnt ?? 0;
    const at = { x: block.location.x + 0.5, y: block.location.y + 0.5, z: block.location.z + 0.5 };
    const swap = () => {
      for (const e of dim.getEntities({ type: "minecraft:item", location: at, maxDistance: 1 })) {
        const s = e.getComponent("minecraft:item")?.itemStack;
        if (s?.typeId === "nookworks:oil_lamp" && s.amount === 1 && !oilOfItem(s)) {
          const loc = e.location;
          e.remove();
          dim.spawnItem(oilLampItem(oil, burnt), loc);
          return;
        }
      }
    };
    if (explosion) system.run(safe(swap, "oil lamp blast"));
    else swap();
  },
});
// the lamp's item with its oil: a lore line says how much ("Oil: n/4"), its last codes keep oil and steps burnt
export function oilLampItem(oil, burnt = 0) {
  const s = new ItemStack("nookworks:oil_lamp", 1);
  if (oil > 0) {
    try {
      s.setLore([{ rawtext: [tr("tooltip.nookworks.oil_lamp.oil", String(oil), String(OIL_FULL)), { text: `§r§${oil}§${burnt}` }] }]);
    } catch {
      s.setLore([`§7Oil: ${oil}/${OIL_FULL}§r§${oil}§${burnt}`]);
    }
  }
  return s;
}
export function oilOfItem(s) {
  let lines = [];
  try {
    lines = s.getLore().map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
  } catch {}
  for (const l of lines) {
    const m = /§r§(\d)§(\d)/.exec(l);
    if (m) return { oil: Number(m[1]), burnt: Number(m[2]) };
  }
  return null;
}
const lastHeldOil = new Map();
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack?.typeId !== "nookworks:oil_lamp") return;
  const o = oilOfItem(e.itemStack);
  lastHeldOil.set(e.player.id, { ...(o ?? { oil: 0 }), t: system.currentTick });
});

// a burning arrow lights a sconce, or a lamp with oil in it
world.afterEvents.projectileHitBlock.subscribe(
  safe((e) => {
    const p = e.projectile;
    let burning = false;
    try {
      burning = !!p?.getComponent("minecraft:onfire");
    } catch {}
    if (!burning) return;
    const block = e.getBlockHit().block;
    if (block.typeId === "nookworks:sconce" || block.typeId === "nookworks:wall_sconce") setStates(block, { lit: true });
    else if (block.typeId === "nookworks:oil_lamp" && state(block, "oil") > 0) oilLampLight(block);
  }, "burning arrow")
);

// ---- Gas Lamp: a click turns its gas off or on, whatever is in hand; a signal coming lights it, one going puts it out
function gasSwitch(block, lit) {
  if (state(block, "lit") !== lit) play(block, "block.gas_lamp.turn", { volume: 0.6, pitch: lit ? 1.1 : 0.95 });
}
export function gasLampToggle(block) {
  const lit = !state(block, "lit");
  gasSwitch(block, lit);
  setStates(block, { lit });
}
export function gasLampSignal(block) {
  const p = redstoneIn(block) > 0;
  if (p !== state(block, "powered")) {
    gasSwitch(block, p);
    setStates(block, { powered: p, lit: p });
  }
}
onBlock("gas_lamp", {
  interact: ({ block, player }) => {
    if (!isAdventure(player)) gasLampToggle(block);
  },
  // set down it is lit (Java's default), and notes the signal there as it stands
  place: ({ block, previous }) => {
    if (previous?.type?.id === "nookworks:gas_lamp") return;
    setStates(block, { lit: true, powered: redstoneIn(block) > 0 });
  },
  tick: ({ block }) => {
    if (!holdsUp(blockAt(block.dimension, add(block.location, DIRS.down)))) return breakNaturally(block);
    gasLampSignal(block);
  },
});

// ---- Wind Chime: hangs under what holds a lantern up; chimes now and then, more in rain and storms, less under a roof
export function chimeChance(open, rain, thunder) {
  const c = thunder ? 1 / 50 : rain ? 1 / 120 : 1 / 300;
  return open ? c : c / 4;
}
let weather = "Clear";
try {
  world.afterEvents.weatherChange.subscribe((e) => {
    if (/overworld/.test(e.dimension)) weather = e.newWeather;
  });
} catch {}
function openSky(block) {
  const up = add(block.location, DIRS.up);
  try {
    const sky = block.dimension.getSkyLightLevel?.(block.location);
    if (sky !== undefined) return sky >= 15;
  } catch {}
  try {
    const top = block.dimension.getTopmostBlock({ x: up.x, z: up.z });
    return !top || top.location.y < up.y;
  } catch {
    return true;
  }
}
onBlock("wind_chime", {
  tick: ({ block }) => {
    if (!holdsUp(blockAt(block.dimension, add(block.location, DIRS.up)))) return breakNaturally(block);
    const c = block.center();
    let near = Infinity;
    for (const p of block.dimension.getPlayers({ location: c, maxDistance: 32 })) {
      const l = p.location;
      near = Math.min(near, Math.max(Math.abs(l.x - c.x), Math.abs(l.y - c.y), Math.abs(l.z - c.z)));
    }
    if (near === Infinity) return;
    let w = weather;
    try {
      w = block.dimension.getWeather?.() ?? weather;
    } catch {}
    if (block.dimension.id !== "minecraft:overworld" && block.dimension.id !== "overworld") w = "Clear";
    // Java's chance a tick near a player (within 16; within 32 its display ticks come a ninth as often)
    const p = chimeChance(openSky(block), w === "Rain" || w === "Thunder", w === "Thunder") * (near <= 16 ? 1 : (667 / 64 ** 3) / DISPLAY_TICKS);
    if (chance(1 - (1 - p) ** 10)) play(block, "block.wind_chime.chime");
  },
});

// ---- filament bulb: an empty hand switches it; a redstone signal coming on/going off switches it too
onBlock("filament_bulb", {
  interact: ({ block, player }) => {
    if (held(player)) return;
    setStates(block, { lit: !state(block, "lit") });
    block.dimension.playSound("random.click", block.location, { volume: 0.3, pitch: 1.6 });
  },
  tick: ({ block }) => {
    const p = redstoneIn(block) > 0;
    const d = store.get(block, () => ({ p: false }));
    if (p !== d.p) {
      d.p = p;
      setStates(block, { lit: p });
      store.save(block);
    }
  },
});

// ---- campfires are set down unlit
onAnyPlace(({ block }) => {
  if (!setting("campfiresUnlit")) return;
  if (block.typeId === "minecraft:campfire" || block.typeId === "minecraft:soul_campfire") {
    try {
      block.setPermutation(block.permutation.withState("extinguished", true));
    } catch {}
  }
});

// ---- pebbles stack like candles (broken, as many drop as lie there: their Java table, rolled by drops.js; this had
//      dropped them a second time)
onBlock("pebbles", {
  interact: ({ block, player }) => {
    const h = held(player);
    if (h?.typeId !== block.typeId) return;
    const n = state(block, "pebbles");
    if (n < 4) {
      setStates(block, { pebbles: n + 1 });
      consumeHeld(player);
      block.dimension.playSound("dig.stone", block.center(), { volume: 1, pitch: 0.8 }); // set down: stone's place sound
    }
  },
});

// ---- Warp Anchor: a click toggles it; while on, endermen and shulkers seen within ±4/±2 are put back when they
//      jump (Bedrock has no teleport event to cancel), and pearls entering it are stopped
export const anchors = new Map(); // key -> {dim, pos}
onBlock("warp_anchor", {
  interact: ({ block }) => {
    setStates(block, { on: !state(block, "on") });
    play(block, state(block, "on") ? "block.warp_anchor.on" : "block.warp_anchor.off", { volume: 0.5, pitch: 1.6 });
  },
  broken: ({ block }) => anchors.delete(`${block.dimension.id}|${block.location.x},${block.location.y},${block.location.z}`),
  tick: ({ block }) => {
    const key = `${block.dimension.id}|${block.location.x},${block.location.y},${block.location.z}`;
    if (!state(block, "on")) return void anchors.delete(key);
    anchors.set(key, { dim: block.dimension.id, pos: block.center() });
    const c = block.center();
    const d = store.get(block, () => ({ seen: {} }));
    d.seen ??= {};
    for (const e of block.dimension.getEntities({ location: c, maxDistance: 7 })) {
      const l = e.location;
      if (Math.abs(l.x - c.x) > 4.5 || Math.abs(l.z - c.z) > 4.5 || Math.abs(l.y - c.y) > 2.5) continue;
      if (e.typeId === "minecraft:enderman" || e.typeId === "minecraft:shulker") {
        const last = d.seen[e.id];
        if (!last || (Math.abs(last.x - l.x) < 2 && Math.abs(last.z - l.z) < 2)) d.seen[e.id] = { x: l.x, y: l.y, z: l.z };
      }
      if (e.typeId === "minecraft:ender_pearl") e.remove();
    }
    // those seen: wherever they jumped to, back they come
    for (const [id, last] of Object.entries(d.seen)) {
      const e = world.getEntity(id);
      if (!e?.isValid) {
        delete d.seen[id];
        continue;
      }
      const l = e.location;
      if (Math.abs(l.x - last.x) > 2 || Math.abs(l.z - last.z) > 2 || Math.abs(l.y - last.y) > 3) e.teleport(last, { dimension: block.dimension });
    }
    store.save(block);
  },
});
/** Is a place within an anchor's box? (Lode Pearls ask) */
export function anchored(dimId, p) {
  for (const a of anchors.values())
    if (a.dim === dimId && Math.abs(p.x - a.pos.x) <= 4.5 && Math.abs(p.z - a.pos.z) <= 4.5 && Math.abs(p.y - a.pos.y) <= 2.5) return true;
  return false;
}

// ---- Dark Matter: night at noon nearby. Bedrock can't take light away, so players within 7 are given Darkness.
onBlock("dark_matter", {
  tick: ({ block }) => {
    for (const p of block.dimension.getPlayers({ location: block.center(), maxDistance: 7 })) {
      try {
        p.addEffect("darkness", 40, { amplifier: 0, showParticles: false });
      } catch {}
    }
  },
});

// ---- set against a wall: the wall form (Java's StandingAndWallBlockItem), facing out from the wall
const WALL_FORM = { "nookworks:sconce": "nookworks:wall_sconce", "nookworks:dawnwood_sign": "nookworks:dawnwood_wall_sign",
  "nookworks:dawnwood_hanging_sign": "nookworks:dawnwood_wall_hanging_sign" };
const FACES = { North: "north", South: "south", East: "east", West: "west" };
const lastFace = new Map();
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (e.itemStack && WALL_FORM[e.itemStack.typeId]) lastFace.set(e.player.id, { face: e.blockFace, t: system.currentTick });
});
world.afterEvents.playerPlaceBlock.subscribe(
  safe((e) => {
    const wall = WALL_FORM[e.block.typeId];
    const f = lastFace.get(e.player.id);
    if (!wall || !f || system.currentTick - f.t > 2 || !FACES[f.face]) return;
    const keep = e.block.typeId === "nookworks:sconce" ? { "nookworks:lit": e.block.permutation.getState("nookworks:lit") ?? false } : {};
    e.block.setPermutation(BlockPermutation.resolve(wall, { "minecraft:cardinal_direction": FACES[f.face], ...keep }));
  }, "wall form")
);
