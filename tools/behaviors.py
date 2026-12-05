"""Hand-kept per-block extras for the generated block JSON: which blocks tick for scripts, and Bedrock
components with no Java counterpart in the data (crafting stations, ...)."""

TICK_INTERVAL = 10   # scripts/lib/blocks.js TICK

# blocks whose script runs every TICK_INTERVAL ticks
TICKING = {
    "generator", "diesel_generator", "creative_generator", "crusher", "sifter", "electric_furnace", "stone_maker",
    "printing_press", "electrolytic_cell", "retort", "distiller", "stirring_tank", "oil_press", "water_pump",
    "recycler", "compressor", "rice_polisher", "noodle_maker", "laser", "planter", "motor", "spawn_egg_brewer",
    "repair_box", "iron_pot", "nukadoko", "grill", "copper_tank", "mercury_tank", "experience_tank", "absorption_pad",
    "item_sorter", "precision_sorter", "item_warp_sender", "horizontal_item_warp_sender", "magnet_chest",
    "trash_can", "nested_timer", "dark_matter", "warp_anchor", "spawner_controller", "spawner_link_sender",
    "trading_counter", "barter_terminal", "hand_quern", "drive_wheel", "valve", "sight_glass", "copper_pipe",
    "mercury_pipe", "experience_pipe", "oil_lamp", "bread_tray", "drying_rack", "dice", "condenser",
    "iron_storage_barrel", "gold_storage_barrel", "diamond_storage_barrel", "netherite_storage_barrel",
    "velarium_storage_barrel", "wooden_tray", "filament_bulb", "valve", "hub_stone",
}

from pathlib import Path
# blocks whose scripts handle a tap (dumped from the scripts by the probe_api test into tools/interactive_blocks.txt);
# a block with onPlayerInteract takes every tap, so a held block can't be placed against it without sneaking
_INTERACTIVE = set(Path(__file__).with_name("interactive_blocks.txt").read_text().split())     if Path(__file__).with_name("interactive_blocks.txt").exists() else None

# tanks keep their liquid in their item, as Java's (one to a stack, as item data needs); the Experience Tank does not
KEEPS_CONTENTS = {"copper_tank", "mercury_tank", "retort", "distiller", "stirring_tank"}
# the wall-mounted forms drop and are named as the standing ones (Java's overrideLootTable/overrideDescription)
DROPS_AS = {"wall_sconce": "sconce", "dawnwood_wall_sign": "dawnwood_sign", "dawnwood_wall_hanging_sign": "dawnwood_hanging_sign",
            "hanging_planter_green_trail": None, "hanging_planter_pink_trail": None, "hung_sweet_berries": None}
# plants come off when what they stand on goes: crops on farmland or tilled Nourished Soil (Java's SUPPORTS_CROPS and
# FertileSoilBlock.canSustainPlant), the sapling on Java's SUPPORTS_VEGETATION
TILLED_SOIL = {"name": "nookworks:nourished_soil", "states": {"nookworks:tilled": True}}
_SOIL = ["minecraft:farmland", TILLED_SOIL]
_DIRT = ["minecraft:dirt", "minecraft:grass_block", "minecraft:podzol", "minecraft:coarse_dirt", "minecraft:moss_block", "minecraft:farmland", "nookworks:nourished_soil", "minecraft:dirt_with_roots", "minecraft:mud",
         "minecraft:mycelium", "minecraft:pale_moss_block", "minecraft:muddy_mangrove_roots"]
PLACED_ON = {"onions": _SOIL, "sunflower_crop": _SOIL, "end_sprout": _SOIL, "dawnwood_sapling": _DIRT}
# their plain drops go in Bedrock's own loot table, so a plant popped off its ground still drops them (convert.py)
NATIVE_LOOT = set(PLACED_ON)
TWO_HIGH = {"dawnwood_door", "daemon_door", "if_mirror", "standing_mirror", "recycler"}
KEEPS_DATA = {"crate", "magnet_chest", "placed_books", "book_row", "bookend", "placed_bottles", "wooden_tray", "plate",
              "grill", "nukadoko", "iron_pot", "daemon_door", "if_mirror", "standing_mirror", "spawner_link_receiver",
              "spawner_link_sender", "drive_wheel", "trash_can"}

def extra_components(bid):
    c = {"nookworks:behavior": {}}
    if _INTERACTIVE is None or bid in _INTERACTIVE:
        c["nookworks:interactive"] = {}
    if bid in TICKING or bid in KEEPS_DATA:
        c["minecraft:movable"] = {"movement_type": "immovable"}   # their data and screen stay where they were
    if bid in TICKING:
        c["nookworks:ticking"] = {}
        n = TICK_EVERY.get(bid, TICK_INTERVAL)
        c["minecraft:tick"] = {"interval_range": [n, n], "looping": True}
    if bid in KEEPS_CONTENTS:
        c["minecraft:loot"] = "loot_tables/empty.json"   # scripts drop it with what it holds
    if bid in TWO_HIGH:
        c["minecraft:loot"] = "loot_tables/empty.json"   # scripts drop one item for the pair
    if bid in ("corn", "wine_glass", "mug", "pebbles"):
        c["minecraft:loot"] = "loot_tables/empty.json"   # scripts drop them (ripe ears; one per stacked piece)
    if bid == "crate":
        c["minecraft:loot"] = "loot_tables/empty.json"   # scripts drop it, with what it holds
    if bid == "plate":
        c["minecraft:loot"] = "loot_tables/empty.json"   # scripts drop it, unless the dish on it has it as its own plate
    if bid == "placed_bowls":
        c.update(PLACED_BOWLS)
    if bid == "placed_books":
        c["minecraft:geometry"] = PLACED_BOOKS
        c["minecraft:selection_box"] = {"origin": [-6.5, 0, -6.5], "size": [13, 9, 13]}   # the whole pile can be clicked
    if bid == "liquid_experience_cauldron":
        c["minecraft:light_emission"] = 7   # Java's cauldron(..., 7)
    if bid in ("iron_workbench", "brass_workbench"):
        c["minecraft:crafting_table"] = {"crafting_tags": ["crafting_table", "nookworks_workbench"], "table_name": f"block.nookworks.{bid}"}
    if bid == "nourished_soil":
        c["minecraft:entity_fall_on"] = {"min_fall_distance": 0.5}   # trodden tilled soil is ruined (scripts' fallOn)
        # Java puts it in #minecraft:dirt: Bedrock's bamboo and pink petals then take it (its flowers and saplings don't)
        c["tag:dirt"] = {}
    return c

# multipart entries left out (Bedrock shows at most 64 conditional bones); scripts only use the states kept
SKIP_PARTS = {
    "sight_glass": lambda when: str((when or {}).get("level")) in ("1", "3", "5"),
}

# Java's placed liquids (LiquidBlock): Bedrock has no custom fluids, and a block id would clash with the bottle item
# of the same name (nookworks:methanol): not made
NOT_MADE = {"mercury", "liquid_experience", "vegetable_oil", "biodiesel", "methanol", "wood_vinegar"}

def _bell(bs):
    """Machine Bell: Java has 324 parts (seven heights on a wall, seven pad depths to reach a machine's panel); Bedrock
    shows 64 conditional bones at most, so the bell keeps its middle height and no pad."""
    parts = []
    for p in bs["multipart"]:
        w = dict(p.get("when") or {})
        if "inset" in w or (w.get("face") == "wall" and w.get("shift") != "3"):
            continue
        w.pop("shift", None)
        parts.append({**p, "when": w})
    return {"multipart": parts}
# the bell looks at the machines beside it every 10 ticks (Java's scheduled tick) and rings: POWERED, a signal with it
TICKING |= {"machine_bell"}
# the sorters of old become Item Sorters with a gear once loaded (Java's LegacySorterBlock)
TICKING |= {"gold_sorter", "diamond_sorter", "netherite_sorter"}

# every value of a Java enum property whose blockstate file names only some (regex on the property name)
PROP_VALUES = {("*", r"drink_\d"): ["empty", "water"], ("placed_bottles", "bottles"): [1, 2, 3, 4]}
# the Sight Glass shows nothing while nothing flows
PROP_VALUES[("sight_glass", "content")] = ["empty", "water", "oil", "biodiesel", "methanol", "other"]
PROP_VALUES[("sight_glass", "level")] = [0, 1, 2, 3, 4, 5, 6]
# the Oil Press's tray shows no oil while it holds none (Java OIL 0..2; its blockstate names only 1 and 2)
PROP_VALUES[("oil_press", "oil")] = [0, 1, 2]
# a number state whose Java default is not its lowest value (Bedrock takes the first listed): fresh Nourished Soil is full
STATE_DEFAULTS = {("nourished_soil", "richness"): 3}
# cauldrons of mercury and liquid experience hurt what is in them (scripts look every TICK_INTERVAL)
TICKING |= {"mercury_cauldron", "liquid_experience_cauldron"}
# properties a block has in Java but its models never test (scripts set them; a light permutation reads them)
EXTRA_PROPS = {"placed_bottles": {"lit": [False, True]}, "hanging_planter_green": {"trimmed": [False, True]},
               "hanging_planter_pink": {"trimmed": [False, True]}, "oil_lamp": {"lit": [False, True]}}
EXTRA_PROPS["machine_bell"] = {"powered": [False, True]}
# the die shows the face it rests on (Java VALUE, drawn by a renderer there) and lies turned one of four ways
EXTRA_PROPS["dice"] = {"value": [1, 2, 3, 4, 5, 6], "turn": [0, 1, 2, 3]}
# Dawnwood leaves set by a player never decay, a sapling grows in two stages (Java LeavesBlock PERSISTENT, SaplingBlock STAGE)
EXTRA_PROPS["dawnwood_leaves"] = {"persistent": [False, True]}
EXTRA_PROPS["dawnwood_sapling"] = {"stage": [0, 1]}
# blocks whose script looks more often than every TICK_INTERVAL: a line of Hub Stones passes a signal on in 2 ticks a
# stone, a die sees a short pulse and tumbles; the Daemon door opens and shuts as a signal comes and goes (Java DoorBlock)
TICK_EVERY = {"hub_stone": 2, "dice": 2, "daemon_door": 2}
TICKING |= {"daemon_door"}

# Java's shapes where the model's outline differs: (state condition or None for the default, lo, hi) in px; Bedrock
# boxes are one box, so a Java union becomes its bounds
SHAPES = {
    "iron_pot": [(None, [2, 0, 2], [14, 7, 14]), ("q.block_state('nookworks:on_grill')", [0, 0, 0], [16, 8, 16])],
    "frying_pan": [(None, [1, 0, 1], [15, 3, 15]), ("q.block_state('nookworks:on_grill')", [0, 0, 0], [16, 4, 16])],
}
class _Shapes(dict):
    """Every glazed pot, empty or with its plant: Java's FlowerPotBlock shape (6 px round, 6 high), not the plant's."""
    @staticmethod
    def _pot(k):
        return isinstance(k, str) and (k == "glazed_flower_pot" or k.startswith("glazed_potted_"))
    def __contains__(self, k):
        return dict.__contains__(self, k) or self._pot(k)
    def __missing__(self, k):
        if self._pot(k):
            return [(None, [5, 0, 5], [11, 6, 11])]
        raise KeyError(k)
SHAPES = _Shapes(SHAPES)
# reached past, never bumped into (Java's empty collision shape)
NO_COLLISION = {"kitchen_tap"}

# blockstate rewrites before conversion
BLOCKSTATE_FIX = {"machine_bell": _bell}

# redstone output (Bedrock's minecraft:redstone_producer) while a state holds
REDSTONE_WHEN = {
    "dawnwood_button": "q.block_state('nookworks:powered')",
    "dawnwood_pressure_plate": "q.block_state('nookworks:powered')",
    "nested_timer": "q.block_state('nookworks:powered')",
    "machine_bell": "q.block_state('nookworks:powered') && q.block_state('nookworks:signal')",
}

# blocks Java draws with a renderer (no model): a model of ours stands in
MODEL_OVERRIDE = {
    "placed_books": "nookworks:block/placed_book_plain",
    "book_row": "nookworks:block/placed_book_plain_tall",
    "dice": "nookworks:block/dice_1",
    "drive_wheel": "nookworks:block/drive_wheel",
    "repair_box": "nookworks:block/repair_box",
    "daemon_door": "nookworks:block/daemon_door",
    "warp_anchor": ["nookworks:block/warp_anchor_ring", "nookworks:block/warp_anchor_core"],
}
TICKING |= {"chimney", "stone_brick_chimney", "nether_brick_chimney", "cobblestone_chimney", "ventilation_fan"}
# decor: lamps that follow a signal or fall without support, chimes, sconce flames, vessels with flowers, planters
TICKING |= {"gas_lamp", "wind_chime", "sconce", "wall_sconce", "placed_bottles", "wine_glass", "mug",
            "hanging_planter_green", "hanging_planter_pink"}
KEEPS_DATA |= {"wine_glass", "mug"}
# ventilation: hoods and flues look for smoke to draw off (scripts/features/ventilation.js)
TICKING |= {"range_hood", "brick_flue", "cobblestone_flue", "nether_brick_flue", "stone_brick_flue"}
# books laid down fall without their floor; an enchanted one's glyphs rise off it
TICKING |= {"placed_books"}
# a pile of one to three books (Java draws them with a renderer): src_packs/rp/models/blocks/placed_books_pile.geo.json
EXTRA_PROPS["placed_books"] = {"books": [1, 2, 3]}
PLACED_BOOKS = {"identifier": "geometry.nookworks.placed_books_pile", "bone_visibility": {
    "b1": "q.block_state('nookworks:books') >= 2", "b2": "q.block_state('nookworks:books') >= 3"}}
# kitchen: the pan, tap and stove work by script; a plate or bowls set down come off when what holds them up goes
TICKING |= {"frying_pan", "electric_stove", "kitchen_tap", "plate", "placed_bowls"}
KEEPS_DATA |= {"frying_pan", "kitchen_tap", "electric_stove", "placed_bowls"}
# bowls set down (Java draws them with a renderer): one or two plain wooden bowls stand in, 7 px apart across facing
EXTRA_PROPS["placed_bowls"] = {"bowls": [1, 2], "facing": ["north", "east", "south", "west"]}
PLACED_BOWLS = {
    "minecraft:geometry": {"identifier": "geometry.nookworks.placed_bowls_standin", "bone_visibility": {
        "one": "q.block_state('nookworks:bowls') == 1",
        "two_x": "q.block_state('nookworks:bowls') == 2 && (q.block_state('minecraft:cardinal_direction') == 'north' || q.block_state('minecraft:cardinal_direction') == 'south')",
        "two_z": "q.block_state('nookworks:bowls') == 2 && (q.block_state('minecraft:cardinal_direction') == 'east' || q.block_state('minecraft:cardinal_direction') == 'west')"}},
    "minecraft:material_instances": {"*": {"texture": "nwv_planks_oak", "render_method": "opaque"}},
    "minecraft:collision_box": {"origin": [-7, 0, -7], "size": [14, 4, 14]},
    "minecraft:selection_box": {"origin": [-7, 0, -7], "size": [14, 4, 14]},
}
# the Ventilation Fan's switch, signal and drive (Java's VentFanBlock; its renderer turns the blades)
EXTRA_PROPS["ventilation_fan"] = {p: [False, True] for p in ("on", "switched", "powered", "driven")}
def _fan_blades(bs):
    """Ventilation Fan: its blades (Java's VentFanRenderer turns them, facing as the block) drawn still with it."""
    parts = []
    for key, v in bs["variants"].items():
        v = v[0] if isinstance(v, list) else v
        when = dict(kv.split("=") for kv in key.split(",") if kv)
        for m in (v["model"], "nookworks:block/ventilation_fan_blades"):
            parts.append({"when": when, "apply": {**v, "model": m}})
    return {"multipart": parts}
BLOCKSTATE_FIX["ventilation_fan"] = _fan_blades
# the water or oil in a pot and the film of oil in a pan (Java's IronPotRenderer draws the flat pot_water, pot_oil and
# pan_oil at floor + 0.5..4 px by the amount, the pan's at floor + 0.15 px a pixel away from its handle): the flat
# models raised to four depths are parts of the block, chosen by states the scripts set (kitchen_pot.js showLiquid)
import models as _M
PROP_VALUES[("iron_pot", "liquid")] = ["none", "water", "oil"]
def _pot_liquid(bs):
    parts = list(bs["multipart"])
    for grill in (0, 1):
        for kind in ("water", "oil"):
            for depth in (1, 2, 3, 4):
                mid = f"nookworks:block/pot_{kind}_{depth}" + ("_on_grill" if grill else "")
                _M.SHIFTED[mid] = (f"nookworks:block/pot_{kind}", [0, 2 + grill + 0.5 + 3.5 * depth / 4, 0])
                parts.append({"when": {"liquid": kind, "depth": str(depth), "on_grill": str(bool(grill)).lower()},
                              "apply": {"model": mid}})
    return {"multipart": parts}
BLOCKSTATE_FIX["iron_pot"] = _pot_liquid
def _pan_oil(bs):
    parts = list(bs["multipart"])
    for grill in (0, 1):
        mid = "nookworks:block/pan_oil_film" + ("_on_grill" if grill else "")
        _M.SHIFTED[mid] = ("nookworks:block/pan_oil", [0, 1 + grill + 0.15, 1])
        for facing, y in (("north", 0), ("east", 90), ("south", 180), ("west", 270)):
            parts.append({"when": {"oil": "true", "facing": facing, "on_grill": str(bool(grill)).lower()},
                          "apply": {"model": mid, "y": y}})
    return {"multipart": parts}
BLOCKSTATE_FIX["frying_pan"] = _pan_oil
