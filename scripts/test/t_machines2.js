// Machines and logistics brought up to Java 1.11 (docs/spec/machines.md, misc.md D9).
import { test } from "./registry.js";
import { sleep } from "./runner.js";
import * as store from "../lib/store.js";
import { acceptors, containerOf } from "../lib/inv.js";
import { machines, tuning, machineItem } from "../lib/machine.js";
import { keptIn } from "../lib/fluids.js";
import { selfDropping } from "../features/drops.js";
import { burnTime, holdsThings } from "../features/machines.js";
import { DATA } from "../generated/data.js";
import { ItemStack, world } from "@minecraft/server";
import { tie } from "../features/drive.js";
import { spawnerCost } from "../features/workshop2.js";
import { bellLook } from "../features/machine_bell.js";
import { elevatorDestination, sorterData } from "../features/logistics.js";
import { reach } from "../lib/energy.js";
import { bump } from "../lib/blocks.js";
import { posKey } from "../lib/util.js";

const data = (b) => machines.get(b.typeId)?.data(b) ?? store.get(b);
/** t.set, with any data an earlier test left at the place dropped first. */
const put = (t, x, y, z, id, states) => {
  store.remove(t.block(x, y, z));
  return t.set(x, y, z, id, states);
};
const motor = (t, x, y, z, facing, fe = 10000) => {
  const m = put(t, x, y, z, "nookworks:motor", { "minecraft:facing_direction": facing });
  data(m).fe = fe;
  return m;
};
const wheat = (t, q) => acceptors.get("nookworks:hand_quern")(q, { id: "minecraft:wheat", n: 1 });

// ---- Motor (Java's MotorBlockEntity)
test("machines_motor_idling", async (t) => {
  motor(t, 0, 2, 12, "down");
  put(t, 0, 1, 12, "nookworks:hand_quern");
  t.tick(0, 2, 12);
  t.eq(data(t.block(0, 2, 12)).status, "idling", "nothing to grind: it spins idle");
});

test("machines_motor_no_power", async (t) => {
  motor(t, 2, 2, 12, "down", 0);
  wheat(t, put(t, 2, 1, 12, "nookworks:hand_quern"));
  t.tick(2, 2, 12);
  t.eq(data(t.block(2, 2, 12)).status, "no_power");
});

test("machines_motor_stopped_by_redstone", async (t) => {
  motor(t, 4, 2, 12, "down");
  t.set(5, 2, 12, "minecraft:redstone_block");
  await sleep(2); // a block set by script gives its power a tick later
  wheat(t, put(t, 4, 1, 12, "nookworks:hand_quern"));
  t.tick(4, 2, 12, 3);
  t.eq(data(t.block(4, 2, 12)).status, "stopped");
  t.eq(data(t.block(4, 1, 12)).slots[1] ?? null, null, "not turned");
});

test("machines_motor_another_motor", async (t) => {
  motor(t, 6, 3, 12, "down");
  wheat(t, put(t, 6, 2, 12, "nookworks:hand_quern"));
  motor(t, 6, 1, 12, "up");
  t.tick(6, 3, 12);
  t.tick(6, 1, 12);
  t.eq(data(t.block(6, 3, 12)).status, "running", "the first turns it");
  t.eq(data(t.block(6, 1, 12)).status, "another_motor", "the second leaves it");
});

test("machines_motor_through_wheel", async (t) => {
  motor(t, 8, 3, 12, "down");
  put(t, 8, 2, 12, "nookworks:drive_wheel", { "minecraft:facing_direction": "down" });
  const q = put(t, 8, 1, 12, "nookworks:hand_quern");
  wheat(t, q);
  t.tick(8, 3, 12, 3);
  t.eq(data(q).slots[1]?.id, "nookworks:flour", "turned through the wheel");
  t.check(t.block(8, 2, 12).permutation.getState("nookworks:turning") === true, "the wheel turns");
});

test("machines_belt_tie", async (t) => {
  const a = put(t, 0, 1, 2, "nookworks:drive_wheel", { "minecraft:facing_direction": "east" });
  const b = put(t, 0, 1, 6, "nookworks:drive_wheel", { "minecraft:facing_direction": "east" });
  t.eq(tie(a, b, "rope"), undefined, "tied");
  t.eq(store.get(a).belts.length, 1, "a knows it");
  t.eq(store.get(b).belts.length, 1, "b knows it");
  t.check(tie(a, b, "rope") !== undefined, "not twice");
  const far = put(t, 0, 1, 15, "nookworks:drive_wheel", { "minecraft:facing_direction": "east" });
  t.check(tie(b, far, "rope") !== undefined, "rope reaches 8 blocks");
  t.eq(tie(b, far, "chain"), undefined, "chain reaches 16");
  const across = put(t, 0, 1, 9, "nookworks:drive_wheel", { "minecraft:facing_direction": "south" });
  t.check(tie(a, across, "rope") !== undefined, "not parallel");
});

test("machines_belt_blocked", async (t) => {
  const a = put(t, 2, 1, 2, "nookworks:drive_wheel", { "minecraft:facing_direction": "east" });
  const b = put(t, 2, 1, 6, "nookworks:drive_wheel", { "minecraft:facing_direction": "east" });
  t.set(2, 1, 4, "minecraft:stone");
  t.check(tie(a, b, "rope") !== undefined, "a block in the way");
});

// ---- energy: no power across a side parted with the Wrench (either block of the pair)
test("machines_energy_parted_side", async (t) => {
  const c = put(t, 16, 1, 16, "nookworks:crusher");
  put(t, 17, 1, 16, "nookworks:energy_cable");
  put(t, 18, 1, 16, "nookworks:generator");
  const gen = posKey(t.dim, t.at(18, 1, 16));
  bump();
  t.check(reach(c).includes(gen), "reached through the cable");
  store.set(t.block(17, 1, 16), { wj: { s: { west: "off" } } });
  bump();
  t.check(!reach(t.block(16, 1, 16)).includes(gen), "not across a parted side");
});

// ---- the work machines
test("machines_compressor_needs_nine", async (t) => {
  const c = put(t, 10, 1, 0, "nookworks:compressor");
  data(c).fe = 10000;
  acceptors.get("nookworks:compressor")(c, { id: "minecraft:iron_ingot", n: 5 });
  t.tick(10, 1, 0);
  t.eq(data(c).status, "needs_nine");
});

test("machines_stone_maker_basalt", async (t) => {
  const m = put(t, 10, 1, 0, "nookworks:stone_maker");
  t.set(10, 0, 0, "minecraft:chest");
  const give = acceptors.get("nookworks:stone_maker");
  give(m, { id: "minecraft:blue_ice", n: 1 });
  give(m, { id: "minecraft:lava_bucket", n: 1 });
  give(m, { id: "minecraft:soul_soil", n: 1 });
  data(m).fe = 10000;
  t.tick(10, 1, 0, 4);
  t.eq(containerOf(t.block(10, 0, 0)).getItem(0)?.typeId, "minecraft:basalt");
});

test("machines_sifter_takes_podzol", async (t) => {
  const s = put(t, 10, 2, 0, "nookworks:sifter");
  t.set(10, 1, 0, "minecraft:chest");
  t.eq(acceptors.get("nookworks:sifter")(s, { id: "minecraft:podzol", n: 1 }), 0, "podzol goes in");
  t.tick(10, 2, 0, 20);
  t.eq(data(s).slots[0], null, "sifted");
});

test("machines_bell_rings_after_settle", async (t) => {
  const c = put(t, 14, 1, 16, "nookworks:crusher");
  acceptors.get("nookworks:crusher")(c, { id: "minecraft:cobblestone", n: 1 });
  t.tick(14, 1, 16);
  t.eq(data(c).status, "no_power");
  const bell = put(t, 14, 2, 16, "nookworks:machine_bell");
  t.eq(bellLook(bell, 1000), false, "not at once");
  t.eq(bellLook(t.block(14, 2, 16), 1030), false, "not before 40 ticks");
  t.eq(bellLook(t.block(14, 2, 16), 1040), true, "rings at 40");
});

// ---- Laser, Planter, Spawner Controller
test("machines_laser_standby", async (t) => {
  const l = put(t, 10, 1, 0, "nookworks:laser", { "minecraft:facing_direction": "up" });
  data(l).fe = 1000;
  t.tick(10, 1, 0);
  t.eq(data(l).status, "standby");
  t.eq(data(l).fe, 1000 - 10 * tuning.energy(2), "2 FE a tick on standby");
  data(l).fe = 0;
  t.tick(10, 1, 0);
  t.eq(data(l).status, "no_power");
});

test("machines_planter_no_space", async (t) => {
  const p = put(t, 10, 1, 0, "nookworks:planter", { "minecraft:cardinal_direction": "south" });
  data(p).fe = 10000;
  acceptors.get("nookworks:planter")(p, { id: "minecraft:wheat_seeds", n: 4 });
  t.tick(10, 1, 0, 2);
  t.eq(data(p).status, "no_space", "no farmland in front");
});

test("machines_spawner_cost", async (t) => {
  const s = { on: true, interval: 200, count: 4, anyLight: false, needsPlayer: true, silent: false };
  t.eq(spawnerCost(s), tuning.energy(20), "the least");
  t.eq(spawnerCost({ ...s, interval: 20 }), tuning.energy(200));
  t.eq(spawnerCost({ ...s, interval: 20, anyLight: true, needsPlayer: false }), tuning.energy(800));
  t.eq(spawnerCost({ ...s, interval: 20, silent: true }), tuning.energy(250));
  t.eq(spawnerCost({ ...s, on: false }), 0);
});

// ---- Sorters (Java's SorterBlockEntity)
test("machines_sorter_five_inputs", async (t) => {
  const s = put(t, 10, 1, 0, "nookworks:item_sorter", { "minecraft:cardinal_direction": "north" });
  const offer = acceptors.get("nookworks:item_sorter");
  for (const id of ["minecraft:dirt", "minecraft:stone", "minecraft:sand", "minecraft:gravel", "minecraft:apple"]) t.eq(offer(s, { id, n: 1 }), 0, id);
  t.eq(offer(s, { id: "minecraft:stick", n: 1 }), 1, "a sixth kind waits");
  t.eq(offer(s, { id: "minecraft:dirt", n: 3 }), 0, "more of one it holds");
});

test("machines_sorter_keep_out", async (t) => {
  put(t, 11, 1, 1, "nookworks:item_sorter", { "minecraft:cardinal_direction": "north" });
  t.set(11, 2, 1, "minecraft:chest");
  t.set(10, 1, 1, "minecraft:chest"); // right (west)
  t.set(12, 1, 1, "minecraft:chest"); // left (east)
  sorterData(t.block(11, 1, 1)).keepOut = ["minecraft:stone"];
  t.eq(acceptors.get("nookworks:item_sorter")(t.block(11, 1, 1), { id: "minecraft:stone", n: 1 }), 1, "refused from a hopper");
  const top = containerOf(t.block(11, 2, 1));
  top.addItem(new ItemStack("minecraft:stone", 2));
  top.addItem(new ItemStack("minecraft:dirt", 2));
  t.tick(11, 1, 1, 6);
  t.eq(containerOf(t.block(12, 1, 1)).getItem(0)?.typeId, "minecraft:dirt", "the rest goes left");
  t.eq(top.getItem(0)?.amount, 2, "the stone stays above");
});

test("machines_sorter_velarium_gear", async (t) => {
  put(t, 11, 1, 3, "nookworks:item_sorter", { "minecraft:cardinal_direction": "north" });
  t.set(11, 2, 3, "minecraft:chest");
  t.set(10, 1, 3, "minecraft:chest");
  const d = sorterData(t.block(11, 1, 3));
  d.filter = ["minecraft:dirt"];
  d.gear = "velarium";
  containerOf(t.block(11, 2, 3)).addItem(new ItemStack("minecraft:dirt", 64));
  t.tick(11, 1, 3);
  t.eq(containerOf(t.block(10, 1, 3)).getItem(0)?.amount, 64, "a stack a tick");
});

test("machines_sorter_gives_back_kept_out", async (t) => {
  put(t, 11, 1, 5, "nookworks:item_sorter", { "minecraft:cardinal_direction": "north" });
  t.set(11, 2, 5, "minecraft:chest");
  const d = sorterData(t.block(11, 1, 5));
  d.input[2] = { id: "minecraft:stone", n: 3 };
  d.keepOut = ["minecraft:stone"];
  t.tick(11, 1, 5);
  t.eq(containerOf(t.block(11, 2, 5)).getItem(0)?.amount, 3, "back up into the chest");
  t.eq(sorterData(t.block(11, 1, 5)).input[2], null);
});

test("machines_sorter_old_held_and_redstone", async (t) => {
  const s = put(t, 11, 1, 7, "nookworks:item_sorter", { "minecraft:cardinal_direction": "north" });
  store.set(s, { filter: [], keepOut: [], held: { id: "minecraft:dirt", n: 1 } }); // as 1.0.3 saved it
  const d = sorterData(s);
  t.eq(d.input[0]?.id, "minecraft:dirt", "the old held stack is its first input");
  t.eq(d.rs, 0, "an old one always runs");
  const n = put(t, 13, 1, 9, "nookworks:item_sorter", { "minecraft:cardinal_direction": "north" });
  t.eq(sorterData(n).rs, 2, "a new one stops with a signal");
});

test("machines_legacy_sorter", async (t) => {
  put(t, 11, 1, 11, "nookworks:gold_sorter", { "minecraft:cardinal_direction": "east" });
  t.tick(11, 1, 11);
  const b = t.block(11, 1, 11);
  t.eq(b.typeId, "nookworks:item_sorter");
  t.eq(b.permutation.getState("minecraft:cardinal_direction"), "east", "facing as it did");
  t.eq(sorterData(b).gear, "gold", "with a gold gear");
});

// ---- Item Warps (Java's ItemWarpSender/Receiver)
test("machines_warp_below_first", async (t) => {
  const s = put(t, 10, 5, 0, "nookworks:item_warp_sender");
  put(t, 10, 2, 0, "nookworks:item_warp_receiver");
  t.set(10, 1, 0, "minecraft:chest");
  put(t, 10, 8, 0, "nookworks:item_warp_receiver");
  t.set(10, 7, 0, "minecraft:chest");
  acceptors.get("nookworks:item_warp_sender")(s, { id: "minecraft:dirt", n: 5 });
  t.tick(10, 5, 0);
  t.eq(containerOf(t.block(10, 1, 0)).getItem(0)?.amount, 5, "the one below, at a tie");
});

test("machines_warp_skips_own_top", async (t) => {
  const s = put(t, 12, 1, 0, "nookworks:item_warp_sender");
  put(t, 12, 2, 0, "nookworks:item_warp_receiver"); // sitting on it: passed over
  put(t, 12, 5, 0, "nookworks:item_warp_receiver");
  t.set(12, 4, 0, "minecraft:chest");
  acceptors.get("nookworks:item_warp_sender")(s, { id: "minecraft:dirt", n: 2 });
  t.tick(12, 1, 0);
  t.eq(containerOf(t.block(12, 4, 0)).getItem(0)?.amount, 2);
});

test("machines_warp_owner", async (t) => {
  const s = put(t, 14, 8, 0, "nookworks:item_warp_sender");
  store.get(s, () => ({ slot: null })).owner = "a";
  const theirs = put(t, 14, 6, 0, "nookworks:item_warp_receiver");
  store.set(theirs, { owner: "b" });
  t.set(14, 5, 0, "minecraft:chest");
  put(t, 14, 3, 0, "nookworks:item_warp_receiver"); // no owner: anyone's
  t.set(14, 2, 0, "minecraft:chest");
  acceptors.get("nookworks:item_warp_sender")(s, { id: "minecraft:dirt", n: 1 });
  t.tick(14, 8, 0);
  t.eq(containerOf(t.block(14, 5, 0)).getItem(0), undefined, "not into someone else's");
  t.eq(containerOf(t.block(14, 2, 0)).getItem(0)?.amount, 1);
});

test("machines_warp_horizontal", async (t) => {
  const s = put(t, 16, 1, 0, "nookworks:horizontal_item_warp_sender", { "minecraft:cardinal_direction": "east" });
  put(t, 19, 1, 0, "nookworks:horizontal_item_warp_receiver", { "minecraft:cardinal_direction": "east" });
  t.set(20, 1, 0, "minecraft:chest");
  acceptors.get("nookworks:horizontal_item_warp_sender")(s, { id: "minecraft:dirt", n: 3 });
  t.tick(16, 1, 0);
  t.eq(containerOf(t.block(20, 1, 0)).getItem(0)?.amount, 3);
});

// ---- Elevators (misc.md D9)
test("machines_elevator_destination", async (t) => {
  put(t, 10, 1, 0, "nookworks:elevator");
  put(t, 10, 4, 0, "nookworks:elevator");
  t.set(10, 5, 0, "minecraft:stone"); // no room over it
  put(t, 10, 7, 0, "nookworks:elevator");
  t.set(10, 8, 0, "minecraft:white_carpet"); // a carpet is stood on
  const from = t.block(10, 1, 0).location;
  t.eq(elevatorDestination(t.dim, from, true)?.y, from.y + 6, "past the one with no room");
  t.eq(elevatorDestination(t.dim, t.block(10, 7, 0).location, false)?.y, from.y, "down past the blocked one");
  t.set(10, 9, 0, "minecraft:lava");
  t.eq(elevatorDestination(t.dim, from, true), null, "not into lava");
});

// ---- Drops: one item a machine, carrying what Java's loot copies into it (review_machines.md)
const itemsNear = (t, x, y, z) => {
  const out = {};
  for (const e of t.dim.getEntities({ type: "minecraft:item", location: t.at(x + 0.5, y + 0.5, z + 0.5), maxDistance: 3 })) {
    const s = e.getComponent("minecraft:item")?.itemStack;
    if (s) (out[s.typeId] ??= []).push(s);
  }
  return out;
};
const count = (found, id) => (found[id] ?? []).reduce((n, s) => n + s.amount, 0);
test("machines_drops_once", async (t) => {
  const { breakByPlayer } = await import("../lib/blocks.js");
  const { containerOfBlock } = await import("../lib/invent.js");
  const crate = put(t, 2, 1, 2, "nookworks:crate");
  containerOfBlock(crate).setItem(0, new ItemStack("minecraft:apple", 5));
  breakByPlayer(crate, undefined);
  let f = itemsNear(t, 2, 1, 2);
  t.eq(count(f, "nookworks:crate"), 1, "a crate");
  t.eq(count(f, "minecraft:apple"), 0, "its apples inside it");
  t.check(String(f["nookworks:crate"][0].getDynamicProperty("contents")).includes("apple"), "the crate carries them");
  breakByPlayer(put(t, 8, 1, 2, "nookworks:copper_tank"), undefined);
  t.eq(count(itemsNear(t, 8, 1, 2), "nookworks:copper_tank"), 1, "a copper tank");
  // a Recycler broken at its body, then one broken at its intake: one item each, the other half gone
  const lo = put(t, 14, 1, 2, "nookworks:recycler", { "nookworks:half": "lower" });
  put(t, 14, 2, 2, "nookworks:recycler", { "nookworks:half": "upper" });
  breakByPlayer(lo, undefined);
  t.eq(count(itemsNear(t, 14, 1, 2), "nookworks:recycler"), 1, "a recycler (body broken)");
  t.eq(t.block(14, 2, 2).typeId, "minecraft:air", "its intake gone");
  const lo2 = put(t, 14, 1, 10, "nookworks:recycler", { "nookworks:half": "lower" });
  data(lo2).fe = 3000;
  breakByPlayer(put(t, 14, 2, 10, "nookworks:recycler", { "nookworks:half": "upper" }), undefined);
  f = itemsNear(t, 14, 1, 10);
  t.eq(count(f, "nookworks:recycler"), 1, "a recycler (intake broken)");
  t.eq(t.block(14, 1, 10).typeId, "minecraft:air", "its body gone");
  t.eq(JSON.parse(keptIn(f["nookworks:recycler"][0]) ?? "{}").fe, 3000, "its power in the item");
  // a Crusher keeps its power (Java's held_energy)
  const cr = put(t, 2, 1, 10, "nookworks:crusher");
  data(cr).fe = 5000;
  breakByPlayer(cr, undefined);
  f = itemsNear(t, 2, 1, 10);
  t.eq(count(f, "nookworks:crusher"), 1, "a crusher");
  t.eq(JSON.parse(keptIn(f["nookworks:crusher"][0]) ?? "{}").fe, 5000, "its power in the item");
});
test("machines_kept_in_item", async (t) => {
  const gen = machines.get("nookworks:generator");
  const raw = keptIn(machineItem(gen, { fe: 120, tanks: { fuel: { f: "biodiesel", n: 1000 } } }));
  t.eq(JSON.parse(raw).tanks.fuel.n, 1000, "a generator's fuel (held_fluids)");
  t.eq(JSON.parse(raw).fe, 120, "and power");
  const pump = machines.get("nookworks:water_pump");
  t.eq(JSON.parse(keptIn(machineItem(pump, { fe: 50, tanks: { water: { f: "water", n: 2000 } } }))).tanks, {}, "a pump's water is not kept (Java: energy only)");
  t.eq(machines.get("nookworks:creative_generator").keepsItem, false, "a creative generator drops plain");
  t.eq(keptIn(machineItem(machines.get("nookworks:crusher"), { fe: 0 })), undefined, "an empty machine's item is plain (stacks)");
  // every machine dropping its own item has no Bedrock loot of its own, nor a Java table rolled too
  for (const [id, spec] of machines) {
    if (!spec.keepsItem) continue;
    t.check(!!DATA.blockLoot[id.slice(10)], `${id}: its Bedrock loot is not empty`);
    t.check(selfDropping.has(id), `${id}: its Java table would be rolled as well`);
  }
});
test("machines_fuel_java", async (t) => {
  const want = { "nookworks:wood_chips": 50, "nookworks:oil_cake": 0, "minecraft:oak_hanging_sign": 800, "minecraft:oak_boat": 1200,
    "minecraft:bamboo_raft": 1200, "minecraft:oak_slab": 150, "minecraft:stone_brick_slab": 0, "minecraft:iron_door": 0,
    "minecraft:crimson_sign": 0, "minecraft:stone_button": 0, "minecraft:wooden_door": 200, "minecraft:coal": 1600,
    "nookworks:vegetable_oil_bucket": 16000, "nookworks:dawnwood_planks": 300, "nookworks:rice_polisher": 300,
    "nookworks:oak_chair": 300, "nookworks:crate": 0, "minecraft:white_carpet": 67, "minecraft:moss_carpet": 0 };
  const got = Object.fromEntries(Object.keys(want).map((k) => [k, burnTime(k)]));
  t.eq(got, want, "burn times (Java's furnace values)");
});
// ---- kept in the item as Java's components: a brewer's brews left, a receiver's links and power
test("machines_brewer_keeps_brews", async (t) => {
  const { breakByPlayer } = await import("../lib/blocks.js");
  const b = put(t, 2, 1, 16, "nookworks:spawn_egg_brewer");
  data(b).brews = 7;
  breakByPlayer(b, undefined);
  const f = itemsNear(t, 2, 1, 16);
  t.eq(count(f, "nookworks:spawn_egg_brewer"), 1, "one brewer");
  t.eq(JSON.parse(keptIn(f["nookworks:spawn_egg_brewer"][0]) ?? "{}").brews, 7, "its brews left in the item");
  t.eq(keptIn(machineItem(machines.get("nookworks:spawn_egg_brewer"), { brews: 0 })), undefined, "none left: plain");
});
test("machines_receiver_keeps_links", async (t) => {
  const { breakByPlayer } = await import("../lib/blocks.js");
  const { receiverItem } = await import("../features/workshop2.js");
  const r = put(t, 8, 1, 16, "nookworks:spawner_link_receiver");
  const d = store.get(r, () => ({ senders: [] }));
  const sender = posKey(t.dim, t.at(8, 1, 12));
  d.senders = [sender];
  d.fe = 1234;
  store.save(r);
  breakByPlayer(r, undefined);
  const f = itemsNear(t, 8, 1, 16);
  t.eq(count(f, "nookworks:spawner_link_receiver"), 1, "one receiver");
  const s = f["nookworks:spawner_link_receiver"][0];
  t.eq(JSON.parse(keptIn(s) ?? "{}"), { fe: 1234, senders: [sender] }, "its link and power in the item");
  t.eq(s.getLore().length, 2, "a power line and a line for the link");
  t.eq(keptIn(receiverItem({ senders: [], fe: 0 })), undefined, "unlinked and empty: plain");
});
// ---- Java's holdsThings: a machine item with liquid is refused by the Recycler and Crusher, one with power only not
test("machines_holds_things", async (t) => {
  const { keepIn } = await import("../lib/fluids.js");
  const recycles = (s) => machines.get("nookworks:recycler").accepts(null, store.packItem(s));
  const wet = new ItemStack("nookworks:generator", 1);
  keepIn(wet, JSON.stringify({ tanks: { fuel: { f: "biodiesel", n: 1000 } }, fe: 0 }));
  t.eq(holdsThings(store.packItem(wet)), true, "a generator with fuel in it");
  t.eq(recycles(wet), false, "refused by the Recycler");
  const powered = machineItem(machines.get("nookworks:crusher"), { fe: 500 });
  t.eq(holdsThings(store.packItem(powered)), false, "power alone is not held things");
  t.eq(recycles(powered), true, "a powered crusher is recycled");
  t.eq(recycles(new ItemStack("nookworks:generator", 1)), true, "a plain generator is recycled");
  const hammer = new ItemStack("nookworks:iron_hammer", 1);
  hammer.setDynamicProperty("gathers_leaves", false);
  t.eq(holdsThings(store.packItem(hammer)), false, "a tool's setting is not held things");
});
// ---- sounds Java plays (review_misc.md 15): wired, and heard where the playSound can be watched
test("machines_sounds_played", async (t) => {
  for (const e of ["block.barter_terminal.run", "block.water_pump.run", "block.trash_can.swallow", "block.trash_can.burn",
    "block.repair_box.done", "block.repair_box.mend", "block.iron_lid.open", "block.iron_lid.close"])
    t.check(!!DATA.sounds?.[e], `${e} resolves`);
  t.eq(machines.get("nookworks:water_pump").sound, "block.water_pump.run", "pump work sound");
  t.eq(machines.get("nookworks:barter_terminal").sound, "block.barter_terminal.run", "barter terminal work sound");
  t.check(!!machines.get("nookworks:repair_box").afterClose, "repair box lid closes with a sound");
  const { Dimension, BlockPermutation } = await import("@minecraft/server");
  const heard = [];
  const orig = Dimension.prototype.playSound;
  try {
    Dimension.prototype.playSound = function (n, l, o) {
      heard.push(n);
      return orig.call(this, n, l, o);
    };
  } catch {}
  if (Dimension.prototype.playSound === orig) return void console.warn("[nookworks-test] machines_sounds_played: playSound not watchable, wiring only");
  try {
    // a Repair Box mending an item whole rings
    const { containerOfBlock } = await import("../lib/invent.js");
    const rb = put(t, 2, 1, 4, "nookworks:repair_box");
    const d = data(rb);
    d.fe = 5000;
    d.tanks.xp = { f: "experience", n: 1000 };
    const pick = new ItemStack("minecraft:iron_pickaxe", 1);
    pick.getComponent("minecraft:durability").damage = 3;
    containerOfBlock(rb).setItem(0, pick);
    t.tick(2, 1, 4);
    t.check(heard.includes(DATA.sounds["block.repair_box.done"][0]), "repair box done: " + JSON.stringify(heard));
    // a Trash Can taking from a hopper: its tin and the sizzle
    heard.length = 0;
    put(t, 8, 1, 4, "nookworks:trash_can");
    t.set(8, 0, 4, "minecraft:redstone_block");
    t.dim.getBlock(t.at(8, 2, 4)).setPermutation(BlockPermutation.resolve("minecraft:hopper", { facing_direction: 0 }));
    containerOf(t.block(8, 2, 4)).setItem(0, new ItemStack("minecraft:cobblestone", 3));
    await sleep(2);
    t.tick(8, 1, 4);
    t.check(heard.includes(DATA.sounds["block.trash_can.swallow"][0]) && heard.includes(DATA.sounds["block.trash_can.burn"][0]), "trash can: " + JSON.stringify(heard));
  } finally {
    Dimension.prototype.playSound = orig;
  }
});
// ---- the Spawn Egg Brewer: Bedrock's egg ids, and the emptied bottle's saved mob deleted
test("machines_brewer_eggs_and_bottles", async (t) => {
  const { eggOf } = await import("../features/workshop2.js");
  const { StructureSaveMode } = await import("@minecraft/server");
  t.eq(["minecraft:villager_v2", "minecraft:zombie_villager_v2", "minecraft:evocation_illager", "minecraft:tropicalfish", "minecraft:pig", "minecraft:no_such_mob"].map(eggOf),
    ["minecraft:villager_spawn_egg", "minecraft:zombie_villager_spawn_egg", "minecraft:evoker_spawn_egg", "minecraft:tropical_fish_spawn_egg", "minecraft:pig_spawn_egg", null], "egg ids");
  const sm = world.structureManager;
  const id = "nookworks:bottled_testbrew";
  try {
    sm.delete(id);
  } catch {}
  sm.createEmpty(id, { x: 1, y: 1, z: 1 }, StructureSaveMode.World);
  const { containerOfBlock } = await import("../lib/invent.js");
  const b = put(t, 14, 1, 16, "nookworks:spawn_egg_brewer");
  const bottle = new ItemStack("nookworks:mob_bottle", 1);
  bottle.setDynamicProperty("mob", "minecraft:villager_v2");
  bottle.setDynamicProperty("saved", id);
  const c = containerOfBlock(b);
  c.setItem(0, bottle);
  c.setItem(1, new ItemStack("minecraft:egg", 1));
  c.setItem(2, new ItemStack("minecraft:blaze_powder", 1));
  t.tick(14, 1, 16, 21);
  // (made into slot 3, then put out of the machine as Java's MachineIO does: dropped beside it here)
  const made = containerOfBlock(t.block(14, 1, 16)).getItem(3)?.typeId ?? Object.keys(itemsNear(t, 14, 1, 16)).find((k) => k.endsWith("_spawn_egg"));
  t.eq(made, "minecraft:villager_spawn_egg", "a villager's egg: " + JSON.stringify(data(t.block(14, 1, 16))));
  t.eq(containerOfBlock(t.block(14, 1, 16)).getItem(0)?.getDynamicProperty("saved"), undefined, "the bottle emptied");
  t.eq(sm.get(id), undefined, "its saved mob deleted");
});
// ---- the Trash Can takes from every inserter while powered (Java's item capability), and from a dropper facing it
test("machines_trash_can_sink", async (t) => {
  const { itemsAt } = await import("../lib/inv.js");
  const { BlockPermutation } = await import("@minecraft/server");
  const destroyed = (x, y, z) => store.get(t.block(x, y, z))?.destroyed ?? 0;
  put(t, 4, 1, 20, "nookworks:trash_can");
  const into = itemsAt(t.dim, t.at(4, 1, 20), "up");
  t.check(!!into, "it takes items");
  t.eq(into({ id: "minecraft:cobblestone", n: 5 }), 5, "off: nothing taken (the line queues)");
  t.set(4, 0, 20, "minecraft:redstone_block");
  await sleep(2); // (the power is seen a tick later)
  t.eq(into({ id: "minecraft:cobblestone", n: 5 }), 0, "on: all taken");
  t.eq(destroyed(4, 1, 20), 5, "and counted");
  // a Crusher's output delivered below into it
  const cr = put(t, 4, 2, 20, "nookworks:crusher");
  const { containerOfBlock } = await import("../lib/invent.js");
  containerOfBlock(cr).setItem(1, new ItemStack("minecraft:gravel", 3));
  t.tick(4, 2, 20);
  t.eq(destroyed(4, 1, 20), 8, "a machine's output swallowed");
  t.eq(count(itemsNear(t, 4, 1, 20), "minecraft:gravel"), 0, "not dropped");
  // a dropper facing it, fired by a redstone block set beside it
  put(t, 10, 1, 20, "nookworks:trash_can");
  t.set(10, 0, 20, "minecraft:redstone_block");
  await sleep(2);
  t.dim.getBlock(t.at(11, 1, 20)).setPermutation(BlockPermutation.resolve("minecraft:dropper", { facing_direction: 4 }));
  containerOf(t.block(11, 1, 20)).setItem(0, new ItemStack("minecraft:apple", 2));
  await sleep(2);
  t.set(12, 1, 20, "minecraft:redstone_block");
  await sleep(12); // (a dropper fires a moment after its power)
  t.tick(10, 1, 20); // the can's beat catches what lies at the dropper's mouth
  const where = t.dim.getEntities({ type: "minecraft:item", location: t.at(10.5, 1.5, 20.5), maxDistance: 4 }).map((e) => [e.location.x - t.base.x, e.location.y - t.base.y, e.location.z - t.base.z].map((v) => v.toFixed(2)));
  t.eq(destroyed(10, 1, 20), 1, "the dropper's shot swallowed: " + JSON.stringify(where));
  t.eq(count(itemsNear(t, 10, 1, 20), "minecraft:apple"), 0, "nothing left lying");
});
// ---- a second inventory entity made for a block while its own was not loaded yet goes, dropping nothing (no dupe)
test("machines_inv_no_twin", async (t) => {
  const { entityOf } = await import("../lib/invent.js");
  const crate = put(t, 6, 1, 6, "nookworks:crate");
  const main = entityOf(crate);
  main.getComponent("minecraft:inventory").container.setItem(0, new ItemStack("minecraft:apple", 3));
  const l = crate.location;
  const twin = t.dim.spawnEntity(main.typeId, { x: l.x + 0.5, y: l.y - 0.025, z: l.z + 0.5 });
  twin.getComponent("minecraft:inventory").container.setItem(0, new ItemStack("minecraft:apple", 3));
  await sleep(45);
  const here = t.dim.getEntities({ families: ["nookworks_inv"], location: { x: l.x + 0.5, y: l.y, z: l.z + 0.5 }, maxDistance: 1 });
  t.eq(here.map((e) => e.id), [main.id], "only the block's own left");
  t.eq(count(itemsNear(t, 6, 1, 6), "minecraft:apple"), 0, "the twin's copy not dropped");
  t.eq(main.getComponent("minecraft:inventory").container.getItem(0)?.amount, 3, "the crate's own kept");
});
// ---- Machine Bell: a weak signal (Java), so a block beside it passes nothing on to a machine
test("machines_bell_not_through_block", async (t) => {
  const { signalAt } = await import("../lib/machine.js");
  put(t, 10, 1, 10, "nookworks:machine_bell", { "nookworks:face": "floor", "nookworks:powered": true, "nookworks:signal": true });
  t.set(11, 1, 10, "minecraft:stone");
  put(t, 12, 1, 10, "nookworks:crusher");
  put(t, 9, 1, 10, "nookworks:crusher");
  put(t, 4, 1, 4, "nookworks:crusher");
  t.set(5, 1, 4, "minecraft:redstone_block");
  await sleep(4);
  t.eq(signalAt(t.block(12, 1, 10)), false, "not through the stone");
  t.eq(signalAt(t.block(9, 1, 10)), false, "not from the bell beside it");
  t.eq(signalAt(t.block(4, 1, 4)), true, "a redstone block beside it still stops it");
});

// ---- Magnet Chest
test("machines_magnet_chest_cube", async (t) => {
  put(t, 15, 5, 5, "nookworks:magnet_chest");
  // a corner of the 11-block cube, outside a 5-block sphere
  t.dim.spawnItem(new ItemStack("minecraft:apple", 2), t.at(19.5, 9.2, 9.5));
  t.tick(15, 5, 5);
  const { containerOfBlock } = await import("../lib/invent.js");
  t.eq(containerOfBlock(t.block(15, 5, 5)).getItem(0)?.amount, 2);
});

// ---- Planter: what each plant stands on (Java canSurvive): the End sprout is a crop (farmland, tilled Nourished
//      Soil), Bedrock's own plants keep off Nourished Soil (they pop off it), rice goes into a water source open above
test("machines_planter_soil", async (t) => {
  const { plantFor } = await import("../features/workshop2.js");
  const tilled = { "nookworks:tilled": true };
  const soils = [["minecraft:farmland"], ["nookworks:nourished_soil", tilled], ["nookworks:nourished_soil"], ["minecraft:dirt"], ["minecraft:grass_block"], ["minecraft:stone"]];
  let row = -2;
  const on = (id) => {
    row += 2;
    return soils.map(([s, st], i) => plantFor(id).on(t.set(i * 3, 1, row, s, st), t.block(i * 3, 2, row)));
  };
  t.eq(on("nookworks:end_seed"), [true, true, false, false, false, false], "End Seed: a crop's bed");
  t.eq(on("nookworks:onion"), [true, true, false, false, false, false], "onion: a crop's bed");
  t.eq(on("minecraft:wheat_seeds"), [true, false, false, false, false, false], "wheat: farmland only");
  t.eq(on("minecraft:poppy"), [true, false, false, true, true, false], "a poppy: dirt, not Nourished Soil");
  t.eq(on("minecraft:pink_petals"), [true, true, true, true, true, false], "pink petals stand on the soil");
  t.eq(on("nookworks:rare_seed"), [true, true, true, true, true, false], "the Dawnwood sapling: any dirt");
  // rice: a water source on soil with air above; not on stone, not under more water
  const rice = plantFor("nookworks:brown_rice");
  const pond = (bx, under, over) => {
    t.set(bx, 1, 16, under);
    t.set(bx, 2, 16, "minecraft:water");
    t.set(bx, 3, 16, over);
    return rice.on(t.block(bx, 1, 16), t.block(bx, 2, 16));
  };
  t.eq([pond(2, "minecraft:dirt", "minecraft:air"), pond(6, "minecraft:stone", "minecraft:air"), pond(10, "minecraft:dirt", "minecraft:water")], [true, false, false], "rice");
});
test("machines_planter_end_seed", async (t) => {
  const p = put(t, 10, 2, 10, "nookworks:planter", { "minecraft:cardinal_direction": "south" });
  data(p).fe = 10000;
  acceptors.get("nookworks:planter")(p, { id: "nookworks:end_seed", n: 2 });
  for (const x of [9, 10, 11]) t.set(x, 1, 11, "minecraft:dirt");
  t.set(10, 1, 12, "nookworks:nourished_soil", { "nookworks:tilled": true });
  t.tick(10, 2, 10, 2);
  t.eq([t.block(9, 2, 11).typeId, t.block(10, 2, 11).typeId, t.block(10, 2, 12).typeId], ["minecraft:air", "minecraft:air", "nookworks:end_sprout"], "not on dirt; on the tilled soil");
  t.eq(data(t.block(10, 2, 10)).slots.reduce((n, s) => n + (s?.n ?? 0), 0), 1, "one seed used");
});

// ---- Printing Press: Fine Paper only (Java PrintingPressBlockEntity.accepts); a job without it is dropped
test("machines_press_fine_paper_only", async (t) => {
  const { inkNeed } = await import("../features/posters.js");
  const { containerOfBlock } = await import("../lib/invent.js");
  const spec = machines.get("nookworks:printing_press");
  t.eq([spec.accepts({}, { id: "minecraft:paper", n: 1 }, 0), spec.accepts({}, { id: "nookworks:fine_paper", n: 1 }, 0)], [false, true], "the paper slot");
  t.eq(inkNeed("label"), { 1: 1, 2: 1, 3: 1, 4: 1 }, "a sheet takes one of each ink");
  const pr = put(t, 10, 1, 4, "nookworks:printing_press");
  t.set(10, 0, 4, "minecraft:chest"); // what it prints goes down into it
  const c = containerOfBlock(pr);
  ["minecraft:cyan_dye", "minecraft:magenta_dye", "minecraft:yellow_dye", "minecraft:black_dye"].forEach((id, i) => c.setItem(i + 1, new ItemStack(id, 2)));
  c.setItem(0, new ItemStack("minecraft:paper", 4)); // vanilla paper, as a press of before held
  const d = data(pr);
  d.fe = 10000;
  d.job = "label";
  t.tick(10, 1, 4);
  t.eq([data(t.block(10, 1, 4)).job, data(t.block(10, 1, 4)).status], [null, "idle"], "no Fine Paper: the job is dropped");
  containerOfBlock(t.block(10, 1, 4)).setItem(0, new ItemStack("nookworks:fine_paper", 1));
  data(t.block(10, 1, 4)).job = "label";
  t.tick(10, 1, 4, 7);
  const out = containerOf(t.block(10, 0, 4)).getItem(0) ?? containerOfBlock(t.block(10, 1, 4)).getItem(5);
  t.eq([out?.typeId, out?.amount], ["nookworks:label", 8], "printed on Fine Paper");
});

// ---- exhaust: the generators' and the Electric Furnace's smoke goes through ventilation.js (Java Ventilation.smoke)
test("machines_exhaust_drawn", async (t) => {
  const { generatorExhaust, dieselExhaust, furnaceExhaust } = await import("../features/machines.js");
  const { OWN_SMOKE, smoke } = await import("../features/ventilation.js");
  t.eq(["nookworks:generator", "nookworks:diesel_generator", "nookworks:electric_furnace"].map((id) => machines.get(id).ambient),
    [generatorExhaust, dieselExhaust, furnaceExhaust], "wired as their animateTick");
  t.check(["nookworks:generator", "nookworks:diesel_generator", "nookworks:electric_furnace"].every((id) => OWN_SMOKE.has(id)), "no puffs of the hood's own off them");
  const { Dimension } = await import("@minecraft/server");
  const seen = [];
  const orig = Dimension.prototype.spawnParticle;
  try {
    Dimension.prototype.spawnParticle = function (id, l, v) {
      seen.push(id);
      return orig.call(this, id, l, v);
    };
  } catch {}
  if (Dimension.prototype.spawnParticle === orig) return void console.warn("[nookworks-test] machines_exhaust_drawn: spawnParticle not watchable, wiring only");
  try {
    const gen = put(t, 16, 1, 16, "nookworks:generator");
    put(t, 16, 3, 16, "nookworks:range_hood");
    smoke(gen, "minecraft:basic_smoke_particle", { x: gen.location.x + 0.5, y: gen.location.y + 1.05, z: gen.location.z + 0.5 });
    const free = put(t, 4, 1, 16, "nookworks:electric_furnace");
    smoke(free, "minecraft:basic_smoke_particle", { x: free.location.x + 0.5, y: free.location.y + 1.02, z: free.location.z + 0.5 });
    t.eq(seen, ["nookworks:drawn_smoke", "minecraft:basic_smoke_particle"], "drawn into the hood; rising with none");
  } finally {
    Dimension.prototype.spawnParticle = orig;
  }
});

// ---- Barter Terminal: its fan, at the end of its Ducts, turns while the air is made and 40 t after (Java driveFan)
test("machines_barter_drives_fan", async (t) => {
  const { breakByPlayer } = await import("../lib/blocks.js");
  const term = put(t, 4, 1, 8, "nookworks:barter_terminal", { "minecraft:cardinal_direction": "north" });
  put(t, 5, 1, 8, "nookworks:duct");
  put(t, 6, 1, 8, "nookworks:duct");
  put(t, 7, 1, 8, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "east" }); // its back to the duct
  const fan = () => t.block(7, 1, 8).permutation;
  data(term).fe = 20000;
  t.tick(4, 1, 8);
  t.eq([fan().getState("nookworks:driven"), fan().getState("nookworks:on")], [true, true], "driven, and so running");
  t.eq(data(t.block(4, 1, 8)).fe, 20000 - tuning.energy(20) * 10, "the air paid for (20 FE/t)");
  data(t.block(4, 1, 8)).fe = 0;
  t.tick(4, 1, 8);
  t.eq(fan().getState("nookworks:driven"), true, "turning on a while");
  await sleep(41);
  t.tick(4, 1, 8);
  t.eq([fan().getState("nookworks:driven"), fan().getState("nookworks:on")], [false, false], "out of power: let go");
  // a fan facing the other way (its guard to the duct) is none of its; one against its back is, once the power has
  // held a second
  put(t, 7, 1, 8, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "west" });
  put(t, 3, 1, 8, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "west" });
  data(t.block(4, 1, 8)).fe = 20000;
  t.tick(4, 1, 8);
  t.eq(t.block(3, 1, 8).permutation.getState("nookworks:driven"), false, "the air made again only after a second's power");
  await sleep(22);
  t.tick(4, 1, 8);
  t.eq([t.block(3, 1, 8).permutation.getState("nookworks:driven"), fan().getState("nookworks:driven")], [true, false], "against its back; not one blowing back into the duct");
  // the terminal broken: let go
  breakByPlayer(t.block(4, 1, 8), undefined);
  t.eq(t.block(3, 1, 8).permutation.getState("nookworks:driven"), false, "the terminal gone, it stops");
});
