"""Bedrock components for our tools and armour (Java's ToolMaterial / ArmorMaterial numbers)."""

# material: (durability, speed, attack bonus, tier tag, enchantability)
MATERIALS = {
    "stone": (131, 4, 1, "stone", 5), "copper": (190, 5, 1, "copper", 13), "iron": (250, 6, 2, "iron", 14),
    "golden": (32, 12, 0, "golden", 22), "diamond": (1561, 8, 3, "diamond", 10), "netherite": (2031, 9, 4, "netherite", 15),
    "velarium": (3400, 11, 5.5, "netherite", 18),
}
REPAIR = {"stone": "minecraft:cobblestone", "copper": "minecraft:copper_ingot", "iron": "minecraft:iron_ingot",
          "golden": "minecraft:gold_ingot", "diamond": "minecraft:diamond", "netherite": "minecraft:netherite_ingot",
          "velarium": "nookworks:tempered_velarium_ingot"}
BASE_DAMAGE = {"sword": 4, "axe": 6, "pickaxe": 2, "shovel": 2.5, "hoe": 1, "hammer": 4}
DIG_TAG = {"pickaxe": "minecraft:is_pickaxe_item_destructible", "axe": "minecraft:is_axe_item_destructible",
           "shovel": "minecraft:is_shovel_item_destructible", "hoe": "minecraft:is_hoe_item_destructible",
           "sword": "minecraft:is_sword_item_destructible", "hammer": "minecraft:is_pickaxe_item_destructible"}
ARMOR = {"helmet": ("slot.armor.head", 4, "head"), "chestplate": ("slot.armor.chest", 9, "torso"),
         "leggings": ("slot.armor.legs", 7, "legs"), "boots": ("slot.armor.feet", 4, "feet")}
VELARIUM_DEFENCE = {"helmet": 4, "chestplate": 9, "leggings": 7, "boots": 4}

def components(iid):
    if iid in ("magnet", "advanced_magnet"):   # an 8-tick cooldown on the switch (tools.md M1)
        return {"minecraft:cooldown": {"category": "nookworks.magnet", "duration": 0.4}}
    if iid == "wool_shears":   # Fine Shears (tools.md S1/S6): vanilla shears' speeds and enchantments, repaired with brass
        wool = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan",
                "purple", "blue", "brown", "green", "red", "black"]
        return {"minecraft:enchantable": {"slot": "shears", "value": 10},
                "minecraft:repairable": {"repair_items": [{"items": ["nookworks:brass_ingot"], "repair_amount": 80}]},
                "minecraft:digger": {"use_efficiency": True, "destroy_speeds": [
                    {"block": {"tags": "q.any_tag('minecraft:leaves')"}, "speed": 15}, {"block": "minecraft:web", "speed": 15},
                    {"block": "minecraft:vine", "speed": 2}, {"block": "minecraft:glow_lichen", "speed": 2}] +
                    [{"block": f"minecraft:{c}_wool", "speed": 5} for c in wool]}}
    for kind in BASE_DAMAGE:
        if iid.endswith("_" + kind):
            mat = iid[: -len(kind) - 1]
            if mat not in MATERIALS:
                return None
            dur, speed, bonus, tier, ench = MATERIALS[mat]
            if kind == "hammer":
                dur *= 4
                speed = max(1, round(speed * 0.4))
            c = {
                "minecraft:max_stack_size": 1,
                "minecraft:hand_equipped": True,
                "minecraft:durability": {"max_durability": dur},
                "minecraft:damage": round(BASE_DAMAGE[kind] + bonus),
                "minecraft:enchantable": {"slot": {"sword": "sword", "axe": "axe", "pickaxe": "pickaxe", "shovel": "shovel",
                                                   "hoe": "hoe", "hammer": "pickaxe"}[kind], "value": ench},
                "minecraft:digger": {"use_efficiency": True, "destroy_speeds": [
                    {"block": {"tags": f"q.any_tag('{DIG_TAG[kind]}')"}, "speed": speed}]},
                "minecraft:tags": {"tags": [f"minecraft:{tier}_tier", "minecraft:is_tool"] +
                                   ([f"minecraft:is_{kind}"] if kind != "hammer" else ["minecraft:is_pickaxe", "nookworks:hammer"]) +
                                   (["minecraft:transformable_items"] if mat == "diamond" else [])},
                "minecraft:repairable": {"repair_items": [{"items": [REPAIR[mat]], "repair_amount": dur // 4}]},
            }
            if kind == "sword":
                c["minecraft:can_destroy_in_creative"] = False
            return c
    for piece, (slot, _, _) in ARMOR.items():
        if iid == f"velarium_{piece}":
            return {
                "minecraft:max_stack_size": 1,
                "minecraft:wearable": {"slot": slot, "protection": VELARIUM_DEFENCE[piece]},
                "minecraft:durability": {"max_durability": {"helmet": 11, "chestplate": 16, "leggings": 15, "boots": 13}[piece] * 50},
                "minecraft:enchantable": {"slot": {"helmet": "armor_head", "chestplate": "armor_torso", "leggings": "armor_legs", "boots": "armor_feet"}[piece], "value": 18},
                "minecraft:repairable": {"repair_items": [{"items": ["nookworks:tempered_velarium_ingot"], "repair_amount": 200}]},
                "minecraft:tags": {"tags": ["minecraft:is_armor", "minecraft:netherite_tier"]},
            }
    return None

def extra_items(items):
    """Bedrock-only items, hidden from the menu: a switched-on magnet (glint; Bedrock's glint is per item id) and
    each hammer with the Earthmover enchantment (Bedrock items take no custom enchantments: the hammer becomes
    <hammer>_earthmover, which also digs what a shovel or axe does). Copies of the item's own components."""
    out = {}
    for iid in ("magnet", "advanced_magnet"):
        c = items.get(iid, {}).get("components")
        if c:
            out[iid + "_on"] = {**c, "minecraft:glint": True}
    for iid, it in items.items():
        c = it.get("components")
        if not c or not iid.endswith("_hammer") or iid[: -len("_hammer")] not in MATERIALS:
            continue
        e = {**c, "minecraft:glint": True}
        dig = dict(c["minecraft:digger"])
        speed = dig["destroy_speeds"][0]["speed"]
        dig["destroy_speeds"] = dig["destroy_speeds"] + [
            {"block": {"tags": f"q.any_tag('{DIG_TAG[k]}')"}, "speed": speed} for k in ("shovel", "axe")]
        e["minecraft:digger"] = dig
        e["minecraft:tags"] = {"tags": c["minecraft:tags"]["tags"] + ["nookworks:earthmover"]}
        out[iid + "_earthmover"] = e
    return out

def attachables():
    """RP attachables for the Velarium armour (vanilla armour geometry by id, our own texture)."""
    out = {}
    for piece, (slot, _, _) in ARMOR.items():
        tex = "textures/nookworks/entity/equipment/humanoid_leggings/velarium" if piece == "leggings" else \
              "textures/nookworks/entity/equipment/humanoid/velarium"
        geo = {"helmet": "geometry.humanoid.armor.helmet", "chestplate": "geometry.humanoid.armor.chestplate",
               "leggings": "geometry.humanoid.armor.leggings", "boots": "geometry.humanoid.armor.boots"}[piece]
        out[f"velarium_{piece}"] = {"format_version": "1.10.0", "minecraft:attachable": {"description": {
            "identifier": f"nookworks:velarium_{piece}",
            "materials": {"default": "armor", "enchanted": "armor_enchanted"},
            "textures": {"default": tex, "enchanted": "textures/misc/enchanted_item_glint"},
            "geometry": {"default": geo},
            "scripts": {"parent_setup": f"v.{'helmet' if piece == 'helmet' else 'chest' if piece == 'chestplate' else 'leg' if piece == 'leggings' else 'boot'}_layer_visible = 0.0;"},
            "render_controllers": ["controller.render.armor"]}}}
    return out
