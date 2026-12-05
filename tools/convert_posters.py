"""Posters and labels for Bedrock: one item per design (nookworks:poster_<name>), and one wall entity per size
(nookworks:poster_<w>x<h>) whose picture is chosen by its int property nookworks:design. Labels are a small wall
entity showing its item's name. A poster's frame (Java's poster.PictureFrames) is its int property nookworks:frame:
0 none, else FRAMES' index + 1 (even: a glowing one, the picture lit); its rim is drawn as Java's client/render/FrameRims
draws it."""
import json
from paths import JDATA, BP, RP

# what frames a poster, in the order of the nookworks:frame property (scripts/features/posters.js reads DATA.posterFrames)
FRAMES = ["minecraft:frame", "minecraft:glow_frame", "nookworks:dark_oak_item_frame", "nookworks:dark_oak_glow_item_frame",
          "nookworks:brass_item_frame", "nookworks:brass_glow_item_frame"]
GLOW = "q.property('nookworks:frame') > 0 && math.mod(q.property('nookworks:frame'), 2) == 0"
PLAIN = "q.property('nookworks:frame') > 0 && math.mod(q.property('nookworks:frame'), 2) == 1"
WALL = 0.48   # the wall behind a poster, in pixels: it hangs 0.03 of a block out

def _f(u, v, du, dv):
    return {"uv": [u, v], "uv_size": [du, dv]}

def _m(u, v, du, dv):
    """_f with u the other way: Java's u runs along its x, the model's -X."""
    return {"uv": [u + du, v], "uv_size": [-du, dv]}

def rim_geo(gid, w, h, moulded):
    """The rim inside the picture's edge, standing out from the wall (Java FrameRims.plain / moulding). x is Java's,
    from the picture's left as Java keeps it, which is the viewer's right: the model's +X. As in block geometry (see
    tools/models.py) the "east" face is on the model's -X side, "west" on +X; north u runs -X to +X, up and down u -X
    to +X with up's v from +Z (the wall) out and down's v from -Z (out) to the wall."""
    W, H = 16 * w, 16 * h
    cubes = []
    def cube(x0, x1, y0, y1, depth, faces):
        cubes.append({"origin": [W / 2 - x1, y0, WALL - depth], "size": [x1 - x0, y1 - y0, depth], "uv": faces})
    if not moulded:
        # a sixteenth wide and out: the top and bottom runs the whole width, the sides between; a block of texture a block
        for c in range(w):
            top = {"north": _m(0, 0, 16, 1), "down": _m(0, 1, 16, 1), "up": _m(0, 0, 16, 1)}
            bottom = {"north": _m(0, 15, 16, 1), "up": _m(0, 14, 16, 1), "down": _m(0, 15, 16, 1)}
            if c == 0:   # Java's left end, the model's +X
                top["west"], bottom["west"] = _f(15, 0, 1, 1), _f(15, 15, 1, 1)
            if c == w - 1:
                top["east"], bottom["east"] = _f(0, 0, 1, 1), _f(0, 15, 1, 1)
            cube(16 * c, 16 * c + 16, H - 1, H, 1, top)
            cube(16 * c, 16 * c + 16, 0, 1, 1, bottom)
        for r in range(h):
            y0, y1 = max(16 * r, 1), min(16 * r + 16, H - 1)
            v0, n = 16 * r + 16 - y1, y1 - y0
            # the face towards the picture from the texture's second column (the last but one on the right)
            cube(0, 1, y0, y1, 1, {"north": _f(0, v0, 1, n), "east": _f(1, v0, 1, n), "west": _f(0, v0, 1, n)})
            cube(W - 1, W, y0, y1, 1, {"north": _f(15, v0, 1, n), "west": _f(14, v0, 1, n), "east": _f(15, v0, 1, n)})
        return _geo(gid, cubes, 16)
    # the brass moulding: two sixteenths wide and out (three round a picture three blocks or more), a boss a sixteenth more
    # at each corner; along y it reads from the turned copy on the sheet's right half (brass_rim_sheet), where the
    # moulding's (u, v) is (16 + v, 15 - u)
    wide = 3 if max(w, h) >= 3 else 2
    boss = wide + 1
    for c in range(w):
        a0, a1 = max(16 * c, boss), min(16 * c + 16, W - boss)
        if a1 > a0:
            u0, n = a0 - 16 * c, a1 - a0
            # the front from the outer edge in (rows 0..wide), the sides from the front back (rows 4..4+wide)
            sides = {"down": _m(u0, 4, n, wide), "up": _m(u0, 4 + wide, n, -wide)}
            cube(a0, a1, H - wide, H, wide, {"north": _m(u0, 0, n, wide), **sides})
            cube(a0, a1, 0, wide, wide, {"north": _m(u0, wide, n, -wide), **sides})
    for r in range(h):
        a0, a1 = max(16 * r, boss), min(16 * r + 16, H - boss)
        if a1 > a0:
            v, n = 16 - (a1 - 16 * r), a1 - a0
            sides = {"west": _f(20, v, wide, n), "east": _f(20 + wide, v, -wide, n)}
            cube(0, wide, a0, a1, wide, {"north": _f(16 + wide, v, -wide, n), **sides})
            cube(W - wide, W, a0, a1, wide, {"north": _f(16, v, wide, n), **sides})
    s = boss
    stud = 0 if s == 3 else 4
    # the boss's sides as Java draws them: up and down along x, the two ends turned (u down them, v back to the wall)
    faces = {"north": _m(stud, 8, s, s), "up": _m(8, 8 + s, s, -s), "down": _m(8, 8, s, s),
             "west": _f(24, 8, s, -s), "east": _f(24 + s, 8, -s, -s)}
    for x0, y0 in ((0, H - s), (W - s, H - s), (0, 0), (W - s, 0)):
        cube(x0, x0 + s, y0, y0 + s, s, faces)
    return _geo(gid, cubes, 32)

def _geo(gid, cubes, tw):
    return {"format_version": "1.12.0", "minecraft:geometry": [{
        "description": {"identifier": gid, "texture_width": tw, "texture_height": 16},
        "bones": [{"name": "rim", "pivot": [0, 0, 0], "cubes": cubes}]}]}

def brass_rim_sheet():
    """The mod's brass moulding (16x16) and, beside it, the same turned for the runs up the sides: (x, y) there is the
    moulding's (15 - y, x)."""
    from PIL import Image
    from paths import JASSETS
    src = Image.open(JASSETS / "textures/block/brass_moulding.png").convert("RGBA")
    sheet = Image.new("RGBA", (32, 16), (0, 0, 0, 0))
    sheet.paste(src, (0, 0))
    for x in range(16):
        for y in range(16):
            sheet.putpixel((16 + x, y), src.getpixel((15 - y, x)))
    out = RP / "textures/nookworks_poster/brass_rim.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)
    return "textures/nookworks_poster/brass_rim"

def write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1, ensure_ascii=False), encoding="utf8")

def square_icon(name, tex):
    """A poster's picture on a square transparent sheet, so its icon isn't stretched."""
    from PIL import Image
    from paths import JASSETS
    src = JASSETS / "textures" / (tex.replace("textures/nookworks/", "") + ".png")
    if not src.exists():
        return tex
    im = Image.open(src).convert("RGBA")
    side = max(im.size)
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    out = RP / f"textures/nookworks_poster_icon/{name}.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    sq.save(out)
    return f"textures/nookworks_poster_icon/{name}"

def designs():
    out = {}
    for f in sorted((JDATA / "nookworks/nookworks/poster").glob("*.json")):
        d = json.load(open(f, encoding="utf8"))
        out[f.stem] = {"w": d["width"], "h": d["height"], "inks": d.get("inks"),
                       "tex": "textures/nookworks/poster/" + d["asset"].split(":")[1]}
    return out

def wall_entity(ident, w, h, extra_props=None, family="nookworks_poster"):
    props = extra_props or {}
    return {"format_version": "1.21.90", "minecraft:entity": {
        "description": {"identifier": ident, "is_spawnable": False, "is_summonable": True, **({"properties": props} if props else {})},
        "components": {
            "minecraft:collision_box": {"width": min(w, 1.0), "height": min(h, 1.0)},
            "minecraft:custom_hit_test": {"hitboxes": [{"width": max(w, 0.3), "height": max(h, 0.3), "pivot": [0, h / 2, 0]}]},
            "minecraft:physics": {"has_gravity": False, "has_collision": False},
            "minecraft:pushable": {"is_pushable": False, "is_pushable_by_piston": False},
            "minecraft:knockback_resistance": {"value": 1},
            "minecraft:health": {"value": 1, "max": 1},
            "minecraft:damage_sensor": {"triggers": [{"cause": "all", "deals_damage": "no"}]},
            "minecraft:persistent": {},
            "minecraft:type_family": {"family": [family, "inanimate"]},
            "minecraft:fire_immune": {},
        }}}

def plane_geo(gid, w_px, h_px, depth=0.1):
    return {"format_version": "1.12.0", "minecraft:geometry": [{
        "description": {"identifier": gid, "texture_width": 16, "texture_height": 16},
        "bones": [{"name": "root", "pivot": [0, 0, 0], "cubes": [{
            "origin": [-w_px / 2, 0, -depth / 2], "size": [w_px, h_px, depth],
            "uv": {"north": {"uv": [0, 0], "uv_size": [16, 16]}, "south": {"uv": [16, 0], "uv_size": [-16, 16]}}}]}]}]}

def run(item_tex, lang_add):
    ds = designs()
    sizes = {}
    for name, d in ds.items():
        sizes.setdefault((d["w"], d["h"]), []).append(name)
        key = "nwp_" + name
        item_tex[key] = square_icon(name, d["tex"])
        write_json(BP / f"items/poster_{name}.json", {"format_version": "1.21.90", "minecraft:item": {
            "description": {"identifier": f"nookworks:poster_{name}", "menu_category": {"category": "items"}},
            "components": {"minecraft:icon": key, "minecraft:display_name": {"value": f"item.nookworks.poster_{name}"},
                           "minecraft:max_stack_size": 16}}})
        lang_add[f"item.nookworks.poster_{name}"] = ("item.nookworks.poster", f"poster.nookworks.{name}")
    index = {}
    brass = brass_rim_sheet()
    # one rim controller for every size: by the frame, the rim's shape and texture (birch for vanilla's frames); a glowing
    # frame's rim is lit as its picture is (Java draws both at full brightness)
    rim = {"arrays": {"textures": {"Array.rims": ["Texture.rim_birch"] * 2 + ["Texture.rim_dark_oak"] * 2 + ["Texture.rim_brass"] * 2},
                      "geometries": {"Array.rim_shapes": ["Geometry.rim_plain"] * 4 + ["Geometry.rim_brass"] * 2}},
           "geometry": "Array.rim_shapes[q.property('nookworks:frame') - 1]", "materials": [{"*": "Material.default"}],
           "textures": ["Array.rims[q.property('nookworks:frame') - 1]"]}
    write_json(RP / "render_controllers/poster_rim.render_controllers.json", {"format_version": "1.10.0", "render_controllers": {
        "controller.render.nookworks.poster_rim": rim,
        "controller.render.nookworks.poster_rim_glow": {**rim, "ignore_lighting": True}}})
    for (w, h), names in sizes.items():
        ident = f"poster_{w}x{h}"
        n = len(names)
        ent = wall_entity(f"nookworks:{ident}", w, h, {
            "nookworks:design": {"type": "int", "range": [0, max(1, n - 1)], "default": 0, "client_sync": True},
            "nookworks:frame": {"type": "int", "range": [0, len(FRAMES)], "default": 0, "client_sync": True}})
        # a frame used on it, or sneaking to take one off: the click is the script's (features/posters.js)
        ent["minecraft:entity"]["components"]["minecraft:interact"] = {"interactions": [{
            "on_interact": {"filters": {"any_of": [{"test": "is_sneaking", "subject": "other"}] + [
                {"test": "has_equipment", "subject": "other", "domain": "hand", "value": f} for f in FRAMES]}},
            "interact_text": "action.interact.nookworks.frame"}]}
        # an explosion takes it down as Java's does (HangingEntity#hurtServer): the script hears the event; a hit or an
        # arrow it hears itself
        ent["minecraft:entity"]["components"]["minecraft:damage_sensor"] = {"triggers": [
            {"cause": c, "deals_damage": "no", "on_damage": {"event": "nookworks:blown_down"}}
            for c in ("entity_explosion", "block_explosion")] + [{"cause": "all", "deals_damage": "no"}]}
        ent["minecraft:entity"]["events"] = {"nookworks:blown_down": {}}
        write_json(BP / f"entities/{ident}.json", ent)
        write_json(RP / f"models/entity/{ident}.geo.json", plane_geo(f"geometry.nookworks.{ident}", 16 * w, 16 * h))
        write_json(RP / f"models/entity/{ident}_rim_plain.geo.json", rim_geo(f"geometry.nookworks.{ident}_rim_plain", w, h, False))
        write_json(RP / f"models/entity/{ident}_rim_brass.geo.json", rim_geo(f"geometry.nookworks.{ident}_rim_brass", w, h, True))
        textures = {f"d{i}": ds[nm]["tex"] for i, nm in enumerate(names)}
        textures.update(rim_birch="textures/blocks/planks_birch", rim_dark_oak="textures/blocks/planks_big_oak", rim_brass=brass)
        write_json(RP / f"entity/{ident}.entity.json", {"format_version": "1.10.0", "minecraft:client_entity": {"description": {
            "identifier": f"nookworks:{ident}", "materials": {"default": "entity_alphatest"}, "textures": textures,
            "geometry": {"default": f"geometry.nookworks.{ident}", "rim_plain": f"geometry.nookworks.{ident}_rim_plain",
                         "rim_brass": f"geometry.nookworks.{ident}_rim_brass"},
            "render_controllers": [{f"controller.render.nookworks.{ident}": f"!({GLOW})"},
                                   {f"controller.render.nookworks.{ident}_glow": GLOW},
                                   {"controller.render.nookworks.poster_rim": PLAIN},
                                   {"controller.render.nookworks.poster_rim_glow": GLOW}]}}})
        picture = {"arrays": {"textures": {"Array.designs": [f"Texture.d{i}" for i in range(n)]}},
                   "geometry": "Geometry.default", "materials": [{"*": "Material.default"}],
                   "textures": ["Array.designs[q.property('nookworks:design')]"]}
        write_json(RP / f"render_controllers/{ident}.render_controllers.json", {"format_version": "1.10.0", "render_controllers": {
            f"controller.render.nookworks.{ident}": picture,
            # in a glowing frame the picture shows in the dark, as a glow item frame's item does
            f"controller.render.nookworks.{ident}_glow": {**picture, "ignore_lighting": True}}})
        for i, nm in enumerate(names):
            index[nm] = {"entity": f"nookworks:{ident}", "design": i, "w": w, "h": h, "inks": ds[nm]["inks"]}
    # label: a small plaque, 8x6 px
    write_json(BP / "entities/label.json", wall_entity("nookworks:label", 0.5, 0.375, family="nookworks_label"))
    write_json(RP / "models/entity/label.geo.json", plane_geo("geometry.nookworks.label", 8, 6))
    write_json(RP / "entity/label.entity.json", {"format_version": "1.10.0", "minecraft:client_entity": {"description": {
        "identifier": "nookworks:label", "materials": {"default": "entity_alphatest"},
        "textures": {"default": "textures/nookworks/entity/label"}, "geometry": {"default": "geometry.nookworks.label"},
        "render_controllers": ["controller.render.default"]}}})
    return index
