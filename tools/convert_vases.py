"""Flowers standing in vases (Java's VaseRenderer): one entity, nookworks:vase_flower, whose int property nookworks:look
picks a geometry and texture made from the mod's vase_flower models (kind x height), and whose float properties
nookworks:lean_x / lean_z lean it at the rim. Each look's textures are put side by side on one sheet.

Java turns the model by the flower's turn; the entity stands turned by turn + 180 (Bedrock draws an entity's model
the other way round), so the models are converted as block models are (tools/models.py)."""
import json
from PIL import Image
from paths import JASSETS, BP, RP
import models as M

HEIGHTS = ["_up2", "_up1", "", "_cut1", "_cut2"]
WHOLE = 2
PARTS = ["vase_flower", "vase_flower_front", "vase_flower_side", "vase_flower_glow_front", "vase_flower_glow_side"]
SLOT = 32        # each texture on a look's sheet, px
NECK = 4.5       # where the stems leave the vessel: the lean's pivot

def write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1, ensure_ascii=False), encoding="utf8")

def kinds():
    """The flowers Cut Flowers are made of (items/cut_flower.json), then the Dead Twig."""
    f = JASSETS / "items/cut_flower.json"
    out = []
    if f.exists():
        for c in json.load(open(f, encoding="utf8"))["model"].get("cases", []):
            for w in (c["when"] if isinstance(c["when"], list) else [c["when"]]):
                out.append(w)
    return out + ["nookworks:dead_twig"]

def model_of(flower, part, height):
    """VaseRenderer.model: the nearest height a model is made for, toward the whole stem's."""
    ns, path = flower.split(":")
    toward = 1 if height < WHOLE else -1
    at = height
    while True:
        mid = f"nookworks:{part}{HEIGHTS[at]}/{ns}/{path}"
        if (JASSETS / f"models/{part}{HEIGHTS[at]}/{ns}/{path}.json").exists():
            return mid
        if at == WHOLE:
            return None
        at += toward

def tex_file(tex_id):
    ns, p = tex_id.split(":", 1)
    return JASSETS / f"textures/{p}.png" if ns == "nookworks" else None

def look(flower, height, name):
    """One look: its geometry and its sheet (None when nothing of it is drawn)."""
    texs = []
    cubes = []
    def slot_of(tex):
        if tex not in texs:
            texs.append(tex)
        return str(texs.index(tex))
    for part in PARTS:
        mid = model_of(flower, part, height)
        if not mid:
            continue
        model = M.load(mid)
        for el in model["elements"] or []:
            c = M.cube(el, model, slot_of)
            for face, fd in list(c["uv"].items()):
                i = int(fd.pop("material_instance"))
                fd.pop("uv_rotation", None)
                fd["uv"] = [fd["uv"][0] + 16 * i, fd["uv"][1]]
            if c["uv"]:
                cubes.append(c)
    if not cubes or not all(tex_file(t) and tex_file(t).exists() for t in texs):
        return None
    sheet = Image.new("RGBA", (SLOT * len(texs), SLOT), (0, 0, 0, 0))
    for i, t in enumerate(texs):
        im = Image.open(tex_file(t)).convert("RGBA").resize((SLOT, SLOT), Image.NEAREST)
        sheet.paste(im, (SLOT * i, 0))
    out = RP / f"textures/nookworks_vase/{name}.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)
    return {"description": {"identifier": f"geometry.nookworks.vase_flower.{name}", "texture_width": 16 * len(texs),
                            "texture_height": 16, "visible_bounds_width": 1.5, "visible_bounds_height": 2,
                            "visible_bounds_offset": [0, 0.75, 0]},
            "bones": [{"name": "root", "pivot": [0, 0, 0]},
                      {"name": "lean", "parent": "root", "pivot": [0, NECK, 0], "cubes": cubes}]}

def run():
    """Writes the entity, its looks and their controller; returns the kinds (item path of each flower, in look order:
    look = kind * 5 + height)."""
    ks = kinds()
    geos, textures, names = [], {}, []
    for k, flower in enumerate(ks):
        for h in range(len(HEIGHTS)):
            name = f"l{k * len(HEIGHTS) + h}"
            g = look(flower, h, name)
            if g is None:
                g = {"description": {"identifier": f"geometry.nookworks.vase_flower.{name}", "texture_width": 16, "texture_height": 16},
                     "bones": [{"name": "root", "pivot": [0, 0, 0]}, {"name": "lean", "parent": "root", "pivot": [0, NECK, 0]}]}
                textures[name] = "textures/nookworks/misc/blank"
            else:
                textures[name] = f"textures/nookworks_vase/{name}"
            geos.append(g)
            names.append(name)
    n = len(names)
    write_json(RP / "models/entity/vase_flower.geo.json", {"format_version": "1.12.0", "minecraft:geometry": geos})
    write_json(BP / "entities/vase_flower.json", {"format_version": "1.21.90", "minecraft:entity": {
        "description": {"identifier": "nookworks:vase_flower", "is_spawnable": False, "is_summonable": True, "properties": {
            "nookworks:look": {"type": "int", "range": [0, max(1, n - 1)], "default": 0, "client_sync": True},
            "nookworks:lean_x": {"type": "float", "range": [-20.0, 20.0], "default": 0.0, "client_sync": True},
            "nookworks:lean_z": {"type": "float", "range": [-20.0, 20.0], "default": 0.0, "client_sync": True}}},
        "components": {
            "minecraft:collision_box": {"width": 0.01, "height": 0.01},
            "minecraft:custom_hit_test": {"hitboxes": [{"width": 0, "height": 0, "pivot": [0, 0, 0]}]},
            "minecraft:physics": {"has_gravity": False, "has_collision": False},
            "minecraft:pushable": {"is_pushable": False, "is_pushable_by_piston": False},
            "minecraft:knockback_resistance": {"value": 1},
            "minecraft:health": {"value": 1, "max": 1},
            "minecraft:damage_sensor": {"triggers": [{"cause": "all", "deals_damage": "no"}]},
            "minecraft:persistent": {},
            "minecraft:fire_immune": {},
            "minecraft:type_family": {"family": ["nookworks_vase_flower", "inanimate"]}}}})
    write_json(RP / "entity/vase_flower.entity.json", {"format_version": "1.10.0", "minecraft:client_entity": {"description": {
        "identifier": "nookworks:vase_flower", "materials": {"default": "entity_alphatest"},
        "textures": textures, "geometry": {nm: f"geometry.nookworks.vase_flower.{nm}" for nm in names},
        "animations": {"lean": "animation.nookworks.vase_flower.lean"}, "scripts": {"animate": ["lean"]},
        "render_controllers": ["controller.render.nookworks.vase_flower"]}}})
    write_json(RP / "animations/vase_flower.animation.json", {"format_version": "1.8.0", "animations": {
        "animation.nookworks.vase_flower.lean": {"loop": True, "bones": {"lean": {
            "rotation": ["q.property('nookworks:lean_x')", 0, "q.property('nookworks:lean_z')"]}}}}})
    write_json(RP / "render_controllers/vase_flower.render_controllers.json", {"format_version": "1.10.0", "render_controllers": {
        "controller.render.nookworks.vase_flower": {
            "arrays": {"textures": {"Array.looks": [f"Texture.{nm}" for nm in names]},
                       "geometries": {"Array.shapes": [f"Geometry.{nm}" for nm in names]}},
            "geometry": "Array.shapes[q.property('nookworks:look')]", "materials": [{"*": "Material.default"}],
            "textures": ["Array.looks[q.property('nookworks:look')]"]}}})
    return [f.split(":")[1] for f in ks]
