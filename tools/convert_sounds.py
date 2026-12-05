"""The mod's own sounds (assets/nookworks/sounds/*.ogg, made for the mod) as Bedrock sound definitions.

Java's sounds.json event "block.generator.run" becomes the Bedrock sound "nookworks.block.generator.run"; an event
that only points at a vanilla sound is played as Bedrock's nearest vanilla sound instead (no file is copied).
Scripts play a Java event name through scripts/lib/sound.js, which reads the table written here (DATA.sounds)."""
import json, shutil
from paths import *

# Java vanilla sound event -> Bedrock sound event (names from the vanilla resource pack)
VANILLA = {
    "minecraft:entity.minecart.riding": "minecart.inside",
    "minecraft:block.beacon.ambient": "beacon.ambient",
    "minecraft:block.beacon.activate": "beacon.activate",
    "minecraft:block.beacon.deactivate": "beacon.deactivate",
    "minecraft:block.water.ambient": "liquid.water",
    "minecraft:block.respawn_anchor.ambient": "respawn_anchor.ambient",
    "minecraft:block.respawn_anchor.deplete": "respawn_anchor.deplete",
    "minecraft:block.chain.place": "place.chain",
    "minecraft:block.chain.break": "dig.chain",
    "minecraft:block.chain.fall": "fall.chain",
    "minecraft:block.chain.step": "step.chain",
    "minecraft:block.chain.hit": "hit.chain",
    "minecraft:entity.experience_orb.pickup": "random.orb",
    "minecraft:item.armor.equip_leather": "armor.equip_leather",
    "minecraft:entity.generic.burn": "random.fizz",
    "minecraft:block.honey_block.slide": "random.pop",
    "minecraft:item.bottle.fill": "bottle.fill",
    "minecraft:block.copper_trapdoor.open": "open_trapdoor.copper",
    "minecraft:block.iron_trapdoor.open": "open.iron_trapdoor",
    "minecraft:block.iron_trapdoor.close": "close.iron_trapdoor",
    "minecraft:block.bone_block.hit": "hit.bone_block",
    "minecraft:block.dispenser.fail": "random.click",
    "minecraft:block.note_block.bell": "note.bell",
    "minecraft:block.comparator.click": "random.click",
}

warnings = []

def run():
    src = JASSETS / "sounds.json"
    if not src.exists():
        return {}
    events = json.load(open(src, encoding="utf8"))
    defs = {}
    table = {}       # Java event -> [bedrock sound, volume, pitch]
    out_dir = RP / "sounds/nookworks"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    for ev, spec in events.items():
        files = []
        refs = []
        for s in spec.get("sounds", []):
            s = {"name": s} if isinstance(s, str) else s
            if s.get("type") == "event":
                refs.append(s)
                continue
            ns, path = s["name"].split(":", 1) if ":" in s["name"] else ("minecraft", s["name"])
            if ns != "nookworks":
                continue
            ogg = JASSETS / "sounds" / f"{path}.ogg"
            if not ogg.exists():
                continue
            dst = out_dir / f"{path}.ogg"
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ogg, dst)
            e = {"name": f"sounds/nookworks/{path}", "load_on_low_memory": True}
            if s.get("volume") is not None:
                e["volume"] = s["volume"]
            if s.get("pitch") is not None:
                e["pitch"] = s["pitch"]
            files.append(e)
        if files:
            name = f"nookworks.{ev}"
            defs[name] = {"category": "block" if ev.startswith("block.") else "neutral",
                          "min_distance": 1.0, "max_distance": 16.0, "sounds": files}
            table[ev] = [name, 1, 1]
        elif refs:
            r = refs[0]
            target = r["name"]
            if target.startswith("nookworks:"):
                table[ev] = target[len("nookworks:"):]       # resolved below
            elif target in VANILLA:
                table[ev] = [VANILLA[target], r.get("volume", 1), r.get("pitch", 1)]
            else:
                warnings.append(f"sound {ev}: no Bedrock sound for {target} (add it to convert_sounds.VANILLA)")
    for ev, v in list(table.items()):
        if isinstance(v, str):
            table[ev] = table.get(v) if isinstance(table.get(v), list) else None
    table = {k: v for k, v in table.items() if v}
    (RP / "sounds").mkdir(parents=True, exist_ok=True)
    with open(RP / "sounds/sound_definitions.json", "w", encoding="utf8") as f:
        json.dump({"format_version": "1.20.20", "sound_definitions": defs}, f, indent=1)
    return table
