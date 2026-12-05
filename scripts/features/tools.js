// Tools with behaviour (docs/spec/tools.md): the hammers' 3x3 (and Earthmover's stand-in), magnets, Mob Bottle. The
// Wrench is features/wrench.js, the Building Wands features/wand.js, the rope's tied loads features/tied_loads.js,
// tree felling and vein mining features/chain_breaking.js.
import { world, system, ItemStack, GameMode, StructureSaveMode } from "@minecraft/server";
import { onAnyBreak } from "../lib/blocks.js";
import { DIRS, add, blockAt, held, setHeld, isCreative, give, tr, actionbar, safe } from "../lib/util.js";
import { breakAll, axeLore, isRootbound } from "./chain_breaking.js";
import { eggOf } from "./workshop2.js";
import { setting, activates } from "./settings.js";
import { moment } from "../lib/moments.js";
import { play } from "../lib/sound.js";
import { tagItems } from "../lib/ids.js";
import { FACE, AXIS, hardness, hasBlockEntity, mineable, tierEnough, say, refuse, offhand, replaceable, mayBuild } from "./toolkit.js";

// ---- Hammers (Java HammerMining): the 8 blocks round the one mined, in the plane across the face hit
const EARTHMOVER = "_earthmover";
const baseHammer = (id) => id.replace(EARTHMOVER, "");
export const isHammer = (s) => !!s && tagItems("nookworks:hammers").has(baseHammer(s.typeId));
export const isEarthmover = (s) => !!s && s.typeId.endsWith("_hammer" + EARTHMOVER);
const kinds = (item) => (isEarthmover(item) ? ["pickaxe", "shovel", "axe"] : ["pickaxe"]);
/** Whether the hammer takes this block properly (a pickaxe block it can harvest; Earthmover: shovel and axe blocks too). */
export function hammerTakes(block, item) {
  return kinds(item).some((k) => mineable(block, k)) && tierEnough(block, item);
}
/** The blocks a hammer takes with the centre: not air, no harder than centre x2 + 0.5, no block entity, not spared. */
export function hammerTargets(dim, centre, centreType, face, item) {
  const most = hardness(centreType) * 2 + 0.5;
  const spares = tagItems("block:nookworks:hammer_spares");
  const ax = AXIS[face] ?? "y";
  const out = [];
  for (let a = -1; a <= 1; a++)
    for (let b = -1; b <= 1; b++) {
      if (!a && !b) continue;
      const p = ax === "y" ? { x: centre.x + a, y: centre.y, z: centre.z + b } : ax === "x" ? { x: centre.x, y: centre.y + a, z: centre.z + b } : { x: centre.x + a, y: centre.y + b, z: centre.z };
      const nb = blockAt(dim, p);
      if (!nb || nb.isAir || nb.isLiquid || spares.has(nb.typeId)) continue;
      const h = hardness(nb.typeId);
      if (h < 0 || h > most || hasBlockEntity(nb) || !hammerTakes(nb, item)) continue;
      out.push(p);
    }
  return out;
}
// the face of the block being broken, read as the break starts (the after event has none)
const aim = new Map();
const pk = (p) => `${p.x},${p.y},${p.z}`;
world.beforeEvents.playerBreakBlock.subscribe((e) => {
  if (!isHammer(e.itemStack)) return;
  let face;
  try {
    const r = e.player.getBlockFromViewDirection({ maxDistance: 8 });
    if (r && pk(r.block.location) === pk(e.block.location)) face = FACE[r.face];
  } catch {}
  aim.set(e.player.id, { k: pk(e.block.location), face });
});
/** The nearest way the player looks (Java's fallback when not aimed at the block). */
function lookFace(player) {
  const v = player.getViewDirection();
  const ax = Math.abs(v.x), ay = Math.abs(v.y), az = Math.abs(v.z);
  return ay >= ax && ay >= az ? "up" : ax >= az ? "east" : "south";
}
onAnyBreak(({ block, dim, perm, player, item, typeId }) => {
  if (!player || !isHammer(item)) return;
  const a = aim.get(player.id);
  aim.delete(player.id);
  if (isCreative(player) || !activates("hammer", player)) return;
  if (!hammerTakes({ typeId, hasTag: (t) => perm.hasTag(t) }, item)) return; // a plain hammer on dirt sweeps no stone
  const face = a?.k === pk(block.location) && a.face ? a.face : lookFace(player);
  const n = breakAll(player, dim, hammerTargets(dim, block.location, typeId, face, item), { effects: 16, before: item });
  if (n) moment(player, "hammer");
});

// ---- Earthmover (a Java enchantment, cost 15+; Bedrock cannot add one): a hammer turned into its Earthmover kind,
//      which digs shovel and axe blocks too. As an Enchanting Table's third offer: sneak-use the hammer on a table with
//      8 bookshelves round it or more (the third offer, at least twice the shelves, then reaches the enchantment's
//      15), at a level of at least that offer's cost (twice the shelves: 16 to 30, as Java's table asks); 3 levels and
//      3 lapis lazuli.
export const EARTHMOVER_SHELVES = 8, EARTHMOVER_LEVEL = 15, EARTHMOVER_COST = 3;
/** The level the third offer asks with this many shelves (Java EnchantmentHelper.getEnchantmentCost, its least). */
export const offerLevel = (shelves) => Math.max(EARTHMOVER_LEVEL, 2 * Math.min(15, shelves));
const TABLE = "minecraft:enchanting_table", LAPIS = "minecraft:lapis_lazuli";
/** The table's bookshelves (Java EnchantingTableBlock.BOOKSHELF_OFFSETS): two out, on its level and one up, nothing between. */
export function shelfPower(dim, pos) {
  let n = 0;
  for (let dx = -2; dx <= 2; dx++)
    for (let dz = -2; dz <= 2; dz++)
      for (let dy = 0; dy <= 1; dy++) {
        if (Math.abs(dx) !== 2 && Math.abs(dz) !== 2) continue;
        if (blockAt(dim, { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz })?.typeId !== "minecraft:bookshelf") continue;
        if (replaceable(blockAt(dim, { x: pos.x + Math.trunc(dx / 2), y: pos.y + dy, z: pos.z + Math.trunc(dz / 2) }))) n++;
      }
  return Math.min(15, n);
}
const invOf = (p) => p.getComponent?.("minecraft:inventory")?.container;
function lapis(inv, take = 0) {
  let n = 0;
  for (let i = 0; inv && i < inv.size; i++) {
    const s = inv.getItem(i);
    if (s?.typeId !== LAPIS) continue;
    n += s.amount;
    const k = Math.min(take, s.amount);
    if (k <= 0) continue;
    take -= k;
    if (s.amount > k) {
      s.amount -= k;
      inv.setItem(i, s);
    } else inv.setItem(i, undefined);
  }
  return n;
}
/** Why the table will not give `kind` (earthmover / rootbound, both cost 15-65): [message key, number], or null. */
export function earthmoverRefusal(p, table, kind = "earthmover") {
  const shelves = shelfPower(table.dimension, table.location);
  if (shelves < EARTHMOVER_SHELVES) return [`nookworks.bedrock.${kind}_shelves`, EARTHMOVER_SHELVES];
  if (isCreative(p)) return null;
  if ((p.level ?? 0) < offerLevel(shelves)) return [`nookworks.bedrock.${kind}_levels`, offerLevel(shelves)];
  if (lapis(invOf(p)) < EARTHMOVER_COST) return [`nookworks.bedrock.${kind}_lapis`, EARTHMOVER_COST];
  return null;
}
/** The third offer taken: 3 levels and 3 lapis (creative: free), the table's sound. */
function payTable(p, table) {
  if (!isCreative(p)) {
    p.addLevels(-EARTHMOVER_COST);
    lapis(invOf(p), EARTHMOVER_COST);
  }
  try {
    p.dimension.playSound("random.levelup", table.center(), { volume: 0.8, pitch: 1.2 });
  } catch {}
}
/** The hammer's Earthmover kind: its wear, enchantments and name kept. */
export function toEarthmover(h) {
  const out = new ItemStack(h.typeId + EARTHMOVER, 1);
  const dur = h.getComponent("minecraft:durability"), od = out.getComponent("minecraft:durability");
  if (dur && od) od.damage = Math.min(od.maxDurability - 1, dur.damage);
  try {
    const ench = h.getComponent("minecraft:enchantable")?.getEnchantments() ?? [];
    if (ench.length) out.getComponent("minecraft:enchantable")?.addEnchantments(ench);
  } catch {}
  if (h.nameTag) out.nameTag = h.nameTag;
  out.setLore([{ rawtext: [{ text: "§7" }, { translate: "enchantment.nookworks.earthmover" }] }]);
  return out;
}
export function enchantEarthmover(p, table) {
  const h = held(p);
  if (!isHammer(h) || isEarthmover(h)) return false;
  const why = earthmoverRefusal(p, table);
  if (why) return void refuse(p, ...why);
  setHeld(p, toEarthmover(h));
  payTable(p, table);
  say(p, "nookworks.bedrock.earthmover_done");
  return true;
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!e.isFirstEvent || e.block.typeId !== TABLE || !e.player.isSneaking || !isHammer(s) || isEarthmover(s) || !setting("hammer")) return;
  e.cancel = true;
  const { player, block } = e;
  system.run(safe(() => enchantEarthmover(player, block), "earthmover"));
});

// ---- Rootbound (a Java axe enchantment: cost 15-65, weight 2, at the table and in trades, offered only while tree
//      felling is on; Bedrock cannot add one): an axe marked Rootbound, as Earthmover is made - sneak-use the axe on a
//      table with 8 bookshelves round it or more, at the third offer's level; 3 levels and 3 lapis lazuli. Axes marked
//      before (by a sneak click on a sapling) stay Rootbound.
const anAxe = (s) => !!s && s.hasTag("minecraft:is_axe") && !isHammer(s);
export function enchantRootbound(p, table) {
  const h = held(p);
  if (!anAxe(h) || isRootbound(h)) return false;
  const why = earthmoverRefusal(p, table, "rootbound");
  if (why) return void refuse(p, ...why);
  h.setDynamicProperty("rootbound", true);
  axeLore(h);
  setHeld(p, h);
  payTable(p, table);
  say(p, "nookworks.bedrock.rootbound_done");
  return true;
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!e.isFirstEvent || e.block.typeId !== TABLE || !e.player.isSneaking || !anAxe(s) || isRootbound(s) || !setting("timber")) return;
  e.cancel = true;
  const { player, block } = e;
  system.run(safe(() => enchantRootbound(player, block), "rootbound"));
});

// ---- Magnets (Java MagnetItem): right-click switches it (8-tick cooldown); while on, anywhere in the inventory, items
//      and XP in a cube of 8 / 16 round a player who is not sneaking are drawn in every 2 ticks, if in sight. An active
//      magnet is its glinting "_on" kind.
const RANGE = { "nookworks:magnet": 8, "nookworks:advanced_magnet": 16 };
const ON = "_on";
const magnetBase = (id) => id.replace(/_on$/, "");
export const isMagnet = (s) => !!s && RANGE[magnetBase(s.typeId)] !== undefined;
export const magnetActive = (s) => isMagnet(s) && (s.typeId.endsWith(ON) || s.getDynamicProperty("on") === true);
export function magnetStack(base, on) {
  const s = new ItemStack(on ? base + ON : base, 1);
  s.setLore([{ translate: "tooltip.nookworks.magnet", with: { rawtext: [{ text: String(RANGE[base]) }, { translate: `tooltip.nookworks.magnet.${on ? "on" : "off"}` }] } }]);
  return s;
}
const lastSwitch = new Map();
/** Switches the magnet in the main hand; returns whether it is on now (null: not switched). */
export function switchMagnet(player) {
  const s = held(player);
  if (!isMagnet(s)) return null;
  const now = system.currentTick;
  if (now - (lastSwitch.get(player.id) ?? -99) < 8) return null;
  lastSwitch.set(player.id, now);
  const on = !magnetActive(s);
  const out = magnetStack(magnetBase(s.typeId), on);
  if (s.nameTag) out.nameTag = s.nameTag;
  setHeld(player, out);
  try {
    player.startItemCooldown("nookworks.magnet", 8);
  } catch {}
  play(player.dimension, player.location, "item.magnet.switch", { volume: 0.5, pitch: on ? 1.15 : 0.85 });
  say(player, on ? "message.nookworks.magnet.on" : "message.nookworks.magnet.off");
  return on;
}
world.afterEvents.itemUse.subscribe(safe((e) => isMagnet(e.itemStack) && switchMagnet(e.source), "magnet switch"));

/** The largest range among the player's active magnets (0: none). */
export function magnetRange(player) {
  let r = 0;
  const inv = player.getComponent("minecraft:inventory")?.container;
  const all = [offhand(player)];
  for (let i = 0; inv && i < inv.size; i++) all.push(inv.getItem(i));
  for (const s of all) if (magnetActive(s)) r = Math.max(r, RANGE[magnetBase(s.typeId)]);
  return r;
}
// Bedrock does not tell scripts an item's pickup delay: an item is left alone for Java's 10 ticks after it appears,
// 40 if a player threw it
const born = new Map(); // entity id -> tick it may be pulled from
world.afterEvents.entitySpawn.subscribe(
  safe((e) => {
    const it = e.entity;
    if (!it?.isValid || it.typeId !== "minecraft:item") return;
    const l = it.location;
    const thrown = it.dimension.getPlayers({ location: l, maxDistance: 2.5 }).some((p) => Math.abs(p.getHeadLocation().y - 0.3 - l.y) < 0.7);
    born.set(it.id, system.currentTick + (thrown ? 40 : 10));
  }, "item born")
);
const hidden = new Map(); // "player|entity" -> tick to look again (walled off)
/** Whether nothing solid (or lava) is between the player's eyes and the entity. */
export function inSight(player, e) {
  const eye = player.getHeadLocation();
  const t = e.location;
  const d = { x: t.x - eye.x, y: t.y + 0.125 - eye.y, z: t.z - eye.z };
  const len = Math.hypot(d.x, d.y, d.z);
  if (len < 0.5) return true;
  const dir = { x: d.x / len, y: d.y / len, z: d.z / len };
  try {
    if (player.dimension.getBlockFromRay(eye, dir, { maxDistance: len - 0.3, includeLiquidBlocks: false, includePassableBlocks: false })) return false;
    const wet = player.dimension.getBlockFromRay(eye, dir, { maxDistance: len - 0.3, includeLiquidBlocks: true, includePassableBlocks: false });
    if (wet && /lava/.test(wet.block.typeId)) return false;
  } catch {}
  return true;
}
/** One pull of the player's magnets (Java's tick, every 2 ticks); returns how many entities it moved. */
const reaches = (q, r, p) => Math.abs(p.x - q.x) <= r + 0.3 && Math.abs(p.z - q.z) <= r + 0.3 && p.y >= q.y - r && p.y <= q.y + 1.8 + r;
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
/** Whether one of `rivals` ({o: player, r: range}) reaches `e`, nearer than `at`, and sees it. */
export const nearerRival = (rivals, at, e) => rivals.some(({ o, r }) => reaches(o.location, r, e.location) && dist2(o.location, e.location) < dist2(at, e.location) && inSight(o, e));
export function pull(player, range) {
  const l = player.location;
  const mid = { x: l.x, y: l.y + 0.9, z: l.z };
  const now = system.currentTick;
  let moved = 0;
  // another player's magnet reaching the same thing: it goes to the nearer one who sees it (Java rivals)
  const rivals = [];
  for (const o of player.dimension.getPlayers({ location: l, maxDistance: range + 18 })) {
    if (o.id === player.id || o.isSneaking || o.getGameMode() === GameMode.Spectator) continue;
    const r = magnetRange(o);
    if (r) rivals.push({ o, r });
  }
  for (const type of ["minecraft:item", "minecraft:xp_orb"]) {
    for (const e of player.dimension.getEntities({ location: mid, maxDistance: range * 1.75 + 1, type })) {
      const p = e.location;
      // the player's box grown by the range, a cube
      if (!reaches(l, range, p)) continue;
      if (rivals.length && nearerRival(rivals, l, e)) continue;
      const d = { x: mid.x - p.x, y: mid.y - p.y, z: mid.z - p.z };
      const dist = Math.hypot(d.x, d.y, d.z);
      if (type === "minecraft:item") {
        if (dist < 1 || (born.get(e.id) ?? 0) > now) continue;
      } else if (dist < 2) {
        e.teleport(mid);
        moved++;
        continue;
      }
      const hk = `${player.id}|${e.id}`;
      if ((hidden.get(hk) ?? 0) > now) continue;
      if (!inSight(player, e)) {
        hidden.set(hk, now + 10);
        continue;
      }
      hidden.delete(hk);
      const speed = type === "minecraft:item" ? 0.45 : Math.min(0.9, dist);
      try {
        e.clearVelocity();
        e.applyImpulse({ x: (d.x / dist) * speed, y: (d.y / dist) * speed, z: (d.z / dist) * speed });
        moved++;
      } catch {}
    }
  }
  return moved;
}
system.runInterval(
  safe(() => {
    if (!setting("magnet")) return;
    for (const p of world.getAllPlayers()) {
      if (p.isSneaking || p.getGameMode() === GameMode.Spectator) continue;
      const range = magnetRange(p);
      if (range) pull(p, range);
    }
  }, "magnets"),
  2
);
// an older world's magnet switched on by its mark becomes the glinting kind; old notes forgotten
system.runInterval(
  safe(() => {
    const now = system.currentTick;
    for (const [k, t] of born) if (t < now - 100) born.delete(k);
    for (const [k, t] of hidden) if (t < now - 100) hidden.delete(k);
    for (const p of world.getAllPlayers()) {
      const inv = p.getComponent("minecraft:inventory")?.container;
      for (let i = 0; inv && i < inv.size; i++) {
        const s = inv.getItem(i);
        if (isMagnet(s) && !s.typeId.endsWith(ON) && s.getDynamicProperty("on") === true) inv.setItem(i, magnetStack(s.typeId, true));
      }
    }
  }, "magnet tidy"),
  100
);

// ---- Lode Pearl: features/lode_pearl.js

// ---- Mob Bottle (Java MobBottleItem): an empty bottle takes a mob at half health or less (not a boss, the warden, the
//      elder guardian, a creaking, a vex, a player, or anything without a spawn egg; a pet only by its owner); a filled
//      one lets the same mob out onto the clicked face. The whole mob is kept as a structure saved in the world
//      ("mob": its kind, "saved": the structure's id), so its name, age, trades and what it carries come back with it.
//      A bottle filled before (its kind and name alone) lets out a new one of the kind.
const NOT_BOTTLED = /^minecraft:(ender_dragon|wither|elder_guardian|warden|creaking|vex|player)$/;
const hasEgg = (type) => !!eggOf(type); // Bedrock's own ids too (evocation_illager, tropicalfish, *_v2)
/** Why `player` may not bottle `mob` (Java's refusal's message key), or null. */
export function bottleRefusal(mob, player) {
  const hp = mob?.isValid ? mob.getComponent("minecraft:health") : undefined;
  if (!hp || NOT_BOTTLED.test(mob.typeId) || !hasEgg(mob.typeId)) return "message.nookworks.mob_bottle.not_capturable";
  if (mob.getComponent("minecraft:is_tamed")) {
    let owner;
    try {
      owner = mob.getComponent("minecraft:tameable")?.tamedToPlayerId;
    } catch {}
    if (!owner || owner !== player?.id) return "message.nookworks.mob_bottle.owned"; // anyone else could walk off with it
  }
  return hp.currentValue > hp.effectiveMax / 2 ? "message.nookworks.mob_bottle.too_healthy" : null;
}
const cellOf = (l) => ({ x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z) });
/**
 * Saves `mob` whole as a world structure and takes it out of the world; returns the filled bottle, or undefined (left as
 * it was). Its riders and lead stay behind. Only its own square is saved: anything else within 3 blocks, it is first
 * moved up out of the way, alone, so nothing else goes into the bottle with it (and comes out twice).
 */
export function bottleMob(mob) {
  const dim = mob.dimension;
  try {
    mob.getComponent("minecraft:rideable")?.ejectRiders();
  } catch {}
  try {
    mob.getComponent("minecraft:leashable")?.unleash();
  } catch {}
  const alone = (c) =>
    dim.getEntities({ location: { x: c.x - 3, y: c.y - 3, z: c.z - 3 }, volume: { x: 7, y: 7, z: 7 } }).every((o) => o.id === mob.id || o.typeId === "minecraft:player");
  const from = { ...mob.location };
  let cell = cellOf(from);
  if (!alone(cell)) {
    mob.teleport({ x: cell.x + 0.5, y: dim.heightRange.max - 2, z: cell.z + 0.5 });
    cell = cellOf(mob.location);
    if (!alone(cell)) return void mob.teleport(from);
  }
  const sm = world.structureManager;
  let id;
  do id = `nookworks:bottled_${Date.now().toString(36)}${Math.floor(Math.random() * 1e8).toString(36)}`;
  while (sm.get(id));
  const filled = new ItemStack("nookworks:mob_bottle", 1);
  filled.setDynamicProperty("mob", mob.typeId);
  if (mob.nameTag) filled.setDynamicProperty("name", mob.nameTag);
  let monster = false;
  try {
    monster = mob.matches({ families: ["monster"] });
  } catch {}
  if (monster) filled.setDynamicProperty("monster", true);
  const lore = [{ rawtext: [{ text: "§7" }, { translate: mob.localizationKey }] }];
  if (mob.nameTag) lore.push(`§7${mob.nameTag}`);
  if (mob.getComponent("minecraft:is_baby")) lore.push({ rawtext: [{ text: "§7" }, { translate: "tooltip.nookworks.mob_bottle.baby" }] });
  filled.setLore(lore);
  sm.createFromWorld(id, dim, cell, cell, { includeBlocks: false, includeEntities: true, saveMode: StructureSaveMode.World });
  filled.setDynamicProperty("saved", id);
  mob.remove();
  return filled;
}
/** Lets the bottle's mob out standing in `at`; returns false when it stays in (not let out on Peaceful, a monster). */
export function letOut(bottle, dim, at, keep = false) {
  if (bottle.getDynamicProperty("monster") && String(world.getDifficulty?.()) === "Peaceful") return false;
  const id = bottle.getDynamicProperty("saved");
  const sm = world.structureManager;
  if (id && sm.get(id)) {
    sm.place(id, dim, at, { includeBlocks: false, includeEntities: true });
    if (!keep) sm.delete(id);
    return true;
  }
  const type = bottle.getDynamicProperty("mob");
  const mob = dim.spawnEntity(type, { x: at.x + 0.5, y: at.y, z: at.z + 0.5 });
  const name = bottle.getDynamicProperty("name");
  if (name) mob.nameTag = name;
  return true;
}
world.beforeEvents.playerInteractWithEntity.subscribe((e) => {
  const s = e.itemStack;
  if (s?.typeId !== "nookworks:mob_bottle" || s.getDynamicProperty("mob")) return;
  const { player, target: mob } = e;
  e.cancel = true; // before the mob's own use (a villager's trades), as Java's
  system.run(
    safe(() => {
      if (held(player)?.typeId !== "nookworks:mob_bottle" || held(player).getDynamicProperty("mob")) return;
      const why = bottleRefusal(mob, player);
      if (why) return refuse(player, why);
      const at = mob.location;
      const filled = bottleMob(mob);
      if (!filled) return;
      mob.dimension.playSound("bottle.fill", at, { volume: 1, pitch: 0.8 });
      const h = held(player);
      if (isCreative(player)) give(player, filled);
      else if (h?.amount > 1) {
        h.amount--;
        setHeld(player, h);
        give(player, filled);
      } else setHeld(player, filled);
      moment(player, "mob_bottle");
    }, "mob bottle")
  );
});
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const s = e.itemStack;
  if (!e.isFirstEvent || s?.typeId !== "nookworks:mob_bottle" || !s.getDynamicProperty("mob")) return;
  e.cancel = true;
  const { player, block, blockFace } = e;
  system.run(
    safe(() => {
      const bottle = held(player);
      if (bottle?.typeId !== "nookworks:mob_bottle" || !bottle.getDynamicProperty("mob") || !mayBuild(player)) return;
      const p = add(block.location, DIRS[FACE[blockFace]]);
      const creative = isCreative(player);
      if (!letOut(bottle, block.dimension, p, creative)) return refuse(player, "message.nookworks.mob_bottle.peaceful");
      block.dimension.playSound("bottle.empty", { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }, { volume: 1, pitch: 0.8 });
      if (!creative) setHeld(player, new ItemStack("nookworks:mob_bottle", 1)); // a creative player's stays filled (Java)
    }, "mob bottle out")
  );
});
