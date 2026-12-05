"""Offline checks of the packs for what only the client validates (BDS never loads the resource pack, so these errors
would show only on a player's screen):

- block geometry within Bedrock's 30x30x30 px box (unrotated bounds, x/z -15..15, y 0..30), at most 64 conditional
  bones, every bone named in bone_visibility present, every material instance's texture in terrain_texture.json;
- item icons in item_texture.json, every texture path ours on disk or vanilla's (the list in .cache/);
- entities and attachables: geometry, textures, materials, render controllers, animations;
- particles: material, texture; sounds: every .ogg named is shipped;
- lang: every display name of a block or item, in en_US and ja_JP;
- scripts: particle ids and Bedrock sound names they use exist (ours or vanilla);
- manifests: the two packs depend on each other at the same version, script modules at the stable versions.

    python tools/check_rp.py

Vanilla names (particles, sounds, materials, render controllers) are read once from the local Bedrock install into
.cache/bedrock_refs.json (never shipped); without them those checks are skipped."""
import json, re, struct, glob, os
from pathlib import Path
from paths import BP, RP, ROOT, CACHE, BEDROCK_TEX

def load(f):
    return json.load(open(f, encoding="utf8"))

# ---------------------------------------------------------------- vanilla names (local install, cached)

def _brarchive(path):
    """Mojang's .brarchive (the packed vanilla pack folders): 16-byte header, then 256-byte entries (name length,
    name, offset, size), then the data."""
    b = open(path, "rb").read()
    n = struct.unpack_from("<I", b, 8)[0]
    out = {}
    base = 16 + n * 256
    for i in range(n):
        o = 16 + i * 256
        name = b[o + 1:o + 1 + b[o]].decode("utf8", "replace")
        off, size = struct.unpack_from("<II", b, o + 248)
        out[name] = b[base + off:base + off + size]
    return out

def vanilla_refs():
    f = CACHE / "bedrock_refs.json"
    if f.exists():
        return load(f)
    try:
        from paths import bedrock_install
        root = bedrock_install() / "data/resource_packs"
    except Exception:
        return None
    parts, sounds, rcs, anims, block_sounds = set(), set(), set(), set(), set()
    for d in sorted(root.iterdir()):
        if not d.name.startswith("vanilla"):
            continue
        blobs = {}
        for a in d.glob("__brarchive/*.brarchive"):
            try:
                for k, v in _brarchive(a).items():
                    blobs[a.stem + "/" + k] = v
            except Exception:
                pass
        for sub in ("particles", "sounds", "render_controllers", "animations"):
            for p in (d / sub).rglob("*.json") if (d / sub).exists() else []:
                blobs[sub + "/" + p.name] = p.read_bytes()
        for k, v in blobs.items():
            top = k.split("/")[0]
            if top == "particles":
                parts |= {m.decode() for m in re.findall(rb"minecraft:[a-z0-9_]+", v[:300])}
            elif top == "sounds" and k.endswith("sound_definitions.json"):
                try:
                    j = json.loads(v)
                    sounds |= set(j.get("sound_definitions", j))
                except Exception:
                    sounds |= {m.decode() for m in re.findall(rb'"([a-z0-9_]+(?:\.[a-z0-9_]+)+)"', v)}
            elif top == "render_controllers":
                rcs |= {m.decode() for m in re.findall(rb"controller\.render\.[a-z0-9_.]+", v)}
            elif top == "animations":
                anims |= {m.decode() for m in re.findall(rb"animation\.[a-z0-9_.]+", v)}
        bj = d / "blocks.json"
        if bj.exists():
            try:
                block_sounds |= {v["sound"] for v in json.loads(re.sub(r"//.*", "", bj.read_text(encoding="utf8"))).values()
                                 if isinstance(v, dict) and "sound" in v}
            except Exception:
                pass
    mats = set()
    em = root / "vanilla/materials/entity.material"
    if em.exists():
        mats = set(re.findall(r'"([a-z_0-9]+)(?::[a-z_0-9]+)?"\s*:\s*\{', em.read_text(encoding="utf8", errors="ignore")))
    pm = root / "vanilla/materials/particles.material"
    if pm.exists():
        mats |= set(re.findall(r'"([a-z_0-9]+)(?::[a-z_0-9]+)?"\s*:\s*\{', pm.read_text(encoding="utf8", errors="ignore")))
    keys = set()
    el = root / "vanilla/texts/en_US.lang"
    if el.exists():
        keys = {l.split("=", 1)[0] for l in el.read_text(encoding="utf8").splitlines() if "=" in l and not l.startswith("#")}
    out = {"particles": sorted(parts), "sounds": sorted(sounds), "render_controllers": sorted(rcs),
           "animations": sorted(anims), "materials": sorted(mats), "block_sounds": sorted(block_sounds), "lang": sorted(keys)}
    CACHE.mkdir(exist_ok=True)
    json.dump(out, open(f, "w", encoding="utf8"), indent=0)
    return out

# ---------------------------------------------------------------- checks

LIMIT_BONES = 64
RENDER_METHODS = {"opaque", "alpha_test", "blend", "double_sided", "alpha_test_single_sided", "blend_to_opaque",
                  "alpha_test_to_opaque", "alpha_test_single_sided_to_opaque"}

def lang(p):
    d = {}
    if p.exists():
        for l in p.read_text(encoding="utf8").splitlines():
            if "=" in l and not l.startswith("#"):
                k, v = l.split("=", 1)
                d[k] = v
    return d

def main():
    problems = []
    say = problems.append
    refs = vanilla_refs() or {}
    vtex = set(load(BEDROCK_TEX)) if BEDROCK_TEX.exists() else None

    def tex_ok(p):
        if (RP / (p + ".png")).exists() or (RP / (p + ".tga")).exists():
            return True
        return vtex is None or p in vtex

    # geometry
    geos = {}
    for f in RP.rglob("*.geo.json"):
        for g in load(f)["minecraft:geometry"]:
            gid = g["description"]["identifier"]
            if gid in geos: say(f"duplicate geometry {gid}")
            geos[gid] = (f, g)
    def bones_of(gid):
        return {b["name"] for b in geos[gid][1]["bones"]} if gid in geos else set()
    block_geos = set()

    terrain = load(RP / "textures/terrain_texture.json")["texture_data"]
    items_tex = load(RP / "textures/item_texture.json")["texture_data"]
    for k, v in list(terrain.items()) + list(items_tex.items()):
        ps = v["textures"]
        for p in ps if isinstance(ps, list) else [ps]:
            p = p if isinstance(p, str) else p.get("path")
            if not tex_ok(p): say(f"texture {k}: no file or vanilla texture {p}")
    fb = RP / "textures/flipbook_textures.json"
    for e in load(fb) if fb.exists() else []:
        if e["atlas_tile"] not in terrain: say(f"flipbook: no terrain key {e['atlas_tile']}")
        if not tex_ok(e["flipbook_texture"]): say(f"flipbook: no texture {e['flipbook_texture']}")

    en, ja = lang(RP / "texts/en_US.lang"), lang(RP / "texts/ja_JP.lang")
    v_keys = set(refs.get("lang", []))
    seen_names = set()
    def named(where, key):
        if not isinstance(key, str) or (where, key) in seen_names or key in v_keys: return
        seen_names.add((where, key))
        if key not in en: say(f"{where}: name key {key} not in en_US.lang")
        if key not in ja: say(f"{where}: name key {key} not in ja_JP.lang")

    def check_visual(where, g, mis, cond_bones):
        gid = g if isinstance(g, str) else (g or {}).get("identifier")
        if not gid or gid.startswith("minecraft:"):
            return
        if gid not in geos:
            say(f"{where}: no geometry {gid}"); return
        block_geos.add(gid)
        vis = (g or {}).get("bone_visibility", {}) if isinstance(g, dict) else {}
        names = bones_of(gid)
        for b, cond in vis.items():
            if b not in names: say(f"{where}: bone_visibility names {b}, not in {gid}")
            if not isinstance(cond, bool) and str(cond) not in ("true", "false", "1", "0", "1.0", "0.0"):
                cond_bones.add(b)
        used = {fd.get("material_instance") for b in geos[gid][1]["bones"] for c in b.get("cubes", [])
                for fd in (c["uv"].values() if isinstance(c.get("uv"), dict) else []) if isinstance(fd, dict)} - {None}
        if mis is not None and "*" not in mis:
            for m in used - set(mis): say(f"{where}: material instance {m} of {gid} undefined and no '*'")

    def check_mis(where, mis):
        for name, mi in (mis or {}).items():
            if isinstance(mi, str) or mi is None: continue
            if mi.get("texture") and mi["texture"] not in terrain: say(f"{where}: no terrain key {mi.get('texture')} ({name})")
            if mi.get("render_method") and mi["render_method"] not in RENDER_METHODS: say(f"{where}: render method {mi['render_method']}")

    for f in sorted(BP.glob("blocks/*.json")):
        c = load(f)["minecraft:block"]
        where = f.name
        base = c["components"]
        named(where, base.get("minecraft:display_name"))
        cond_bones = set()
        all_comps = [base] + [p["components"] for p in c.get("permutations", [])]
        g0, m0 = base.get("minecraft:geometry"), base.get("minecraft:material_instances")
        for cc in all_comps:
            g = cc.get("minecraft:geometry", g0)
            mis = cc.get("minecraft:material_instances", m0)
            check_visual(where, g, mis, cond_bones)
            check_mis(where, cc.get("minecraft:material_instances"))
            if cc.get("minecraft:display_name"): named(where, cc["minecraft:display_name"])
            iv = cc.get("minecraft:item_visual")
            if iv:
                check_visual(where + " item_visual", iv.get("geometry"), iv.get("material_instances"), set())
                check_mis(where + " item_visual", iv.get("material_instances"))
        if len(cond_bones) > LIMIT_BONES: say(f"{where}: {len(cond_bones)} conditional bones (Bedrock takes {LIMIT_BONES})")
    for gid in block_geos:
        f, g = geos[gid]
        lo = [1e9] * 3; hi = [-1e9] * 3
        for b in g["bones"]:
            for cu in b.get("cubes", []):
                for i in range(3):
                    lo[i] = min(lo[i], cu["origin"][i]); hi[i] = max(hi[i], cu["origin"][i] + cu["size"][i])
        if lo[0] < -15 or hi[0] > 15 or lo[2] < -15 or hi[2] > 15 or lo[1] < 0 or hi[1] > 30:
            say(f"geometry out of 30px box: {gid} {[round(x, 1) for x in lo]} {[round(x, 1) for x in hi]}")

    bp_items = set()
    for f in sorted(BP.glob("items/*.json")):
        it = load(f)["minecraft:item"]
        bp_items.add(it["description"]["identifier"])
        comps = it["components"]
        ic = comps.get("minecraft:icon")
        key = ic if isinstance(ic, str) else (ic or {}).get("texture") or (ic or {}).get("textures", {}).get("default")
        if key and key not in items_tex: say(f"{f.name}: no item texture {key}")
        dn = comps.get("minecraft:display_name")
        named(f.name, dn.get("value") if isinstance(dn, dict) else dn)
        bpl = (comps.get("minecraft:block_placer") or {}).get("block")
        if bpl and bpl.startswith("nookworks:") and not (BP / f"blocks/{bpl[10:]}.json").exists():
            say(f"{f.name}: places missing block {bpl}")

    # entities, attachables
    rcs = {}
    for f in RP.rglob("*.render_controllers.json"):
        rcs.update(load(f)["render_controllers"])
    anims = set()
    for f in RP.rglob("*.json"):
        if "animations" in f.parts or "animation_controllers" in f.parts:
            d = load(f)
            anims |= set(d.get("animations", {})) | set(d.get("animation_controllers", {}))
    v_rcs, v_anims, v_mats = set(refs.get("render_controllers", [])), set(refs.get("animations", [])), set(refs.get("materials", []))
    for f in sorted(list(RP.glob("entity/*.json")) + list(RP.glob("attachables/*.json"))):
        d = load(f)
        desc = (d.get("minecraft:client_entity") or d.get("minecraft:attachable"))["description"]
        if "minecraft:attachable" in d and desc["identifier"] not in bp_items and not desc["identifier"].startswith("minecraft:"):
            say(f"{f.name}: attachable for unknown item {desc['identifier']}")
        for g in desc.get("geometry", {}).values():
            if g not in geos and not g.startswith("geometry.humanoid"): say(f"{f.name}: no geometry {g}")
        for t in desc.get("textures", {}).values():
            if not tex_ok(t): say(f"{f.name}: missing texture {t}")
        for m in desc.get("materials", {}).values():
            if v_mats and m.split(":")[0] not in v_mats: say(f"{f.name}: unknown material {m}")
        for r in desc.get("render_controllers", []):
            r = r if isinstance(r, str) else next(iter(r))
            if r not in rcs and (r.startswith("controller.render.nookworks") or (v_rcs and r not in v_rcs)):
                say(f"{f.name}: no render controller {r}")
        for a in desc.get("animations", {}).values():
            if a not in anims and (a.startswith("animation.nookworks") or (v_anims and a not in v_anims)):
                say(f"{f.name}: no animation {a}")
        for k in ("textures", "geometry", "materials"):
            for rname in [r if isinstance(r, str) else next(iter(r)) for r in desc.get("render_controllers", [])]:
                rc = rcs.get(rname)
                if not rc: continue
                for ref in re.findall(rf"{k.capitalize() if k != 'geometry' else 'Geometry'}\.(\w+)", json.dumps(rc.get(k, ""))):
                    if ref not in desc.get(k, {}): say(f"{f.name}: render controller {rname} wants {k} '{ref}'")

    # particles
    ours_particles = set()
    for f in sorted(RP.glob("particles/*.json")):
        pe = load(f)["particle_effect"]
        pid = pe["description"]["identifier"]
        if pid in ours_particles: say(f"duplicate particle {pid}")
        ours_particles.add(pid)
        brp = pe["description"].get("basic_render_parameters", {})
        if v_mats and brp.get("material") not in v_mats: say(f"{f.name}: unknown particle material {brp.get('material')}")
        if brp.get("texture") and not tex_ok(brp["texture"]): say(f"{f.name}: no texture {brp['texture']}")

    # sounds
    sd = RP / "sounds/sound_definitions.json"
    ours_sounds = set()
    if sd.exists():
        defs = load(sd)["sound_definitions"]
        ours_sounds = set(defs)
        for name, spec in defs.items():
            for s in spec.get("sounds", []):
                p = s if isinstance(s, str) else s["name"]
                if p.startswith("sounds/nookworks") and not any((RP / (p + ext)).exists() for ext in (".ogg", ".fsb", ".wav")):
                    say(f"sound {name}: no file {p}")
    if refs.get("sounds"):
        import convert_sounds
        for java, bedrock in convert_sounds.VANILLA.items():
            if bedrock not in refs["sounds"]: say(f"convert_sounds.VANILLA: {java} -> {bedrock}, no such Bedrock sound")
    v_block_sounds = set(refs.get("block_sounds", []))
    bj = RP / "blocks.json"
    if bj.exists() and v_block_sounds:
        for k, v in load(bj).items():
            if isinstance(v, dict) and v.get("sound") and v["sound"] not in v_block_sounds:
                say(f"blocks.json: {k} has unknown sound {v['sound']}")

    # scripts: particles, and sounds named on a line that plays one: a Bedrock sound (vanilla or ours), or a Java
    # event of the mod's sounds.json (scripts/lib/sound.js plays those through DATA.sounds)
    v_parts, v_sounds = set(refs.get("particles", [])), set(refs.get("sounds", []))
    from paths import JASSETS
    java_events = set(load(JASSETS / "sounds.json")) if (JASSETS / "sounds.json").exists() else set()
    keys = set(en) | set(refs.get("lang", []))
    if v_parts:
        for f in sorted((ROOT / "scripts").rglob("*.js")):
            if "test" in f.parts: continue
            t = f.read_text(encoding="utf8")
            line = lambda m: f"{f.relative_to(ROOT)}:{t[:m.start()].count(chr(10)) + 1}"
            for m in re.finditer(r'"((?:minecraft|nookworks):[a-z0-9_]*(?:particle|emitter)[a-z0-9_]*)"|spawnParticle\(\s*"([a-z0-9_:]+)"', t):
                pid = m.group(1) or m.group(2)
                if pid not in v_parts and pid not in ours_particles: say(f"{line(m)}: no particle {pid}")
            for m in re.finditer(r'^.*(?:sound|play|clink|click).*$', t, re.M | re.I):
                for s in re.findall(r'"([a-z_]+(?:\.[a-z0-9_]+)+)"', m.group(0)):
                    if s in v_sounds or s in ours_sounds or s in java_events or s in keys or s.startswith(("nookworks.", "gui.", "message.")):
                        continue
                    say(f"{line(m)}: no sound {s}")

    # manifests
    bpm, rpm = load(BP / "manifest.json"), load(RP / "manifest.json")
    if not any(d.get("uuid") == rpm["header"]["uuid"] and d.get("version") == rpm["header"]["version"] for d in bpm["dependencies"]):
        say("BP manifest does not depend on the RP at its version")
    if not any(d.get("uuid") == bpm["header"]["uuid"] and d.get("version") == bpm["header"]["version"] for d in rpm.get("dependencies", [])):
        say("RP manifest does not depend on the BP at its version")
    mods = {d.get("module_name"): d.get("version") for d in bpm["dependencies"] if d.get("module_name")}
    for mname, ver in mods.items():
        if "beta" in str(ver) or "-" in str(ver): say(f"BP manifest: {mname} {ver} is not a stable version")
    if bpm["header"]["min_engine_version"] != rpm["header"]["min_engine_version"]:
        say("BP and RP min_engine_version differ")
    langs = load(RP / "texts/languages.json")
    for l in langs:
        if not (RP / f"texts/{l}.lang").exists(): say(f"languages.json lists {l} with no .lang")

    print("\n".join(problems) or "no problems found")
    return problems

if __name__ == "__main__":
    import sys
    sys.exit(1 if main() else 0)
