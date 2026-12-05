// Java's config, by its own groups (client/SettingsGroups.java): the world's settings (NookworksConfig, kept per world,
// changed by operators) and each player's own (NookworksClientConfig's machine sounds, kept on the player).
// Opened with /nookworks:settings (anyone: others see the world's settings and change only their own) or
// /scriptevent nookworks:settings; /nookworks:sounds opens a player's own straight away.
//
//   setting("timberMax")              // a world setting, by the port's name or Java's path ("timber.maxBlocks")
//   activates("hammer", player)       // enabled, and its Activation lets this sneaking state through
import * as mc from "@minecraft/server";
const { world, system } = mc;
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { safe } from "../lib/util.js";
import { soundPrefs, setSoundPrefs } from "../lib/sound.js";
import { openMoments } from "../lib/moments.js";

const C = (k) => ({ translate: `nookworks.configuration.${k}` });
const sub = (a, b) => ({ rawtext: [C(a), { text: ": " }, C(b)] });

// [port name, Java path, default, group, control]; control: bool | ["int"|"num", lo, hi, step] | "activation" | "text"
// Settings Bedrock has no use for (recipe choice, stand-down lists, mod flowers, the village map chance, vibrations)
// keep their defaults so code can still ask, but are not offered.
const DEFS = [
  ["timber", "timber.enabled", true, "mining", "bool", sub("timber", "timber.enabled")],
  ["timberActivation", "timber.activation", "not_sneaking", "mining", "activation", sub("timber", "timber.activation")],
  ["timberMax", "timber.maxBlocks", 256, "mining", ["int", 1, 1024, 1], sub("timber", "timber.maxBlocks")],
  ["fastLeafDecay", "timber.fastLeafDecay", true, "mining", "bool", sub("timber", "timber.fastLeafDecay")],
  ["instantLeafDecay", "timber.instantLeafDecay", false, "mining", "bool", sub("timber", "timber.instantLeafDecay")],
  ["veinMining", "veinMining.enabled", true, "mining", "bool", sub("veinMining", "veinMining.enabled")],
  ["veinActivation", "veinMining.activation", "not_sneaking", "mining", "activation", sub("veinMining", "veinMining.activation")],
  ["veinMax", "veinMining.maxBlocks", 64, "mining", ["int", 1, 512, 1], sub("veinMining", "veinMining.maxBlocks")],
  ["hammer", "hammer.enabled", true, "mining", "bool", sub("hammer", "hammer.enabled")],
  ["hammerActivation", "hammer.activation", "not_sneaking", "mining", "activation", sub("hammer", "hammer.activation")],
  ["protectTools", "protectTools", true, "mining", "bool"],
  ["magnet", "magnet.enabled", true, "tools", "bool", sub("magnet", "magnet.enabled")],
  ["buildingWand", "buildingWand.enabled", true, "tools", "bool", sub("buildingWand", "buildingWand.enabled")],
  ["playerPhotos", "playerPhotos", true, "tools", "bool"],
  ["machineEnergy", "machines.energyUse", 1, "machines", ["num", 0.1, 10, 0.1]],
  ["machineTime", "machines.workTime", 1, "machines", ["num", 0.1, 10, 0.1]],
  ["generatorOutput", "machines.generatorOutput", 1, "machines", ["num", 0.1, 10, 0.1]],
  ["machineVibrations", "machines.vibrations", false, "machines", null],
  ["sifterTicks", "sifterTicks", 20, "machines", ["int", 1, 1200, 1]],
  ["energyCableReach", "energyCableReach", 512, "machines", ["int", 64, 8192, 64]],
  ["elevatorRange", "elevatorRange", 64, "machines", ["int", 2, 384, 1]],
  ["itemWarpRange", "itemWarpRange", 64, "machines", ["int", 2, 384, 1]],
  ["rawFoodSickness", "rawFoodSickness", true, "food", "bool"],
  ["campfiresPlacedUnlit", "campfiresPlacedUnlit", false, "food", "bool"],
  ["chestSortAllowed", "chestSortAllowed", true, "storage", "bool"],
  ["storageBreakStackLimit", "storageBreakStackLimit", 256, "storage", ["text", 0, 1000000, 1]],
  ["recipeChoice", "recipeChoice", true, "storage", null],
  ["traderVillageMapChance", "traderVillageMapChance", 0.5, "world", null],
  ["endSeedModFlowers", "endSeedModFlowers", true, "world", null],
];
const BY_NAME = new Map();
for (const d of DEFS) BY_NAME.set(d[0], d).set(d[1], d);
BY_NAME.set("campfiresUnlit", BY_NAME.get("campfiresPlacedUnlit")); // the port's older name
const GROUPS = ["mining", "tools", "machines", "food", "storage", "sound_look"];
const ACTIVATIONS = ["not_sneaking", "sneaking", "always"];

let cur = null;
function load() {
  if (cur) return cur;
  let raw = {};
  try {
    raw = JSON.parse(world.getDynamicProperty("settings") ?? "{}");
  } catch {}
  // a world saved before the Java name: what it chose stands (Java keeps an existing config file's value)
  if (raw.campfiresUnlit !== undefined && raw.campfiresPlacedUnlit === undefined) raw.campfiresPlacedUnlit = raw.campfiresUnlit;
  delete raw.campfiresUnlit;
  cur = {};
  for (const [name, , def] of DEFS) cur[name] = raw[name] ?? def;
  return cur;
}

export function setting(name) {
  const d = BY_NAME.get(name);
  return d ? load()[d[0]] : undefined;
}

/** Sets a world setting (tests, commands). */
export function setSetting(name, value) {
  const d = BY_NAME.get(name);
  if (!d) return;
  load()[d[0]] = value;
  saveSettings();
}

/** Tree felling, vein mining, the hammers' 3x3: on, and allowed by their Activation for this sneaking state. */
export function activates(kind, player) {
  const name = { timber: "timber", vein: "veinMining", veinMining: "veinMining", hammer: "hammer" }[kind];
  if (!name || !setting(name)) return false;
  const a = setting(`${name === "veinMining" ? "vein" : name}Activation`);
  const sneaking = !!player?.isSneaking;
  return a === "always" ? true : a === "sneaking" ? sneaking : !sneaking;
}

function saveSettings() {
  world.setDynamicProperty("settings", JSON.stringify(cur));
}

/** May change the world's settings: an operator, or a world's host with cheats off (Java: the singleplayer owner or a
 * game master; either level is enough, as a host without cheats has no command level). */
export function isOperator(player) {
  try {
    if (typeof player.commandPermissionLevel === "number" && player.commandPermissionLevel >= 1) return true;
  } catch {}
  try {
    if (typeof player.playerPermissionLevel === "number") return player.playerPermissionLevel === 2; // Operator (3 is Custom)
  } catch {}
  try {
    return !!player.isOp?.();
  } catch {}
  return false;
}

const label = (d) => d[5] ?? { rawtext: [C(d[1])] };

function shown(v, d) {
  if (d[4] === "activation") return C(`activation.${v}`);
  if (typeof v === "boolean") return { translate: v ? "options.on" : "options.off" };
  return { text: String(v) };
}

/** The top screen: the groups, as Java's own settings screen has them. */
export async function openSettings(player) {
  load();
  const f = new ActionFormData().title({ rawtext: [{ translate: "nookworks.settings.title" }] });
  for (const g of GROUPS) f.button({ rawtext: [{ translate: `nookworks.settings.group.${g}` }] });
  f.button({ rawtext: [{ translate: "nookworks.bedrock.moments" }] });
  const r = await f.show(player);
  if (r.canceled || r.selection === undefined) return;
  if (r.selection === GROUPS.length) return openMoments(player);
  const g = GROUPS[r.selection];
  if (g === "sound_look") return openSoundPrefs(player);
  if (isOperator(player)) return openGroup(player, g);
  return showGroup(player, g);
}

async function openGroup(player, g) {
  const defs = DEFS.filter((d) => d[3] === g && d[4]);
  const f = new ModalFormData().title({ rawtext: [{ translate: `nookworks.settings.group.${g}` }] });
  for (const d of defs) {
    const v = cur[d[0]], c = d[4];
    if (c === "bool") f.toggle(label(d), { defaultValue: !!v });
    else if (c === "activation")
      f.dropdown(label(d), ACTIVATIONS.map((a) => C(`activation.${a}`)), { defaultValueIndex: Math.max(0, ACTIVATIONS.indexOf(v)) });
    else if (c[0] === "text") f.textField(label(d), `${c[1]}..${c[2]}`, { defaultValue: String(v) });
    else f.slider(label(d), c[1], c[2], { valueStep: c[3], defaultValue: v });
  }
  const r = await f.show(player);
  if (r.canceled || !r.formValues) return;
  defs.forEach((d, i) => {
    const v = r.formValues[i], c = d[4];
    if (c === "bool") cur[d[0]] = !!v;
    else if (c === "activation") cur[d[0]] = ACTIVATIONS[Number(v)] ?? "not_sneaking";
    else {
      let n = Number(v);
      if (!Number.isFinite(n)) return;
      n = Math.max(c[1], Math.min(c[2], n));
      cur[d[0]] = c[0] === "num" ? Math.round(n * 10) / 10 : Math.round(n);
    }
  });
  saveSettings();
}

/** Not an operator: the world's settings shown, not changed (Java: "The server's setting: it cannot be changed here"). */
async function showGroup(player, g) {
  const lines = [{ translate: "nookworks.settings.locked.online" }, { text: "\n\n" }];
  for (const d of DEFS.filter((d) => d[3] === g && d[4])) lines.push(...label(d).rawtext, { text: ": " }, shown(cur[d[0]], d), { text: "\n" });
  await new ActionFormData()
    .title({ rawtext: [{ translate: `nookworks.settings.group.${g}` }] })
    .body({ rawtext: lines })
    .button({ rawtext: [{ translate: "gui.ok" }] })
    .show(player);
}

/** A player's own: machine work sounds' volume and how often, the stop cue (Java's client config). */
export async function openSoundPrefs(player) {
  const p = soundPrefs(player);
  const f = new ModalFormData()
    .title({ rawtext: [{ translate: "nookworks.settings.group.sound_look" }] })
    .slider({ rawtext: [C("sounds.machineVolume"), { text: " (%)" }] }, 0, 100, { valueStep: 5, defaultValue: Math.round(p.volume * 100) })
    .slider({ rawtext: [C("sounds.machineFrequency"), { text: " (%)" }] }, 25, 200, { valueStep: 5, defaultValue: Math.round(p.often * 100) })
    .toggle({ rawtext: [C("sounds.machineStopCue")] }, { defaultValue: !!p.stop });
  const r = await f.show(player);
  if (r.canceled || !r.formValues) return;
  const [vol, often, stop] = r.formValues;
  setSoundPrefs(player, { ...p, volume: Number(vol) / 100, often: Number(often) / 100, stop: !!stop });
}

system.afterEvents.scriptEventReceive.subscribe(
  safe((e) => {
    if (e.sourceEntity?.typeId !== "minecraft:player") return;
    if (e.id === "nookworks:settings") openSettings(e.sourceEntity);
    else if (e.id === "nookworks:sounds") openSoundPrefs(e.sourceEntity);
  }, "settings event")
);

system.beforeEvents.startup.subscribe((ev) => {
  const any = mc.CommandPermissionLevel?.Any ?? 0;
  const ok = { status: mc.CustomCommandStatus?.Success ?? 0 };
  const reg = (name, desc, fn) => {
    try {
      ev.customCommandRegistry.registerCommand({ name, description: desc, permissionLevel: any }, (origin) => {
        const p = origin.sourceEntity;
        if (p?.typeId === "minecraft:player") system.run(() => fn(p));
        return ok;
      });
    } catch (e) {
      console.warn(`[nookworks] custom command ${name} unavailable: ${e}`);
    }
  };
  reg("nookworks:settings", "nookworks.bedrock.settings", openSettings);
  reg("nookworks:sounds", "nookworks.bedrock.sound_settings", openSoundPrefs);
});
