// Hub Stone, Nested Timer and Dice (Java block/HubStoneBlock, NestedTimerBlock(Entity), DiceBlock, item/DiceItem).
// Output goes through minecraft:redstone_producer, set by state in the block JSON (tools/behaviors.py REDSTONE_WHEN,
// tools/convert_blocks.py).
import { world, system, GameMode } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { onBlock } from "../lib/blocks.js";
import * as store from "../lib/store.js";
import { DIRS, OPPOSITE, HORIZONTAL, add, blockAt, tr, actionbar, safe, setStates, state, later, randInt } from "../lib/util.js";
import { play, vary } from "../lib/sound.js";
import { questNear } from "../lib/moments.js";

const TICK = 10;

// ---- Hub Stone: the strongest signal round it, out to all six sides. A Hub Stone beside it counts one less, and so
// does redstone dust (it passes on one less, as to other dust; else dust and stone keep each other lit). The script
// looks every 2 ticks (tools/behaviors.py TICK_EVERY), so a line passes a signal on in 2 ticks a stone.
const HUB = "nookworks:hub_stone";
// Bedrock's getRedstonePower() of a plain block is any power beside it, our own output included; Java reads such a
// block only for what is set against it powering it (a lever on it, a repeater into it: its strong signal)
const SOURCE = /lever|button|redstone_torch|repeater|comparator|observer|daylight_detector|redstone_block|target|tripwire_hook|pressure_plate|lightning_rod|sculk_sensor|trapped_chest|lectern|nested_timer|machine_bell/;
const STRONG = /lever|button|redstone_torch|repeater|comparator|observer|nested_timer|pressure_plate/;
const powerOf = (b) => {
  try {
    return b.getRedstonePower() ?? 0;
  } catch {
    return 0;
  }
};
const at = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
/** The signal block n gives the block at `self` (Java level.getSignal(n, dir)). */
export function signalFrom(n, self) {
  if (!n || n.isAir) return 0;
  if (n.typeId === HUB) return state(n, "power") ?? 0;
  if (n.typeId === "minecraft:redstone_wire" || SOURCE.test(n.typeId)) return powerOf(n);
  let v = 0;
  for (const e of Object.values(DIRS)) {
    const m = blockAt(n.dimension, add(n.location, e));
    if (m && !at(m.location, self) && STRONG.test(m.typeId)) v = Math.max(v, powerOf(m));
  }
  return v;
}
/** The strongest signal into a block from its six sides (Java hasNeighborSignal / getBestNeighborSignal). */
export function signalIn(block) {
  let p = 0;
  for (const d of Object.values(DIRS)) p = Math.max(p, signalFrom(blockAt(block.dimension, add(block.location, d)), block.location));
  return p;
}
/** A Hub Stone's power: the strongest signal round it, a Hub Stone or dust beside it one less. */
export function hubPower(block) {
  let p = 0;
  for (const d of Object.values(DIRS)) {
    const n = blockAt(block.dimension, add(block.location, d));
    const v = signalFrom(n, block.location);
    p = Math.max(p, n?.typeId === HUB || n?.typeId === "minecraft:redstone_wire" ? v - 1 : v);
  }
  return Math.max(0, Math.min(15, p));
}
onBlock("hub_stone", {
  tick: ({ block }) => setStates(block, { power: hubPower(block) }),
  place: ({ block }) => setStates(block, { power: hubPower(block) }),
});

// ---- Nested Timer: every `interval` ticks a round starts: `pulses` pulses of 2 ticks, `gap` apart, out of its front
// only; pulses that would fall past the round are not sent. A signal into its back or sides holds it: the count runs
// on but nothing is sent, and a round that starts while held sends none of its pulses (the rhythm is kept).
export const INTERVALS = [10, 20, 40, 60, 100, 200, 300, 400, 600, 900, 1200, 2400, 3600, 6000, 12000, 18000, 24000, 36000, 48000, 54000, 72000];
export const GAPS = [10, 20, 40, 60, 100, 200, 300, 400, 600, 900, 1200];
const PULSE = 2;
const TIMER = "nookworks:nested_timer";
/** The step of `values` nearest to `ticks` (Java NestedTimerBlockEntity.step). */
const step = (values, ticks) => values.reduce((best, v, i) => (Math.abs(v - ticks) < Math.abs(values[best] - ticks) ? i : best), 0);
const bars = (ticks) => [20, 40, 100, 600, 6000].filter((x) => ticks >= x).length;

export function timerData(block) {
  const d = store.get(block, () => ({ v: 2, interval: 20, pulses: 1, gap: 20, elapsed: 0, fired: false }));
  if (d.v !== 2) {
    // saved by the port before 1.11: the settings were list positions, the count `t`
    Object.assign(d, { v: 2, interval: INTERVALS[d.interval] ?? 20, gap: GAPS[d.gap] ?? 20, elapsed: d.t ?? 0, fired: true });
    delete d.t;
  }
  return d;
}

/** Its front, where the pulse goes: away from whoever set it down (Java FACING.getOpposite()). */
export function timerFront(block) {
  return OPPOSITE[state(block, "minecraft:cardinal_direction") ?? "north"];
}

/** Held while anything powers its back or sides. */
export function timerHeld(block) {
  const out = timerFront(block);
  for (const side of HORIZONTAL) {
    if (side === out) continue;
    if (signalFrom(blockAt(block.dimension, add(block.location, DIRS[side])), block.location) > 0) return true;
  }
  return false;
}

function pulse(block, d) {
  d.offAt = system.currentTick + PULSE;
  setStates(block, { powered: true });
  play(block, "block.nested_timer.tick", { volume: 0.2, pitch: 1.4 });
  const dim = block.dimension, pos = block.location;
  later(PULSE, () => {
    const b = blockAt(dim, pos);
    if (b?.typeId === TIMER) setStates(b, { powered: false });
  });
}

/** One beat (TICK game ticks) of the count. */
export function timerBeat(block) {
  const d = timerData(block);
  // on with no pulse running (saved mid-pulse, set from outside): let go, or the next rising edge is swallowed
  if (state(block, "powered") && !(d.offAt > system.currentTick)) setStates(block, { powered: false });
  d.elapsed += TICK;
  if (d.elapsed >= d.interval) {
    d.elapsed = 0;
    d.fired = !timerHeld(block);
    if (d.fired) pulse(block, d);
  } else if (d.fired && d.elapsed % d.gap === 0 && d.elapsed / d.gap < d.pulses && !timerHeld(block)) pulse(block, d);
  setStates(block, { interval: bars(d.interval) });
  store.save(block);
}

/** "0.5 s", "12 s", "3 min", "1 min 30 s" */
export function timeText(ticks) {
  const k = "gui.nookworks.nested_timer.";
  if (ticks < 1200) return tr(k + "seconds", String(Math.round((ticks / 20) * 100) / 100));
  const s = Math.floor(ticks / 20);
  return s % 60 === 0 ? tr(k + "minutes", s / 60) : tr(k + "minutes_seconds", Math.floor(s / 60), s % 60);
}

export function setTimer(block, interval, pulses, gap) {
  const d = timerData(block);
  d.interval = INTERVALS[step(INTERVALS, interval)];
  d.elapsed = Math.min(d.elapsed, d.interval - TICK); // the count kept, inside the new round
  d.pulses = Math.max(1, Math.min(10, pulses));
  d.gap = GAPS[step(GAPS, gap)];
  setStates(block, { interval: bars(d.interval) });
  store.save(block);
}

function readout(block) {
  const d = timerData(block);
  const line = d.pulses > 1 ? tr("nookworks.nested_timer.readout", timeText(d.interval), d.pulses, timeText(d.gap)) : tr("nookworks.nested_timer.readout.one", timeText(d.interval));
  return timerHeld(block) ? { rawtext: [line, { text: "  §7" }, tr("gui.nookworks.nested_timer.status.held")] } : { rawtext: [line] };
}

const mayBuild = (player) => {
  try {
    const m = player.getGameMode();
    return m !== GameMode.Adventure && m !== GameMode.Spectator;
  } catch {
    return true;
  }
};

onBlock("nested_timer", {
  interact: ({ block, player }) =>
    system.run(() => {
      if (!mayBuild(player)) return actionbar(player, tr("message.nookworks.nested_timer.may_not_build"));
      timerForm(block, player);
    }),
  tick: ({ block }) => timerBeat(block),
});

async function timerForm(block, player) {
  const d = timerData(block);
  const held = timerHeld(block);
  const f = new ModalFormData()
    .title({ rawtext: [tr("block.nookworks.nested_timer")] })
    .dropdown({ rawtext: [tr("gui.nookworks.nested_timer.interval")] }, INTERVALS.map((t) => ({ rawtext: [timeText(t)] })), { defaultValueIndex: step(INTERVALS, d.interval) })
    .slider({ rawtext: [tr("gui.nookworks.nested_timer.pulses")] }, 1, 10, { valueStep: 1, defaultValue: d.pulses })
    .dropdown(
      { rawtext: [tr("gui.nookworks.nested_timer.gap"), { text: held ? "\n§7" : "" }, held ? tr("gui.nookworks.nested_timer.status.held") : { text: "" }] },
      GAPS.map((t) => ({ rawtext: [timeText(t)] })),
      { defaultValueIndex: step(GAPS, d.gap) }
    );
  const r = await f.show(player);
  if (r.canceled || !r.formValues) return;
  if (!block.isValid || block.typeId !== TIMER) return;
  const [iv, n, gp] = r.formValues.map(Number);
  setTimer(block, INTERVALS[iv], n, GAPS[gp]);
  actionbar(player, readout(block));
}

// ---- Dice: a click, a rising signal (set at placement from what is round it) sets it rolling: it tumbles for about
// a second and comes to rest on a face, turned one of four ways (Java's tumble is a rigid-body run: here the faces
// flicker and clack as it goes). A die rolling keeps rolling. Rolled by a signal, the players near earn the quest.
const DIE = "nookworks:dice";
const rolling = new Set();
const dieKey = (b) => `${b.dimension.id}|${b.location.x},${b.location.y},${b.location.z}`;
export const isRolling = (block) => rolling.has(dieKey(block));

/** Sets the die rolling; `done(value)` once it rests. False if it was rolling already. */
export function rollDie(block, bySignal, done) {
  const key = dieKey(block);
  if (rolling.has(key)) return false;
  rolling.add(key);
  play(block, "block.dice.roll", { volume: 0.6, pitch: 1.6 });
  const dim = block.dimension, pos = { ...block.location };
  const steps = 8 + randInt(0, 6); // 2 ticks each: about a second
  let i = 0;
  const go = safe(() => {
    const b = blockAt(dim, pos);
    if (b?.typeId !== DIE) return void rolling.delete(key);
    i++;
    const last = i >= steps;
    setStates(b, { value: randInt(1, 6), turn: randInt(0, 3) });
    const impact = Math.max(0, (steps - i) / steps) * 4; // harder knocks first
    if (!last && Math.random() < 0.7) play(b, "block.dice.clack", { volume: Math.min(0.7, 0.15 + impact * 0.12), pitch: vary(1.4, 1.8) });
    if (!last) return void system.runTimeout(go, 2);
    rolling.delete(key);
    const v = state(b, "value") ?? 1;
    if (bySignal) questNear(dim, pos, 16, "dice_by_redstone");
    done?.(v);
  }, "dice roll");
  system.runTimeout(go, 2);
  return true;
}

onBlock("dice", {
  tick: ({ block }) => {
    const p = signalIn(block) > 0;
    const d = store.get(block, () => ({}));
    if (p === !!d.p) return;
    d.p = p;
    store.save(block);
    if (p) rollDie(block, true);
  },
  place: ({ block }) => {
    const d = store.get(block, () => ({}));
    d.p = signalIn(block) > 0;
    store.save(block);
  },
  interact: ({ block }) => rollDie(block, false),
});

// the Dice rolled in the hand: the number over the hotbar of everyone within 16 blocks, a second a roll at most
const lastRoll = new Map();
world.afterEvents.itemUse.subscribe(
  safe((e) => {
    if (e.itemStack?.typeId !== DIE) return;
    const p = e.source;
    if ((lastRoll.get(p.id) ?? -99) > system.currentTick - 20) return;
    lastRoll.set(p.id, system.currentTick);
    const v = randInt(1, 6);
    for (const near of p.dimension.getPlayers({ location: p.location, maxDistance: 16 })) actionbar(near, tr("nookworks.dice.rolled", p.name, v));
    play(p.dimension, p.location, "block.dice.roll", { volume: 0.7, pitch: 1.6 });
  }, "dice item")
);
