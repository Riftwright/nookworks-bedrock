// The advancements Java awards from vanilla triggers (inventory_changed, consume_item, started_riding), the owners of
// machines (for First Spark and Round and Round), what was kept for an owner away, and /nookworks:moments.
// The ones the mod awards itself are called where they happen (lib/moments.js moment()).
import * as mc from "@minecraft/server";
const { world, system, EquipmentSlot } = mc;
import { moment, momentOwner, hasMoment, openMoments, setOwner, clearOwner, settleMoments } from "../lib/moments.js";
import { onAnyPlace, onAnyBreak } from "../lib/blocks.js";
import { holders } from "../lib/energy.js";
import { machines } from "../lib/machine.js";
import { tagItems } from "../lib/ids.js";
import { safe } from "../lib/util.js";

// inventory_changed: an item anywhere in the inventory, armour or off hand
const ROOT = new Set(["minecraft:crafting_table", "nookworks:rope", "nookworks:sconce", "nookworks:crate", "nookworks:sifter", "nookworks:stone_hammer"]);
const HAVE = {
  "nookworks:dried_fish": "dried_fish",
  "nookworks:rare_seed": "rare_seed",
  "nookworks:dawnwood_log": "dawnwood",
  "nookworks:vegetable_oil_bottle": "oil_press",
  "nookworks:vegetable_oil_bucket": "oil_press",
  "nookworks:experience_bucket": "experience",
  "minecraft:cinnabar": "cinnabar",
  "nookworks:mercury_bucket": "mercury",
  "nookworks:velarium_nugget": "velarium_nugget",
  "nookworks:tempered_velarium_ingot": "tempered",
};
const ARMOUR = /^nookworks:velarium_(helmet|chestplate|leggings|boots)$/;
const ALL = ["root", ...new Set(Object.values(HAVE)), "velarium_gear"];

function isRootItem(s) {
  if (ROOT.has(s.typeId) || tagItems("block:minecraft:logs").has(s.typeId)) return true;
  try {
    return s.hasTag("minecraft:logs");
  } catch {
    return false;
  }
}

/** Java's inventory_changed criteria for one player's inventory now (tests call it). */
export function lookAtInventory(player) {
  if (ALL.every((id) => hasMoment(player, id))) return;
  const stacks = [];
  const inv = player.getComponent("minecraft:inventory")?.container;
  if (inv) for (let i = 0; i < inv.size; i++) stacks.push(inv.getItem(i));
  const eq = player.getComponent("minecraft:equippable");
  if (eq)
    for (const slot of [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet, EquipmentSlot.Offhand]) {
      const s = eq.getEquipment(slot);
      stacks.push(s);
      if (s && slot !== EquipmentSlot.Offhand && ARMOUR.test(s.typeId)) moment(player, "velarium_gear");
    }
  for (const s of stacks) {
    if (!s) continue;
    if (isRootItem(s)) moment(player, "root");
    const m = HAVE[s.typeId];
    if (m) moment(player, m);
  }
}

let turn = 0;
system.runInterval(
  safe(() => {
    turn++;
    for (const p of world.getAllPlayers()) {
      // started_riding a seat (any chair, stool or bench)
      if (!hasMoment(p, "seat") && p.getComponent("minecraft:riding")?.entityRidingOn?.typeId === "nookworks:seat") moment(p, "seat");
      if (turn % 2 === 0) lookAtInventory(p);
    }
  }, "moments"),
  10
);

// consume_item in #nookworks:home_cooking
world.afterEvents.itemCompleteUse.subscribe(
  safe((e) => {
    if (e.source?.typeId === "minecraft:player" && e.itemStack && tagItems("nookworks:home_cooking").has(e.itemStack.typeId)) moment(e.source, "meal");
  }, "meal moment")
);

// owners: whoever set a powered machine or a Motor down (Java DrawRights)
const owned = (typeId) => typeId === "nookworks:motor" || !!holders.get(typeId);
onAnyPlace(({ block, player }) => {
  if (player && block.typeId.startsWith("nookworks:") && owned(block.typeId)) setOwner(block, player);
});
onAnyBreak(({ block, dim, perm, typeId }) => {
  if (!typeId || !owned(typeId)) return;
  clearOwner(dim, block.location);
  let upper = false;
  try {
    upper = perm?.getState("nookworks:half") === "upper";
  } catch {}
  if (upper) clearOwner(dim, { x: block.location.x, y: block.location.y - 1, z: block.location.z }); // the Recycler's body goes too
});
world.afterEvents.blockExplode.subscribe(
  safe((e) => {
    const t = e.explodedBlockPermutation.type.id;
    if (t.startsWith("nookworks:") && owned(t)) clearOwner(e.dimension, e.block.location); // a blast took it: no owner left behind
  }, "owner blast")
);

// First Spark: a machine that runs on FE finished a job (Java MachineJobs.done(..., powered)): more in its outputs
// or its output tanks after its work than before. Each machine's work is wrapped once all are defined.
export function madeCount(spec, d) {
  let n = 0;
  for (const i of spec.outputs ?? []) n += d.slots?.[i]?.n ?? 0;
  for (const [t, ts] of Object.entries(spec.tanks ?? {})) if (ts.gives) n += d.tanks?.[t]?.n ?? 0;
  return n;
}
system.run(() => {
  for (const spec of machines.values()) {
    if (!spec.energy?.in || spec.energy.out || typeof spec.work !== "function" || spec.typeId === "nookworks:motor") continue;
    const work = spec.work;
    spec.work = function (ctx) {
      const before = madeCount(spec, ctx.d);
      const status = work.call(this, ctx);
      if (madeCount(spec, ctx.d) > before) momentOwner(ctx.block, "generator");
      return status;
    };
  }
});

world.afterEvents.playerSpawn.subscribe(
  safe((e) => {
    if (e.initialSpawn) settleMoments(e.player);
  }, "settle moments")
);

system.afterEvents.scriptEventReceive.subscribe(
  safe((e) => {
    if (e.id === "nookworks:moments" && e.sourceEntity?.typeId === "minecraft:player") openMoments(e.sourceEntity);
  }, "moments event")
);

system.beforeEvents.startup.subscribe((ev) => {
  try {
    ev.customCommandRegistry.registerCommand(
      { name: "nookworks:moments", description: "nookworks.bedrock.moments", permissionLevel: mc.CommandPermissionLevel?.Any ?? 0 },
      (origin) => {
        const p = origin.sourceEntity;
        if (p?.typeId === "minecraft:player") system.run(() => openMoments(p));
        return { status: mc.CustomCommandStatus?.Success ?? 0 };
      }
    );
  } catch (e) {
    console.warn("[nookworks] custom command nookworks:moments unavailable: " + e);
  }
});
