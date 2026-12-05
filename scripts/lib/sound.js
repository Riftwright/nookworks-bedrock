// Sounds by their Java event name ("block.crusher.run"): the mod's own recordings (RP sounds/nookworks, made by
// tools/convert_sounds.py) or, for an event that only borrows a vanilla sound, Bedrock's nearest one.
//
//   play(block, "block.machine.stop")                 // heard by everyone near, from the block (Java playSound(null..))
//   play(dim, loc, "block.plate.clink", { volume, pitch })
//   playTo(player, "item.magnet.switch", { pitch })   // only that player hears it
//   machineSound(block, "block.crusher.run")          // call on EVERY beat (10 ticks) while the machine works: it
//                                                     // sounds now and then as Java's animateTick does (about one
//                                                     // phrase per machine in 28 s), each player at their own
//                                                     // volume and frequency, at most 3 starts per player a second
//   loopSound(block, "block.motor.run")               // call on every beat while it runs: Motor hum, Drive Wheel,
//                                                     // tap pouring; the nearest few per player, re-started end to end
//   stopCue(block)                                    // a machine stopped for a reason to see to (players who keep
//                                                     // the stop cue on hear it)
import { world, system } from "@minecraft/server";
import { DATA } from "../generated/data.js";

const RANGE = 16;
const TICK = 10;

function resolve(event) {
  return DATA.sounds?.[event] ?? null;
}

/** play(block, event, opts) or play(dim, location, event, opts); opts: volume, pitch (Java's call values), player */
export function play(a, b, c, d) {
  let dim, loc, event, opts;
  if (typeof b === "string") {
    dim = a.dimension;
    loc = a.center ? a.center() : a.location;
    event = b;
    opts = c ?? {};
  } else {
    dim = a;
    loc = b;
    event = c;
    opts = d ?? {};
  }
  const s = resolve(event);
  if (!s) return;
  const [name, v, p] = s;
  try {
    if (opts.player) opts.player.playSound(name, { location: loc, volume: (opts.volume ?? 1) * v, pitch: (opts.pitch ?? 1) * p });
    else dim.playSound(name, loc, { volume: (opts.volume ?? 1) * v, pitch: (opts.pitch ?? 1) * p });
  } catch {}
}

/** A sound only the player hears (Java's playSound to one player: the Building Wand's click, the Magnet's switch). */
export function playTo(player, event, opts = {}) {
  play(player.dimension, player.location, event, { ...opts, player });
}

/** Java's usual random pitch, lo..hi. */
export const vary = (lo = 0.9, hi = 1.1) => lo + Math.random() * (hi - lo);

// ---- each player's own settings (Java's client config): work sounds' volume 0..1 (machineSoundVolume/100) and how
// often 0.25..2 (machineSoundFrequency/100), the stop cue on or off (machineStopCue)
const DEF = { volume: 1, often: 1, stop: true };
const prefCache = new Map();
export function soundPrefs(player) {
  const c = prefCache.get(player.id);
  if (c) return c;
  let p;
  try {
    p = { ...DEF, ...JSON.parse(player.getDynamicProperty("sound") ?? "{}") };
  } catch {
    p = { ...DEF };
  }
  prefCache.set(player.id, p);
  return p;
}
export function setSoundPrefs(player, prefs) {
  const p = {
    volume: Math.max(0, Math.min(1, Number(prefs.volume ?? 1))),
    often: Math.max(0.25, Math.min(2, Number(prefs.often ?? 1))),
    stop: prefs.stop !== false,
  };
  player.setDynamicProperty("sound", JSON.stringify(p));
  prefCache.set(player.id, p);
}
world.afterEvents.playerLeave.subscribe((e) => prefCache.delete(e.playerId));

// ---- work sounds now and then (Java MachineBlock.soundNowAndThen + WorkSounds.mayStart)
// Java rolls 0.1 x frequency on each client animateTick visit; the author measured about one phrase per machine every
// 25-30 s. A beat is 10 ticks: 10 / (20 * 28).
export const WORK_CHANCE = TICK / (20 * 28);
const starts = new Map(); // player id -> ticks of the last starts
function mayStart(player, now) {
  const list = (starts.get(player.id) ?? []).filter((t) => now - t < 20);
  if (list.length >= 3) {
    starts.set(player.id, list);
    return false;
  }
  list.push(now);
  starts.set(player.id, list);
  return true;
}

/** opts: rate (x the usual chance: the Ventilation Fan's 1/24 against 1/10 is 0.42), steady (pitch 1), volume, chance
 * (a fixed chance per beat instead, before the player's frequency). Returns whether anyone heard it. */
export function machineSound(block, event, opts = {}) {
  const s = resolve(event);
  if (!s) return false;
  const now = system.currentTick;
  const loc = block.center();
  const base = opts.chance ?? WORK_CHANCE * (opts.rate ?? 1);
  let any = false;
  for (const p of block.dimension.getPlayers({ location: loc, maxDistance: RANGE })) {
    const pr = soundPrefs(p);
    if (pr.volume <= 0 || Math.random() >= base * pr.often || !mayStart(p, now)) continue;
    try {
      p.playSound(s[0], { location: loc, volume: s[1] * pr.volume * (opts.volume ?? 1), pitch: s[2] * (opts.steady ? 1 : vary()) });
      any = true;
    } catch {}
  }
  return any;
}

// ---- loops (Java's client MotorHum, WheelClatter, TapStream): no stopping or fading a sound from a script, so the
// file is started again as it ends while the block keeps calling; the nearest MAX per player; quiet once not called.
const LOOPS = {
  "block.motor.run": { len: 60, max: 4, reach: 20 },
  "block.drive_wheel.turn": { len: 42, max: 2, reach: 16 },
  "block.kitchen_tap.pour": { len: 48, max: 4, reach: 16 },
};
const playing = new Map(); // player id -> Map(key -> {next, seen, dist})

/** opts: volume (x the player's own), pitch (the tap's liquid). Call every beat while it runs. */
export function loopSound(block, event, opts = {}) {
  const s = resolve(event);
  if (!s) return;
  const spec = LOOPS[event] ?? { len: 40, max: 4, reach: 16 };
  const now = system.currentTick;
  const loc = block.center();
  const key = `${event}|${block.dimension.id}|${block.location.x},${block.location.y},${block.location.z}`;
  for (const p of block.dimension.getPlayers({ location: loc, maxDistance: spec.reach })) {
    const pr = soundPrefs(p);
    if (pr.volume <= 0) continue;
    let mine = playing.get(p.id);
    if (!mine) playing.set(p.id, (mine = new Map()));
    for (const [k, l] of mine) if (now - l.seen > TICK * 2) mine.delete(k);
    const pl = p.location;
    const dist = Math.hypot(pl.x - loc.x, pl.y - loc.y, pl.z - loc.z);
    let l = mine.get(key);
    if (!l) {
      const same = [...mine.entries()].filter(([k]) => k.startsWith(event + "|"));
      if (same.length >= spec.max) {
        const far = same.reduce((a, b) => (b[1].dist > a[1].dist ? b : a));
        if (far[1].dist <= dist) continue;
        mine.delete(far[0]);
      }
      mine.set(key, (l = { next: now, seen: now, dist }));
    }
    l.seen = now;
    l.dist = dist;
    if (l.next > now + TICK) continue;
    const wait = Math.max(0, l.next - now);
    l.next = Math.max(l.next, now) + spec.len;
    const vol = s[1] * pr.volume * (opts.volume ?? 1), pitch = s[2] * (opts.pitch ?? 1);
    const go = () => {
      try {
        if (p.isValid) p.playSound(s[0], { location: loc, volume: vol, pitch });
      } catch {}
    };
    if (wait) system.runTimeout(go, wait);
    else go();
  }
}

/** Java MachineAlerts' cue: block.machine.stop at 1.0/1.0 to everyone near who keeps the stop cue on. */
export function stopCue(block) {
  const s = resolve("block.machine.stop");
  if (!s) return;
  const loc = block.center();
  for (const p of block.dimension.getPlayers({ location: loc, maxDistance: RANGE })) {
    if (!soundPrefs(p).stop) continue;
    try {
      p.playSound(s[0], { location: loc, volume: s[1], pitch: s[2] });
    } catch {}
  }
}

export { world };
