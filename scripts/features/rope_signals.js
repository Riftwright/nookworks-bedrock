// Lights hung on rope lines switched by a signal at a post (Java rope/RopeSignals, RopeKnotEntity.checkSignal): as a
// signal comes to a post (its own neighbours, or the block a Hook or bracket is fixed to) the Filament Bulbs and lanterns
// hung on the lines tied at it go on, and off as it goes; only as it changes, so a hand switches them between. Each
// post switches only the lines tied at it. Four or more lit at once: the quest lit_line for players within 16.
import { world, system } from "@minecraft/server";
import { DIRS, OPPOSITE, add, blockAt, safe, state, posKey } from "../lib/util.js";
import { signalIn } from "./redstone.js";
import { LIGHTS, pointAt, setLight } from "./rope.js";
import { questNear } from "../lib/moments.js";

export const LIT_LINE = 4;
const LOOK = 4; // ticks between looks (Java: a few times a second)

/** The block a Hook or a wall bracket's brace is fixed to; null for a post that stands by itself. */
function fixedTo(post) {
  const back = () => DIRS[OPPOSITE[state(post, "minecraft:cardinal_direction") ?? "north"]];
  let to = null;
  if (post.typeId === "nookworks:hook") {
    const face = state(post, "face");
    to = face === "ceiling" ? DIRS.up : face === "floor" ? DIRS.down : back();
  } else if (/_support$/.test(post.typeId) && state(post, "shape") === "bracket") to = back();
  return to && blockAt(post.dimension, add(post.location, to));
}
/** Whether a post takes a signal: its own neighbours, or the wall or ceiling a Hook or a bracket is fixed to. */
export function postPowered(post) {
  if (signalIn(post) > 0) return true;
  const fixed = fixedTo(post);
  return !!fixed && signalIn(fixed) > 0;
}

const endsOf = (span) => {
  try {
    return JSON.parse(span.getDynamicProperty("ends") ?? "[]");
  } catch {
    return [];
  }
};
const tiedAt = (span, p) => endsOf(span).some((e) => Math.floor(e.x) === p.x && Math.floor(e.y) === p.y && Math.floor(e.z) === p.z);

/** Every light hung on a line tied at the post at `p` switched on or off; how many changed. */
export function switchLines(dim, p, on) {
  let changed = 0;
  for (const span of dim.getEntities({ families: ["nookworks_span"], location: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }, maxDistance: 20 })) {
    if (span.getDynamicProperty("belt") || !tiedAt(span, p)) continue;
    const hung = JSON.parse(span.getDynamicProperty("hung") ?? "[]");
    let dirty = false;
    for (const h of hung) {
      if (!LIGHTS.test(h.id) || (h.lit ?? true) === on) continue;
      h.lit = on;
      setLight(dim, pointAt(span, h.t), on);
      changed++;
      dirty = true;
    }
    if (dirty) span.setDynamicProperty("hung", JSON.stringify(hung));
  }
  if (on && changed >= LIT_LINE) questNear(dim, p, 16, "lit_line"); // a lit street: a line of lights lit by one lever
  return changed;
}

const known = new Map(); // post key -> whether it took a signal when last looked at
system.runInterval(
  safe(() => {
    const seen = new Set();
    for (const dim of ["overworld", "nether", "the_end"].map((d) => world.getDimension(d))) {
      const posts = new Map();
      for (const span of dim.getEntities({ families: ["nookworks_span"] })) {
        if (span.getDynamicProperty("belt")) continue;
        for (const e of endsOf(span)) {
          const p = { x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) };
          posts.set(posKey(dim, p), p);
        }
      }
      for (const [k, p] of posts) {
        const post = blockAt(dim, p);
        if (!post) continue;
        seen.add(k);
        const now = postPowered(post);
        const was = known.get(k);
        known.set(k, now);
        // first looked at: taken as it stands, nothing switched
        if (was !== undefined && was !== now) switchLines(dim, p, now);
      }
    }
    for (const k of known.keys()) if (!seen.has(k)) known.delete(k); // posts untied or out of reach: not kept forever
  }, "rope signals"),
  LOOK
);
