"""Build packs/nookworks_bp and packs/nookworks_rp from the Java mod's resources.

    python tools/fetch_refs.py   # once: reference data from local installs into .cache/
    python tools/convert.py      # regenerate every generated file

Hand-written parts live outside the generated folders: scripts/ (the Script API code), and src_packs/ (entities,
UI and any JSON written by hand), both copied in on top."""
import json, re, shutil, uuid
from paths import *
import convert_blocks, convert_items, java_tags, tool_items, convert_posters, convert_sounds

VERSION = [1, 1, 0]
MIN_ENGINE = [1, 26, 60]
SERVER_VERSION = "2.11.0"     # @minecraft/server, stable
SERVER_UI_VERSION = "2.3.0"   # @minecraft/server-ui, stable

LANGS = {"en_us": "en_US", "ja_jp": "ja_JP", "zh_cn": "zh_CN", "zh_tw": "zh_TW", "ko_kr": "ko_KR", "es_es": "es_ES",
         "es_mx": "es_MX", "ru_ru": "ru_RU", "pt_br": "pt_BR", "pt_pt": "pt_PT"}

# Java item id -> Bedrock item id, where they differ
RENAMES = {
    "minecraft:dandelion": "minecraft:yellow_flower", "minecraft:terracotta": "minecraft:hardened_clay",
    "minecraft:bricks": "minecraft:brick_block", "minecraft:nether_bricks": "minecraft:nether_brick",
    "minecraft:nether_brick": "minecraft:netherbrick", "minecraft:lily_pad": "minecraft:waterlily",
    "minecraft:magma_block": "minecraft:magma", "minecraft:note_block": "minecraft:noteblock",
    "minecraft:dirt_path": "minecraft:grass_path", "minecraft:spawner": "minecraft:mob_spawner",
    "minecraft:end_stone_bricks": "minecraft:end_bricks", "minecraft:cobweb": "minecraft:web",
    "minecraft:jack_o_lantern": "minecraft:lit_pumpkin", "minecraft:melon": "minecraft:melon_block",
    "minecraft:powered_rail": "minecraft:golden_rail", "minecraft:map": "minecraft:empty_map",
    "minecraft:slime_block": "minecraft:slime", "minecraft:snow_block": "minecraft:snow",
    "minecraft:sugar_cane": "minecraft:sugar_cane", "minecraft:melon_slice": "minecraft:melon_slice",
    "minecraft:experience_bottle": "minecraft:experience_bottle", "minecraft:chain": "minecraft:iron_chain",
    "minecraft:nether_quartz_ore": "minecraft:quartz_ore", "minecraft:redstone_lamp": "minecraft:redstone_lamp",
    "minecraft:carrot": "minecraft:carrot", "minecraft:wheat_seeds": "minecraft:wheat_seeds",
    "minecraft:clock": "minecraft:clock", "minecraft:sweet_berries": "minecraft:sweet_berries",
    "minecraft:sign": "minecraft:oak_sign", "minecraft:oak_sign": "minecraft:oak_sign",
    "minecraft:dried_kelp_block": "minecraft:dried_kelp_block", "minecraft:enchanting_table": "minecraft:enchanting_table",
    "minecraft:stone_slab": "minecraft:normal_stone_slab", "minecraft:smooth_stone_slab": "minecraft:smooth_stone_slab",
    "minecraft:rose_bush": "minecraft:rose_bush", "minecraft:scute": "minecraft:turtle_scute",
    "minecraft:glow_item_frame": "minecraft:glow_frame", "minecraft:item_frame": "minecraft:frame",
    "minecraft:shulker_box": "minecraft:undyed_shulker_box", "minecraft:zombified_piglin_spawn_egg": "minecraft:zombie_pigman_spawn_egg",
    "minecraft:mooshroom_spawn_egg": "minecraft:mooshroom_spawn_egg",
    "minecraft:flowering_azalea_leaves": "minecraft:azalea_leaves_flowered",
    "minecraft:rooted_dirt": "minecraft:dirt_with_roots", "minecraft:stonecutter": "minecraft:stonecutter_block",
    "minecraft:cobblestone_stairs": "minecraft:stone_stairs", "minecraft:end_stone_brick_stairs": "minecraft:end_brick_stairs",
    "minecraft:prismarine_brick_stairs": "minecraft:prismarine_bricks_stairs", "minecraft:red_nether_bricks": "minecraft:red_nether_brick",
    "minecraft:dead_bush": "minecraft:deadbush", "minecraft:waxed_copper_block": "minecraft:waxed_copper",
    "minecraft:oak_door": "minecraft:wooden_door", "minecraft:oak_trapdoor": "minecraft:trapdoor",
    "minecraft:oak_fence_gate": "minecraft:fence_gate", "minecraft:oak_button": "minecraft:wooden_button",
    "minecraft:oak_pressure_plate": "minecraft:wooden_pressure_plate", "minecraft:spectral_arrow": "minecraft:arrow",
    "minecraft:light_gray_glazed_terracotta": "minecraft:silver_glazed_terracotta",
}

for _c in ("white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"):
    RENAMES.setdefault(f"minecraft:{_c}_banner", "minecraft:banner")
_KNOWN = None
UNKNOWN = set()
def bid(jid):
    """Java id -> Bedrock id; vanilla ids are checked against tools/bedrock_items.txt (dumped from a BDS run)."""
    global _KNOWN
    jid = jid if ":" in jid else "minecraft:" + jid
    out = RENAMES.get(jid, jid)
    if out.startswith("minecraft:"):
        if _KNOWN is None:
            f = ROOT / "tools/bedrock_items.txt"
            _KNOWN = set(f.read_text().split()) if f.exists() else set()
        if _KNOWN and out not in _KNOWN:
            for alt in (jid, out.replace("oak_", "") if out.startswith("minecraft:oak_") else None):
                if alt and alt in _KNOWN:
                    return alt
            UNKNOWN.add(out)
    return out

def write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1, ensure_ascii=False), encoding="utf8")

# crops: water-holding rice, and items that plant them only on farmland
CROP_BLOCKS = {
    "rice": {"minecraft:liquid_detection": {"detection_rules": [{"liquid_type": "water", "can_contain_liquid": True, "on_liquid_touches": "no_reaction"}]}},
}
# (crops on farmland or tilled Nourished Soil, Java SUPPORTS_CROPS + FertileSoilBlock.canSustainPlant; the sapling on
# SUPPORTS_VEGETATION)
_CROP_BED = ["minecraft:farmland", {"name": "nookworks:nourished_soil", "states": {"nookworks:tilled": True}}]
PLANTS_ON = {"corn_kernels": _CROP_BED, "onion": _CROP_BED, "sunflower_seeds": _CROP_BED, "end_seed": _CROP_BED,
             "rare_seed": ["minecraft:dirt", "minecraft:grass_block", "minecraft:podzol", "minecraft:coarse_dirt", "minecraft:dirt_with_roots", "minecraft:mud",
                           "minecraft:muddy_mangrove_roots", "minecraft:mycelium", "minecraft:moss_block", "minecraft:pale_moss_block", "minecraft:farmland", "nookworks:nourished_soil"],
             "brown_rice": ["minecraft:dirt", "minecraft:grass_block", "minecraft:farmland", "minecraft:mud", "minecraft:clay", "nookworks:nourished_soil",
                            "minecraft:podzol", "minecraft:mycelium", "minecraft:coarse_dirt", "minecraft:dirt_with_roots"]}

# Java's FuelAndCompost (burn times are vanilla's named amounts, in ticks; compost chances in a hundred)
_BURN = {"COOKING_TIME_WOOD_BLOCKS": 300, "COOKING_TIME_WOOD_SLABS": 150, "COOKING_TIME_WOOD_ITEMS_LARGE": 200,
         "COOKING_TIME_HANGING_SIGNS": 800, "COOKING_TIME_BOATS": 1200, "COOKING_TIME_WOOD_ITEMS_EXTRA_SMALL": 100,
         "COOKING_TIME_DRY_PLANTS": 100, "COOKING_TIME_BAMBOO": 50, "COOKING_TIME_COAL_BLOCK": 16000,
         "COOKING_TIME_WOOD_ITEMS_SMALL": 100}
_COMPOST = {"COMPOSTABLE_LOW": 30, "COMPOSTABLE_LOW_MEDIUM": 50, "COMPOSTABLE_MEDIUM": 65, "COMPOSTABLE_MEDIUM_HIGH": 85}

def fuel_and_compost():
    """item -> {"fuel": seconds} / {"compost": chance}, read from Java's registry/FuelAndCompost.java."""
    src = (JSRC / "registry/FuelAndCompost.java").read_text(encoding="utf8")
    src = re.sub(r"//.*", "", src)
    out = {}
    woods = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak", "poplar",
             "bamboo", "dawnwood"]   # ModWoods.SUPPORT_WOODS without crimson and warped
    for kind, fn in (("burns", _BURN), ("compost", _COMPOST)):
        for m in re.finditer(kind + r"\(event,\s*ContextIntProviders\.(\w+),([^;]*)\);", src):
            amount = fn.get(m.group(1))
            if amount is None:
                continue
            names = re.findall(r'"([a-z0-9_]+)"', m.group(2))
            if "wood + " in m.group(2):
                names = [w + s for w in woods for s in names]
            for n in names:
                out.setdefault(n, {})["fuel" if kind == "burns" else "compost"] = amount / 20 if kind == "burns" else amount
    return out

_GEAR = ("sword", "axe", "pickaxe", "shovel", "hoe", "helmet", "chestplate", "leggings", "boots")

def menu_of(iid, comps):
    """Bedrock's creative menu for an item (Bedrock has no tabs of our own): a block's own item where its block goes;
    tools, weapons and armour in Equipment beside vanilla's of the kind; seeds in Nature; the rest in Items."""
    if iid in convert_items.MODEL_ONLY:
        return {"category": "none"}
    bpl = comps.get("minecraft:block_placer") or {}
    if bpl.get("replace_block_item") and bpl.get("block") == f"nookworks:{iid}":
        return convert_blocks.menu_category(iid)
    kind = next((k for k in _GEAR if iid.endswith("_" + k)), None)
    if kind and ("minecraft:durability" in comps or "minecraft:wearable" in comps):
        return {"category": "equipment", "group": f"minecraft:itemGroup.name.{kind}"}
    if iid.endswith("chest_boat"):
        return {"category": "equipment", "group": "minecraft:itemGroup.name.chestboat"}
    if iid.endswith("_boat"):
        return {"category": "equipment", "group": "minecraft:itemGroup.name.boat"}
    if any(c in comps for c in ("minecraft:durability", "minecraft:wearable", "minecraft:digger", "minecraft:cooldown")):
        return {"category": "equipment"}
    if bpl and iid in PLANTS_ON:
        return {"category": "nature", "group": "minecraft:itemGroup.name.seed"}
    return {"category": "items"}

def stable_uuid(name):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "nookworks-bedrock/" + name))

def manifests():
    bp = {"format_version": 2, "header": {
        "name": "Nookworks", "description": "Nookworks (behaviour)", "uuid": stable_uuid("bp"), "version": VERSION,
        "min_engine_version": MIN_ENGINE},
        "modules": [{"type": "data", "uuid": stable_uuid("bp-data"), "version": VERSION},
                    {"type": "script", "language": "javascript", "uuid": stable_uuid("bp-script"), "version": VERSION,
                     "entry": "scripts/main.js"}],
        "dependencies": [{"module_name": "@minecraft/server", "version": SERVER_VERSION},
                         {"module_name": "@minecraft/server-ui", "version": SERVER_UI_VERSION},
                         {"uuid": stable_uuid("rp"), "version": VERSION}],
        "metadata": {"authors": ["Riftwright"], "license": "MIT"}}
    rp = {"format_version": 2, "header": {
        "name": "Nookworks Resources", "description": "Nookworks (resources)", "uuid": stable_uuid("rp"), "version": VERSION,
        "min_engine_version": MIN_ENGINE},
        "modules": [{"type": "resources", "uuid": stable_uuid("rp-res"), "version": VERSION}],
        "dependencies": [{"uuid": stable_uuid("bp"), "version": VERSION}],
        "metadata": {"authors": ["Riftwright"], "license": "MIT"}}
    write_json(BP / "manifest.json", bp)
    write_json(RP / "manifest.json", rp)

# ---------------------------------------------------------------- cut flowers
# Java's Cut Flower is one item carrying which flower it is (component nookworks:flower); Bedrock keeps item data only
# on unstackable items, so each flower is an item of its own: nookworks:cut_flower_<flower> ("Cut %s").
def cut_flower_kinds():
    f = JASSETS / "items/cut_flower.json"
    if not f.exists():
        return []
    out = []
    for c in json.load(open(f, encoding="utf8"))["model"].get("cases", []):
        whens = c["when"] if isinstance(c["when"], list) else [c["when"]]
        for w in whens:
            out.append((w.split(":")[1], c["model"]["model"]))
    return out

def _title(kind):
    small = {"of", "the"}
    return " ".join(w if w in small and i else w.capitalize() for i, w in enumerate(kind.split("_")))

def vanilla_names(langs, english):
    """English vanilla name -> that name in each Bedrock language, from the game's own lang files (local install),
    cached in .cache/bedrock_names.json."""
    cache = CACHE / "bedrock_names.json"
    have = json.load(open(cache, encoding="utf8")) if cache.exists() else {}
    if all(e in have.get("en_US", {}) for e in english):
        return have
    from paths import bedrock_install
    try:
        root = bedrock_install() / "data/resource_packs/vanilla/texts"
        tables = {bl: dict(l.split("=", 1) for l in (root / f"{bl}.lang").read_text(encoding="utf8").splitlines()
                           if "=" in l and not l.startswith("#")) for bl in langs if (root / f"{bl}.lang").exists()}
    except Exception:
        return have
    en = tables.get("en_US", {})
    keys = {}
    for e in english:
        k = next((k for k, v in en.items() if v.split("	")[0].strip() == e and k.startswith("tile.")), None) or             next((k for k, v in en.items() if v.split("	")[0].strip() == e), None)
        if k:
            keys[e] = k
    out = {bl: {e: tables[bl].get(k, e).split("	")[0].strip() for e, k in keys.items()} for bl in tables}
    cache.parent.mkdir(exist_ok=True)
    json.dump(out, open(cache, "w", encoding="utf8"), ensure_ascii=False, indent=0)
    return out

LANG_ADD = {}   # key -> (part key, part key): written as "<part1>: <part2>" in every language

def lang():
    keys = set()
    texts = {}
    for jl, bl in LANGS.items():
        f = JASSETS / "lang" / f"{jl}.json"
        if not f.exists():
            continue
        d = json.load(open(f, encoding="utf8"))
        extra = ROOT / "src_packs/lang" / f"{jl}.json"
        if extra.exists():
            d.update(json.load(open(extra, encoding="utf8")))
        texts[bl] = d
        keys |= set(d)
    en = texts["en_US"]
    kinds = [k for k, _ in cut_flower_kinds() if k != "generic"]
    names = vanilla_names(list(texts), [_title(k) for k in kinds])
    for bl, d in texts.items():
        merged = dict(en); merged.update(d)
        of = merged.get("item.nookworks.cut_flower.of", "Cut %s")
        for k in kinds:
            e = _title(k)
            merged[f"item.nookworks.cut_flower_{k}"] = of.replace("%s", names.get(bl, {}).get(e) or names.get("en_US", {}).get(e) or e)
        keys |= {f"item.nookworks.cut_flower_{k}" for k in kinds}
        for k, (a, b) in LANG_ADD.items():
            merged[k] = f"{merged.get(a, a)}: {merged.get(b, b)}"
        lines = []
        for k, v in merged.items():
            v = v.replace("\r", "").replace("\n", "~LINEBREAK~").replace("\t", " ")
            lines.append(f"{k}={v}")
        name = {"en_US": "Nookworks", "ja_JP": "Nookworks"}.get(bl, "Nookworks")
        desc = merged.get("nookworks.bedrock.pack_description", "Nookworks for Bedrock")
        for pack in (BP, RP):
            out = pack / "texts" / f"{bl}.lang"
            out.parent.mkdir(parents=True, exist_ok=True)
            extra = [f"pack.name={name}", f"pack.description={desc}"]
            out.write_text("\n".join(extra + (lines if pack is RP else [])) + "\n", encoding="utf8")
    for pack in (BP, RP):
        write_json(pack / "texts/languages.json", list(texts))
    return keys

# ---------------------------------------------------------------- recipes

BEDROCK_TAGS = {"minecraft:planks": "minecraft:planks", "minecraft:logs": "minecraft:logs",
                "minecraft:wool": "minecraft:wool", "minecraft:coals": "minecraft:coals",
                "minecraft:wooden_slabs": "minecraft:wooden_slabs",
                "minecraft:stone_crafting_materials": "minecraft:stone_crafting_materials",
                "minecraft:stone_tool_materials": "minecraft:stone_tool_materials",
                "minecraft:logs_that_burn": "minecraft:logs_that_burn"}

def ingredient_options(ing, tags):
    """Java ingredient -> list of Bedrock ingredient dicts (alternatives)."""
    if isinstance(ing, list):
        out = []
        for x in ing:
            out += ingredient_options(x, tags)
        return out
    if isinstance(ing, dict):
        ing = ing.get("item") or ing.get("items") or ing.get("ingredient") or ("#" + ing["tag"] if "tag" in ing else None)
        if isinstance(ing, (list, dict)):
            return ingredient_options(ing, tags)
    if ing.startswith("#"):
        t = ing[1:]
        if t in BEDROCK_TAGS:
            return [{"tag": BEDROCK_TAGS[t]}]
        items = tags.items(t)
        if not items:
            EMPTY_TAGS.add(t)
        return [{"item": bid(i)} for i in items] or [{"item": "minecraft:barrier"}]
    return [{"item": bid(ing)}]

def expand(slots, limit=24):
    """slots: {name: [options]} -> list of {name: option} combinations (capped)."""
    combos = [{}]
    for k, opts in slots.items():
        nxt = []
        for c in combos:
            for o in opts:
                d = dict(c); d[k] = o
                nxt.append(d)
                if len(nxt) >= limit:
                    break
            if len(nxt) >= limit:
                break
        combos = nxt
    return combos

def result_of(r):
    res = r["result"]
    if isinstance(res, str):
        return {"item": bid(res)}
    design = (res.get("components") or {}).get("nookworks:poster")
    if res.get("id") == "nookworks:poster" and design:
        return {"item": "nookworks:poster_" + design.split(":")[-1], "count": res.get("count", 1)}
    out = {"item": bid(res["id"])}
    if res.get("count", 1) != 1:
        out["count"] = res["count"]
    return out

STACK_ONE = set()
EMPTY_TAGS = set()

# Java's start-up settings as they are by default (NookworksStartupConfig): recipes made or left out by them
SETTING_DEFAULTS = {"flour_bakery": True, "vanilla_bread": True}

def condition_holds(c):
    """A NeoForge recipe condition with every feature on and every setting at its default."""
    t = c.get("type", "")
    if t in ("nookworks:available", "nookworks:feature", "neoforge:true"):
        return True
    if t == "nookworks:setting":
        if c["setting"] not in SETTING_DEFAULTS:
            warnings.append(f"recipe condition on unknown setting {c['setting']} (taken as on)")
        return SETTING_DEFAULTS.get(c["setting"], True) == c.get("is", True)
    if t == "neoforge:not":
        return not condition_holds(c["value"])
    if t == "neoforge:and":
        return all(condition_holds(x) for x in c["values"])
    if t == "neoforge:or":
        return any(condition_holds(x) for x in c["values"])
    if t == "neoforge:false":
        return False
    warnings.append(f"recipe condition {t} not known (taken as true)")
    return True

warnings = []

def disable_vanilla_recipes():
    """Java replaces some vanilla recipes (data/minecraft/recipe) under a condition: where it leaves vanilla's out by
    default (cookies, cake and pumpkin pie of wheat while the flour bakery is on), Bedrock's own recipe of that name is
    overridden by one no crafting table takes."""
    out = 0
    for f in sorted((JDATA / "minecraft/recipe").glob("*.json")):
        r = json.load(open(f, encoding="utf8"))
        conds = r.get("neoforge:conditions")
        if not conds or all(condition_holds(c) for c in conds):
            continue
        kind = "minecraft:recipe_shaped" if r["type"].endswith("shaped") else "minecraft:recipe_shapeless"
        body = {"description": {"identifier": f"minecraft:{f.stem}"}, "tags": ["nookworks_unused"],
                "unlock": [{"item": "minecraft:barrier"}], "result": {"item": bid(r["result"]["id"])}}
        if kind.endswith("shaped"):
            body.update(pattern=["#"], key={"#": {"item": "minecraft:barrier"}})
        else:
            body["ingredients"] = [{"item": "minecraft:barrier"}]
        write_json(BP / f"recipes/vanilla_off_{f.stem}.json", {"format_version": "1.21.60", kind: body})
        out += 1
    return out

def convert_recipes(tags):
    out_dir = BP / "recipes"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    machine = {}
    n = 0
    files = sorted((JDATA / "nookworks/recipe").rglob("*.json"))
    for f in files:
        r = json.load(open(f, encoding="utf8"))
        if not all(condition_holds(c) for c in r.get("neoforge:conditions", [])):
            continue          # left out by default in Java (soap without a pot: only with the kitchen off)
        name = str(f.relative_to(JDATA / "nookworks/recipe")).replace("\\", "/")[:-5].replace("/", "_")
        t = r["type"].replace("minecraft:", "").replace("nookworks:heating", "smelting").replace("nookworks:blast_heating", "blasting")
        rid = f"nookworks:{name}"
        recs = []
        if t == "crafting_shaped":
            slots = {k: ingredient_options(v, tags) for k, v in r["key"].items()}
            for i, combo in enumerate(expand(slots)):
                recs.append({"minecraft:recipe_shaped": {
                    "description": {"identifier": rid + (f"_{i}" if i else "")}, "tags": ["crafting_table"],
                    "pattern": r["pattern"], "key": combo, "result": result_of(r)}})
        elif t == "crafting_shapeless":
            slots = {str(i): ingredient_options(v, tags) for i, v in enumerate(r["ingredients"])}
            # order does not matter in a shapeless recipe: one recipe for each mix (three eggs of three kinds: 10)
            combos, seen = [], set()
            for c in expand(slots, limit=4096):
                sig = tuple(sorted(json.dumps(v, sort_keys=True) for v in c.values()))
                if sig not in seen:
                    seen.add(sig)
                    combos.append(c)
            for i, combo in enumerate(combos[:24]):
                recs.append({"minecraft:recipe_shapeless": {
                    "description": {"identifier": rid + (f"_{i}" if i else "")}, "tags": ["crafting_table"],
                    "ingredients": list(combo.values()), "result": result_of(r)}})
        elif t == "crafting_transmute":
            slots = {"a": ingredient_options(r["input"], tags), "b": ingredient_options(r["material"], tags)}
            for i, combo in enumerate(expand(slots)):
                recs.append({"minecraft:recipe_shapeless": {
                    "description": {"identifier": rid + (f"_{i}" if i else "")}, "tags": ["crafting_table"],
                    "ingredients": [combo["a"]] + [combo["b"]] * r.get("material_count", 1), "result": result_of(r)}})
        elif t in ("smelting", "blasting", "smoking", "campfire_cooking"):
            # Java gives the smoker its own recipes (every food has a _from_smoking twin)
            tag = {"smelting": ["furnace"], "blasting": ["blast_furnace"], "smoking": ["smoker"],
                   "campfire_cooking": ["campfire", "soul_campfire"]}[t]
            for i, o in enumerate(ingredient_options(r["ingredient"], tags)):
                recs.append({"minecraft:recipe_furnace": {
                    "description": {"identifier": rid + (f"_{i}" if i else "")}, "tags": tag,
                    "input": o, "output": result_of(r)["item"]}})
        elif t == "stonecutting":
            for i, o in enumerate(ingredient_options(r["ingredient"], tags)):
                recs.append({"minecraft:recipe_shapeless": {
                    "description": {"identifier": rid + (f"_{i}" if i else "")}, "tags": ["stonecutter"],
                    "ingredients": [o], "result": result_of(r)}})
        elif t == "smithing_transform" and not re.search(r"(hammer|sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$", r["base"]):
            # Bedrock's smithing table takes only gear: the rest is made at a crafting table from the same three
            recs.append({"minecraft:recipe_shapeless": {
                "description": {"identifier": rid}, "tags": ["crafting_table"],
                "ingredients": [{"item": bid(r["template"])}, {"item": bid(r["base"])}, ingredient_options(r["addition"], tags)[0]],
                "result": result_of(r)}})
        elif t == "smithing_transform":
            recs.append({"minecraft:recipe_smithing_transform": {
                "description": {"identifier": rid}, "tags": ["smithing_table"],
                "template": bid(r["template"]), "base": bid(r["base"]),
                "addition": ingredient_options(r["addition"], tags)[0].get("item", "minecraft:netherite_ingot"),
                "result": result_of(r)["item"]}})
        else:
            machine[name] = r          # nookworks:pot / heating / ... : handled by scripts
            continue
        for rec in recs:
            body = next(iter(rec.values()))
            if "recipe_shaped" in next(iter(rec)) or "recipe_shapeless" in next(iter(rec)):
                body["unlock"] = {"context": "AlwaysUnlocked"}
                res = body.get("result", {})
                if isinstance(res, dict) and res.get("item") in STACK_ONE:
                    res.pop("count", None)
        for i, rec in enumerate(recs):
            write_json(out_dir / f"{name}{'_' + str(i) if i else ''}.json", {"format_version": "1.21.60", **rec})
            n += 1
    return machine, n + disable_vanilla_recipes()

# ---------------------------------------------------------------- loot

def normalise_loot(o):
    """Java 26.x loot JSON -> the older shape scripts/lib/loot.js reads: `condition` -> `conditions` [..],
    `modifier` -> `functions` [..], match_block{state} -> block_state_property{properties}, predicate references
    ("minecraft:tool/can_shear") -> {condition: reference, name}."""
    if isinstance(o, list):
        return [normalise_loot(x) for x in o]
    if isinstance(o, str):
        return o
    if not isinstance(o, dict):
        return o
    o = {k: normalise_loot(v) for k, v in o.items()}
    if "condition" in o and not isinstance(o.get("condition"), str):
        c = o.pop("condition")
        o["conditions"] = (o.get("conditions") or []) + (c if isinstance(c, list) else [c])
    if "conditions" in o:
        o["conditions"] = [{"condition": "reference", "name": c} if isinstance(c, str) else c for c in o["conditions"]]
    if "modifier" in o:
        m = o.pop("modifier")
        o["functions"] = (o.get("functions") or []) + (m if isinstance(m, list) else [m])
    t = str(o.get("type", o.get("condition", ""))).replace("minecraft:", "")
    if t == "match_block" and "state" in o:
        o = {"condition": "block_state_property", "properties": o["state"]}
    if "type" in o and "condition" not in o and t in ("survives_explosion", "match_tool", "random_chance", "inverted",
                                                      "any_of", "all_of", "table_bonus", "block_state_property",
                                                      "random_chance_with_enchanted_bonus", "killed_by_player"):
        o["condition"] = o["type"]
    return o

def simple_self_drop(lt, block):
    """True when a Java block loot table only drops the block itself (the Bedrock default)."""
    # any function, or any condition other than surviving an explosion, needs the script's evaluation
    n = normalise_loot(lt)
    s = json.dumps(n)
    if '"functions"' in s:
        return False
    import re as _re
    if any(c.replace("minecraft:", "") != "survives_explosion" for c in _re.findall(r'"condition": "([^"]+)"', s)):
        return False
    pools = lt.get("pools", [])
    if len(pools) != 1:
        return False
    es = pools[0].get("entries", [])
    if len(es) != 1:
        return False
    e = es[0]
    return e.get("type") == "minecraft:item" and e.get("name") == f"nookworks:{block}" and not e.get("functions") \
        and not e.get("conditions") and not pools[0].get("conditions", [{"type": "minecraft:survives_explosion"}])[0].get("type", "").endswith("table_bonus")

def _plain_pool(p):
    """A pool of whole items, always one each (bar a blast): Bedrock's own loot table can give it."""
    cs = p.get("condition", p.get("conditions", []))
    cs = cs if isinstance(cs, list) else [cs]
    es = p.get("entries", [])
    return bool(es) and p.get("rolls", 1) == 1 and all(str(c.get("type", c.get("condition", ""))).endswith("survives_explosion") for c in cs) \
        and all(e.get("type") == "minecraft:item" and not any(k in e for k in ("modifier", "functions", "condition", "conditions")) for e in es)

# blocks whose plain pools went to Bedrock's own table (behaviors.NATIVE_LOOT) -> that table's path
NATIVE_TABLES = {}

def convert_loot(block_ids):
    """Plain drops stay with Bedrock; anything conditional is evaluated by the script from the Java table."""
    from behaviors import NATIVE_LOOT
    scripted = {}
    for f in (JDATA / "nookworks/loot_table/blocks").glob("*.json"):
        b = f.stem
        lt = json.load(open(f, encoding="utf8"))
        if b in NATIVE_LOOT and b in block_ids:
            # a plant Bedrock pops off its ground drops what its own table gives: the plain pools go there, the rest
            # (a ripe onion's extra) is still rolled by the script when it is broken
            plain = [p for p in lt.get("pools", []) if _plain_pool(p)]
            rest = [p for p in lt.get("pools", []) if not _plain_pool(p)]
            path = f"loot_tables/blocks/{b}.json"
            write_json(BP / path, {"pools": [{"rolls": 1, "entries": [{"type": "item", "name": bid(e["name"]), "weight": e.get("weight", 1)}
                                                                      for e in p["entries"]]} for p in plain]})
            NATIVE_TABLES[b] = path
            if rest:
                scripted[b] = normalise_loot({**lt, "pools": rest})
        elif b in block_ids and not simple_self_drop(lt, b):
            scripted[b] = normalise_loot(lt)
    write_json(BP / "loot_tables/empty.json", {"pools": []})
    return scripted

# ---------------------------------------------------------------- data for scripts

def export_script_data(machine_recipes, scripted_loot, tags, items_info, block_states, lang_keys):
    names = {}
    for i in set(items_info) | set(block_states) | {p.stem for p in (JASSETS / "items").glob("*.json")}:
        names[i] = convert_blocks.name_as(i) or (f"item.nookworks.{i}" if f"item.nookworks.{i}" in lang_keys else f"block.nookworks.{i}")
    data = {"nameKeys": names, "dataMaps": {}, "loot": {}, "machineRecipes": machine_recipes, "blockLoot": scripted_loot,
            "features": json.load(open(JRES / "nookworks/features.json", encoding="utf8")),
            "blockStates": block_states, "items": items_info, "renames": {k: bid(k) for k in RENAMES}, "posters": {}}
    for f in (JDATA / "nookworks/data_maps").rglob("*.json"):
        data["dataMaps"][f"{f.parent.name}/{f.stem}"] = json.load(open(f, encoding="utf8"))
    for sub in ("sifting", "sifting_fine", "distillation"):
        for f in (JDATA / "nookworks/loot_table" / sub).rglob("*.json"):
            key = sub + "/" + str(f.relative_to(JDATA / "nookworks/loot_table" / sub)).replace("\\", "/")[:-5]
            data["loot"][key] = normalise_loot(json.load(open(f, encoding="utf8")))
    for f in (JDATA / "nookworks/nookworks/poster").glob("*.json"):
        data["posters"][f.stem] = json.load(open(f, encoding="utf8"))
    from paths import VANILLA_JAVA
    pb = VANILLA_JAVA / "data/minecraft/loot_table/gameplay/piglin_bartering.json"
    if pb.exists():
        data["loot"]["piglin_bartering"] = normalise_loot(json.load(open(pb, encoding="utf8")))
    data["smelting"] = smelting_table(tags)
    data["campfire"] = smelting_table(tags, ("campfire_cooking",))
    data["crafting9"] = nine_to_one(tags)
    data["tags"] = tags.all_used(data)
    out = BP / "scripts/generated/data.js"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("// Generated by tools/convert.py from the Java mod's data. Do not edit.\nexport const DATA = "
                   + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf8")

def _recipes():
    from paths import VANILLA_JAVA
    for root in (VANILLA_JAVA / "data/minecraft/recipe", JDATA / "nookworks/recipe"):
        for f in root.rglob("*.json"):
            try:
                yield json.load(open(f, encoding="utf8"))
            except Exception:
                pass

def smelting_table(tags, types=("smelting",)):
    """Bedrock input id -> [result id, ticks, xp] for vanilla's and our furnace recipes."""
    out = {}
    for r in _recipes():
        if r.get("type", "").replace("minecraft:", "") not in types:
            continue
        res = r["result"]["id"] if isinstance(r["result"], dict) else r["result"]
        for o in ingredient_options(r["ingredient"], tags):
            if "item" in o:
                out.setdefault(o["item"], [bid(res), r.get("cookingtime", 200), r.get("experience", 0)])
    return out

def nine_to_one(tags):
    """Item -> result of the 3x3 recipe of nine of it (the Compressor)."""
    out = {}
    for r in _recipes():
        if r.get("type", "").replace("minecraft:", "") != "crafting_shaped":
            continue
        pat = r.get("pattern", [])
        if len(pat) != 3 or any(len(row) != 3 for row in pat) or len(set("".join(pat))) != 1 or " " in "".join(pat):
            continue
        k = pat[0][0]
        opts = ingredient_options(r["key"][k], tags)
        res = r["result"]
        for o in opts:
            if "item" in o:
                out.setdefault(o["item"], [bid(res["id"]), res.get("count", 1)])
    return out

INV_SIZES = list(range(1, 19)) + [27]

def inventory_entities():
    """nookworks:inv_<n>: the invisible entity in a block that gives it a chest-like screen (scripts/lib/invent.js)."""
    for n in INV_SIZES:
        write_json(BP / f"entities/inv_{n}.json", {"format_version": "1.21.90", "minecraft:entity": {
            "description": {"identifier": f"nookworks:inv_{n}", "is_spawnable": False, "is_summonable": True},
            "components": {
                "minecraft:inventory": {"container_type": "container", "inventory_size": n, "private": False, "restrict_to_owner": False},
                "minecraft:collision_box": {"width": 1.04, "height": 1.04},
                "minecraft:physics": {"has_gravity": False, "has_collision": False},
                "minecraft:pushable": {"is_pushable": False, "is_pushable_by_piston": False},
                "minecraft:knockback_resistance": {"value": 1},
                "minecraft:health": {"value": 1, "max": 1},
                "minecraft:damage_sensor": {"triggers": [{"cause": "all", "deals_damage": "no"}]},
                "minecraft:nameable": {"always_show": False, "allow_name_tag_renaming": False},
                "minecraft:persistent": {},
                "minecraft:fire_immune": {},
                "minecraft:type_family": {"family": ["nookworks_inv", "inanimate"]}}}})
        write_json(RP / f"entity/inv_{n}.entity.json", {"format_version": "1.10.0", "minecraft:client_entity": {"description": {
            "identifier": f"nookworks:inv_{n}", "materials": {"default": "entity_alphatest"},
            "textures": {"default": "textures/nookworks/misc/blank"}, "geometry": {"default": "geometry.nookworks.empty"},
            "render_controllers": ["controller.render.default"]}}})

def _patch_data(key, value):
    f = BP / "scripts/generated/data.js"
    t = f.read_text(encoding="utf8").rstrip().rstrip(";")
    t = t[:-1] + f',"{key}":' + json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "};\n"
    f.write_text(t, encoding="utf8")

def copy_overlay():
    """Hand-written files (scripts/, src_packs/) copied over the generated packs."""
    for src, dst in ((ROOT / "src_packs/bp", BP), (ROOT / "src_packs/rp", RP)):
        if src.exists():
            shutil.copytree(src, dst, dirs_exist_ok=True)
    import sys
    dev = "--dev" in sys.argv
    shutil.copytree(ROOT / "scripts", BP / "scripts", dirs_exist_ok=True,
                    ignore=None if dev else shutil.ignore_patterns("test"))
    (BP / "scripts/generated/dev.js").write_text(f"export const DEV = {'true' if dev else 'false'};\n", encoding="utf8")

def main():
    for p in (BP, RP):
        if p.exists():
            shutil.rmtree(p)
    manifests()
    poster_index = convert_posters.run(convert_items.item_tex, LANG_ADD)
    lang_keys = lang()
    tags = java_tags.Tags()
    meta = {}
    item_ids = {p.stem for p in (JASSETS / "items").glob("*.json")}
    for f in (JASSETS / "blockstates").glob("*.json"):
        if f.stem not in item_ids:
            meta[f.stem] = {"hidden": True}
    all_blocks = {f.stem for f in (JASSETS / "blockstates").glob("*.json")}
    scripted_loot = convert_loot(all_blocks)
    for b in scripted_loot:
        meta.setdefault(b, {}).setdefault("components", {})["minecraft:loot"] = "loot_tables/empty.json"
    for b, path in NATIVE_TABLES.items():
        meta.setdefault(b, {}).setdefault("components", {})["minecraft:loot"] = path
    for b, c in CROP_BLOCKS.items():
        meta.setdefault(b, {}).setdefault("components", {}).update(c)
    convert_blocks.copy_textures()
    block_states = convert_blocks.run(meta)
    block_ids = set(block_states)
    items, items_info = convert_items.convert(block_ids, lang_keys)
    wood_tags = {"minecraft:planks": 15, "minecraft:logs": 15, "minecraft:logs_that_burn": 15, "minecraft:wooden_slabs": 7.5}
    terrain = convert_blocks.terrain
    for tag, fuel in wood_tags.items():
        for jid in tags.items(tag):
            iid = jid.split(":")[1]
            if not jid.startswith("nookworks:") or iid not in block_states:
                continue
            it = items.setdefault(iid, {})
            if "block" in it or not it.get("components"):
                blk = json.load(open(BP / f"blocks/{iid}.json", encoding="utf8"))["minecraft:block"]["components"]
                mi = blk.get("minecraft:material_instances", {})
                tkey = (mi.get("north") or mi.get("*") or {}).get("texture")
                ikey = "nwb_" + iid
                convert_items.item_tex[ikey] = terrain.get(tkey, "textures/misc/missing_texture")
                it.pop("block", None)
                it["components"] = {"minecraft:display_name": {"value": f"block.nookworks.{iid}"}, "minecraft:icon": ikey,
                                    "minecraft:block_placer": {"block": f"nookworks:{iid}", "replace_block_item": True}}
            c = it["components"]
            c.setdefault("minecraft:tags", {"tags": []})["tags"].append(tag)
            c["minecraft:fuel"] = {"duration": fuel}
    fc_all = fuel_and_compost()
    for k, _ in cut_flower_kinds():
        if "cut_flower" in fc_all and k != "generic":
            fc_all[f"cut_flower_{k}"] = fc_all["cut_flower"]
    for iid, fc in fc_all.items():
        it = items.get(iid)
        if it is None:
            continue
        if "block" in it or not it.get("components"):
            # a block's own item: given an item file of its own to carry the fuel / compost components
            it.pop("block", None)
            blk = json.load(open(BP / f"blocks/{iid}.json", encoding="utf8"))["minecraft:block"]["components"]
            mi = blk.get("minecraft:material_instances", {})
            tkey = (mi.get("north") or mi.get("*") or {}).get("texture")
            ikey = "nwb_" + iid
            if ikey not in convert_items.item_tex:
                convert_items.item_tex[ikey] = terrain.get(tkey, "textures/misc/missing_texture")
            it["components"] = {"minecraft:display_name": {"value": f"block.nookworks.{iid}"}, "minecraft:icon": ikey,
                                "minecraft:block_placer": {"block": f"nookworks:{iid}", "replace_block_item": True}}
        if "fuel" in fc:
            it["components"]["minecraft:fuel"] = {"duration": fc["fuel"]}
        if "compost" in fc:
            it["components"]["minecraft:compostable"] = {"composting_chance": fc["compost"]}
    for iid, it in items.items():
        bp_ = it.get("components", {}).get("minecraft:block_placer")
        if bp_ and iid in PLANTS_ON:
            bp_["use_on"] = PLANTS_ON[iid]
        tc = tool_items.components(iid)
        if tc and "components" in it:
            it["components"].update(tc)
        if "components" in it:
            write_json(BP / f"items/{iid}.json", {"format_version": "1.21.90", "minecraft:item": {
                "description": {"identifier": f"nookworks:{iid}", "menu_category": menu_of(iid, it["components"])},
                "components": it["components"]}})
    for iid, comps in tool_items.extra_items(items).items():   # lit magnets, Earthmover hammers (tool_items.py)
        STACK_ONE.add(f"nookworks:{iid}")
        write_json(BP / f"items/{iid}.json", {"format_version": "1.21.90", "minecraft:item": {
            "description": {"identifier": f"nookworks:{iid}", "menu_category": {"category": "none"}},
            "components": comps}})
    for name, a in tool_items.attachables().items():
        write_json(RP / f"attachables/{name}.json", a)
    write_json(RP / "textures/terrain_texture.json", {"resource_pack_name": "nookworks", "texture_name": "atlas.terrain",
               "padding": 8, "num_mip_levels": 4,
               "texture_data": {k: {"textures": v} for k, v in sorted(convert_blocks.terrain.items())}})
    write_json(RP / "textures/item_texture.json", {"resource_pack_name": "nookworks", "texture_name": "atlas.items",
               "texture_data": {k: {"textures": v} for k, v in sorted(convert_items.item_tex.items())}})
    if convert_blocks.flipbooks:
        write_json(RP / "textures/flipbook_textures.json", convert_blocks.flipbooks)
    for iid, it in items.items():
        if it.get("components", {}).get("minecraft:max_stack_size") == 1:
            STACK_ONE.add(f"nookworks:{iid}")
    machine, nrec = convert_recipes(tags)
    export_script_data(machine, scripted_loot, tags, items_info, block_states, lang_keys)
    _patch_data("posterIndex", poster_index)
    _patch_data("sounds", convert_sounds.run())
    import behaviors as _bh   # tools: block facts scripts can't ask Bedrock (hardness, full cube, a Java block entity)
    _patch_data("hardness", convert_blocks.HARDNESS)
    _patch_data("fullCube", sorted(convert_blocks.FULL_CUBE))
    _patch_data("blockEntities", sorted(_bh.TICKING | _bh.KEEPS_DATA | _bh.KEEPS_CONTENTS))
    # the mod's items' furnace burn times in ticks, for the Generator (a script can't read an item's minecraft:fuel)
    _patch_data("fuel", {f"nookworks:{i}": round(it["components"]["minecraft:fuel"]["duration"] * 20)
                         for i, it in items.items() if "minecraft:fuel" in it.get("components", {})})
    ja = json.load(open(JASSETS / "lang/ja_jp.json", encoding="utf8"))
    _patch_data("nameJa", {b: ja.get(f"block.nookworks.{b}") or ja.get(f"item.nookworks.{b}") or b for b in block_ids})
    # machine statuses and modes in Japanese, for the names shown over machines (a name tag takes no translation)
    _patch_data("langJa", {k: v for k, v in ja.items() if k.startswith(("gui.nookworks.machine.status.", "gui.nookworks.redstone"))})
    inventory_entities()
    import convert_vases   # flowers in vases: an entity drawn as Java's vase_flower models
    _patch_data("vaseKinds", convert_vases.run())
    copy_overlay()
    if (JASSETS / "../../pack.png").exists():
        pass
    icon = JASSETS / "icon.png"
    for p in (BP, RP):
        src = ROOT / "src_packs/pack_icon.png"
        if src.exists():
            shutil.copyfile(src, p / "pack_icon.png")
    w = convert_blocks.warnings + convert_items.warnings + convert_sounds.warnings + warnings + [f"unknown bedrock id {u}" for u in sorted(UNKNOWN)] + [f"empty tag #{t}" for t in sorted(EMPTY_TAGS)]
    (ROOT / ".cache").mkdir(exist_ok=True)
    (ROOT / ".cache/convert_warnings.txt").write_text("\n".join(w), encoding="utf8")
    print(f"blocks {len(block_ids)}, items {sum(1 for i in items.values() if 'components' in i)} (+{sum(1 for i in items.values() if 'block' in i)} block items), "
          f"recipes {nrec}, machine recipes {len(machine)}, scripted loot {len(scripted_loot)}, warnings {len(w)}")

if __name__ == "__main__":
    main()
