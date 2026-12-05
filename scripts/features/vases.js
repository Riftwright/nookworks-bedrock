// Vases (docs/spec/decor.md 1.2-1.4, kitchen.md 1.8): bottles set down, Wine Glasses and Mugs, and the Cut Flowers and
// Dead Twigs standing in them - water keeps a flower, an empty vessel lets it wilt in a day, anything else at once,
// experience now and then makes it another flower while nobody looks. Java's Vases / VaseSlots / VaseHolder /
// VaseFlowers / PlacedBottlesBlock / TablewareBlock. Flowers are drawn by nookworks:vase_flower entities (a cache:
// the block's store is the truth).
import { world, system, ItemStack, BlockPermutation, Potions } from "@minecraft/server";
import { onBlock } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { DIRS, add, blockAt, held, setHeld, consumeHeld, state, setStates, isCreative, give, tr, actionbar, safe, isSolidBlock, chance } from "../lib/util.js";
import { play } from "../lib/sound.js";
import { DATA } from "../generated/data.js";
import { dataMapLookup, tagItems } from "../lib/ids.js";
import { isAdventure, wearHeld, swapHeld, breakNaturally, holdsUp } from "./decor.js";
import { keepHandEmpty } from "./kitchen_util.js";

export const LIFE = 24000, FRESH_STEP = 1200, WONDER_ODDS = 8, SIGHT = 96, MAX_STEM_CUT = 2;
const CUT = "nookworks:cut_flower", TWIG = "nookworks:dead_twig", SHEARS = "nookworks:wool_shears";
const BOTTLES = "nookworks:placed_bottles", GLASS = "nookworks:wine_glass", MUG = "nookworks:mug";
export const FLOWER_ENTITY = "nookworks:vase_flower";
export const isCut = (id) => !!id && (id === CUT || id.startsWith(CUT + "_"));
export const stands = (id) => isCut(id) || id === TWIG; // #nookworks:vase_flowers
/** The game's time in ticks, kept across sessions. */
export function now() {
  try {
    return world.getAbsoluteTime();
  } catch {
    return system.currentTick;
  }
}

// ---- what stands in a vase: {id, stem 0..2, fresh (ticks left out of water, LIFE = fresh), turn, since}
// On an item, stem and freshness are lore: a line that says so, and hidden codes "§r§<stem>§<a>§<b>" (fresh/1200 = ab).
export function entryOf(stack) {
  const v = { id: stack.typeId, stem: 0, fresh: LIFE };
  let lines = [];
  try {
    lines = stack.getLore().map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
  } catch {}
  for (const l of lines) {
    const m = /§r§(\d)§(\d)§(\d)/.exec(l);
    if (m) {
      v.stem = Math.min(MAX_STEM_CUT, Number(m[1]));
      v.fresh = Math.min(LIFE, (Number(m[2]) * 10 + Number(m[3])) * FRESH_STEP);
    }
  }
  return v;
}
export function stackOf(v) {
  const s = new ItemStack(v.id, 1);
  const fresh = isCut(v.id) ? Math.max(0, Math.round(v.fresh / FRESH_STEP) * FRESH_STEP) : LIFE;
  if ((v.stem ?? 0) > 0 || fresh < LIFE) {
    const keys = [];
    if (v.stem > 0) keys.push(`tooltip.nookworks.cut_flower.cut_${v.stem}`);
    if (isCut(v.id) && fresh < LIFE / 2) keys.push("tooltip.nookworks.cut_flower.wilting");
    const q = Math.min(19, fresh / FRESH_STEP);
    const code = `§r§${v.stem ?? 0}§${Math.floor(q / 10)}§${q % 10}`;
    try {
      const lore = keys.map((k) => ({ rawtext: [{ text: "§7" }, tr(k)] }));
      if (lore.length) lore[lore.length - 1].rawtext.push({ text: code });
      else lore.push(code);
      s.setLore(lore);
    } catch {
      s.setLore([...keys.map((k) => `§7${k}`), code]);
    }
  }
  return s;
}
const twig = (v) => ({ id: TWIG, stem: v.stem ?? 0, fresh: LIFE, turn: v.turn, since: v.since });
/** Freshness to the nearest minute (so flowers of a kind stack again); fresh carries no mark. */
const withFresh = (v, ticks) => ({ ...v, fresh: Math.min(LIFE, Math.max(0, Math.round(ticks / FRESH_STEP) * FRESH_STEP)) });
export const keeps = (water) => water === "water" || water === "wonder";

export function withered(v, t, water) {
  return !!v && water === "dry" && isCut(v.id) && t - v.since >= v.fresh;
}
export function shownOf(v, t, water) {
  return withered(v, t, water) ? twig(v) : v;
}
/** What stands at a place, taken out at t: a wilted flower is its twig; water gives a flower its day back. */
export function take(slots, i, t, water) {
  const v = slots[i];
  if (!v) return null;
  let out;
  if (withered(v, t, water)) out = twig(v);
  else if (isCut(v.id) && keeps(water)) out = withFresh(v, LIFE);
  else if (isCut(v.id) && water === "dry") out = withFresh(v, v.fresh - (t - v.since));
  else out = { ...v };
  slots[i] = null;
  return out;
}
/** Stands one of `item` at a place; what stood there comes back (as take gives it). */
export function put(slots, i, item, turn, t, water) {
  const was = take(slots, i, t, water);
  let v = { id: item.id, stem: item.stem ?? 0, fresh: item.fresh ?? LIFE };
  if (water === "spoils" && isCut(v.id)) v = twig(v);
  slots[i] = { ...v, turn, since: t };
  return was;
}
/** The vessel at a place came to hold `becomes` where it held `was`. */
export function rewater(slots, i, t, was, becomes) {
  const v = slots[i];
  if (!v) return;
  if (withered(v, t, was)) slots[i] = twig(v);
  else if (isCut(v.id)) {
    const left = keeps(was) ? LIFE : v.fresh - (t - v.since);
    const f = withFresh(v, keeps(becomes) ? LIFE : left);
    slots[i] = becomes === "spoils" ? twig(f) : f;
  }
  slots[i].since = t;
}
export function cutBack(slots, i) {
  const v = slots[i];
  if (!v || (v.stem ?? 0) >= MAX_STEM_CUT) return false;
  v.stem = (v.stem ?? 0) + 1;
  return true;
}
/** Cut Flowers there are (one item a flower kind). */
export function allFlowers() {
  return (DATA.vaseKinds ?? []).filter((k) => k !== "dead_twig").map((k) => `${CUT}_${k}`);
}
/** Experience's wonder: a cut flower becomes one of any other kind, a twig one of any; stem, turn kept; fresh. */
export function wonder(slots, i, t, rand = Math.random) {
  const v = slots[i];
  if (!v || !(isCut(v.id) || v.id === TWIG)) return false;
  const others = allFlowers().filter((f) => f !== v.id);
  if (!others.length) return false;
  slots[i] = { id: others[Math.floor(rand() * others.length)], stem: v.stem ?? 0, fresh: LIFE, turn: v.turn, since: t };
  return true;
}
/** The same thing to stand in a vase: the same flower with its stem as long (freshness not seen). */
export const same = (a, b) => !!a && !!b && a.id === b.id && (a.stem ?? 0) === (b.stem ?? 0);

// ---- bottles: what each holds (Java's BottleLook data map), as far as a flower in it goes
const LOOKS = DATA.dataMaps["item/placed_bottle"];
const POTIONS = new Set(["minecraft:potion", "minecraft:splash_potion", "minecraft:lingering_potion"]);
export const lookOf = (id) => dataMapLookup(LOOKS, id);
/** A bottle as kept: its id, and for a potion which one (effect id) when the game says. */
export function bottleRecord(stack) {
  const b = { id: stack.typeId };
  if (POTIONS.has(b.id)) {
    try {
      const c = stack.getComponent("minecraft:potion");
      b.potion = c?.potionEffectType?.id;
    } catch {}
  }
  return b;
}
export const potionKnown = (b) => !POTIONS.has(b.id) || !!b.potion;
const isWaterPotion = (b) => /water/i.test(b.potion ?? "");
/** The game's own delivery id for a potion item (drunk, splash, lingering). */
function deliveryOf(id) {
  const want = id.includes("splash") ? /splash/i : id.includes("lingering") ? /linger/i : /consume/i;
  return Potions.getAllDeliveryTypes().find((d) => want.test(d.id))?.id;
}
export function bottleStack(b) {
  if (b.potion && !isWaterPotion(b)) {
    try {
      return Potions.resolve(b.potion, deliveryOf(b.id));
    } catch {}
  }
  return new ItemStack(b.id, 1);
}
export function bottleWater(b) {
  const l = lookOf(b.id);
  if (l?.vase) return l.vase;
  if (POTIONS.has(b.id)) return isWaterPotion(b) ? "water" : "spoils";
  return b.id === "minecraft:glass_bottle" || (l && !l.color) ? "dry" : "spoils";
}
const filled = (b) => POTIONS.has(b.id) || !!lookOf(b.id)?.color;
const glows = (b) => !!lookOf(b.id)?.glows;

// ---- where the vessels stand (px), their rims, and which a click is on
export const AT = [[5, 5], [11, 4.5], [4.5, 11], [11, 11.5]];
const MOUTH = 4.5;
const GLASS_SPOTS = [[[8, 8]], [[5.5, 7.5], [10.5, 8.5]], [[5.5, 6], [10.5, 6.5], [8, 10.5]], [[5, 5], [11, 5], [5, 11], [11, 11]]];
const MUG_SPOTS = [[[8, 8]], [[4.5, 7.5], [11, 8.5]], [[4.5, 5.5], [11, 6], [7.5, 11]], [[5, 5], [11, 5], [5, 11], [11, 11]]];
export function tablewareSpots(typeId, count, facing) {
  const north = (typeId === MUG ? MUG_SPOTS : GLASS_SPOTS)[Math.max(1, Math.min(4, count)) - 1];
  return north.map(([x, z]) => (facing === "east" ? [16 - z, x] : facing === "south" ? [16 - x, 16 - z] : facing === "west" ? [z, 16 - x] : [x, z]));
}

const STEP_BEHIND = 3.5, BACK_LEAN = 9, FRONT_LEAN = 6, LEAN = 7, WHOLE = 2;
export const facingOf = (turn) => [-Math.sin((turn * Math.PI) / 180), Math.cos((turn * Math.PI) / 180)];
const rel = (spots, i) => [spots[i][0] - 8, spots[i][1] - 8];
export function rise(i, shown, turns, spots) {
  const f = facingOf(turns[i]);
  const p = rel(spots, i);
  const mine = p[0] * f[0] + p[1] * f[1];
  let behind = 0;
  for (let o = 0; o < Math.min(shown.length, spots.length); o++) {
    if (o !== i && shown[o]) {
      const q = rel(spots, o);
      behind = Math.max(behind, q[0] * f[0] + q[1] * f[1] - mine);
    }
  }
  return Math.max(0, Math.min(2, Math.round(behind / STEP_BEHIND)));
}
export const heightOf = (cut, r) => Math.max(0, Math.min(4, WHOLE + cut - r));
export function leanOf(i, shown, turns, spots) {
  const f = facingOf(turns[i]);
  const r = [f[1], -f[0]];
  const p = rel(spots, i);
  const near = p[0] * f[0] + p[1] * f[1];
  const across = p[0] * r[0] + p[1] * r[1];
  let before = 0, after = 0, sum = across, count = 1;
  for (let o = 0; o < Math.min(shown.length, spots.length); o++) {
    if (o !== i && shown[o]) {
      const q = rel(spots, o);
      const d = q[0] * f[0] + q[1] * f[1] - near;
      before = Math.max(before, d);
      after = Math.max(after, -d);
      sum += q[0] * r[0] + q[1] * r[1];
      count++;
    }
  }
  const side = across - sum / count;
  const out = Math.abs(side) < 1 ? 0 : Math.sign(side);
  let x, z, deg;
  if (before >= STEP_BEHIND / 2) {
    x = -out * r[0] - 0.7 * f[0];
    z = -out * r[1] - 0.7 * f[1];
    deg = BACK_LEAN;
  } else if (after >= STEP_BEHIND / 2) {
    x = out * r[0] + 0.5 * f[0];
    z = out * r[1] + 0.5 * f[1];
    deg = FRONT_LEAN;
  } else return null;
  return [(Math.atan2(x, z) * 180) / Math.PI, deg];
}
/** A flower alone leans a little its own way, the same each time (Java's seeded lean from where it stands). */
function aloneLean(p, place) {
  const M = (1n << 64n) - 1n;
  const pos = ((BigInt(p.x) & 0x3ffffffn) << 38n) | ((BigInt(p.z) & 0x3ffffffn) << 12n) | (BigInt(p.y) & 0xfffn);
  const seed = (pos * 31n + BigInt(place)) & M;
  const toward = Number(((seed * 0x9e3779b97f4a7c15n) & M) >> 40n) % 360;
  const r = Number(((seed * 0xc2b2ae3d27d4eb4fn) & M) >> 40n) % 1000;
  return [toward, LEAN * (0.35 + (0.65 * r) / 1000)];
}
/** Boxes round each flower's stem and bloom, px {x0,y0,z0,x1,y1,z1} (Java's VaseHolder.flowerBoxes). */
export function flowerBoxes(spots, rim, vases) {
  const shown = spots.map((_, i) => !!vases[i]);
  const turns = spots.map((_, i) => vases[i]?.turn ?? 0);
  return spots.map((s, i) => {
    if (!shown[i]) return [];
    const height = heightOf(vases[i].stem ?? 0, rise(i, shown, turns, spots));
    const length = 10 + 1.5 * (WHOLE - height);
    const lean = leanOf(i, shown, turns, spots);
    const off = lean ? length * Math.sin((lean[1] * Math.PI) / 180) : 0;
    const tx = s[0] + (lean ? Math.sin((lean[0] * Math.PI) / 180) * off : 0);
    const tz = s[1] + (lean ? Math.cos((lean[0] * Math.PI) / 180) * off : 0);
    const top = Math.min(16, rim + length);
    const bloom = Math.max(rim, top - 5);
    return [[Math.min(s[0], tx) - 1, rim, Math.min(s[1], tz) - 1, Math.max(s[0], tx) + 1, bloom, Math.max(s[1], tz) + 1],
      [tx - 2.5, bloom, tz - 2.5, tx + 2.5, top, tz + 2.5]];
  });
}
/** Which vessel a click at `hit` (px in the block) is on: the flower it landed on, else the nearest vessel. */
export function pick(hit, spots, rim, vases) {
  if (!spots.length) return -1;
  let best = -1, nearest = Infinity;
  if (hit.y > rim + 0.01) {
    flowerBoxes(spots, rim, vases).forEach((boxes, i) => {
      for (const b of boxes) {
        const e = 0.05;
        if (hit.x >= b[0] - e && hit.x <= b[3] + e && hit.y >= b[1] - e && hit.y <= b[4] + e && hit.z >= b[2] - e && hit.z <= b[5] + e) {
          const cx = (b[0] + b[3]) / 2 - hit.x, cy = (b[1] + b[4]) / 2 - hit.y, cz = (b[2] + b[5]) / 2 - hit.z;
          const d = cx * cx + cy * cy + cz * cz;
          if (d < nearest) {
            nearest = d;
            best = i;
          }
        }
      }
    });
    if (best >= 0) return best;
  }
  best = 0;
  nearest = Infinity;
  spots.forEach((s, i) => {
    const d = (s[0] - hit.x) ** 2 + (s[1] - hit.z) ** 2;
    if (d < nearest) {
      nearest = d;
      best = i;
    }
  });
  return best;
}
/** A click's place in the block, px (faceLocation may come relative to the block or in the world). */
export function hitPx(block, fl) {
  if (!fl) return { x: 8, y: 8, z: 8 };
  const l = block.location;
  const inside = (v) => v >= -0.01 && v <= 1.01;
  const r = inside(fl.x) && inside(fl.y) && inside(fl.z) ? fl : { x: fl.x - l.x, y: fl.y - l.y, z: fl.z - l.z };
  return { x: r.x * 16, y: r.y * 16, z: r.z * 16 };
}

// ---- a vessel block as one thing: its vases, spots, rims and what each holds
export function vesselOf(block, d = store.get(block)) {
  const t = block.typeId;
  if (t === BOTTLES) {
    const bottles = (d?.bottles ?? []).map((b) => (typeof b === "string" ? { id: b } : b));
    const vases = (d?.vases ?? []).slice(0, bottles.length);
    while (vases.length < bottles.length) vases.push(null);
    return { kind: "bottles", block, d, bottles, vases, count: bottles.length, spots: AT.slice(0, bottles.length), rim: MOUTH, lift: 0,
      water: (i) => bottleWater(bottles[i]) };
  }
  if (t === GLASS || t === MUG) {
    const count = state(block, "count") ?? 1;
    const vases = (d?.vases ?? []).slice(0, count);
    while (vases.length < count) vases.push(null);
    const rim = t === MUG ? 5 : 7;
    return { kind: "tableware", block, d, vases, count, spots: tablewareSpots(t, count, state(block, "minecraft:cardinal_direction") ?? "north"), rim,
      lift: rim - MOUTH, water: (i) => (state(block, `drink_${i}`) === "water" ? "water" : "dry") };
  }
  return null;
}
function saveVessel(v) {
  if (v.kind === "tableware" && !v.d && !v.vases.some((x) => x)) return;
  const d = store.get(v.block, () => ({}));
  d.vases = v.vases.slice(0, 4);
  if (v.kind === "bottles") d.bottles = v.bottles;
  store.save(v.block);
}
/** The block's states to match: bottles, which are filled or hold a flower, whether any glows; none, it goes. */
export function refresh(v) {
  const t = now();
  if (v.kind === "bottles") {
    if (!v.count) {
      clearDrawn(v.block);
      store.remove(v.block);
      v.block.setType("minecraft:air");
      return;
    }
    const s = { bottles: v.count, lit: v.bottles.some(glows) };
    for (let i = 0; i < 4; i++) {
      s[`filled_${i}`] = i < v.count && filled(v.bottles[i]);
      s[`flower_${i}`] = i < v.count && !!v.vases[i];
    }
    setStates(v.block, s);
  }
  saveVessel(v);
  draw(v, t);
}

// ---- drawing: a vase_flower entity per flower, its look (kind x height), turned and leaning as Java's renderer
const HEIGHTS = 5;
export function kindIndex(id) {
  const kinds = DATA.vaseKinds ?? [];
  if (id === TWIG) return kinds.indexOf("dead_twig");
  return id.startsWith(CUT + "_") ? kinds.indexOf(id.slice(CUT.length + 1)) : -1;
}
/** What each flower of a vessel is drawn as: {look, pos, turn, leanX, leanZ}. */
export function looks(v, t = now()) {
  const shown = v.vases.map((x) => !!x);
  const turns = v.vases.map((x) => x?.turn ?? 0);
  const out = [];
  v.vases.forEach((x, i) => {
    if (!x || i >= v.spots.length) return;
    const s = shownOf(x, t, v.water(i));
    const k = kindIndex(s.id);
    if (k < 0) return;
    const h = heightOf(s.stem ?? 0, rise(i, shown, turns, v.spots));
    const l = leanOf(i, shown, turns, v.spots) ?? aloneLean(v.block.location, i);
    // the lean, in the world's frame, turned into the entity's (it stands turned to `turn`)
    const a = ((x.turn + l[0]) * Math.PI) / 180;
    const b = v.block.location;
    out.push({ look: k * HEIGHTS + h, turn: x.turn,
      pos: { x: b.x + v.spots[i][0] / 16, y: b.y + v.lift / 16, z: b.z + v.spots[i][1] / 16 },
      leanX: Math.round(-l[1] * Math.cos(a) * 100) / 100, leanZ: Math.round(-l[1] * Math.sin(a) * 100) / 100 });
  });
  return out;
}
function drawnIn(block) {
  const l = block.location;
  return block.dimension.getEntities({ type: FLOWER_ENTITY, location: block.center(), maxDistance: 1 })
    .filter((e) => Math.floor(e.location.x) === l.x && Math.floor(e.location.y + 0.001) === l.y && Math.floor(e.location.z) === l.z);
}
export function clearDrawn(block) {
  for (const e of drawnIn(block)) e.remove();
  drawnSig.delete(store.keyOf(block));
}
const drawnSig = new Map();
export function draw(v, t = now()) {
  const want = looks(v, t);
  const sig = JSON.stringify(want);
  const have = drawnIn(v.block);
  const key = store.keyOf(v.block);
  if (drawnSig.get(key) === sig && have.length === want.length) return;
  for (const e of have) e.remove();
  for (const w of want) {
    try {
      const e = v.block.dimension.spawnEntity(FLOWER_ENTITY, w.pos);
      // Bedrock shows an entity's model north side forward: Java's model front (south) faces the turn this way
      e.setRotation({ x: 0, y: w.turn + 180 });
      e.setProperty("nookworks:look", w.look);
      e.setProperty("nookworks:lean_x", w.leanX);
      e.setProperty("nookworks:lean_z", w.leanZ);
    } catch {}
  }
  drawnSig.set(key, sig);
}

// ---- tending (VaseHolder.tend), taking out, pouring: each a plan made at the click, run a tick later
const FLOWERS_TAG = () => tagItems("block:minecraft:flowers"); // the flowers' own items
function clink(block, volume, pitch) {
  play(block, "block.placed_bottles.clink", { volume, pitch });
}
/** The flower, shears or planted flower held, used on the vessel at `place`: a plan, or null (nothing to do). */
function planTend(v, place, player, item) {
  if (place < 0 || place >= v.count) return null;
  const id = item?.typeId;
  if (!id) return null;
  const t = now();
  const flower = stands(id);
  const cut = id === SHEARS && !!v.vases[place];
  const planted = !flower && FLOWERS_TAG().has(id);
  if (!flower && !cut && !planted) return null;
  if (planted) return () => actionbar(player, tr("message.nookworks.vase.cut_it_first"));
  if (cut && (v.vases[place].stem ?? 0) >= MAX_STEM_CUT) return null;
  return () => {
    const w = vesselOf(v.block);
    if (!w || place >= w.count) return;
    if (flower) {
      const turn = player.getRotation().y + 180 + (Math.random() - 0.5) * 16;
      const h = held(player);
      if (h?.typeId !== id) return;
      const e = entryOf(h);
      if (same(e, shownOf(w.vases[place], t, w.water(place)))) w.vases[place].turn = turn;
      else {
        const was = put(w.vases, place, e, turn, t, w.water(place));
        consumeHeld(player);
        if (was) give(player, stackOf(was));
      }
      clink(w.block, 0.35, 1.35);
    } else {
      if (!cutBack(w.vases, place)) return;
      wearHeld(player, 1);
      w.block.dimension.playSound("mob.sheep.shear", w.block.center(), { volume: 0.8, pitch: 1.3 });
    }
    refresh(w);
  };
}
/** An empty hand: the flower out of the vessel clicked; for bottles, else that bottle up (the last one moves in). */
function planEmptyHand(v, place, player) {
  if (place < 0 || place >= v.count) return null;
  if (v.vases[place]) {
    return () => {
      const w = vesselOf(v.block);
      if (!w?.vases[place]) return;
      const taken = take(w.vases, place, now(), w.water(place));
      if (taken) give(player, stackOf(taken));
      keepHandEmpty(player); // not into the hand: the next click takes on (Java TrayBlock.keepHandEmpty)
      clink(w.block, 0.3, 1.45);
      refresh(w);
    };
  }
  if (v.kind !== "bottles") return null;
  return () => {
    const w = vesselOf(v.block);
    if (!w || place >= w.count || w.vases[place]) return;
    const last = w.count - 1;
    const b = w.bottles[place];
    w.bottles[place] = w.bottles[last];
    w.vases[place] = w.vases[last];
    w.bottles.splice(last, 1);
    w.vases.splice(last, 1);
    w.count--;
    w.spots = AT.slice(0, w.count);
    give(player, bottleStack(b));
    keepHandEmpty(player);
    clink(w.block, 0.4, 1.2);
    refresh(w);
  };
}
/** Water into a Wine Glass or Mug, or out of one (TablewareBlock.pour): a plan, "end" (the click ends), or null. */
function planPour(v, place, player, item) {
  if (v.kind !== "tableware" || !item || place >= v.count) return null;
  const rec = item.typeId === "minecraft:potion" ? bottleRecord(item) : null;
  const waterBottle = !!rec && isWaterPotion(rec);
  const bottle = item.typeId === "minecraft:glass_bottle";
  const bucket = item.typeId === "minecraft:water_bucket";
  if (!waterBottle && !bottle && !bucket) return null;
  const filling = [];
  if (bucket) for (let i = 0; i < v.count; i++) v.water(i) === "dry" && filling.push(i);
  else if (waterBottle ? v.water(place) === "dry" : v.water(place) === "water") filling.push(place);
  if (!filling.length) return bottle ? null : "end";
  return () => {
    const w = vesselOf(v.block);
    const becomes = bottle ? "dry" : "water";
    const t = now();
    const s = {};
    for (const i of filling) {
      s[`drink_${i}`] = becomes === "water" ? "water" : "empty";
      rewater(w.vases, i, t, becomes === "water" ? "dry" : "water", becomes);
    }
    setStates(w.block, s);
    swapHeld(player, new ItemStack(bucket ? "minecraft:bucket" : bottle ? "minecraft:potion" : "minecraft:glass_bottle", 1));
    w.block.dimension.playSound(bottle ? "bottle.fill" : bucket ? "bucket.empty_water" : "bottle.empty", w.block.center(), { volume: 0.7, pitch: 1.2 });
    refresh(vesselOf(w.block, store.get(w.block)) ?? w);
  };
}

// ---- setting bottles down (sneak + a bottle): on top of a block, or beside those already there
const REPLACEABLE = /^minecraft:(air|short_grass|tall_grass|fern|large_fern|snow_layer|deadbush|dead_bush|leaf_litter)$/;
export const isBottle = (stack) => !!stack && !!lookOf(stack.typeId) && potionKnown(bottleRecord(stack));
/** Where a bottle clicked onto `block`'s `face` would stand, or null (no room, water there, no floor). */
export function placeFor(block, face) {
  const at = block.typeId === BOTTLES ? block : face === "Up" ? blockAt(block.dimension, add(block.location, DIRS.up)) : null;
  if (!at) return null;
  if (at.typeId === BOTTLES) return vesselOf(at).count < 4 ? at : null;
  if (!REPLACEABLE.test(at.typeId) || at.isLiquid || at.isWaterlogged) return null;
  return isSolidBlock(blockAt(at.dimension, add(at.location, DIRS.down))) ? at : null;
}
export function setDown(at, player, stack) {
  const added = at.typeId === BOTTLES;
  if (!added) {
    at.setPermutation(BlockPermutation.resolve(BOTTLES));
    store.set(at, { bottles: [], vases: [] });
  }
  const v = vesselOf(at);
  if (v.count >= 4) return false;
  v.bottles.push(bottleRecord(stack));
  v.vases.push(null);
  v.count++;
  v.spots = AT.slice(0, v.count);
  if (player) consumeHeld(player);
  refresh(v);
  clink(at, 0.6, 1.0);
  return true;
}

/** The plan for a click on a vessel (null: not ours to do). */
function planClick(block, player, item, fl) {
  if (isAdventure(player)) return null;
  const v = vesselOf(block);
  if (!v || !v.count) return null;
  const place = pick(hitPx(block, fl), v.spots, v.rim, v.vases);
  const poured = planPour(v, place, player, item);
  if (poured) return poured;
  const tended = planTend(v, place, player, item);
  if (tended) return tended;
  if (!item) return planEmptyHand(v, place, player);
  if (v.kind === "bottles" && player.isSneaking && isBottle(item)) {
    // four, full: nothing happens
    return v.count < 4 ? () => {
      const h = held(player);
      if (h?.typeId === item.typeId) setDown(block, player, h);
    } : "end";
  }
  return null;
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent) return;
  const { block, player } = e;
  const item = e.itemStack;
  if (block.typeId === BOTTLES || block.typeId === GLASS || block.typeId === MUG) {
    const p = planClick(block, player, item, e.faceLocation);
    if (!p) return;
    e.cancel = true;
    if (p !== "end") system.run(safe(p, "vase"));
    return;
  }
  if (!player.isSneaking || !isBottle(item) || isAdventure(player)) return;
  const at = placeFor(block, e.blockFace);
  if (!at) return;
  e.cancel = true;
  system.run(
    safe(() => {
      const h = held(player);
      const again = placeFor(block, e.blockFace);
      if (again && h?.typeId === item.typeId) setDown(again, player, h);
    }, "set down")
  );
});

// ---- the blocks
/** Bottles need a sturdy top under them, tableware what holds a lantern up; else they fall. */
function survive(block, sturdy) {
  const below = blockAt(block.dimension, add(block.location, DIRS.down));
  if (below && !(sturdy ? isSolidBlock(below) : holdsUp(below))) {
    breakNaturally(block);
    return false;
  }
  return true;
}
function dropAll(v, dim, y) {
  const t = now();
  const at = { x: v.block.location.x + 0.5, y: v.block.location.y + y, z: v.block.location.z + 0.5 };
  for (let i = 0; i < v.vases.length; i++) {
    const taken = take(v.vases, i, t, v.water(i));
    if (taken) dim.spawnItem(stackOf(taken), at);
  }
  return at;
}
onBlock("placed_bottles", {
  interact: ({ block, player, faceLocation }) => {
    const p = planClick(block, player, held(player), faceLocation);
    if (typeof p === "function") p();
  },
  tick: ({ block }) => {
    if (!survive(block, true)) return;
    const v = vesselOf(block);
    if (!v?.count) return;
    if (!!state(block, "lit") !== v.bottles.some(glows)) setStates(block, { lit: v.bottles.some(glows) });
    if (v.vases.some((x) => x)) draw(v);
  },
  // experience at work: each bottle of it with a flower, 3 in 8 (Bedrock ticks a third as often), while nobody looks
  randomTick: ({ block }) => {
    const v = vesselOf(block);
    if (!v?.count) return;
    const due = v.vases.map((x, i) => !!x && v.water(i) === "wonder" && chance(3 / WONDER_ODDS));
    if (!due.some((x) => x) || seen(block)) return;
    const t = now();
    let changed = false;
    due.forEach((d, i) => d && (changed = wonder(v.vases, i, t) || changed));
    if (changed) refresh(v);
  },
  broken: ({ block, dim, player }) => {
    const d = store.getKey(store.keyOf(block));
    clearDrawn(block);
    if (!d) return;
    const bottles = (d.bottles ?? []).map((b) => (typeof b === "string" ? { id: b } : b));
    const at = dropAll({ block, vases: (d.vases ?? []).slice(0, bottles.length), water: (i) => bottleWater(bottles[i]) }, dim, 0.3);
    if (player && isCreative(player)) return;
    for (const b of bottles) dim.spawnItem(bottleStack(b), at);
  },
});
for (const name of ["wine_glass", "mug"]) {
  onBlock(name, {
    interact: ({ block, player, faceLocation }) => {
      const h = held(player);
      const p = planClick(block, player, h, faceLocation);
      if (typeof p === "function") return p();
      if (p) return;
      // another of the same set onto it (not sneaking): one more, up to four
      if (h?.typeId !== block.typeId || player.isSneaking) return;
      const n = state(block, "count");
      if (n < 4) {
        setStates(block, { count: n + 1 });
        consumeHeld(player);
        // as a block set down: its sound type's place sound (mug: decorated pot, glass: glass)
        block.dimension.playSound(name === "mug" ? "place.decorated_pot" : "dig.stone", block.center(), { volume: 1, pitch: 0.8 });
        const v = vesselOf(block);
        if (v.d) refresh(v);
      }
    },
    tick: ({ block }) => {
      if (!survive(block)) return;
      const v = vesselOf(block);
      if (v?.vases.some((x) => x)) draw(v);
    },
    // the flowers drop here; the glasses themselves are their Java table's (count of them), rolled by drops.js
    broken: ({ block, dim, perm }) => {
      const d = store.getKey(store.keyOf(block));
      clearDrawn(block);
      const count = perm.getState("nookworks:count") ?? 1;
      if (d?.vases) {
        const water = (i) => (perm.getState(`nookworks:drink_${i}`) === "water" ? "water" : "dry");
        dropAll({ block, vases: d.vases.slice(0, count), water }, dim, 0.4);
      }
    },
  });
}

// ---- whether anyone could be looking at a vase (experience works only unseen)
const SEE_THROUGH = /glass|pane|ice|leaves|fence|bars|air|water|torch|flower|sapling|grass|lantern|chain|rope|vase_flower/;
export function seenBy(player, block) {
  const pos = block.location;
  let eye, look;
  try {
    eye = player.getHeadLocation();
    look = player.getViewDirection();
  } catch {
    return true;
  }
  for (const at of [{ x: pos.x + 0.5, y: pos.y + 0.3, z: pos.z + 0.5 }, { x: pos.x + 0.5, y: pos.y + 1.0, z: pos.z + 0.5 }]) {
    const to = { x: at.x - eye.x, y: at.y - eye.y, z: at.z - eye.z };
    const far = Math.hypot(to.x, to.y, to.z);
    if (far > SIGHT) continue;
    if (far < 1.0) return true;
    if ((look.x * to.x + look.y * to.y + look.z * to.z) / far < -0.2) continue;
    // a visual ray, in half-block steps: glass, panes, leaves are seen through
    let clear = true;
    for (let s = 0.5; s < far - 0.3 && clear; s += 0.5) {
      const p = { x: Math.floor(eye.x + (to.x * s) / far), y: Math.floor(eye.y + (to.y * s) / far), z: Math.floor(eye.z + (to.z * s) / far) };
      if (p.x === pos.x && p.y === pos.y && p.z === pos.z) break;
      const b = blockAt(block.dimension, p);
      if (b && !b.isAir && isSolidBlock(b) && !SEE_THROUGH.test(b.typeId)) clear = false;
    }
    if (clear) return true;
  }
  return false;
}
export function seen(block) {
  for (const p of block.dimension.getPlayers({ location: block.center(), maxDistance: SIGHT + 2 })) if (seenBy(p, block)) return true;
  return false;
}
