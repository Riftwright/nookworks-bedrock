// Java's advancements (the "Nookworks" tab, data/nookworks/advancement/*.json) and the pack's quest advancements,
// kept as player tags: nw_moment_<id> and nw_quest_<name> (so command blocks can read them: @a[tag=nw_moment_seat]).
//
//   moment(player, "seat")                 // earned: chat line to all, a toast stand-in on the action bar, a sound
//   momentOwner(block, "generator")        // to whoever set the block down; kept for their next join if away
//   quest(player, "two_dishes"); questNear(dim, pos, 16, "tank_filled")
//   hasMoment(player, "seat"); openMoments(player)   // the tab as a list
import { world, system } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";

export const TAG = "nw_moment_";
export const QUEST_TAG = "nw_quest_";

// id, parent, icon (texture path), frame, hidden: Java's tree (tools/gen_advancements.py in the Java repo)
export const MOMENTS = [
  ["root", null, "textures/blocks/torch_on", "task"],
  ["seat", "root", "textures/blocks/planks_oak", "task"],
  ["rope", "root", "textures/nookworks/item/thin_rope", "task"],
  ["dried_fish", "rope", "textures/nookworks/item/dried_fish", "task"],
  ["poster", "root", "textures/nookworks/item/poster", "task"],
  ["rare_seed", "root", "textures/nookworks/item/rare_seed", "task"],
  ["dawnwood", "rare_seed", "textures/nookworks/block/dawnwood_log", "task"],
  ["meal", "root", "textures/nookworks/item/tonkatsu", "task"],
  ["hammer", "root", "textures/nookworks/item/iron_hammer", "task", true],
  ["lode_pearl", "root", "textures/nookworks/item/lode_pearl", "task"],
  ["oil_press", "root", "textures/nookworks/item_composite/vegetable_oil_bottle", "task"],
  ["motor", "oil_press", "textures/nookworks/block/motor_casing", "task"],
  ["generator", "root", "textures/nookworks/block/machine_chassis", "goal"],
  ["experience", "generator", "textures/nookworks/item_composite/experience_bucket", "task"],
  ["cinnabar", "generator", "textures/items/redstone_dust", "task"],
  ["mercury", "cinnabar", "textures/nookworks/item_composite/mercury_bucket", "task"],
  ["velarium_nugget", "mercury", "textures/nookworks/item/velarium_nugget", "goal"],
  ["tempered", "velarium_nugget", "textures/nookworks/item/tempered_velarium_ingot", "task"],
  ["velarium_gear", "tempered", "textures/nookworks/item/velarium_chestplate", "goal"],
  ["if_world", "mercury", "textures/nookworks/item/if_mirror", "goal"],
  ["mob_bottle", "root", "textures/nookworks/item_composite/mob_bottle", "task"],
  ["food_poisoning", "root", "textures/items/rotten_flesh", "task", true],
].map(([id, parent, icon, frame, hidden]) => ({ id, parent, icon, frame, hidden: !!hidden }));
const BY_ID = new Map(MOMENTS.map((m) => [m.id, m]));

const title = (id) => ({ translate: `advancements.nookworks.${id}.title` });
const desc = (id) => ({ translate: `advancements.nookworks.${id}.description` });

export function hasMoment(player, id) {
  try {
    return player.hasTag(TAG + id);
  } catch {
    return false;
  }
}

/** Awards a moment (once). The root makes no noise (Java: no toast, no chat line). Returns true if new. */
export function moment(player, id) {
  const m = BY_ID.get(id);
  if (!m || player?.typeId !== "minecraft:player" || !player.isValid) return false;
  if (hasMoment(player, id)) return false;
  try {
    if (!player.addTag(TAG + id)) return false;
  } catch {
    return false;
  }
  if (id !== "root") announce(player, m);
  return true;
}

function announce(player, m) {
  const goal = m.frame === "goal";
  const colour = goal ? "§5" : "§a";
  // chat, to everyone (vanilla's announceAdvancements): "X has made the advancement [Title]"
  try {
    world.sendMessage({
      rawtext: [{ translate: `nookworks.bedrock.moment.${m.frame}`, with: { rawtext: [{ text: player.name }, { rawtext: [{ text: `${colour}[` }, title(m.id), { text: `]§r` }] }] } }],
    });
  } catch {}
  // the toast: there is none to make, so its two lines on the action bar
  try {
    player.onScreenDisplay.setActionBar({
      rawtext: [{ text: goal ? "§d" : "§e" }, { translate: `nookworks.bedrock.moment.toast.${m.frame}` }, { text: "§r " }, title(m.id)],
    });
  } catch {}
  try {
    player.playSound(goal ? "random.levelup" : "random.toast", { volume: goal ? 0.6 : 1 });
  } catch {}
}

// ---- owners: Java awards a machine's deeds to whoever set it down (DrawRights), kept for them while they are away
const OWN = "own|";
const ownKey = (dim, p) => `${OWN}${dim.id ?? dim}|${p.x},${p.y},${p.z}`;

export function setOwner(block, player) {
  try {
    world.setDynamicProperty(ownKey(block.dimension, block.location), player.id);
  } catch {}
}
export function clearOwner(dim, pos) {
  try {
    world.setDynamicProperty(ownKey(dim, pos), undefined);
  } catch {}
}
export function ownerOf(block) {
  try {
    return world.getDynamicProperty(ownKey(block.dimension, block.location));
  } catch {
    return undefined;
  }
}

/** To the block's owner: online now, or kept until they next join. Nothing for a block of no known owner. */
export function momentOwner(block, id) {
  const owner = ownerOf(block);
  if (!owner) return false;
  const p = world.getAllPlayers().find((pl) => pl.id === owner);
  if (p) return moment(p, id);
  const pending = JSON.parse(world.getDynamicProperty("pendingMoments") ?? "{}");
  const list = (pending[owner] ??= []);
  if (list.includes(id)) return false;
  list.push(id);
  world.setDynamicProperty("pendingMoments", JSON.stringify(pending));
  return false;
}

/** What was kept for a player while away, given now (Java OwnerCredits.settle at login). */
export function settleMoments(player) {
  const pending = JSON.parse(world.getDynamicProperty("pendingMoments") ?? "{}");
  const list = pending[player.id];
  if (!list) return;
  delete pending[player.id];
  world.setDynamicProperty("pendingMoments", JSON.stringify(pending));
  for (const id of list) moment(player, id);
}

// ---- quest advancements (no display): a tag only
export function quest(player, name) {
  try {
    if (player?.typeId === "minecraft:player") player.addTag(QUEST_TAG + name);
  } catch {}
}
/** To every player (not a spectator) within range of the place: a deed a contraption did, for whoever saw it. */
export function questNear(dim, pos, range, name) {
  const at = { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 };
  for (const p of dim.getPlayers({ location: at, maxDistance: range })) {
    try {
      if (p.getGameMode?.() === "Spectator" || p.getGameMode?.() === "spectator") continue;
    } catch {}
    quest(p, name);
  }
}

// ---- the tab, as a list: vanilla's visibility (AdvancementVisibilityEvaluator): earned, or a parent or grandparent
// earned; hidden ones only once earned; one with an earned descendant shows too
export function visibleMoments(isDone) {
  const kids = new Map();
  for (const m of MOMENTS) if (m.parent) kids.set(m.parent, [...(kids.get(m.parent) ?? []), m]);
  const out = new Set();
  const walk = (m, up) => {
    const done = isDone(m.id);
    const rule = done ? "show" : m.hidden ? "hide" : "none";
    const stack = [rule, ...up];
    let anyDone = done;
    for (const c of kids.get(m.id) ?? []) anyDone = walk(c, stack) || anyDone;
    let vis = anyDone;
    if (!vis)
      for (const r of stack.slice(0, 3)) {
        if (r === "show") {
          vis = true;
          break;
        }
        if (r === "hide") break;
      }
    if (vis) out.add(m.id);
    return anyDone;
  };
  walk(BY_ID.get("root"), []);
  return out;
}

function depth(m) {
  let d = 0;
  for (let p = m.parent; p; p = BY_ID.get(p).parent) d++;
  return d;
}

/** In the tree's order, parent before children. */
function treeOrder() {
  const out = [];
  const add = (id) => {
    out.push(BY_ID.get(id));
    for (const m of MOMENTS) if (m.parent === id) add(m.id);
  };
  add("root");
  return out;
}

export async function openMoments(player) {
  const done = (id) => hasMoment(player, id);
  const vis = visibleMoments(done);
  const list = treeOrder().filter((m) => vis.has(m.id));
  const count = MOMENTS.filter((m) => done(m.id)).length;
  const f = new ActionFormData().title({ rawtext: [{ translate: "nookworks.bedrock.moments" }] });
  if (!list.length) f.body({ rawtext: [{ translate: "nookworks.bedrock.moments.empty" }] });
  else f.body({ rawtext: [{ text: `${count} / ${MOMENTS.length}` }] });
  for (const m of list) {
    const ok = done(m.id);
    const pad = "  ".repeat(depth(m));
    f.button({ rawtext: [{ text: pad + (ok ? (m.frame === "goal" ? "§5✔ " : "§2✔ ") : "§8") }, title(m.id)] }, m.icon);
  }
  const r = await f.show(player);
  if (r.canceled || r.selection === undefined || !list[r.selection]) return;
  const m = list[r.selection];
  const ok = done(m.id);
  const r2 = await new ActionFormData()
    .title({ rawtext: [title(m.id)] })
    .body({ rawtext: [{ text: ok ? "§a" : "§7" }, desc(m.id), { text: "\n\n" }, ok ? { translate: `nookworks.bedrock.moment.toast.${m.frame}` } : { text: "" }] })
    .button({ rawtext: [{ translate: "gui.back" }] })
    .show(player);
  if (!r2.canceled) system.run(() => openMoments(player));
}
