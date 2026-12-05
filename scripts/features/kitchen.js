// Kitchen (docs/spec/kitchen.md): the Nukadoko, the hand machines worked by a handle (Hand Quern, Noodle Maker, Rice
// Polisher: an empty-hand click is a turn, or a Motor's) and the Oil Press. The pots, pans, Grill and Electric Stove are
// in kitchen_pot.js, plates, trays and bowls set down in kitchen_serve.js, the Kitchen Tap in kitchen_tap.js.
import { world, system } from "@minecraft/server";
import { onBlock } from "../lib/blocks.js";
import { defineMachine, putOut, itemText } from "../lib/machine.js";
import * as store from "../lib/store.js";
import { packItem, sameItem, maxStack } from "../lib/store.js";
import { dropSlots, takeFromSlot, deliverBelow, handOut, acceptors, pullFromHoppers } from "../lib/inv.js";
import { held, setHeld, isCreative, setStates, tr, actionbar, facing } from "../lib/util.js";
import { DATA } from "../generated/data.js";
import { dataMapLookup, bedrockId, tagItems } from "../lib/ids.js";
import { fill, pushFluid, pourByHand } from "../lib/fluids.js";
import { play, vary } from "../lib/sound.js";
import { say, refuse, vanilla, givePacked } from "./kitchen_util.js";
import { hopperBelow } from "./kitchen_pot.js";
import "./kitchen_serve.js";
import "./kitchen_tap.js";

const dm = (n) => DATA.dataMaps[`item/${n}`];
const now = () => world.getAbsoluteTime();

// ---- Nukadoko: four things buried in the bran, each pickling for its time (12,000 t) of game time, also while away
export const NUKA_SLOTS = 4;
const pickling = (id) => (id ? dataMapLookup(dm("pickling"), id) : null);
const pickleTime = (v) => v?.time ?? 12000;
export function nukaData(block) {
  const d = store.get(block, () => ({ slots: new Array(NUKA_SLOTS).fill(null), age: new Array(NUKA_SLOTS).fill(0), ticked: 0 }));
  if (d.items) {
    // 1.0.3: buried at a time, taken out as the pickle once that time had passed
    const t = now();
    d.slots = new Array(NUKA_SLOTS).fill(null);
    d.age = new Array(NUKA_SLOTS).fill(0);
    d.items.slice(0, NUKA_SLOTS).forEach((it, i) => {
      const v = pickling(it.id);
      const age = Math.max(0, t - (it.at ?? t));
      if (v && age >= pickleTime(v)) d.slots[i] = { id: bedrockId(v.result), n: 1 };
      else {
        d.slots[i] = { id: it.id, n: 1 };
        d.age[i] = Math.min(pickleTime(v), age);
      }
    });
    delete d.items;
    d.ticked = t;
  }
  d.slots ??= new Array(NUKA_SLOTS).fill(null);
  d.age ??= new Array(NUKA_SLOTS).fill(0);
  d.ticked ??= 0;
  return d;
}
/** Java's serverTick: each pickling one ages by the ticks passed (more than one after time away), and at its time
 * becomes its pickle. Whether any became one. */
export function stepNuka(d, t) {
  const passed = d.ticked ? Math.max(1, t - d.ticked) : 1;
  d.ticked = t;
  let done = false;
  for (let i = 0; i < NUKA_SLOTS; i++) {
    const v = pickling(d.slots[i]?.id);
    if (!v) continue;
    d.age[i] = Math.min(pickleTime(v), (d.age[i] ?? 0) + passed);
    if (d.age[i] >= pickleTime(v)) {
      d.slots[i] = { id: bedrockId(v.result), n: 1 };
      d.age[i] = 0;
      done = true;
    }
  }
  return done;
}
/** One buried in the first empty place; false when it pickles to nothing or the tub is full. */
export function bury(d, p) {
  if (!pickling(p.id)) return false;
  for (let i = 0; i < NUKA_SLOTS; i++) {
    if (d.slots[i]) continue;
    d.slots[i] = { ...p, n: 1 };
    d.age[i] = 0;
    return true;
  }
  return false;
}
/** Every pickled one (all of them, pickled or not, with `all`). */
export function digOut(d, all) {
  const out = [];
  for (let i = 0; i < NUKA_SLOTS; i++) {
    const s = d.slots[i];
    if (!s || (!all && pickling(s.id))) continue;
    out.push(s);
    d.slots[i] = null;
    d.age[i] = 0;
  }
  return out;
}
/** Alike ones grouped ("4× Carrot (about 9 min to go)"), joined as a list. */
export function describeNuka(d) {
  const counts = new Map();
  const parts = new Map();
  for (let i = 0; i < NUKA_SLOTS; i++) {
    const s = d.slots[i];
    if (!s) continue;
    const v = pickling(s.id);
    const minutes = v ? Math.max(1, Math.floor((pickleTime(v) - (d.age[i] ?? 0) + 1199) / 1200)) : -1;
    const key = `${s.id}/${minutes}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!parts.has(key))
      parts.set(key, v ? tr("nookworks.nukadoko.pickling", itemText(s.id), minutes) : tr("nookworks.nukadoko.ready", itemText(s.id)));
  }
  if (!counts.size) return tr("nookworks.nukadoko.empty");
  const raw = [];
  for (const [key, n] of counts) {
    if (raw.length) raw.push(tr("nookworks.list.separator"));
    if (n > 1) raw.push({ text: `${n}× ` });
    raw.push(parts.get(key));
  }
  return { rawtext: raw };
}

onBlock("nukadoko", {
  interact: ({ block, player }) => {
    const d = nukaData(block);
    const h = held(player);
    if (h) {
      if (!pickling(h.typeId)) return;
      if (!bury(d, packItem(h))) return refuse(player, "message.nookworks.nukadoko.full");
      if (!isCreative(player)) {
        if (h.amount > 1) {
          h.amount -= 1;
          setHeld(player, h);
        } else setHeld(player, undefined);
      }
      vanilla(block, "block.mud.place", 0.6, 1.2);
      store.save(block);
      return;
    }
    const out = digOut(d, player.isSneaking);
    if (!out.length) return actionbar(player, describeNuka(d));
    for (const p of out) givePacked(player, p); // into the inventory as Java's add: the hand may take them
    vanilla(block, "block.mud.break", 0.6, 1.2);
    store.save(block);
  },
  tick: ({ block }) => {
    const d = nukaData(block);
    stepNuka(d, now());
    pullFromHoppers(block, (p) => (bury(d, p) ? 1 : 0), 1);
    // a hopper under it takes the pickled ones
    if (hopperBelow(block))
      for (let i = 0; i < NUKA_SLOTS; i++) {
        const s = d.slots[i];
        if (!s || pickling(s.id)) continue;
        if (deliverBelow(block, s, { noDrop: true }) === 0) {
          d.slots[i] = null;
          d.age[i] = 0;
        }
        break;
      }
    store.save(block);
  },
  broken: ({ block, dim }) => {
    const d = store.getKey(store.keyOf(block));
    dropSlots(dim, block.location, d?.slots ?? (d?.items ?? []).map((it) => ({ id: it.id, n: 1 })));
  },
});
acceptors.set("nookworks:nukadoko", (block, p) => {
  const d = nukaData(block);
  let left = p.n;
  while (left > 0 && bury(d, p)) left--;
  if (left !== p.n) store.save(block);
  return left;
});

// ---- hand machines: what goes in is worked by turns of the handle (an empty-hand click, or a Motor), no screen
/** Worn, enchanted or named: kept, not fed to a machine (Java's MachineBlock.isGear). */
function isGear(h) {
  try {
    if (h.nameTag || h.getComponent("minecraft:durability")) return true;
    return (h.getComponent("minecraft:enchantable")?.getEnchantments().length ?? 0) > 0;
  } catch {
    return false;
  }
}
const packedGear = (p) => !!(p.name || p.ench || p.dmg);
const handWork = (map) => (id) => {
  const v = id && dataMapLookup(dm(map), id);
  return v ? { id: bedrockId(v.result), n: v.count ?? 1, turns: Math.max(1, Math.min(64, v.turns ?? 3)) } : null;
};
const RICE = tagItems("c:crops/rice");
const WHITE_RICE = "nookworks:white_rice";
const BRAN = "nookworks:rice_bran";
const canPolish = (id) => !!id && (id === "nookworks:brown_rice" || RICE.has(id)) && id !== WHITE_RICE;
const polish = (id) => (canPolish(id) ? { id: WHITE_RICE, n: 1, turns: 3 } : null);
const lastSound = new Map(); // block key -> tick of its last turn sound
/** Java's MachineBlock.useItemOn for a machine worked by hand: the whole held stack into the input (merged with the
 * same; in creative a copy), or "will not take". */
function putIn(block, player, d, h) {
  const p = packItem(h);
  const cur = d.slots[0];
  if (cur && (!sameItem(cur, p) || cur.n >= maxStack(cur.id))) return say(player, "message.nookworks.machine.will_not_take");
  const move = cur ? Math.min(p.n, maxStack(cur.id) - cur.n) : p.n;
  d.slots[0] = cur ? { ...cur, n: cur.n + move } : { ...p, n: move };
  if (!isCreative(player)) {
    if (h.amount > move) {
      h.amount -= move;
      setHeld(player, h);
    } else setHeld(player, undefined);
  }
  vanilla(block, "block.itemframe.add_item", 0.6, 1.0);
}

function handMachine(name, { recipe, polisher = false, turnSound, statusKey }) {
  const outs = polisher ? [1, 2] : [1];
  const migrate = (d) => {
    // 1.0.3 counted turns as progress, grains as bran
    if (d.turns === undefined) d.turns = d.progress ?? 0;
    if (polisher && d.grains === undefined) d.grains = d.bran ?? 0;
  };
  const room = (d, r) => {
    if (polisher) return (d.slots[1]?.n ?? 0) < maxStack(WHITE_RICE) && (d.slots[2]?.n ?? 0) < maxStack(BRAN);
    const out = d.slots[1];
    return !out || (sameItem(out, { id: r.id }) && out.n + r.n <= maxStack(r.id));
  };
  /** One turn (Java's turn): idle with nothing to work, blocked with no room for what it makes. */
  function turn(block, d) {
    migrate(d);
    const r = recipe(d.slots[0]?.id);
    if (!r) {
      d.status = "idle";
      return false;
    }
    if (!room(d, r)) {
      d.status = "output_blocked";
      return false;
    }
    d.status = "running";
    const k = store.keyOf(block);
    if (lastSound.get(k) !== system.currentTick) {
      // one sound a tick, however many turns
      lastSound.set(k, system.currentTick);
      turnSound(block);
    }
    if (++d.turns >= r.turns) {
      d.turns = 0;
      takeFromSlot(d.slots, 0, 1);
      putOut(d, 1, { id: r.id, n: r.n });
      if (polisher && ++d.grains >= 4) {
        d.grains = 0;
        putOut(d, 2, { id: BRAN, n: 1 });
      }
    }
    return true;
  }
  function status(d) {
    migrate(d);
    const r = recipe(d.slots[0]?.id);
    const s = !r ? tr("gui.nookworks.machine.status.idle") : !room(d, r) ? tr("gui.nookworks.machine.status.output_blocked")
      : tr("nookworks.crank.turns", d.turns, r.turns);
    return tr(statusKey, d.slots[0]?.n ?? 0, s);
  }
  /** Sneaking with an empty hand: everything made; with nothing made, what was put in. */
  function takeOut(d) {
    const out = [];
    for (const i of outs) {
      if (d.slots[i]) out.push(d.slots[i]);
      d.slots[i] = null;
    }
    if (!out.length && d.slots[0]) {
      out.push(d.slots[0]);
      d.slots[0] = null;
      d.turns = 0;
    }
    return out;
  }
  return defineMachine(name, {
    slots: polisher ? 3 : 2, inputs: [0], outputs: outs, hopperIn: true, autoOut: false,
    // Java 1.11 gives them no screen: every tap is the machine's
    claimsEmpty: () => true, claimsItem: () => true, noForm: true,
    accepts: (d, p) => !!recipe(p.id) && !packedGear(p),
    interact({ block, player, d }) {
      const h = held(player);
      if (h) {
        if (!player.isSneaking && recipe(h.typeId) && !isGear(h)) putIn(block, player, d, h);
        return true;
      }
      if (!player.isSneaking) turn(block, d);
      else {
        const out = takeOut(d);
        if (out.length) {
          vanilla(block, "block.itemframe.remove_item", 0.6, 1.0);
          for (const p of out) givePacked(player, p);
        }
      }
      actionbar(player, status(d));
      return true;
    },
    crank: (block, d) => turn(block, d),
    wantsTurn: (block, d) => {
      const r = recipe(d.slots[0]?.id);
      return !!r && room(d, r);
    },
    // what it made goes out: into a container below, else one in front, else onto the ground in front (a Motor
    // stopped by redstone holds it)
    work({ block, d, holds }) {
      migrate(d);
      if (!holds)
        for (const i of outs) {
          const p = d.slots[i];
          if (!p) continue;
          const left = handOut(block, facing(block), p);
          d.slots[i] = left > 0 ? { ...p, n: left } : null;
        }
      return "idle";
    },
  });
}
handMachine("hand_quern", {
  recipe: handWork("milling"), statusKey: "nookworks.machine.hand_quern",
  turnSound: (block) => play(block, "block.hand_quern.turn", { volume: 0.35, pitch: vary() }),
});
handMachine("noodle_maker", {
  recipe: handWork("noodle_making"), statusKey: "nookworks.machine.noodle_maker",
  turnSound: (block) => vanilla(block, "hit.wood", 0.35, vary()),
});
handMachine("rice_polisher", {
  recipe: polish, polisher: true, statusKey: "nookworks.machine.rice_polisher",
  turnSound: (block) => play(block, "block.rice_polisher.turn", { volume: 1.0, pitch: vary() }),
});

// ---- Oil Press (Java OilPressBlock/Entity): seeds turned by the handle (an empty-hand click, or a Motor) into vegetable
// oil (a 4,000 mB tray, run off into pipes and cauldrons beside or under it) and now and then an oil cake; no screen
export const PRESS_TANK = 4000;
const pressing = (id) => (id ? dataMapLookup(dm("pressing"), id) : null);
/** The oil the tray shows (Java's oilStep): none, some (under half), plenty. */
export const oilStep = (n) => (n <= 0 ? 0 : n < PRESS_TANK / 2 ? 1 : 2);
const showOil = (block, d) => setStates(block, { oil: oilStep(d.tanks.oil.n) });
/** What holds it up (a machine status), or null when a turn would work (Java's blocked). */
export function pressBlocked(d) {
  const v = pressing(d.slots[0]?.id);
  if (!v) return "idle";
  if (PRESS_TANK - d.tanks.oil.n < v.oil) return "tank_full";
  const cake = d.slots[1];
  return v.cake > 0 && cake && cake.n >= maxStack(cake.id) ? "output_blocked" : null;
}
function pressStatus(d) {
  const b = pressBlocked(d);
  const s = b ? tr(`gui.nookworks.machine.status.${b}`) : tr("nookworks.crank.turns", d.progress ?? 0, pressing(d.slots[0].id).turns);
  return tr("nookworks.machine.oil_press", d.tanks.oil.n, PRESS_TANK, s);
}
/** One turn of the handle (Java's turn). */
export function pressTurn(block, d) {
  const blocked = pressBlocked(d);
  d.status = blocked ?? "running";
  if (blocked) return false;
  const s = d.slots[0];
  const v = pressing(s.id);
  if (d.turning !== s.id) {
    d.progress = 0; // other seeds put on: their turns start over
    d.turning = s.id;
  }
  const k = store.keyOf(block);
  const t = system.currentTick;
  if (lastSound.get(k) !== t) {
    lastSound.set(k, t); // one sound a tick, however many turns
    play(block, "block.oil_press.turn", { volume: 0.35, pitch: vary() });
  }
  d.progress = (d.progress ?? 0) + 1;
  if (d.progress >= v.turns) {
    d.progress = 0;
    takeFromSlot(d.slots, 0, 1);
    fill(d.tanks.oil, PRESS_TANK, "vegetable_oil", v.oil);
    if (Math.random() < v.cake) putOut(d, 1, { id: "nookworks:oil_cake", n: 1 });
    if (lastSound.get(k + "|done") !== t) {
      lastSound.set(k + "|done", t);
      vanilla(block, "block.honey_block.slide", 0.6, 0.8);
    }
  }
  showOil(block, d);
  return true;
}
const GLASS_BOTTLE = "minecraft:glass_bottle";
defineMachine("oil_press", {
  slots: 2, inputs: [0], outputs: [1],
  tanks: { oil: { cap: PRESS_TANK, gives: true } },
  heldTanks: ["oil"], // broken, its oil goes with its item (Java's held_fluids)
  // Java 1.11 gives it no screen: every tap is the press's
  claimsEmpty: () => true, claimsItem: () => true, noForm: true,
  accepts: (d, p) => !!pressing(p.id),
  interact({ block, player, d, spec }) {
    const h = held(player);
    if (h) {
      if (player.isSneaking) return true;
      if (h.typeId === GLASS_BOTTLE || h.typeId === "minecraft:bucket") {
        // a bottle or a bucket drawn off the tray, all or nothing
        const amount = h.typeId === GLASS_BOTTLE ? 250 : 1000;
        if (d.tanks.oil.n < amount) refuse(player, "nookworks.oil_press.too_little", d.tanks.oil.n, amount);
        else if (pourByHand(spec, d, player, h)) showOil(block, d);
        return true;
      }
      if (pressing(h.typeId) && !isGear(h)) putIn(block, player, d, h);
      return true;
    }
    if (!player.isSneaking) pressTurn(block, d);
    else if (d.slots[1] || d.slots[0]) {
      // the cakes, or with none the seeds put in (their turns go with them)
      const out = d.slots[1] ?? d.slots[0];
      if (d.slots[1]) d.slots[1] = null;
      else {
        d.slots[0] = null;
        d.progress = 0;
        d.turning = undefined;
      }
      vanilla(block, "block.itemframe.remove_item", 0.6, 1.0);
      givePacked(player, out);
    }
    actionbar(player, pressStatus(d));
    return true;
  },
  crank: (block, d) => pressTurn(block, d),
  wantsTurn: (block, d) => !pressBlocked(d),
  // the cakes go on: into a container under it, else one in front, else out of its front (a Motor stopped by
  // redstone holds them)
  deliver: ({ block }, p) => handOut(block, facing(block), p),
  work({ block, d }) {
    if (d.tanks.oil.n > 0) {
      // Java's push: all it holds, every 10 ticks, beside or under it (so a cauldron fills once it holds a bucket)
      d.tanks.oil.n -= pushFluid(block, "vegetable_oil", d.tanks.oil.n, { faces: ["north", "east", "south", "west", "down"] });
      if (d.tanks.oil.n <= 0) d.tanks.oil = { f: null, n: 0 };
    }
    showOil(block, d); // and as pipes, cauldrons and hands took it
    return "idle";
  },
});
