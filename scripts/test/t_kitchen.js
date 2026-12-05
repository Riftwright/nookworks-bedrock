// Kitchen tests (docs/spec/kitchen.md): the logic under the clicks.
import { test } from "./registry.js";
import { ItemStack, GameMode } from "@minecraft/server";
import * as store from "../lib/store.js";
import { handlers } from "../lib/blocks.js";
import { machines, withSlots, machineItem } from "../lib/machine.js";
import { keptIn } from "../lib/fluids.js";
import { selfDropping } from "../features/drops.js";
import { acceptors, containerOf } from "../lib/inv.js";
import * as pot from "../features/kitchen_pot.js";
import * as serve from "../features/kitchen_serve.js";
import { tapData } from "../features/kitchen_tap.js";
import { nukaData, bury, stepNuka, digOut, describeNuka, pressBlocked, pressTurn, oilStep, PRESS_TANK } from "../features/kitchen.js";
import { cargoOf, setCargo, setFluidCargo, standsOn } from "../features/kitchen_util.js";
import { ate, brew, brewing } from "../features/items2.js";
import { setting, setSetting } from "../features/settings.js";
import { intakeFor } from "../features/ventilation.js";
import { data as energyOf } from "../lib/energy.js";

/** A stand-in for a player: a game mode, what is in hand, dynamic properties, effects and lines shown. */
function fakePlayer(mode = GameMode.Survival, inHand) {
  const props = new Map();
  const p = {
    hand: inHand, effects: [], shown: [], isSneaking: false,
    getGameMode: () => mode,
    getRotation: () => ({ x: 0, y: 0 }),
    getComponent: (n) => (n === "minecraft:equippable" ? { getEquipment: () => p.hand, setEquipment: (_, s) => (p.hand = s) } : undefined),
    getDynamicProperty: (k) => props.get(k),
    setDynamicProperty: (k, v) => (v === undefined ? props.delete(k) : props.set(k, v)),
    addEffect: (e, ticks) => p.effects.push([e, ticks]),
    onScreenDisplay: { setActionBar: (m) => p.shown.push(m) },
  };
  return p;
}

const P = (id, n = 1) => ({ id, n });
const fresh = () => pot.normalize({});
/** Sets a block down with no data left at the place by an earlier test (the plot is cleared without breaking). */
const setNew = (t, x, y, z, id, states) => {
  store.remove(t.block(x, y, z));
  return t.set(x, y, z, id, states);
};

test("kitchen_pan_fried_rice_frees_bowl", async (t) => {
  const d = fresh();
  t.check(pot.addLiquid(d, "oil", 250, true), "oil goes in");
  t.check(pot.addIngredient(d, P("nookworks:cooked_rice"), true), "rice goes in");
  t.check(pot.addIngredient(d, P("minecraft:egg"), true), "egg goes in");
  for (let i = 0; i < 20; i++) pot.stepPot(null, d, true, true);
  t.eq(d.dish, P("nookworks:fried_rice"), "dish");
  t.eq(d.container, "minecraft:bowl", "served in a bowl");
  t.eq(d.freed, [P("minecraft:bowl")], "the rice's bowl freed");
  t.eq(d.mb, 225, "25 mB of oil used");
  t.eq(pot.serveIntoFreed(d).map((p) => p.id), ["nookworks:fried_rice"], "served into its own bowl");
  t.eq(d.dish, null);
});

test("kitchen_pot_rules", async (t) => {
  t.check(pot.isIngredient("nookworks:pancake_batter", true) && !pot.isIngredient("nookworks:pancake_batter", false), "batter is the pan's");
  t.check(pot.isIngredient("nookworks:coated_fish", false) && !pot.isIngredient("nookworks:coated_fish", true), "coated fish is the pot's");
  const pan = fresh();
  for (let i = 0; i < 4; i++) t.check(pot.addIngredient(pan, P("minecraft:egg"), true), `egg ${i + 1}`);
  t.check(!pot.addIngredient(pan, P("minecraft:egg"), true), "a pan holds four");
  t.check(pot.addLiquid(pan, "oil", 250, true), "a bottle of oil");
  t.eq(pot.refusesLiquid(pan, "oil", 25, true), "full", "250 mB fills a pan");
  const d = fresh();
  for (let i = 0; i < 8; i++) t.check(pot.addIngredient(d, P("minecraft:potato"), false), `potato ${i + 1}`);
  t.check(!pot.addIngredient(d, P("minecraft:carrot"), false), "a pot holds eight");
  t.check(pot.addLiquid(d, "water", 1000, false), "a bucket of water");
  t.eq(pot.refusesLiquid(d, "oil", 250, false), "other", "no mixing");
  d.dish = P("nookworks:boiled_egg");
  t.eq(pot.refusesLiquid(d, "water", 0, false), "dish", "a dish waits");
  t.check(!pot.addIngredient(d, P("minecraft:potato"), false), "nothing in while a dish waits");
  t.check(!pot.drainLiquid(d, 250), "nor out");
});

test("kitchen_pot_side_by_side", async (t) => {
  const d = fresh();
  pot.addLiquid(d, "water", 1000, false);
  for (const id of ["minecraft:potato", "minecraft:carrot", "minecraft:beetroot", "nookworks:salt", "minecraft:egg"]) pot.addIngredient(d, P(id), false);
  t.eq(pot.plan(d, false).map((x) => x.r.key), ["pot_vegetable_soup", "pot_boiled_egg"], "two dishes at once");
  for (let i = 0; i < 40; i++) pot.stepPot(null, d, false, true);
  t.eq(d.dish?.id, "nookworks:vegetable_soup", "the soup in front");
  t.eq(d.later.map((w) => w.dish.id), ["nookworks:boiled_egg"], "the egg behind it");
  t.eq(d.mb, 1000 - 250 - 50, "each took its liquid");
  // the soup wants bowls; an empty hand takes nothing of it, a bowl from a hopper is served into
  t.eq(pot.takeFreed(d), [], "nothing freed");
});

test("kitchen_pot_on_magma_cooks", async (t) => {
  setNew(t, 0, 0, 0, "minecraft:magma");
  const b = setNew(t, 0, 1, 0, "nookworks:iron_pot");
  const d = pot.potData(b);
  pot.addLiquid(d, "water", 1000, false);
  pot.addIngredient(d, P("nookworks:white_rice"), false);
  store.save(b);
  t.check(pot.heated(b), "magma heats it");
  t.tick(0, 1, 0, 40);
  t.eq(pot.potData(t.block(0, 1, 0)).dish, P("nookworks:cooked_rice"), "rice cooked");
  t.eq(pot.potData(t.block(0, 1, 0)).container, "minecraft:bowl");
});

test("kitchen_grill_take_order", async (t) => {
  const d = { slots: [null, null, null, null] };
  for (const id of ["minecraft:beef", "minecraft:chicken", "minecraft:potato", "minecraft:cod"]) t.check(pot.grillPut(d, P(id)), id);
  t.check(!pot.grillPut(d, P("minecraft:mutton")), "four places");
  t.check(!pot.grillPut({ slots: [null] }, P("minecraft:stick")), "only what a campfire cooks");
  d.slots[1].t = 600;
  pot.stepGrill(d, true);
  t.check(d.slots[1].done && d.slots[1].id === "minecraft:cooked_chicken", "done on the grate");
  d.slots[0].t = 100;
  pot.stepGrill(d, false);
  t.eq(d.slots[0].t, 80, "cold: back 2 a tick");
  t.eq(pot.grillTake(d), P("minecraft:cooked_chicken"), "the done one first");
  t.eq(pot.grillTake(d), P("minecraft:cod"), "then the last placed");
});

test("kitchen_stove_runs_dry", async (t) => {
  const s = setNew(t, 0, 0, 0, "nookworks:electric_stove");
  const b = setNew(t, 0, 1, 0, "nookworks:iron_pot");
  const d = pot.potData(b);
  pot.addLiquid(d, "water", 1000, false);
  pot.addIngredient(d, P("minecraft:egg"), false);
  store.save(b);
  const e = { fe: 0 };
  t.check(!pot.stepStove(s, e) && e.ranDry && e.status === "no_power", "no power");
  e.fe = 150;
  t.check(!pot.stepStove(s, e), "run dry: waits for a second's worth");
  e.fe = 250;
  t.check(pot.stepStove(s, e) && e.fe === 150, "on again, 10 FE a tick");
  pot.takeIngredient(d);
  store.save(b);
  t.check(!pot.stepStove(s, e) && e.status === "idle", "nothing to cook: off");
});

test("kitchen_cargo_lore", async (t) => {
  const plate = setCargo(new ItemStack("nookworks:plate", 1), [P("minecraft:cookie", 3)]);
  t.eq(cargoOf(plate), [P("minecraft:cookie", 3)], "a laden plate");
  const lots = [P("nookworks:cooked_rice"), { id: "nookworks:plate", n: 1, food: P("nookworks:tonkatsu") }, P("minecraft:bread", 2), P("nookworks:bread_dough")];
  const tray = setCargo(new ItemStack("nookworks:wooden_tray", 1), lots);
  t.eq(cargoOf(tray), lots, "a laden tray, a plate with food among it");
  const tap = setFluidCargo(new ItemStack("nookworks:kitchen_tap", 1), { f: "water", n: 750 }, 1000);
  t.eq(cargoOf(tap), [P("water", 750)], "a tap's cup");
  t.eq(cargoOf(new ItemStack("nookworks:plate", 1)), null, "a plain plate");
  t.check(setCargo(new ItemStack("nookworks:plate", 1), [P("minecraft:cookie", 3)]).isStackableWith(plate), "alike ones stack");
});

test("kitchen_plate_rules", async (t) => {
  t.check(serve.isFood("minecraft:cookie") && serve.isFood("nookworks:tonkatsu") && !serve.isFood("minecraft:cake"), "food");
  t.check(serve.plateFits("minecraft:cookie") && serve.plateFits("minecraft:cake"), "food, and a cake");
  t.check(!serve.plateFits("minecraft:mushroom_stew") && !serve.plateFits("minecraft:honey_bottle"), "no bowl, no bottle");
  t.check(serve.isPlated("nookworks:plated_fried_rice") && serve.platedOf("nookworks:fried_rice") === "nookworks:plated_fried_rice", "plated");
  const s = new ItemStack("nookworks:plated_fried_rice", 1);
  t.check(s.maxAmount === 16 && !!s.getComponent("minecraft:food"), "a dish on its plate: food, 16 to a stack");
  let food = null;
  for (let i = 0; i < 5; i++) {
    t.check(serve.plateTakes(food, P("minecraft:cookie")), `cookie ${i + 1}`);
    food = food ? { ...food, n: food.n + 1 } : P("minecraft:cookie");
  }
  t.check(!serve.plateTakes(food, P("minecraft:cookie")), "five cookies to a plate");
  t.check(!serve.plateTakes(P("minecraft:apple"), P("minecraft:cookie")), "one kind");
  t.check(!serve.plateTakes(P("nookworks:plated_fried_rice"), P("nookworks:plated_fried_rice")), "a dish on its plate takes nothing");
});

test("kitchen_tray_packing", async (t) => {
  const plate = { id: "nookworks:plate", n: 1 };
  // plates behind bowls, whichever went on first
  t.eq(serve.trayPlaces([P("nookworks:cooked_rice"), P("minecraft:mushroom_stew"), plate, null]), [[5, 11], [11, 11], [8, 5], null], "a set meal");
  t.check(!serve.packs([P("nookworks:tonkatsu"), P("minecraft:cooked_cod"), P("minecraft:bread"), null]), "two halves fill a board");
  t.eq(serve.trayPlaces([P("minecraft:cake"), null, null, null]), [[8, 8], null, null, null], "alone: in the middle");
  const d = { slots: [null, null, null, null], rises: [0, 0, 0, 0] };
  t.check(!serve.trayTakes(d, P("nookworks:tonkatsu")) && serve.trayWantsPlate(d, P("nookworks:tonkatsu")), "tonkatsu wants a plate");
  t.check(serve.trayPlace(d, { ...plate }), "a plate on");
  t.check(serve.trayPlace(d, P("nookworks:tonkatsu")), "the tonkatsu onto it");
  t.eq(d.slots[0], { id: "nookworks:plate", n: 1, food: P("nookworks:tonkatsu") }, "on the plate");
  for (let i = 0; i < 4; i++) t.check(serve.trayPlace(d, P("minecraft:cookie")), `cookie ${i + 1}`);
  t.eq(d.slots[1], P("minecraft:cookie", 4), "four cookies to a lot");
  t.check(serve.trayPlace(d, P("minecraft:cookie")), "a fifth: a lot of its own");
  t.eq(d.slots[2], P("minecraft:cookie", 1));
  // the spot clicked: a south-facing board's back left, and a north-facing one's
  t.eq(serve.boardSpot("south", { x: 0.25, y: 0.1, z: 0.25 }), { x: 4, z: 4 });
  t.eq(serve.boardSpot("north", { x: 0.25, y: 0.1, z: 0.25 }), { x: 12, z: 12 });
  const e = { slots: [P("minecraft:apple"), P("minecraft:bread"), null, null], rises: [0, 0, 0, 0] };
  t.eq(serve.trayTakeAt(e, 11, 8), P("minecraft:bread"), "the lot nearest the click");
});

test("kitchen_tray_dough_rises", async (t) => {
  const d = { slots: [P("nookworks:bread_dough", 2), P("nookworks:udon_dough"), null, null], rises: [0, 0, 0, 0] };
  t.check(serve.riseBy(d, 1000), "starts rising");
  t.eq(d.rises, [1000 + serve.RISE_TICKS, 0, 0, 0], "bread dough only");
  t.check(serve.trayPlace(d, P("nookworks:bread_dough")) && d.slots[0].n === 2 && d.slots[2]?.id === "nookworks:bread_dough", "a rising lot takes no more");
  serve.riseBy(d, 1000 + serve.RISE_TICKS);
  t.eq(d.slots[0], P("nookworks:risen_dough", 2), "risen");
  t.eq(d.rises[0], 0);
});

test("kitchen_tray_hopper", async (t) => {
  const b = setNew(t, 0, 1, 0, "nookworks:wooden_tray");
  const put = acceptors.get("nookworks:wooden_tray");
  t.eq(put(b, P("nookworks:karaage", 3)), 3, "what wants a plate is not set down by a hopper");
  t.eq(put(b, P("minecraft:cookie", 6)), 0, "cookies in lots of four");
  t.eq(serve.trayData(t.block(0, 1, 0)).slots.slice(0, 2), [P("minecraft:cookie", 4), P("minecraft:cookie", 2)]);
});

test("kitchen_bowls_clicked", async (t) => {
  t.eq(serve.clickedBowl("north", { x: 0.8, z: 0.5 }, 2), 0, "east of centre, facing north");
  t.eq(serve.clickedBowl("north", { x: 0.2, z: 0.5 }, 2), 1, "west of centre");
  t.eq(serve.clickedBowl("east", { x: 0.5, z: 0.2 }, 2), 1, "facing east: across is north");
  t.eq(serve.clickedBowl("north", { x: 0.2, z: 0.5 }, 1), 0, "one bowl");
  t.check(serve.setsDownAsBowl("minecraft:bowl") && serve.setsDownAsBowl("minecraft:rabbit_stew") && !serve.setsDownAsBowl("minecraft:bread"), "bowls");
});

test("kitchen_nukadoko", async (t) => {
  const d = { slots: [null, null, null, null], age: [0, 0, 0, 0], ticked: 0 };
  for (let i = 0; i < 4; i++) t.check(bury(d, P("minecraft:carrot")), `carrot ${i + 1}`);
  t.check(!bury(d, P("minecraft:carrot")), "four to a tub");
  t.check(!bury({ slots: [null], age: [0] }, P("minecraft:potato")), "only what pickles");
  stepNuka(d, 5000);
  stepNuka(d, 5000 + 6000);
  t.eq(d.age[0], 6001, "aged by the time passed");
  t.eq(digOut(d, false), [], "nothing pickled yet");
  stepNuka(d, 5000 + 12000);
  t.eq(d.slots[0], P("nookworks:carrot_nukazuke"), "pickled");
  t.eq(digOut(d, false).length, 4, "the pickled ones out");
  bury(d, P("minecraft:carrot"));
  bury(d, P("minecraft:carrot"));
  bury(d, P("minecraft:beetroot"));
  const text = JSON.stringify(describeNuka(d));
  t.check(text.includes("2× ") && text.includes("nookworks.nukadoko.pickling"), text);
  t.eq(digOut(d, true).length, 3, "sneaking: all of it");
  const b = setNew(t, 0, 1, 0, "nookworks:nukadoko");
  nukaData(b).slots[0] = P("minecraft:beetroot");
  t.eq(acceptors.get("nookworks:nukadoko")(b, P("minecraft:carrot", 5)), 2, "a hopper fills the free places");
});

test("kitchen_hand_machines", async (t) => {
  const q = setNew(t, 0, 1, 0, "nookworks:hand_quern");
  const spec = machines.get("nookworks:hand_quern");
  acceptors.get("nookworks:hand_quern")(q, P("minecraft:wheat", 2));
  const turn = () => withSlots(spec, q, (md) => spec.crank(q, md));
  turn();
  turn();
  t.eq(spec.data(q).slots[1], null, "three turns to a flour");
  turn();
  t.eq(spec.data(q).slots[1], P("nookworks:flour"), "flour");
  withSlots(spec, q, (md) => (md.slots[1] = P("nookworks:flour", 64)));
  t.check(!turn() && spec.data(q).status === "output_blocked" && !spec.wantsTurn(q, spec.data(q)), "no room: no turn");
  // what it made goes into a chest below
  withSlots(spec, q, (md) => (md.slots[1] = P("nookworks:flour", 1)));
  setNew(t, 0, 0, 0, "minecraft:chest");
  t.tick(0, 1, 0, 1);
  t.eq(containerOf(t.block(0, 0, 0))?.getItem(0)?.typeId, "nookworks:flour", "into the chest below");
  const r = setNew(t, 2, 1, 0, "nookworks:rice_polisher");
  const ps = machines.get("nookworks:rice_polisher");
  t.eq(acceptors.get("nookworks:rice_polisher")(r, P("nookworks:white_rice", 1)), 1, "white rice is polished already");
  t.eq(acceptors.get("nookworks:rice_polisher")(r, P("nookworks:brown_rice", 4)), 0, "brown rice");
  for (let i = 0; i < 12; i++) withSlots(ps, r, (md) => ps.crank(r, md));
  const pd = ps.data(r);
  t.eq([pd.slots[1], pd.slots[2]], [P("nookworks:white_rice", 4), P("nookworks:rice_bran", 1)], "four grains, one bran");
});

test("kitchen_tap_pours", async (t) => {
  // a tap on an empty cauldron, a pot under it across a block of air
  setNew(t, 0, 2, -1, "minecraft:cauldron");
  const tap = setNew(t, 0, 2, 0, "nookworks:kitchen_tap", { "minecraft:cardinal_direction": "south", "nookworks:open": true });
  const b = setNew(t, 0, 0, 0, "nookworks:iron_pot");
  tapData(tap).cup = { f: "water", n: 1000 };
  store.save(tap);
  t.tick(0, 2, 0, 1);
  t.eq(pot.potData(t.block(0, 0, 0)).mb, 250, "25 mB a tick");
  t.tick(0, 2, 0, 5);
  const d = pot.potData(t.block(0, 0, 0));
  t.eq([d.mb, d.liquid, d.fromTap], [1000, "water", true], "a bucket in two seconds");
  t.eq(tapData(t.block(0, 2, 0)).cup.n, 0, "the cup ran out");
  // a cauldron under it is given the whole bucket at once
  const c = setNew(t, 3, 0, 0, "minecraft:cauldron");
  setNew(t, 3, 1, -1, "minecraft:cauldron");
  const tap2 = setNew(t, 3, 1, 0, "nookworks:kitchen_tap", { "minecraft:cardinal_direction": "south", "nookworks:open": true });
  tapData(tap2).cup = { f: "water", n: 1000 };
  store.save(tap2);
  t.tick(3, 1, 0, 3);
  t.eq(t.block(3, 0, 0).permutation.getState("fill_level") ?? 0, 0, "not yet");
  t.tick(3, 1, 0, 1);
  t.eq(t.block(3, 0, 0).permutation.getState("fill_level"), 6, "full");
});

test("kitchen_smoke_drawn_to_intake", async (t) => {
  // a hood two over the pot draws its smoke; with a block between, it rises
  const a = setNew(t, 0, 1, 0, "nookworks:iron_pot");
  setNew(t, 0, 3, 0, "nookworks:range_hood");
  const ia = intakeFor(a);
  const r10 = (v) => Math.round(v * 10) / 10;
  t.eq(ia && [r10(ia.mouth.x - a.location.x), r10(ia.mouth.y - a.location.y), r10(ia.mouth.z - a.location.z)], [0.5, 2.2, 0.5], "into the hood's mouth");
  const b = setNew(t, 2, 1, 0, "nookworks:frying_pan");
  setNew(t, 2, 2, 0, "minecraft:stone");
  setNew(t, 2, 3, 0, "nookworks:range_hood");
  t.eq(intakeFor(b), null, "a ceiling between");
  // a running fan (switched on: its place handler works "on" out) in front of it within 6; not one it is behind, nor
  // one switched off
  const c = setNew(t, 5, 1, 0, "nookworks:grill");
  setNew(t, 5, 1, 3, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "north", "nookworks:on": true, "nookworks:switched": true });
  t.eq(intakeFor(c)?.pos, t.at(5, 1, 3), "the fan before it");
  // (each more than 6 from the other fans)
  const d = setNew(t, 14, 1, 0, "nookworks:iron_pot");
  setNew(t, 14, 1, 3, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "south", "nookworks:on": true, "nookworks:switched": true });
  t.eq(intakeFor(d), null, "behind the fan");
  const e = setNew(t, 5, 1, 11, "nookworks:iron_pot");
  setNew(t, 5, 1, 14, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "north", "nookworks:on": false });
  t.eq(intakeFor(e), null, "a fan switched off");
});

test("kitchen_grill_pot_needs_build_rights", async (t) => {
  setNew(t, 0, 0, 0, "minecraft:campfire");
  setNew(t, 0, 1, 0, "nookworks:grill", { "nookworks:over_fire": true });
  const grill = handlers.get("nookworks:grill");
  const visitor = fakePlayer(GameMode.Adventure, new ItemStack("nookworks:iron_pot", 1));
  grill.interact({ block: t.block(0, 1, 0), player: visitor });
  t.eq([t.block(0, 1, 0).typeId, visitor.hand?.amount], ["nookworks:grill", 1], "adventure: the pot stays in hand");
  const cook = fakePlayer(GameMode.Survival, new ItemStack("nookworks:iron_pot", 1));
  grill.interact({ block: t.block(0, 1, 0), player: cook });
  t.eq([t.block(0, 1, 0).typeId, t.block(0, 1, 0).permutation.getState("nookworks:on_grill"), cook.hand], ["nookworks:iron_pot", true, undefined], "survival: set down on the grate");
});

test("kitchen_oil_press_java", async (t) => {
  const p = setNew(t, 0, 1, 0, "nookworks:oil_press");
  const spec = machines.get("nookworks:oil_press");
  const d = spec.data(p);
  t.eq(pressBlocked(d), "idle", "nothing in it");
  d.slots[0] = P("nookworks:sunflower_seeds", 4);
  t.check(pressTurn(p, d) && d.progress === 1, "a turn");
  d.slots[0] = P("minecraft:pumpkin_seeds", 4);
  pressTurn(p, d);
  t.eq([d.progress, d.slots[0].n, d.tanks.oil.n], [1, 4, 0], "other seeds put on start over");
  pressTurn(p, d);
  t.eq([d.progress, d.slots[0].n, d.tanks.oil.n], [0, 3, 50], "pumpkin seeds: 50 mB in two turns");
  t.eq(p.permutation.getState("nookworks:oil"), 1, "some oil shows");
  d.tanks.oil = { f: "vegetable_oil", n: PRESS_TANK - 40 };
  t.eq([pressBlocked(d), pressTurn(p, d)], ["tank_full", false], "no room for a seed's oil");
  d.tanks.oil = { f: null, n: 0 };
  d.slots[1] = P("nookworks:oil_cake", 64);
  t.eq(pressBlocked(d), "output_blocked", "a full stack of cakes");
  t.eq([oilStep(0), oilStep(1999), oilStep(2000)], [0, 1, 2], "the tray shows none, some, plenty");
  // the cakes go out of its front onto the ground; an empty tray shows no oil
  d.slots[1] = P("nookworks:oil_cake", 2);
  d.slots[0] = null;
  store.save(p);
  t.tick(0, 1, 0, 1);
  t.eq([spec.data(t.block(0, 1, 0)).slots[1], t.block(0, 1, 0).permutation.getState("nookworks:oil")], [null, 0], "handed out, no oil");
});

test("kitchen_food_poisoning_java", async (t) => {
  const was = setting("rawFoodSickness");
  try {
    setSetting("rawFoodSickness", true);
    const p = fakePlayer();
    ate(p, "minecraft:cooked_chicken", 0);
    t.eq(brewing(p), null, "cooked food: nothing");
    ate(p, "minecraft:chicken", 0.99);
    const b = brewing(p);
    t.check(b?.illness === "severe" && b.left >= 1200 && b.left <= 2400, `raw chicken brews: ${JSON.stringify(b)}`);
    ate(p, "minecraft:beef", 0);
    t.eq(brewing(p), b, "a milder one changes nothing, the clock runs on");
    const q = fakePlayer();
    ate(q, "minecraft:beef", 0.2);
    const left = brewing(q).left;
    ate(q, "minecraft:chicken", 0);
    t.eq([brewing(q).illness, brewing(q).left, brewing(q).id], ["severe", left, "minecraft:chicken"], "a worse one takes its place");
    ate(fakePlayer(GameMode.Creative), "minecraft:chicken", 0);
    const c = fakePlayer(GameMode.Creative);
    ate(c, "minecraft:chicken", 0);
    t.eq(brewing(c), null, "creative: not troubled");
    // the warning 20 s before, then the illness
    p.setDynamicProperty("food_poisoning", JSON.stringify({ left: 410, illness: "severe", id: "minecraft:chicken" }));
    brew(p, 20);
    t.eq([p.effects, p.shown.length], [[["hunger", 80]], 1], "the stomach turns");
    brew(p, 400);
    t.eq([p.effects.slice(1), brewing(p)], [[["poison", 240], ["nausea", 600], ["hunger", 600]], null], "struck");
    ate(q, "minecraft:milk_bucket");
    t.eq(brewing(q), null, "milk settles it");
    // off: nothing starts, and what was brewing never comes
    const r = fakePlayer();
    ate(r, "minecraft:chicken", 0);
    setSetting("rawFoodSickness", false);
    brew(r, 20);
    ate(r, "minecraft:chicken", 0);
    t.eq([brewing(r), r.effects], [null, []], "rawFoodSickness off");
  } finally {
    setSetting("rawFoodSickness", was);
  }
});

test("kitchen_stove_keeps_energy", async (t) => {
  t.eq([pot.feIn(pot.stoveItem(1234)), pot.feIn(pot.stoveItem(0)), pot.feIn(new ItemStack("nookworks:electric_stove", 1))], [1234, 0, 0], "carried in its item");
  const s = setNew(t, 0, 1, 0, "nookworks:electric_stove");
  const stove = handlers.get("nookworks:electric_stove");
  energyOf(s).fe = 500;
  store.save(s);
  stove.broken({ block: s, dim: t.dim, player: fakePlayer(GameMode.Creative) });
  const items = () => t.dim.getEntities({ type: "minecraft:item", location: t.at(0.5, 1.5, 0.5), maxDistance: 2 });
  t.eq(items().length, 0, "creative: nothing drops");
  stove.broken({ block: s, dim: t.dim, player: fakePlayer() });
  const got = items().map((e) => e.getComponent("minecraft:item")?.itemStack);
  t.eq(got.map((i) => [i?.typeId, pot.feIn(i)]), [["nookworks:electric_stove", 500]], "survival: the stove with its power");
});

test("kitchen_nothing_set_on_a_low_slab", async (t) => {
  setNew(t, 0, 0, 0, "minecraft:smooth_stone_slab", { "minecraft:vertical_half": "bottom" });
  setNew(t, 2, 0, 0, "minecraft:smooth_stone_slab", { "minecraft:vertical_half": "top" });
  const low = t.block(0, 1, 0), high = t.block(2, 1, 0);
  t.eq([standsOn(low, true), standsOn(high, true), standsOn(low)], [false, true, true], "set down: not on a bottom slab; one there before stays");
  t.eq(serve.platePlaceFor(t.block(0, 0, 0), "Up"), null, "no plate onto a bottom slab");
});

test("kitchen_kept_in_their_items", async (t) => {
  // the Oil Press's oil and the Kitchen Tap's cup go with the item, and their Java tables are not rolled as well
  for (const id of ["nookworks:oil_press", "nookworks:kitchen_tap", "nookworks:electric_stove"]) t.check(selfDropping.has(id), `${id} drops itself`);
  const press = machineItem(machines.get("nookworks:oil_press"), { tanks: { oil: { f: "vegetable_oil", n: 1500 } } });
  t.eq(JSON.parse(keptIn(press) ?? "{}").tanks?.oil?.n, 1500, "the press's oil");
  const tap = setNew(t, 0, 1, 0, "nookworks:kitchen_tap", { "minecraft:cardinal_direction": "south" });
  tapData(tap).cup = { f: "water", n: 600 };
  store.save(tap);
  const items = () => t.dim.getEntities({ type: "minecraft:item", location: t.at(0.5, 1.5, 0.5), maxDistance: 2 });
  handlers.get("nookworks:kitchen_tap").broken({ block: tap, dim: t.dim, player: fakePlayer(GameMode.Creative) });
  t.eq(items().length, 0, "creative: nothing drops");
  handlers.get("nookworks:kitchen_tap").broken({ block: tap, dim: t.dim, player: fakePlayer() });
  t.eq(items().map((e) => cargoOf(e.getComponent("minecraft:item")?.itemStack)), [[{ id: "water", n: 600 }]], "the tap with its cup");
});

// ---- steam off water rises white where nothing draws it (Java WHITE_SMOKE at 0.03 a tick); smoke off oil stays grey
test("kitchen_steam_white", async (t) => {
  const { smoke } = await import("../features/ventilation.js");
  const { Dimension } = await import("@minecraft/server");
  const seen = [];
  const orig = Dimension.prototype.spawnParticle;
  try {
    Dimension.prototype.spawnParticle = function (id, l, v) {
      seen.push(id);
      return orig.call(this, id, l, v);
    };
  } catch {}
  if (Dimension.prototype.spawnParticle === orig) return void console.warn("[nookworks-test] kitchen_steam_white: spawnParticle not watchable");
  try {
    const p = setNew(t, 9, 1, 9, "nookworks:iron_pot");
    const at = { x: p.location.x + 0.5, y: p.location.y + 0.4, z: p.location.z + 0.5 };
    smoke(p, "minecraft:basic_smoke_particle", at, true, 0.03);
    smoke(p, "minecraft:basic_smoke_particle", at, false, 0.02);
    t.eq(seen, ["nookworks:drawn_smoke", "minecraft:basic_smoke_particle"], "steam ours and white, oil smoke vanilla's");
  } finally {
    Dimension.prototype.spawnParticle = orig;
  }
});

// ---- Oil Cake and Rice Bran on Bedrock's own crops: Java's bone meal numbers (they are BoneMealItems)
test("kitchen_fertilizer_vanilla_crops", async (t) => {
  const { vanillaGrowth } = await import("../features/crops.js");
  const grow = (x, id, states, name = "growth") => {
    t.set(x, 1, 4, "minecraft:farmland");
    const b = t.set(x, 2, 4, id, states);
    const g = vanillaGrowth(b);
    if (!g) return null;
    g();
    return t.block(x, 2, 4).permutation.getState(name);
  };
  const w = grow(0, "minecraft:wheat", { growth: 0 });
  t.check(w >= 2 && w <= 5, `wheat 2-5 stages: ${w}`);
  t.eq(grow(2, "minecraft:wheat", { growth: 6 }), 7, "no further than ripe");
  t.eq(grow(4, "minecraft:wheat", { growth: 7 }), null, "ripe: not a target");
  const s = grow(6, "minecraft:pumpkin_stem", { growth: 1 });
  t.check(s >= 3 && s <= 6, `a stem 2-5: ${s}`);
  const beets = new Set();
  for (let i = 0; i < 24; i++) beets.add(grow(8, "minecraft:beetroot", { growth: 2 }));
  t.check([...beets].every((g) => g === 2 || g === 4) && beets.has(4), `beetroot: one stage or none: ${[...beets]}`);
  t.eq([grow(10, "minecraft:sweet_berry_bush", { growth: 0 }), grow(12, "minecraft:sweet_berry_bush", { growth: 2 })], [1, null], "a young bush grows; an older one is picked");
  t.eq(grow(14, "minecraft:poppy"), null, "a flower: Bedrock's bone meal only");
});

// ---- the liquid in a pot at four depths, the pan's film of oil (Java's IronPotRenderer): states the model reads
test("kitchen_pot_liquid_shown", async (t) => {
  const p = setNew(t, 12, 1, 9, "nookworks:iron_pot");
  const shown = (x) => ["liquid", "depth", "oil"].map((s) => t.block(x, 1, 9).permutation.getState(`nookworks:${s}`));
  t.eq(shown(12), ["none", 1, undefined], "empty");
  pot.addLiquid(pot.potData(p), "water", 250, false);
  store.save(p);
  t.tick(12, 1, 9, 1);
  t.eq(shown(12), ["water", 1, undefined], "a bottle: the lowest");
  pot.addLiquid(pot.potData(t.block(12, 1, 9)), "water", 500, false);
  store.save(t.block(12, 1, 9));
  t.tick(12, 1, 9, 1);
  t.eq(shown(12), ["water", 3, undefined], "750 mB");
  const d = pot.potData(t.block(12, 1, 9));
  pot.drainLiquid(d, 750);
  pot.addLiquid(d, "oil", 1000, false);
  store.save(t.block(12, 1, 9));
  t.tick(12, 1, 9, 1);
  t.eq(shown(12), ["oil", 4, undefined], "a bucket of oil: full");
  pot.drainLiquid(pot.potData(t.block(12, 1, 9)), 1000);
  store.save(t.block(12, 1, 9));
  t.tick(12, 1, 9, 1);
  t.eq(shown(12)[0], "none", "emptied");
  const pan = setNew(t, 14, 1, 9, "nookworks:frying_pan");
  t.eq(shown(14), [undefined, undefined, false], "a dry pan");
  pot.addLiquid(pot.potData(pan), "oil", 250, true);
  store.save(pan);
  t.tick(14, 1, 9, 1);
  t.eq(shown(14)[2], true, "oil in the pan");
});
