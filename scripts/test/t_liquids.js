// Liquids area: pipes, valves, sight glass, tanks and columns, the mercury chain, cauldrons, wood vinegar.
import { test } from "./registry.js";
import * as store from "../lib/store.js";
import { acceptors } from "../lib/inv.js";
import { machines } from "../lib/machine.js";
import { bump, handlers } from "../lib/blocks.js";
import { ItemStack, world, system, GameMode } from "@minecraft/server";
import { portsOf, portAccepts, portInsert, wrenchPipe, isWaterBottle, fluidIn, sidePulls, sideOff, keepIn, keptIn } from "../lib/fluids.js";
import { turnValve } from "../features/tanks.js";
import { charges, goesWith, missingNames } from "../features/mercury.js";
import { useOnCauldron, handAction, dropsCauldron } from "../features/cauldrons.js";
import { sprinkle, isTreated, chunkKey } from "../features/wood_vinegar.js";
import { ductJoins } from "../features/connections.js";
import { refresh } from "../features/connect.js";
import { packItem, unpackItem, sameItem } from "../lib/store.js";

const sleep = (n) => new Promise((r) => system.runTimeout(r, n));

const data = (b) => machines.get(b.typeId)?.data(b) ?? store.get(b);
const st = (b, s) => b.permutation.getState(s.includes(":") ? s : "nookworks:" + s);
/** Sets a block with no data left at the place by an earlier test. */
function put(t, x, y, z, id, states) {
  t.set(x, y, z, id, states);
  store.remove(t.block(x, y, z));
  const b = t.block(x, y, z);
  machines.get(id)?.data(b);
  bump();
  return b;
}
const tank = (b) => data(b).tanks.main;

test("liquids_column_fills_bottom_up", async (t) => {
  const a = put(t, 0, 1, 0, "nookworks:copper_tank");
  const m = put(t, 0, 2, 0, "nookworks:copper_tank");
  const top = put(t, 0, 3, 0, "nookworks:copper_tank");
  const port = portsOf(top, "north")[0];
  t.eq(port.cap, 48000, "column of three");
  t.eq(portInsert(port, "water", 20000, "north"), 20000, "taken");
  t.eq([tank(a).n, tank(m).n, tank(top).n], [16000, 4000, 0], "bottom first");
  // seen from below, the column only gives
  const under = portsOf(a, "down")[0];
  t.check(!portAccepts(under, "water", "down"), "no filling from below");
  t.check(!portAccepts(port, "lava", "north"), "no lava");
  t.check(!portAccepts(port, "experience", "north"), "no experience");
});

test("liquids_tank_pours_down_into_machine", async (t) => {
  const s = put(t, 0, 0, 0, "nookworks:stirring_tank");
  const tk = put(t, 0, 1, 0, "nookworks:copper_tank");
  tank(tk).f = "vegetable_oil";
  tank(tk).n = 3000;
  t.tick(0, 1, 0);
  t.eq(data(s).tanks.oil.n, 3000, "oil poured into the stirring tank below");
  t.eq(tank(tk).n, 0);
});

test("liquids_pipe_pull_side", async (t) => {
  const tk = put(t, 0, 1, 0, "nookworks:copper_tank");
  tank(tk).f = "water";
  tank(tk).n = 6000;
  const p = put(t, 1, 1, 0, "nookworks:copper_pipe");
  put(t, 2, 1, 0, "nookworks:copper_pipe");
  const s = put(t, 3, 1, 0, "nookworks:stirring_tank");
  // tanks never push into side pipes: nothing moves until the pipe pulls
  t.tick(0, 1, 0);
  t.eq(data(s).tanks.water.n, 0, "a tank does not push sideways");
  t.eq(wrenchPipe(p, null, "west"), "pull");
  t.check(sidePulls(p, "west"), "west pulls");
  t.tick(1, 1, 0);
  t.eq(data(s).tanks.water.n, 4000, "drawn into the machine");
  t.eq(tank(tk).n, 2000);
  // the wrench goes on to off, then on again
  t.eq(wrenchPipe(p, null, "west"), "off");
  t.check(sideOff(p, "west") && !sidePulls(p, "west"), "west off");
  t.eq(wrenchPipe(p, null, "west"), "on");
});

test("liquids_families_apart", async (t) => {
  const tk = put(t, 0, 2, 0, "nookworks:copper_tank");
  tank(tk).f = "water";
  tank(tk).n = 1000;
  put(t, 0, 1, 0, "nookworks:experience_pipe");
  const s = put(t, 1, 1, 0, "nookworks:stirring_tank");
  t.tick(0, 2, 0);
  t.eq(data(s).tanks.water.n, 0, "water does not go by an experience pipe");
  t.eq(tank(tk).n, 1000);
});

test("liquids_valve_and_sight_glass", async (t) => {
  const tk = put(t, 0, 1, 0, "nookworks:copper_tank");
  tank(tk).f = "methanol";
  tank(tk).n = 2000;
  const p = put(t, 1, 1, 0, "nookworks:copper_pipe");
  const v = put(t, 2, 1, 0, "nookworks:valve", { "minecraft:block_face": "east", "nookworks:open": false });
  put(t, 3, 1, 0, "nookworks:sight_glass", { "minecraft:block_face": "east" });
  const s = put(t, 4, 1, 0, "nookworks:stirring_tank");
  wrenchPipe(p, null, "west");
  t.tick(1, 1, 0);
  t.eq(data(s).tanks.methanol.n, 0, "a shut valve stops it");
  turnValve(v, true, null);
  t.check(st(v, "open") === true, "opened");
  t.tick(1, 1, 0);
  t.eq(data(s).tanks.methanol.n, 2000, "through the open valve");
  t.tick(3, 1, 0);
  const g = t.block(3, 1, 0);
  t.eq([st(g, "content"), st(g, "level")], ["methanol", 6], "the sight glass shows it");
});

test("liquids_retort_log_wood_vinegar", async (t) => {
  const r = put(t, 0, 1, 0, "nookworks:retort");
  data(r).fe = 10000;
  t.eq(acceptors.get("nookworks:retort")(r, { id: "minecraft:oak_log", n: 1 }), 0, "log taken");
  t.tick(0, 1, 0, 11);
  const d = data(r);
  t.eq([d.tanks.liquid.f, d.tanks.liquid.n], ["wood_vinegar", 1000], "wood vinegar");
  t.eq(d.tanks.xp.n, 3, "0.15 points kept as 3 mB");
  t.eq(d.slots[0], null, "log used");
});

test("liquids_retort_charges", async (t) => {
  const cu = (n) => ({ id: "minecraft:copper_ingot", n });
  const zn = { id: "nookworks:zinc_ingot", n: 1 };
  const whole = charges([cu(2), zn, null])[0];
  t.eq(whole.missing.length, 0, "brass whole");
  t.eq(whole.used, [2, 1, 0]);
  const short = charges([cu(1), zn, null])[0];
  t.eq(short.missing.length, 1, "brass lacks a copper");
  t.check(!!missingNames([cu(1), zn, null]), "names what is missing");
  t.check(goesWith([cu(1), null, null], zn), "zinc goes with copper");
  t.check(!goesWith([cu(1), zn, { id: "minecraft:cinnabar", n: 1 }], { id: "nookworks:sulfur_dust", n: 1 }), "no slot left for sulfur");
  // a whole charge cooks
  const r = put(t, 0, 1, 0, "nookworks:retort");
  data(r).fe = 10000;
  acceptors.get("nookworks:retort")(r, cu(2));
  acceptors.get("nookworks:retort")(r, zn);
  t.tick(0, 1, 0, 11);
  t.check(!data(r).slots[0] && !data(r).slots[1], `used: ${JSON.stringify(data(r).slots)}`);
});

test("liquids_distiller_tower", async (t) => {
  const d0 = put(t, 0, 1, 0, "nookworks:distiller");
  data(d0).fe = 20000;
  data(d0).tanks.wood_vinegar = { f: "wood_vinegar", n: 1000 };
  t.tick(0, 1, 0);
  t.eq(data(d0).status, "incomplete", "no tower");
  put(t, 0, 2, 0, "nookworks:distillation_column");
  put(t, 0, 3, 0, "nookworks:distillation_column");
  put(t, 0, 4, 0, "nookworks:condenser");
  put(t, 0, 4, -1, "nookworks:copper_pipe");
  const out = put(t, 0, 4, -2, "nookworks:copper_tank");
  t.tick(0, 1, 0, 13);
  const d = data(d0);
  t.eq(d.tanks.wood_vinegar.n, 0, "a run took 1000 mB");
  t.eq(d.tanks.water.n, 750, "750 mB water");
  t.eq(d.tanks.methanol.n + tank(out).n, 250, "250 mB methanol");
  t.eq(tank(out).n, 250, "methanol out at the condenser");
});

test("liquids_stirring_piped_biodiesel", async (t) => {
  const s = put(t, 0, 1, 0, "nookworks:stirring_tank");
  const d = data(s);
  d.fe = 10000;
  d.tanks.methanol = { f: "methanol", n: 300 };
  d.tanks.oil = { f: "vegetable_oil", n: 500 };
  acceptors.get("nookworks:stirring_tank")(s, { id: "nookworks:caustic_soda", n: 1 });
  t.tick(0, 1, 0, 9);
  t.eq([data(s).tanks.biodiesel.n, data(s).tanks.methanol.n, data(s).catalyst], [250, 50, 3], "a batch from piped methanol");
  t.tick(0, 1, 0);
  t.eq(data(s).status, "low_methanol");
  const tk = put(t, 0, 2, 0, "nookworks:copper_tank");
  t.tick(0, 1, 0);
  t.eq(tank(tk).n, 250, "biodiesel out of the top");
});

test("liquids_mercury_net", async (t) => {
  const r = put(t, 0, 1, 0, "nookworks:retort");
  data(r).tanks.mercury = { f: "mercury", n: 1500 };
  put(t, 1, 1, 0, "nookworks:mercury_pipe");
  const s = put(t, 2, 1, 0, "nookworks:stirring_tank");
  put(t, 1, 1, 1, "nookworks:mercury_pipe");
  const mt = put(t, 1, 1, 2, "nookworks:mercury_tank");
  t.tick(0, 1, 0);
  t.eq(data(s).tanks.mercury.n, 1000, "consumer first, 100 mB a tick");
  t.eq(tank(mt).n, 0);
  t.tick(0, 1, 0);
  t.eq([data(s).tanks.mercury.n, tank(mt).n], [1500, 0], "the rest to the consumer");
  tank(mt).f = "mercury";
  tank(mt).n = 3000;
  t.tick(2, 1, 0);
  t.eq(data(s).tanks.mercury.n, 2000, "a consumer draws from storage up to half");
  t.eq(tank(mt).n, 2500);
});

test("liquids_pump_lone_source", async (t) => {
  t.set(0, 0, 0, "minecraft:water");
  const p = put(t, 0, 1, 0, "nookworks:water_pump");
  data(p).fe = 10000;
  t.tick(0, 1, 0, 2);
  t.eq(data(p).tanks.water.n, 1000, "a bucket");
  t.eq(t.block(0, 0, 0).typeId, "minecraft:air", "a lone source is drunk");
  t.tick(0, 1, 0);
  t.eq(data(p).status, "no_water");
});

test("liquids_cauldrons", async (t) => {
  const c = put(t, 0, 1, 0, "minecraft:cauldron");
  t.eq(handAction(c, "nookworks:mercury_bucket"), "fill");
  t.eq(useOnCauldron(c, "nookworks:mercury_bucket"), "minecraft:bucket");
  t.eq([t.block(0, 1, 0).typeId, st(t.block(0, 1, 0), "level")], ["nookworks:mercury_cauldron", 3]);
  t.check(portsOf(t.block(0, 1, 0), "east").length === 0, "no pipe takes the mercury one");
  t.eq(useOnCauldron(t.block(0, 1, 0), "minecraft:bucket"), "nookworks:mercury_bucket");
  t.eq(t.block(0, 1, 0).typeId, "minecraft:cauldron");
  // a pipe fills an empty cauldron a whole bucket at a time, and draws a full one
  const tk = put(t, 2, 1, 0, "nookworks:copper_tank");
  tank(tk).f = "wood_vinegar";
  tank(tk).n = 1500;
  const p = put(t, 1, 1, 0, "nookworks:copper_pipe");
  wrenchPipe(p, null, "east");
  t.tick(1, 1, 0);
  t.eq([t.block(0, 1, 0).typeId, tank(tk).n], ["nookworks:wood_vinegar_cauldron", 500], "filled whole");
  t.tick(1, 1, 0);
  t.eq(tank(tk).n, 500, "a full cauldron takes no more");
  wrenchPipe(p, null, "east"); // off
  wrenchPipe(p, null, "east"); // on
  t.eq(wrenchPipe(p, null, "west"), "pull");
  const into = put(t, 2, 1, 0, "nookworks:copper_tank");
  t.tick(1, 1, 0);
  t.eq([t.block(0, 1, 0).typeId, tank(into).n], ["minecraft:cauldron", 1000], "drawn whole");
});

test("liquids_wood_vinegar_sprinkle", async (t) => {
  t.set(0, 0, 0, "minecraft:farmland");
  t.set(1, 0, 0, "minecraft:farmland");
  t.set(3, 0, 0, "minecraft:farmland");
  t.eq(sprinkle(t.dim, t.at(0, 0, 0)), 2, "two in reach");
  t.check(isTreated(t.block(1, 0, 0)) && !isTreated(t.block(3, 0, 0)), "treated within 2 only");
});

test("liquids_items_keep_contents", async (t) => {
  for (const id of ["nookworks:retort", "nookworks:copper_tank"]) {
    const s = new ItemStack(id, 1);
    keepIn(s, '{"tanks":{"mercury":{"f":"mercury","n":1500}}}');
    t.eq(keptIn(s), '{"tanks":{"mercury":{"f":"mercury","n":1500}}}', id);
  }
  t.eq(keptIn(new ItemStack("nookworks:retort", 1)), undefined, "a plain one carries nothing");
});

test("liquids_water_bottle_probe", async (t) => {
  const s = new ItemStack("minecraft:potion", 1);
  let seen = "none";
  try {
    const c = s.getComponent("minecraft:potion");
    seen = `${c?.potionEffectType?.id} / ${c?.potionLiquidType?.id} / ${c?.potionModifierType?.id}`;
  } catch (e) {
    seen = "error " + e;
  }
  console.warn(`[nookworks-test] potion component: ${seen}`);
  t.check(isWaterBottle(s), `a plain potion is a water bottle (${seen})`);
  t.eq(fluidIn(s), ["water", 250, "minecraft:glass_bottle"]);
});

test("liquids_kept_in_the_item", async (t) => {
  const raw = (n) => JSON.stringify({ tanks: { xp: { f: null, n: 0 }, water: { f: "water", n }, liquid: { f: null, n: 0 }, mercury: { f: "mercury", n: 1500 } }, fe: 900 });
  const kept = () => world.getDynamicPropertyIds().filter((k) => k.startsWith("kept|")).length;
  const before = kept();
  const [a, b, c] = [1, 2, 3].map(() => new ItemStack("nookworks:retort", 1));
  keepIn(a, raw(4000));
  keepIn(b, raw(4000));
  keepIn(c, raw(3000));
  const got = JSON.parse(keptIn(a));
  t.eq([got.tanks.water.n, got.tanks.mercury.n, got.fe, got.tanks.xp], [4000, 1500, 900, undefined], "carried by the item, empty tanks left out");
  t.eq(kept(), before, "nothing left in the world");
  t.eq(a.getLore().length, 3, "its power, then a line a liquid (Java's tooltip)");
  // power alone, or a catalyst begun, is carried too
  const fe = new ItemStack("nookworks:retort", 1);
  keepIn(fe, JSON.stringify({ tanks: {}, fe: 50 }));
  t.eq([JSON.parse(keptIn(fe)).fe, fe.getLore().length], [50, 1], "power only");
  const st = new ItemStack("nookworks:stirring_tank", 1);
  keepIn(st, JSON.stringify({ tanks: { biodiesel: { f: "biodiesel", n: 500 } }, fe: 0, catalyst: 2 }));
  t.eq([JSON.parse(keptIn(st)).catalyst, st.getLore().length], [2, 2], "catalyst left, and its liquid");
  t.check(a.isStackableWith(b), "alike ones stack");
  t.check(!a.isStackableWith(c) && !a.isStackableWith(new ItemStack("nookworks:retort", 1)), "others do not");
  t.check(sameItem(packItem(a), packItem(b)) && !sameItem(packItem(a), packItem(c)), "packed (a barrel, a slot): kept apart by what they carry");
  t.eq(keptIn(unpackItem(packItem(a))), keptIn(a), "packed and unpacked, it still carries it");
  // the most a machine carries: a Distiller's four tanks, marked by the Wrench
  const big = { tanks: { methanol: { f: "methanol", n: 999 }, wood_vinegar: { f: "wood_vinegar", n: 3999 }, water: { f: "water", n: 999 }, mercury: { f: "mercury", n: 3999 } }, fe: 19999, recovered: true };
  const d = new ItemStack("nookworks:distiller", 1);
  keepIn(d, JSON.stringify(big));
  t.eq(JSON.parse(keptIn(d)), big, "a laden Distiller");
  // a Copper Tank (one to a stack) keeps it as item data
  const ct = new ItemStack("nookworks:copper_tank", 1);
  keepIn(ct, JSON.stringify({ tanks: { main: { f: "water", n: 16000 } }, fe: 0 }));
  t.eq(JSON.parse(keptIn(ct)).tanks.main.n, 16000, "copper tank");
});

test("liquids_duct_joins", async (t) => {
  const duct = put(t, 5, 3, 5, "nookworks:duct");
  const at = (x, y, z, id, states) => put(t, x, y, z, id, states);
  t.check(ductJoins(duct, "east", at(6, 3, 5, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "east" })), "a fan's back");
  t.check(!ductJoins(duct, "east", at(6, 3, 5, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "west" })), "not a fan's front");
  t.check(!ductJoins(duct, "east", at(6, 3, 5, "nookworks:ventilation_fan", { "minecraft:cardinal_direction": "north" })), "nor its side");
  t.check(ductJoins(duct, "down", at(5, 2, 5, "nookworks:range_hood")), "the collar of a hood under it");
  t.check(!ductJoins(duct, "west", at(4, 3, 5, "nookworks:range_hood")), "a hood beside it: no");
  t.check(ductJoins(duct, "up", at(5, 4, 5, "nookworks:brick_flue")), "a flue's bottom");
  t.check(!ductJoins(duct, "south", at(5, 3, 6, "nookworks:brick_flue")), "a flue's walled side: no");
  t.check(ductJoins(duct, "north", at(5, 3, 4, "nookworks:chimney")), "a chimney's side");
  t.check(ductJoins(duct, "west", at(4, 3, 5, "nookworks:duct")), "a duct");
  t.check(!ductJoins(duct, "west", at(4, 3, 5, "minecraft:stone")), "anything else: no");
  // the chimney: a collar toward the duct, none toward a chimney beside it; its top under a flue goes
  const ch = t.block(5, 3, 4);
  at(6, 3, 4, "nookworks:chimney");
  refresh(ch);
  t.eq([st(ch, "south"), st(ch, "east")], [true, false], "collar toward the duct only");
  at(5, 4, 4, "nookworks:brick_flue");
  refresh(ch);
  t.eq(st(ch, "top"), false, "a flue on it: no pot");
  refresh(duct);
  t.eq(["north", "east", "south", "west", "up", "down"].map((s) => st(t.block(5, 3, 5), s)), [true, false, false, false, true, true], "the duct's arms");
});

test("liquids_oil_press_fills_cauldron", async (t) => {
  const p = put(t, 0, 1, 0, "nookworks:oil_press");
  put(t, 1, 1, 0, "minecraft:cauldron");
  const up = put(t, 0, 2, 0, "nookworks:copper_tank");
  data(p).tanks.oil = { f: "vegetable_oil", n: 1500 };
  t.tick(0, 1, 0);
  t.eq([t.block(1, 1, 0).typeId, data(p).tanks.oil.n], ["nookworks:vegetable_oil_cauldron", 500], "a whole bucket into the cauldron");
  t.eq(tank(up).n, 0, "nothing goes up");
});

test("liquids_cauldron_drops", async (t) => {
  const survival = { getGameMode: () => GameMode.Survival };
  const creative = { getGameMode: () => GameMode.Creative };
  t.check(dropsCauldron(survival, new ItemStack("minecraft:iron_pickaxe", 1)), "mined with a pickaxe: a cauldron");
  t.check(!dropsCauldron(survival, new ItemStack("minecraft:iron_shovel", 1)) && !dropsCauldron(survival, undefined), "by hand: nothing");
  t.check(!dropsCauldron(creative, new ItemStack("minecraft:iron_pickaxe", 1)), "creative: nothing");
  t.check(dropsCauldron(undefined, undefined), "blown up: a cauldron");
});

test("liquids_wood_vinegar_wears_off", async (t) => {
  t.set(0, 0, 0, "minecraft:farmland");
  const k = chunkKey(t.dim, t.at(0, 0, 0));
  const p = t.at(0, 0, 0);
  world.setDynamicProperty(k, JSON.stringify({ [`${p.x},${p.y},${p.z}`]: 1 }));
  t.check(!isTreated(t.block(0, 0, 0)), "three days gone");
  await sleep(2);
  t.eq(world.getDynamicProperty(k), undefined, "a chunk all worn off is let go of");
});

test("liquids_pad_pulls_orbs", async (t) => {
  const pad = put(t, 0, 0, 0, "nookworks:absorption_pad");
  const at = (x, y, z) => { const a = t.at(x, y, z); return { x: a.x + 0.5, y: a.y + 0.2, z: a.z + 0.5 }; };
  const near = t.dim.spawnEntity("minecraft:xp_orb", at(4, 0, 0));
  const far = t.dim.spawnEntity("minecraft:xp_orb", at(9, 0, 0));
  t.tick(0, 0, 0);
  t.eq(tank(pad).n, 0, "pulled first, not taken from afar");
  let n = 0;
  for (let i = 0; i < 40 && tank(pad).n < 20; i++) {
    await sleep(5);
    t.tick(0, 0, 0);
    n++;
  }
  t.check(tank(pad).n >= 20 && !near.isValid, `the near orb pulled in and swallowed (${n} rounds)`);
  t.check(far.isValid, "one beyond its reach left lying");
});

test("liquids_pad_spills_when_broken", async (t) => {
  const pad = put(t, 3, 0, 3, "nookworks:absorption_pad");
  tank(pad).f = "experience";
  tank(pad).n = 210;
  store.save(pad);
  handlers.get("nookworks:absorption_pad").broken({ block: pad, dim: t.dim });
  const n = t.dim.getEntities({ type: "minecraft:xp_orb", location: pad.center(), maxDistance: 2 }).length;
  t.eq(n, 10, "what it held, as orbs (a point each 20 mB)");
});
