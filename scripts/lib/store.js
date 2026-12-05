// Per-block data (what Java keeps in block entities), saved as world dynamic properties.
// One property per block, "b|<dim>|x,y,z" -> JSON. Cached in memory and written back a little after each change.
import { world, system, ItemStack, EnchantmentTypes } from "@minecraft/server";
import { posKey } from "./util.js";

const cache = new Map();
const dirty = new Set();
const PREFIX = "b|";

export function keyOf(block) {
  return posKey(block.dimension, block.location);
}

/** The data of this block; data left at the place by another block (replaced without our break event) is dropped. */
export function get(block, init) {
  const k = keyOf(block);
  let d = getKey(k);
  if (d && d._t && d._t !== block.typeId) {
    removeKey(k);
    d = undefined;
  }
  if (!d && init) {
    d = getKey(k, init);
    d._t = block.typeId;
  }
  return d;
}

export function getKey(k, init) {
  let d = cache.get(k);
  if (d === undefined) {
    const raw = world.getDynamicProperty(PREFIX + k);
    d = raw ? JSON.parse(raw) : null;
    cache.set(k, d);
  }
  if (d === null && init) {
    d = typeof init === "function" ? init() : structuredCloneSafe(init);
    cache.set(k, d);
    dirty.add(k);
  }
  return d ?? undefined;
}

export function has(block) {
  return !!getKey(keyOf(block));
}

export function save(block) {
  dirty.add(keyOf(block));
}

export function saveKey(k) {
  dirty.add(k);
}

export function set(block, d) {
  const k = keyOf(block);
  d._t = block.typeId;
  cache.set(k, d);
  dirty.add(k);
}

export function remove(block) {
  removeKey(keyOf(block));
}

export function removeKey(k) {
  cache.set(k, null);
  dirty.delete(k);
  world.setDynamicProperty(PREFIX + k, undefined);
}

/** Every stored block key (used by networks and global lookups). */
export function allKeys() {
  const out = new Set();
  for (const id of world.getDynamicPropertyIds()) if (id.startsWith(PREFIX)) out.add(id.slice(PREFIX.length));
  for (const [k, v] of cache) if (v) out.add(k);
  return [...out];
}

function structuredCloneSafe(o) {
  return JSON.parse(JSON.stringify(o));
}

export function flush() {
  for (const k of dirty) {
    const d = cache.get(k);
    world.setDynamicProperty(PREFIX + k, d ? JSON.stringify(d) : undefined);
  }
  dirty.clear();
}

/** A long string kept in world properties: one holds at most 32767 characters (more throws), so it goes in parts,
 * `key`, `key#1`, `key#2`... For lists that grow with the world (coated blocks, cut vines). */
const PART = 32000;
export function setBig(key, s) {
  let i = 0;
  for (; i === 0 || i * PART < s.length; i++) world.setDynamicProperty(i ? `${key}#${i}` : key, s.slice(i * PART, (i + 1) * PART) || undefined);
  for (; world.getDynamicProperty(`${key}#${i}`) !== undefined; i++) world.setDynamicProperty(`${key}#${i}`, undefined);
}
export function getBig(key) {
  let s = world.getDynamicProperty(key);
  if (typeof s !== "string") return s;
  for (let i = 1, p; typeof (p = world.getDynamicProperty(`${key}#${i}`)) === "string"; i++) s += p;
  return s;
}

/** Forgets the "nothing stored here" answers (every place ever looked at keeps one, so a long session grows the
 * cache without end); data and pending writes stay. Returns how many went. */
let pruneAt = 8192;
export function prune(limit = pruneAt) {
  if (cache.size <= limit) return 0;
  let n = 0;
  for (const [k, v] of cache) if (v === null && !dirty.has(k)) cache.delete(k), n++;
  pruneAt = Math.max(8192, cache.size * 2);
  return n;
}

system.runInterval(() => {
  try {
    flush();
    prune();
  } catch (e) {
    console.error("[nookworks] store flush " + e);
  }
}, 40);

// ---- item stacks <-> plain objects

/** Items that carry data our packed form can't keep (a potion's kind, a written book's pages, a shulker box's
 * contents...): kept out of anything that stores items as packed data. */
const UNPACKABLE = /potion|tipped_arrow|written_book|writable_book|filled_map|shulker_box|firework|banner|bundle|goat_horn|suspicious_stew|crossbow|bucket_of|_bucket$|spawn_egg|compass|player_head|decorated_pot|ominous|leather_|wolf_armor|horse_armor/;
export function packable(stack) {
  return !!stack && !UNPACKABLE.test(stack.typeId.replace(/^minecraft:(water|lava|milk|powder_snow)_bucket$/, "plain")) &&
    stack.typeId !== "nookworks:crate" && stack.typeId !== "nookworks:lode_pearl";
}

export function packItem(stack) {
  if (!stack) return null;
  const o = { id: stack.typeId, n: stack.amount };
  try {
    if (stack.nameTag) o.name = stack.nameTag;
    const lore = stack.getLore();
    if (lore.length) o.lore = lore;
    const dur = stack.getComponent("minecraft:durability");
    if (dur && dur.damage) o.dmg = dur.damage;
    const en = stack.getComponent("minecraft:enchantable");
    if (en) {
      const list = en.getEnchantments().map((e) => [e.type.id, e.level]);
      if (list.length) o.ench = list;
    }
    const props = stack.getDynamicPropertyIds?.() ?? [];
    if (props.length) {
      o.dp = {};
      for (const p of props) o.dp[p] = stack.getDynamicProperty(p);
    }
  } catch {}
  return o;
}

export function unpackItem(o) {
  if (!o || !o.id || o.n <= 0) return undefined;
  let s;
  try {
    s = new ItemStack(o.id, Math.min(o.n, 255));
  } catch {
    return undefined;
  }
  try {
    if (o.n > s.maxAmount) s.amount = s.maxAmount;
    if (o.name) s.nameTag = o.name;
    if (o.lore) s.setLore(o.lore);
    if (o.dmg) {
      const dur = s.getComponent("minecraft:durability");
      if (dur) dur.damage = o.dmg;
    }
    if (o.ench) {
      const en = s.getComponent("minecraft:enchantable");
      for (const [type, level] of o.ench) {
        try {
          const et = EnchantmentTypes.get(type);
          if (et) en?.addEnchantment({ type: et, level });
        } catch {}
      }
    }
    if (o.dp) for (const [k, v] of Object.entries(o.dp)) s.setDynamicProperty(k, v);
  } catch {}
  return s;
}

/** Two packed items that would stack together. */
export function sameItem(a, b) {
  if (!a || !b) return false;
  // the lore too: what a laden machine, plate or tray carries is written there, and Bedrock stacks only alike lore
  return a.id === b.id && !a.dmg && !b.dmg && !a.ench && !b.ench && !a.dp && !b.dp && a.name === b.name &&
    (a.lore ?? []).join("\n") === (b.lore ?? []).join("\n");
}

export function maxStack(id) {
  try {
    return new ItemStack(id, 1).maxAmount;
  } catch {
    return 64;
  }
}

try {
  system.beforeEvents.shutdown.subscribe(() => {
    try {
      flush();
    } catch {}
  });
} catch {}
