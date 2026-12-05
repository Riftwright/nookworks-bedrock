// Machine Bell (Java's MachineBellBlock): set on a machine (or any sturdy face), it rings when a machine beside it
// stops short of something for two seconds, and gives a redstone signal while it rings if its signal is switched on.
import { system } from "@minecraft/server";
import { onBlock } from "../lib/blocks.js";
import { machines, stoppedAt, clickedFace, lookHorizontal } from "../lib/machine.js";
import { DIRS, OPPOSITE, add, blockAt, posKey, state, setStates, tr, actionbar, isSolidBlock } from "../lib/util.js";
import { play } from "../lib/sound.js";

const BELL = "nookworks:machine_bell";
const SETTLE = 40; // Java's MachineAlerts.SETTLE
const since = new Map(); // bell key -> when it first saw a machine stopped
const clearing = new Set(); // bells let go at their next look

/** The direction from the bell to what holds it up. */
function supportDir(block) {
  const face = state(block, "face");
  if (face === "floor") return "down";
  if (face === "ceiling") return "up";
  return OPPOSITE[state(block, "minecraft:cardinal_direction") ?? "north"];
}
/** Java's canSurvive: a sturdy face, or a machine, behind it. */
function supported(block) {
  const s = blockAt(block.dimension, add(block.location, DIRS[supportDir(block)]));
  if (!s) return true; // not loaded: leave it be
  return machines.has(s.typeId) || isSolidBlock(s);
}
export function machineStopped(block) {
  for (const d of Object.values(DIRS)) {
    const n = blockAt(block.dimension, add(block.location, d));
    if (n && stoppedAt(n)) return true;
  }
  return false;
}

/** One look (every 10 ticks): POWERED once a machine beside it has been stopped for SETTLE ticks. */
export function bellLook(block, now = system.currentTick) {
  const k = posKey(block.dimension, block.location);
  const powered = !!state(block, "powered");
  let ring;
  if (machineStopped(block)) {
    clearing.delete(k);
    // found ringing with nothing noted (the world loaded again): it rang for this stop already, and rings on
    if (!since.has(k)) since.set(k, powered ? now - SETTLE : now);
    ring = now - since.get(k) >= SETTLE;
  } else if (powered && !clearing.has(k)) {
    clearing.add(k);
    ring = true; // let go at the next look: a machine just loaded may not have worked out its status yet
  } else {
    since.delete(k);
    clearing.delete(k);
    ring = false;
  }
  if (ring !== powered) {
    setStates(block, { powered: ring });
    if (ring) play(block, "block.machine_bell.ring", { volume: 1, pitch: 1 });
  }
  return ring;
}

function mayBuild(player) {
  try {
    const m = String(player.getGameMode()).toLowerCase();
    return m !== "adventure" && m !== "spectator";
  } catch {
    return true;
  }
}

onBlock("machine_bell", {
  tick: ({ block }) => {
    if (!supported(block)) {
      const { x, y, z } = block.location;
      block.dimension.runCommand(`setblock ${x} ${y} ${z} air destroy`);
      return;
    }
    bellLook(block);
  },
  // any hand: its signal on or off
  interact: ({ block, player }) => {
    if (!mayBuild(player)) return;
    const on = !state(block, "signal");
    setStates(block, { signal: on });
    play(block, "block.machine_bell.switch", { volume: 0.4, pitch: on ? 0.6 : 0.5 });
    actionbar(player, tr(on ? "message.nookworks.machine_bell.signal_on" : "message.nookworks.machine_bell.signal_off"));
  },
  // set down: on the face clicked; facing out from a wall, or the way the player looks on a floor or ceiling; no signal
  placedBy: ({ block, player }) => {
    const f = clickedFace(player) ?? "up";
    const face = f === "up" ? "floor" : f === "down" ? "ceiling" : "wall";
    const dir = face === "wall" ? f : lookHorizontal(player);
    try {
      block.setPermutation(block.permutation.withState("nookworks:face", face).withState("minecraft:cardinal_direction", dir)
        .withState("nookworks:signal", false).withState("nookworks:powered", false));
    } catch {}
    if (!supported(block)) {
      const { x, y, z } = block.location;
      block.dimension.runCommand(`setblock ${x} ${y} ${z} air destroy`);
    }
  },
  broken: ({ block }) => {
    const k = posKey(block.dimension, block.location);
    since.delete(k);
    clearing.delete(k);
  },
});
