// Dawnwood (leaves, sapling, signs, boats), books and bookends, glazed flower pots, supports, corrugated sheets,
// hooks, mirrors, the Ventilation Fan, and the Sort for vanilla chests (docs/java_spec.md §9, §12, §14).
import { world, system, ItemStack, BlockPermutation } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { onBlock, onAnyBreak, onItemTap, redstoneIn, TICK } from "../lib/blocks.js";
import { play, machineSound } from "../lib/sound.js";
import * as store from "../lib/store.js";
import { packItem, unpackItem, sameItem, maxStack } from "../lib/store.js";
import { DIRS, add, blockAt, held, setHeld, consumeHeld, isCreative, give, tr, actionbar, safe, setStates, state, chance, isSolidBlock } from "../lib/util.js";
import { containerOf } from "../lib/inv.js";
import { DATA } from "../generated/data.js";
import { dropLoot } from "./drops.js";
import { wrenchMode } from "./wrench.js";
import { wearHeld, breakNaturally, isAdventure } from "./decor.js";
import { mouthTick } from "./ventilation.js";
import { setting } from "./settings.js";
import { useBonemeal, RT } from "./crops.js";
import { isTied } from "./tied_loads.js";
import { keepHandEmpty } from "./kitchen_util.js";

// ---- Dawnwood leaves (Java LeavesBlock): set down by a player they never decay; others go, with their loot, once no
//      log is within six steps through leaves (the distance Java keeps in the block)
const LOG = "nookworks:dawnwood_log", LEAVES = "nookworks:dawnwood_leaves";
const LOGS = /_log$|_wood$|_stem$|_hyphae$/;
/** A log within six steps of these leaves through leaves (Java: distance under 7). */
export function nearLog(block) {
  const dim = block.dimension;
  const seen = new Set([`${block.location.x},${block.location.y},${block.location.z}`]);
  let edge = [block.location];
  for (let step = 1; step <= 6 && edge.length; step++) {
    const next = [];
    for (const p of edge)
      for (const d of Object.values(DIRS)) {
        const q = add(p, d), k = `${q.x},${q.y},${q.z}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const b = blockAt(dim, q);
        if (b && LOGS.test(b.typeId)) return true;
        if (b && b.typeId.includes("leaves")) next.push(q);
      }
    edge = next;
  }
  return false;
}
onBlock("dawnwood_leaves", {
  randomTick: ({ block }) => {
    if (state(block, "persistent")) return;
    if (store.get(block)?.placed) {
      // set down before the state was kept in the block
      store.remove(block);
      return void setStates(block, { persistent: true });
    }
    if (nearLog(block)) return;
    dropLoot(block.dimension, block.location, block.typeId, block.permutation);
    block.setType("minecraft:air");
  },
  placedBy: ({ block }) => setStates(block, { persistent: true }),
});

// ---- the Dawnwood tree (Java worldgen/feature/dawnwood): a straight trunk 8-12 high, spruce foliage, grown from the
//      sapling where there is room
const TREE_REPLACES = /leaves|^minecraft:(short_grass|fern|deadbush|vine|glow_lichen|sunflower|lilac|rose_bush|peony|tall_grass|large_fern|hanging_roots|pitcher_plant|water|flowing_water|seagrass|bush|firefly_bush|warped_roots|nether_sprouts|crimson_roots|leaf_litter|short_dry_grass|tall_dry_grass|pale_moss_carpet|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|open_eyeblossom|closed_eyeblossom)$/;
const treePos = (b) => !!b && (b.isAir || TREE_REPLACES.test(b.typeId));
const persistentLeaves = (b) => {
  try {
    return b.typeId === LEAVES ? state(b, "persistent") === true : b.permutation.getState("persistent_bit") === true;
  } catch {
    return false;
  }
};
// ground that stays under the trunk (Java #cannot_replace_below_tree_trunk); any other turns to dirt
const KEEPS_GROUND = /^minecraft:(dirt|coarse_dirt|dirt_with_roots|mud|muddy_mangrove_roots|moss_block|pale_moss_block|podzol)$|^nookworks:nourished_soil$/;
/** Grows the tree in the sapling's place; false, and nothing changed, without room (Java TreeFeature). */
export function growDawnwood(sapling, rand = Math.random) {
  const dim = sapling.dimension, o = sapling.location;
  const ri = (n) => Math.floor(rand() * n);
  const height = 8 + ri(4) + ri(2);
  const foliageHeight = Math.max(4, height - (2 + ri(2)));
  const radius = 2 + ri(2), offset = ri(2);
  // room up to its top and one over: 1 round the first two blocks, 2 above (logs in the way count as room)
  for (let y = 0; y <= height + 1; y++) {
    const r = y < 2 ? 1 : 2;
    for (let dx = -r; dx <= r; dx++)
      for (let dz = -r; dz <= r; dz++) {
        if (!y && !dx && !dz) continue; // the sapling itself
        const b = blockAt(dim, { x: o.x + dx, y: o.y + y, z: o.z + dz });
        if (!b || !(treePos(b) || LOGS.test(b.typeId))) return false;
      }
  }
  const ground = blockAt(dim, { x: o.x, y: o.y - 1, z: o.z });
  if (ground && !KEEPS_GROUND.test(ground.typeId)) ground.setType("minecraft:dirt");
  for (let y = 0; y < height; y++) {
    const b = blockAt(dim, { x: o.x, y: o.y + y, z: o.z });
    if (!y || treePos(b)) b.setType(LOG);
  }
  // spruce foliage: rows from just over the trunk down, widening by turns up to the radius
  let cur = ri(2), max = 1, min = 0;
  for (let yo = offset; yo >= -foliageHeight; yo--) {
    for (let dx = -cur; dx <= cur; dx++)
      for (let dz = -cur; dz <= cur; dz++) {
        if (cur > 0 && Math.abs(dx) === cur && Math.abs(dz) === cur) continue;
        const b = blockAt(dim, { x: o.x + dx, y: o.y + height + yo, z: o.z + dz });
        if (treePos(b) && !persistentLeaves(b)) b.setType(LEAVES);
      }
    if (cur >= max) {
      cur = min;
      min = 1;
      max = Math.min(max + 1, radius);
    } else cur++;
  }
  return true;
}
// ---- the sapling (Java SaplingBlock): in light 9 or more, 1 in 7 random ticks takes it a stage, the second grows the
//      tree; bone meal does that 45% of the time (used up either way)
export function advanceSapling(block) {
  if (store.get(block)?.stage) {
    // a stage kept in the store before the state was kept in the block
    store.remove(block);
    setStates(block, { stage: 1 });
  }
  if (!state(block, "stage")) return void setStates(block, { stage: 1 });
  growDawnwood(block);
}
onBlock("dawnwood_sapling", {
  randomTick: ({ block }) => {
    let light = 15;
    try {
      light = block.dimension.getLightLevel(add(block.location, DIRS.up));
    } catch {}
    if (light >= 9 && chance(RT / 7)) advanceSapling(block);
  },
  interact: ({ block, player }) => {
    if (useBonemeal(player, block) && chance(0.45)) advanceSapling(block);
  },
});

// ---- Dawnwood signs: Bedrock custom blocks hold no text, so the words float in front of the sign (a name tag). Any
//      item but a dye, ink sac or honeycomb opens the editor, as a sign's; a dye colours the words, honeycomb waxes the
//      sign (no more editing)
const SIGNS = ["dawnwood_sign", "dawnwood_wall_sign", "dawnwood_hanging_sign", "dawnwood_wall_hanging_sign"];
const DYE_CODE = { white: "f", orange: "6", magenta: "d", light_blue: "b", yellow: "e", lime: "a", pink: "d", gray: "8", light_gray: "7",
  cyan: "3", purple: "5", blue: "9", brown: "6", green: "2", red: "c", black: "0" };
function textAt(block) {
  return block.dimension.getEntities({ type: "nookworks:text", location: block.center(), maxDistance: 0.8 })[0];
}
/** The words without their colour codes. */
const plain = (s) => (s ?? "").replace(/§./g, "");
function showText(block, lines) {
  const d = store.get(block);
  const code = d?.color ? `§${DYE_CODE[d.color] ?? "0"}` : "";
  const text = lines.join("\n").replace(/\n+$/, "");
  let e = textAt(block);
  if (!text) return void e?.remove();
  if (!e) e = block.dimension.spawnEntity("nookworks:text", { x: block.location.x + 0.5, y: block.location.y + 0.3, z: block.location.z + 0.5 });
  e.nameTag = text.split("\n").map((l) => code + l).join("\n");
}
async function editSign(block, player) {
  const cur = plain(textAt(block)?.nameTag).split("\n");
  const f = new ModalFormData().title({ rawtext: [tr("block.nookworks.dawnwood_sign")] });
  for (let i = 0; i < 4; i++) f.textField(`${i + 1}`, "", { defaultValue: cur[i] ?? "" });
  const r = await f.show(player);
  if (r.canceled || !SIGNS.includes(block.typeId.slice(10))) return;
  showText(block, r.formValues.map(String));
}
onBlock(SIGNS, {
  placedBy: ({ block, player }) => system.run(() => editSign(block, player)),
  interact: ({ block, player }) => {
    const h = held(player);
    const waxed = !!store.get(block)?.waxed;
    const dye = /^minecraft:(\w+)_dye$/.exec(h?.typeId ?? "")?.[1];
    if (dye && DYE_CODE[dye] && !waxed) {
      const d = store.get(block, () => ({}));
      if (d.color !== dye && textAt(block)) {
        d.color = dye;
        store.save(block);
        showText(block, plain(textAt(block).nameTag).split("\n"));
        block.dimension.playSound("sign.dye.use", block.center());
        consumeHeld(player);
        return;
      }
    } else if (h?.typeId === "minecraft:honeycomb" && !waxed) {
      store.get(block, () => ({})).waxed = true;
      store.save(block);
      block.dimension.playSound("copper.wax.on", block.center());
      consumeHeld(player);
      return;
    } else if (/^minecraft:(glow_)?ink_sac$/.test(h?.typeId ?? "")) return; // the words glow in Bedrock as they are
    if (waxed) return void block.dimension.playSound("block.sign.waxed_interact_fail", block.center());
    system.run(() => editSign(block, player));
  },
  broken: ({ block }) => textAt(block)?.remove(),
});

// ---- Dawnwood boats: Bedrock boats can't take a new wood, so they set down a boat of the game's own, where the player
//      looks (on a block's top or on water) and facing as they do
const BOATS = { "nookworks:dawnwood_boat": "minecraft:boat", "nookworks:dawnwood_chest_boat": "minecraft:chest_boat" };
const boatUsed = new Map(); // player id -> tick: one boat a use
function setBoat(player, id, at) {
  if (boatUsed.get(player.id) === system.currentTick) return;
  boatUsed.set(player.id, system.currentTick);
  system.run(() => {
    const boat = player.dimension.spawnEntity(BOATS[id], at);
    try {
      boat.setRotation({ x: 0, y: player.getRotation().y });
    } catch {}
    consumeHeld(player);
  });
}
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  const id = e.itemStack?.typeId;
  if (!e.isFirstEvent || !BOATS[id]) return;
  e.cancel = true;
  if (e.blockFace !== "Up") return;
  const f = e.faceLocation, b = e.block.location;
  setBoat(e.player, id, { x: b.x + (f?.x ?? 0.5), y: b.y + 1, z: b.z + (f?.z ?? 0.5) });
});
world.beforeEvents.itemUse.subscribe((e) => {
  const id = e.itemStack?.typeId;
  if (!BOATS[id]) return;
  let hit;
  try {
    hit = e.source.getBlockFromViewDirection({ includeLiquidBlocks: true, maxDistance: 5 });
  } catch {}
  if (!hit || !/^minecraft:(flowing_)?water$/.test(hit.block.typeId)) return;
  const b = hit.block.location, f = hit.faceLocation;
  setBoat(e.source, id, { x: b.x + (f?.x ?? 0.5), y: b.y + 1, z: b.z + (f?.z ?? 0.5) });
});

// ---- books laid on a block or leant on a wall (sneak + a book) and taken back with an empty hand
// written books keep their pages only in the stack itself, which these blocks can't hold
const BOOKS = new Set(["minecraft:book", "minecraft:enchanted_book"]);
const BOOK_FACE = { Up: DIRS.up, North: DIRS.north, South: DIRS.south, East: DIRS.east, West: DIRS.west };
export function bookTap(e) {
  const s = e.itemStack;
  if (!e.isFirstEvent || !e.player.isSneaking || !s || !BOOKS.has(s.typeId) || isAdventure(e.player) || isTied(e.block)) return; // tied: a load, not a floor
  if (e.block.typeId === BOOKEND || e.block.typeId === ROW) {
    // sneaking, the book still stands in the row (Java BookendBlock.Sneaking)
    e.cancel = true;
    const { block, player } = e;
    system.run(safe(() => {
      const h = held(player);
      if (h && BOOKS.has(h.typeId)) standBook(block, player, h);
    }, "book row"));
    return;
  }
  if (!BOOK_FACE[e.blockFace]) return;
  const target = e.block.typeId === "nookworks:placed_books" ? e.block : blockAt(e.block.dimension, add(e.block.location, BOOK_FACE[e.blockFace]));
  if (!target || !(target.isAir || target.typeId === "nookworks:placed_books")) return;
  const floor = blockAt(target.dimension, add(target.location, DIRS.down));
  if (target.isAir && floor && (floor.isAir || floor.isLiquid)) return;
  e.cancel = true;
  const player = e.player;
  system.run(() => {
    if (target.isAir) target.setType("nookworks:placed_books");
    const d = store.get(target, () => ({ books: [] }));
    if (d.books.length >= 3) return;
    d.books.push(packItem(held(player)));
    d.books[d.books.length - 1].n = 1;
    store.save(target);
    setStates(target, { books: d.books.length });
    consumeHeld(player);
    target.dimension.playSound("item.book.put", target.center());
  });
}
world.beforeEvents.playerInteractWithBlock.subscribe(bookTap);
for (const name of ["placed_books"]) {
  onBlock(name, {
    interact: ({ block, player }) => {
      if (held(player) || isAdventure(player)) return; // set out books are decoration in adventure mode
      const d = store.get(block, () => ({ books: [] }));
      const b = d.books.pop();
      if (b) {
        give(player, unpackItem(b));
        keepHandEmpty(player);
        block.dimension.playSound("item.book.page_turn", block.center(), { volume: 0.8 });
      }
      if (!d.books.length) {
        store.remove(block);
        block.setType("minecraft:air");
      } else {
        store.save(block);
        setStates(block, { books: d.books.length });
      }
    },
    broken: ({ block, dim }) => {
      for (const b of store.getKey(store.keyOf(block))?.books ?? []) dim.spawnItem(unpackItem(b), block.center());
    },
    tick: ({ block }) => {
      // its floor gone, it falls (Java canSurvive: a sturdy top under it)
      if (!isSolidBlock(blockAt(block.dimension, add(block.location, DIRS.down)))) return void breakNaturally(block);
      const books = store.getKey(store.keyOf(block))?.books ?? [];
      if (!books.some((b) => b?.id === "minecraft:enchanted_book") || !block.dimension.getPlayers({ location: block.center(), maxDistance: 32 }).length) return;
      // an enchanted book's glyphs rise off it now and then (Java: 1 in 6 a display tick)
      books.forEach((b, i) => {
        if (b?.id !== "minecraft:enchanted_book" || !chance(1 - (1 - DISPLAY_TICKS / 6) ** TICK)) return;
        const p = block.location;
        try {
          block.dimension.spawnParticle("minecraft:enchanting_table_particle", { x: p.x + 0.3 + Math.random() * 0.4, y: p.y + (3 * (i + 1) + 1) / 16, z: p.z + 0.3 + Math.random() * 0.4 });
        } catch {}
      });
    },
  });
}
// how often a block near a player gets Java's client display tick, a tick
const DISPLAY_TICKS = 667 / 32 ** 3 + 667 / 64 ** 3;
// a Bookend stands books up (Java's BookendBlock): five a block, then on into book rows along the shelf; a book goes at
// the row's end (a floor there and room, else "no room"), an empty hand takes the last one back; an empty row block goes
const ROW = "nookworks:book_row", BOOKEND = "nookworks:bookend", LONGEST = 256;
const CW = { north: "east", east: "south", south: "west", west: "north" };
const CCW = { north: "west", west: "south", south: "east", east: "north" };
/** A bookend's or row block's facing and hinge (a row block keeps them in its data: it has no states). */
function rowOf(block) {
  if (block?.typeId === BOOKEND) return { facing: state(block, "minecraft:cardinal_direction") ?? "north", hinge: state(block, "hinge") ?? "left" };
  if (block?.typeId === ROW) return store.get(block)?.row ?? null;
  return null;
}
const alongOf = (r) => (r.hinge === "left" ? CCW : CW)[r.facing];
const sameRow = (a, b) => !!a && !!b && a.facing === b.facing && a.hinge === b.hinge;
/** The last block of the row `block` is in (null: it runs on where the world is not loaded). */
export function endOfRow(block) {
  const r = rowOf(block);
  if (!r) return block;
  let end = block;
  for (let i = 0; i < LONGEST; i++) {
    const next = blockAt(end.dimension, add(end.location, DIRS[alongOf(r)]));
    if (!next) return null;
    if (next.typeId !== ROW || !sameRow(rowOf(next), r)) break;
    end = next;
  }
  return end;
}
export function standBook(block, player, stack) {
  let at = endOfRow(block);
  const r = rowOf(block);
  if (!at || !r) return false;
  let d = store.get(at, () => ({ books: [] }));
  if (d.books.length >= 5) {
    const p = add(at.location, DIRS[alongOf(r)]);
    const there = blockAt(at.dimension, p), floor = blockAt(at.dimension, add(p, DIRS.down));
    if (!there || !floor || !there.isAir || floor.isAir || floor.isLiquid) {
      if (player) actionbar(player, tr("message.nookworks.bookend.no_room"));
      return false;
    }
    there.setType(ROW);
    store.set(there, { books: [], row: r });
    at = there;
    d = store.get(at);
  }
  d.books.push({ ...packItem(stack), n: 1 });
  store.save(at);
  if (player) consumeHeld(player);
  at.dimension.playSound("item.book.put", at.center());
  return true;
}
function takeBook(block, player) {
  const end = endOfRow(block);
  const d = end && store.get(end);
  if (!d?.books?.length) return;
  give(player, unpackItem(d.books.pop()));
  keepHandEmpty(player);
  end.dimension.playSound("item.book.page_turn", end.center(), { volume: 0.8 });
  if (!d.books.length && end.typeId === ROW) {
    store.remove(end);
    end.setType("minecraft:air");
  } else store.save(end);
}
for (const name of ["bookend", "book_row"]) {
  onBlock(name, {
    interact: ({ block, player }) => {
      const h = held(player);
      let adventure = false;
      try {
        adventure = /adventure|spectator/i.test(player.getGameMode());
      } catch {}
      if (adventure) return;
      if (h && BOOKS.has(h.typeId)) standBook(block, player, h);
      else if (!h) takeBook(block, player);
    },
    // its books drop; the row's blocks after it, leaning on nothing, come down too
    broken: ({ block, dim, perm }) => {
      const d = store.getKey(store.keyOf(block));
      for (const b of d?.books ?? []) dim.spawnItem(unpackItem(b), block.center());
      const r = perm.type.id === BOOKEND ? { facing: perm.getState("minecraft:cardinal_direction") ?? "north", hinge: perm.getState("nookworks:hinge") ?? "left" } : d?.row;
      if (!r) return;
      let p = add(block.location, DIRS[alongOf(r)]);
      for (let i = 0; i < LONGEST; i++, p = add(p, DIRS[alongOf(r)])) {
        const b = blockAt(dim, p);
        if (!b || b.typeId !== ROW || !sameRow(rowOf(b), r)) break;
        for (const s of store.get(b)?.books ?? []) dim.spawnItem(unpackItem(s), b.center());
        store.remove(b);
        b.setType("minecraft:air");
      }
    },
  });
}

// ---- the Standing Mirror stands two blocks high (a reflection is beyond Bedrock: the glass shines)
onBlock("standing_mirror", {
  placedBy: ({ block, player }) => {
    const up = blockAt(block.dimension, add(block.location, DIRS.up));
    if (!up?.isAir) {
      // no room for its top: it is not set down (Java getStateForPlacement), the item back
      block.setType("minecraft:air");
      if (!isCreative(player)) give(player, new ItemStack("nookworks:standing_mirror", 1));
      return;
    }
    setStates(block, { half: "lower" });
    up.setPermutation(block.permutation.withState("nookworks:half", "upper"));
  },
  broken: ({ block, perm, dim }) => {
    const other = blockAt(dim, add(block.location, perm.getState("nookworks:half") === "lower" ? DIRS.up : DIRS.down));
    if (other?.typeId === "nookworks:standing_mirror") other.setType("minecraft:air");
  },
});
// Its floor gone, it comes down with its one drop (Java ChevalMirrorBlock.canSurvive / updateShape: the lower half
// needs a sturdy floor). Custom blocks hear of no neighbour change: the floor broken by a player or blown away is
// caught here, a piston pulling it away is not (GAPS.md).
const MIRROR = "nookworks:standing_mirror";
/** The block at `pos` gone: a Standing Mirror standing on it with nothing under it now comes down. */
export function mirrorFloorGone(dim, pos) {
  const lower = blockAt(dim, add(pos, DIRS.up));
  if (lower?.typeId !== MIRROR || lower.permutation.getState("nookworks:half") !== "lower" || isSolidBlock(blockAt(dim, pos))) return false;
  const perm = lower.permutation, at = { ...lower.location }, top = add(at, DIRS.up);
  if (blockAt(dim, top)?.typeId === MIRROR) dim.runCommand(`setblock ${top.x} ${top.y} ${top.z} air destroy`);
  dim.runCommand(`setblock ${at.x} ${at.y} ${at.z} air destroy`); // its Bedrock loot is empty: the Java table drops it
  dropLoot(dim, at, MIRROR, perm);
  return true;
}
onAnyBreak(({ block, dim }) => {
  const at = { ...block.location };
  system.run(safe(() => mirrorFloorGone(dim, at), "mirror floor"));
});
world.afterEvents.blockExplode.subscribe(safe((e) => mirrorFloorGone(e.dimension, e.block.location), "mirror floor"));

// ---- Glazed Flower Pot: a flower or sapling goes in, a hand without one takes it out
const POTTED = Object.keys(DATA.blockStates).filter((k) => k.startsWith("glazed_potted_")).map((k) => k.slice(14));
const plantItem = (p) => bedrockId({ dandelion: "minecraft:dandelion", azalea_bush: "minecraft:azalea", flowering_azalea_bush: "minecraft:flowering_azalea", dawnwood_sapling: "nookworks:dawnwood_sapling", poplar_sapling: "minecraft:poplar_sapling" }[p] ?? `minecraft:${p}`);
import { bedrockId } from "../lib/ids.js";
/** The plant this stack puts in a glazed pot, if any. */
const plantFor = (s) => s && POTTED.find((x) => plantItem(x) === s.typeId || (x === "dandelion" && s.typeId === "minecraft:yellow_flower"));
onBlock("glazed_flower_pot", {
  interact: ({ block, player }) => {
    const p = plantFor(held(player));
    if (!p) return;
    block.setType(`nookworks:glazed_potted_${p}`);
    consumeHeld(player);
  },
});
onBlock(POTTED.map((p) => `glazed_potted_${p}`), {
  interact: ({ block, player }) => {
    if (plantFor(held(player))) return; // Java FlowerPotBlock: another plant does nothing; any other hand takes it out
    const p = block.typeId.slice("nookworks:glazed_potted_".length);
    try {
      give(player, new ItemStack(plantItem(p), 1));
    } catch {}
    block.setType("nookworks:glazed_flower_pot");
  },
});
// a glazed pot's eyeblossom opens at dusk and shuts at dawn, as one in a clay pot does (Java GlazedPots.EyeblossomPot:
// the dimension's eyeblossom_open, which only the Overworld's day timeline sets: open from 12600 to 23401, on a random tick)
export function eyeblossomTurn(block, time = world.getTimeOfDay()) {
  if (block.dimension.id !== "minecraft:overworld") return false;
  const open = block.typeId === "nookworks:glazed_potted_open_eyeblossom";
  if (open === (time >= 12600 && time < 23401)) return false;
  block.setType(`nookworks:glazed_potted_${open ? "closed" : "open"}_eyeblossom`);
  block.dimension.playSound(open ? "block.eyeblossom.close_long" : "block.eyeblossom.open_long", block.center());
  return true;
}
onBlock(["glazed_potted_open_eyeblossom", "glazed_potted_closed_eyeblossom"], { randomTick: ({ block }) => void eyeblossomTurn(block) });

// ---- Supports: an axe steps post -> beam -> bracket -> wall post
const SHAPES = ["post", "beam", "bracket", "wall_post"];
onItemTap(Object.keys(DATA.blockStates).filter((k) => k.endsWith("_support")), (s) => s.hasTag("minecraft:is_axe"));
onBlock(Object.keys(DATA.blockStates).filter((k) => k.endsWith("_support")), {
  interact: ({ block, player }) => {
    if (!held(player)?.hasTag("minecraft:is_axe") || isAdventure(player)) return; // Java: mayBuild
    const s = state(block, "shape");
    setStates(block, { shape: SHAPES[(SHAPES.indexOf(s) + 1) % 4] });
    block.dimension.playSound("use.wood", block.center(), { volume: 0.8, pitch: 1.3 }); // Java's AXE_STRIP 0.8 at 1.3
  },
});

// ---- Corrugated sheets weather like copper; honeycomb waxes, an axe scrapes back, the wrench (sneak) centres
const AGES = ["", "exposed_", "weathered_", "oxidized_"];
const sheetKinds = (k) => /^(waxed_)?(exposed_|weathered_|oxidized_)?(corrugated_sheet|scrap_bale)$/.exec(k);
const SHEETS = Object.keys(DATA.blockStates).filter((k) => sheetKinds(k) || /^(red|green|blue|white)_corrugated_sheet$/.test(k));
// the wrench centres it only as it adjusts (Java WrenchItem: Recover mode picks it up instead)
const centres = (s, p) => s?.typeId === "nookworks:wrench" && p.isSneaking && wrenchMode(s) !== "recover";
onItemTap(SHEETS, (s, p) => s.typeId === "minecraft:honeycomb" || s.hasTag("minecraft:is_axe") || centres(s, p));
// Java's ChangeOverTimeBlock: 0.0569 a random tick (Bedrock ticks a third as often: RT), then none while a less weathered
// copper block is within 4 (taxicab), else ((more + 1) / (more + same + 1))^2 by those more or as weathered, x0.75 fresh
const WEATHER_CHANCE = 0.05688889; // RT: crops.js
export function copperAge(id) {
  if (!id || id.includes("waxed")) return -1;
  if (id.startsWith("nookworks:")) {
    const m = sheetKinds(id.slice(10));
    return m ? AGES.indexOf(m[2] ?? "") : -1;
  }
  if (!id.startsWith("minecraft:") || !id.includes("copper") || /ore|raw_|ingot|nugget|torch/.test(id)) return -1;
  const m = /^minecraft:(exposed_|weathered_|oxidized_)/.exec(id);
  return m ? AGES.indexOf(m[1]) : 0;
}
export function weatherOdds(block) {
  const age = copperAge(block.typeId);
  if (age < 0 || age >= 3) return 0;
  let more = 0, same = 0;
  const p = block.location;
  for (let dx = -4; dx <= 4; dx++)
    for (let dy = Math.abs(dx) - 4; dy <= 4 - Math.abs(dx); dy++)
      for (let dz = Math.abs(dx) + Math.abs(dy) - 4; dz <= 4 - Math.abs(dx) - Math.abs(dy); dz++) {
        if (!dx && !dy && !dz) continue;
        const a = copperAge(blockAt(block.dimension, { x: p.x + dx, y: p.y + dy, z: p.z + dz })?.typeId);
        if (a < 0) continue;
        if (a < age) return 0;
        if (a > age) more++;
        else same++;
      }
  const f = (more + 1) / (more + same + 1);
  return f * f * (age === 0 ? 0.75 : 1);
}
function swapKeep(block, id) {
  const st = block.permutation.getAllStates();
  block.setType(id);
  for (const [k, v] of Object.entries(st)) {
    try {
      block.setPermutation(block.permutation.withState(k, v));
    } catch {}
  }
}
onBlock(SHEETS, {
  randomTick: ({ block }) => {
    const m = sheetKinds(block.typeId.slice(10));
    if (!m || m[1] || !chance(RT * WEATHER_CHANCE)) return;
    const age = AGES.indexOf(m[2] ?? "");
    if (age < 3 && chance(weatherOdds(block))) swapKeep(block, `nookworks:${AGES[age + 1]}${m[3]}`);
  },
  interact: ({ block, player }) => {
    const m = sheetKinds(block.typeId.slice(10)) ?? [null, null, null, null];
    const h = held(player);
    if (!m[3] && h?.typeId !== "nookworks:wrench") return;
    // vanilla's honeycomb and axe on copper: their sounds, the axe worn, neither in adventure mode
    if (h?.typeId === "minecraft:honeycomb" && !m[1]) {
      if (isAdventure(player)) return;
      swapKeep(block, `nookworks:waxed_${m[2] ?? ""}${m[3]}`);
      consumeHeld(player);
      block.dimension.playSound("copper.wax.on", block.center());
    } else if (h?.hasTag("minecraft:is_axe")) {
      if (isAdventure(player) || (!m[1] && !m[2])) return;
      if (m[1]) swapKeep(block, `nookworks:${m[2] ?? ""}${m[3]}`);
      else swapKeep(block, `nookworks:${AGES[AGES.indexOf(m[2]) - 1]}${m[3]}`);
      block.dimension.playSound(m[1] ? "copper.wax.off" : "scrape", block.center());
      wearHeld(player, 1);
    } else if (centres(h, player)) {
      const centered = !state(block, "centered");
      setStates(block, { centered });
      play(block, "item.wrench.turn", { volume: 0.6, pitch: 1.0 });
      actionbar(player, tr(centered ? "message.nookworks.wrench.sheet_centered" : "message.nookworks.wrench.sheet_against"));
      if (!isCreative(player)) wearHeld(player, 1);
    }
  },
});

// ---- Hook: sweet berries or glow berries hang from it as a sprig (glow berries light it at 14: the block's own
//      permutation); an empty hand takes them, to the inventory but not the hand (Java HookBlock, TrayBlock.keepHandEmpty)
const SPRIG_SOUND = { sweet_berries: ["block.sweet_berry_bush.place", "block.sweet_berry_bush.pick"], glow_berries: ["place.cave_vines", "pick_berries.cave_vines"] };
const sprigSound = (block, sprig, taken) => {
  try {
    block.dimension.playSound(SPRIG_SOUND[sprig][taken ? 1 : 0], block.center(), { volume: 1, pitch: 1 });
  } catch {}
};
onBlock("hook", {
  interact: ({ block, player }) => {
    const h = held(player);
    const sprig = state(block, "sprig");
    if (h && sprig === "none" && (h.typeId === "minecraft:sweet_berries" || h.typeId === "minecraft:glow_berries")) {
      setStates(block, { sprig: h.typeId.slice(10) });
      consumeHeld(player);
      sprigSound(block, h.typeId.slice(10), false);
    } else if (!h && sprig !== "none") {
      give(player, new ItemStack(`minecraft:${sprig}`, 1));
      keepHandEmpty(player);
      setStates(block, { sprig: "none" });
      sprigSound(block, sprig, true);
    }
  },
});

// (chimneys, flues and hoods: features/ventilation.js)

// ---- Sort for vanilla chests, barrels and shulker boxes: sneak + empty hand; again within 2 s for the reverse
const lastSort = new Map();
world.beforeEvents.playerInteractWithBlock.subscribe((e) => {
  if (!e.isFirstEvent || !e.player.isSneaking || e.itemStack) return;
  if (!/^minecraft:(chest|trapped_chest|barrel|.*shulker_box)$/.test(e.block.typeId) || isTied(e.block)) return; // tied: the click unties it (tied_loads.js)
  if (!setting("chestSortAllowed")) return; // the server's chestSortAllowed (Java NookworksNetwork)
  e.cancel = true;
  const { block, player } = e;
  system.run(
    safe(() => {
      const c = containerOf(block);
      if (!c) return;
      const last = lastSort.get(player.id);
      const desc = last && last.key === `${block.location.x},${block.location.y},${block.location.z}` && system.currentTick - last.t < 40 && !last.desc;
      lastSort.set(player.id, { key: `${block.location.x},${block.location.y},${block.location.z}`, t: system.currentTick, desc });
      // the stacks themselves are moved (nothing rebuilt, so potions, books and boxes keep their data)
      const stacks = [];
      for (let i = 0; i < c.size; i++) {
        const s = c.getItem(i);
        if (s) stacks.push(s);
      }
      const merged = [];
      for (const s of stacks) {
        let left = s.amount;
        for (const m of merged) {
          if (!left) break;
          if (m.isStackableWith(s) && m.amount < m.maxAmount) {
            const k = Math.min(left, m.maxAmount - m.amount);
            m.amount += k;
            left -= k;
          }
        }
        if (left) {
          s.amount = left;
          merged.push(s);
        }
      }
      const key = (x) => x.typeId.replace(/^minecraft:/, "~");
      merged.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : b.amount - a.amount));
      if (desc) merged.reverse();
      for (let i = 0; i < c.size; i++) c.setItem(i, merged[i]);
      player.playSound("random.click");
      actionbar(player, tr(desc ? "nookworks.bedrock.sort_desc" : "nookworks.bedrock.sort"));
    }, "chest sort")
  );
});

// ---- Ventilation Fan (Java's VentFanBlock): a click throws its switch, whatever is in hand; a signal runs it too (its
//      switch heard a little softer); it hums now and then while on
function fanOn(block, s) {
  return !!(s.switched ?? state(block, "switched")) || !!(s.powered ?? state(block, "powered")) || !!(s.driven ?? state(block, "driven"));
}
onBlock("ventilation_fan", {
  interact: ({ block }) => {
    const switched = !state(block, "switched");
    setStates(block, { switched, on: fanOn(block, { switched }) });
    play(block, "block.switch.click", { volume: 0.4, pitch: switched ? 1.08 : 0.92 });
  },
  place: ({ block, previous }) => {
    if (previous?.type?.id === block.typeId) return;
    const powered = redstoneIn(block) > 0;
    setStates(block, { powered, on: fanOn(block, { powered }) }); // one set down by a structure keeps its switch
  },
  tick: ({ block }) => {
    const powered = redstoneIn(block) > 0;
    if (powered !== !!state(block, "powered")) {
      const on = fanOn(block, { powered });
      if (on !== !!state(block, "on")) play(block, "block.switch.click", { volume: 0.3, pitch: on ? 1.08 : 0.92 });
      setStates(block, { powered, on });
    }
    if (state(block, "on")) machineSound(block, "block.ventilation_fan.run", { rate: 0.42, steady: true }); // Java's pitch 1.0
    mouthTick(block);
  },
});
