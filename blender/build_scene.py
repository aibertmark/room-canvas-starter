"""
Room Canvas -> Blender 5.2+ 确定性硬装建模脚本。

用法（无头模式）：
  /Applications/Blender.app/Contents/MacOS/Blender -b --python blender/build_scene.py -- \
    --project private/project.json --output private/scene.blend [--export-glb private/assets/blender_preview.glb]

坐标系约定（右手系无镜像转换）：
  Room Canvas (X 向右, Y 向上, Z 向下) -> Blender (X 向右, Y 向北 = -Z, Z 向上 = Y)
  导出的 glTF/GLB (export_yup=True) 可无损还原回 Room Canvas Three.js 坐标系。
"""

import argparse
import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_rgba(hex_color: str, alpha: float = 1.0):
    h = hex_color.lstrip("#")
    r = srgb_to_linear(int(h[0:2], 16) / 255.0)
    g = srgb_to_linear(int(h[2:4], 16) / 255.0)
    b = srgb_to_linear(int(h[4:6], 16) / 255.0)
    return (r, g, b, alpha)


def rc_to_bl(x: float, y: float, z: float) -> Vector:
    return Vector((x, -z, y))


def room_contour(room: dict):
    contour = room.get("contour")
    if isinstance(contour, list) and len(contour) >= 3:
        return [(float(p[0]), float(p[1])) for p in contour]
    x, z, w, d = float(room["x"]), float(room["z"]), float(room["width"]), float(room["depth"])
    return [(x, z), (x + w, z), (x + w, z + d), (x, z + d)]


def signed_area_rc(contour) -> float:
    total = 0.0
    n = len(contour)
    for i in range(n):
        x1, z1 = contour[i]
        x2, z2 = contour[(i + 1) % n]
        total += x1 * z2 - x2 * z1
    return total * 0.5


def room_bounds(room: dict):
    pts = room_contour(room)
    xs = [p[0] for p in pts]
    zs = [p[1] for p in pts]
    return {
        "x": min(xs),
        "z": min(zs),
        "max_x": max(xs),
        "max_z": max(zs),
        "width": max(xs) - min(xs),
        "depth": max(zs) - min(zs),
    }


def room_walls(room: dict):
    pts = room_contour(room)
    orient = 1.0 if signed_area_rc(pts) >= 0 else -1.0
    walls = []
    n = len(pts)
    for i in range(n):
        a = pts[i]
        b = pts[(i + 1) % n]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        length = math.hypot(dx, dz)
        if length <= 1e-8:
            walls.append({"index": i, "a": a, "b": b, "length": 0.0, "dir": (0.0, 0.0), "inward": (0.0, 0.0)})
        else:
            ux, uz = dx / length, dz / length
            nx, nz = -orient * uz, orient * ux
            walls.append({"index": i, "a": a, "b": b, "length": length, "dir": (ux, uz), "inward": (nx, nz)})
    return walls


def ensure_collection(name: str, parent=None):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        (parent or bpy.context.scene.collection).children.link(col)
    return col


def link_obj(obj, collection):
    for existing in list(obj.users_collection):
        existing.objects.unlink(obj)
    collection.objects.link(obj)
    return obj


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_bsdf_input(bsdf, names, value):
    for name in (names if isinstance(names, (list, tuple)) else [names]):
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return


def build_materials(project: dict, assets_dir: str):
    roughness_map = {"floor": 0.48, "wall": 0.85, "wood": 0.42}
    mats = {}
    for item in project.get("materials", []):
        mat = bpy.data.materials.new(name=f"RC_Mat_{item['id']}")
        if bpy.app.version < (5, 0, 0) and hasattr(mat, "use_nodes"):
            mat.use_nodes = True
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        set_bsdf_input(bsdf, "Base Color", hex_to_rgba(item["color"]))
        set_bsdf_input(bsdf, "Roughness", roughness_map.get(item.get("surface"), 0.7))

        tex_name = item.get("texture")
        if tex_name:
            tex_path = os.path.join(assets_dir, tex_name)
            if os.path.isfile(tex_path):
                img = bpy.data.images.load(tex_path, check_existing=True)
                tex_node = nt.nodes.new("ShaderNodeTexImage")
                tex_node.image = img
                tex_node.location = (-360, 260)
                nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
        mats[item["id"]] = mat

    def simple_mat(name, hex_color, roughness=0.7, metallic=0.0, transmission=0.0, alpha=1.0):
        mat = bpy.data.materials.new(name=name)
        if bpy.app.version < (5, 0, 0) and hasattr(mat, "use_nodes"):
            mat.use_nodes = True
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        set_bsdf_input(bsdf, "Base Color", hex_to_rgba(hex_color, alpha))
        set_bsdf_input(bsdf, "Roughness", roughness)
        set_bsdf_input(bsdf, "Metallic", metallic)
        if transmission > 0:
            set_bsdf_input(bsdf, ("Transmission Weight", "Transmission"), transmission)
            set_bsdf_input(bsdf, "IOR", 1.45)
        if alpha < 1.0:
            set_bsdf_input(bsdf, "Alpha", alpha)
        return mat

    palette = {
        "trim": simple_mat("RC_Trim", "#f4f1ea", roughness=0.65),
        "slab": simple_mat("RC_Slab", "#b9b8b5", roughness=0.88),
        "frame": simple_mat("RC_Frame", "#4e5652", roughness=0.45, metallic=0.25),
        "glass": simple_mat("RC_Glass", "#d8eef8", roughness=0.04, transmission=0.92, alpha=0.35),
        "slot": simple_mat("RC_Slot", "#8da69c", roughness=0.75, alpha=0.45),
    }
    return mats, palette


def create_polygon_mesh(name, contour, z_elevation, flip_down, material, collection, extrude_down=0.0):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    # 保证楼板顶面法线朝 +Z
    pts = list(contour)
    if signed_area_rc(pts) < 0:
        pts.reverse()
    verts = [bm.verts.new((px, -pz, z_elevation)) for px, pz in pts]
    face = bm.faces.new(verts)
    if flip_down:
        face.normal_flip()
    if extrude_down > 0.0:
        ret = bmesh.ops.extrude_face_region(bm, geom=[face])
        extruded_verts = [e for e in ret["geom"] if isinstance(e, bmesh.types.BMVert)]
        bmesh.ops.translate(bm, vec=(0.0, 0.0, -extrude_down), verts=extruded_verts)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            loop[uv_layer].uv = (co.x * 0.5, -co.y * 0.5)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    if material is not None:
        obj.data.materials.append(material)
    return link_obj(obj, collection)


def create_wall_box(name, cx, cy, cz, length, thickness, height, angle_z, material, collection):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((length, thickness, height, 1.0)))
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        for loop in f.loops:
            co = loop.vert.co
            if abs(n.z) > 0.5:
                loop[uv_layer].uv = (co.x * 0.5, co.y * 0.5)
            elif abs(n.y) > 0.5:
                loop[uv_layer].uv = (co.x * 0.5, co.z * 0.5)
            else:
                loop[uv_layer].uv = (co.y * 0.5, co.z * 0.5)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (cx, cy, cz)
    obj.rotation_euler = Euler((0.0, 0.0, angle_z), "XYZ")
    if material is not None:
        obj.data.materials.append(material)
    return link_obj(obj, collection)


def build_room_geometry(room, mats, palette, col_arch, col_openings):
    contour = room_contour(room)
    bounds = room_bounds(room)
    h = float(room["height"])
    elev = float(room.get("elevation", 0.0))
    level = int(room.get("level", 1))
    level_tag = f"B{abs(level)}" if level < 0 else f"{level}F"
    col_level = ensure_collection(f"RC_Level_{level_tag}", col_arch)
    rid = room["id"]
    finishes = room["finishes"]
    floor_mat = mats.get(finishes["floor"])
    wall_mat = mats.get(finishes["wall"])

    create_polygon_mesh(f"RC_Floor_{rid}", contour, elev, False, floor_mat, col_level)
    create_polygon_mesh(f"RC_Slab_{rid}", contour, elev - 0.005, False, palette["slab"], col_level, extrude_down=0.13)
    create_polygon_mesh(f"RC_Ceiling_{rid}", contour, elev + h, True, palette["trim"], col_level)

    t = min(0.055, bounds["width"] / 12.0, bounds["depth"] / 12.0)
    openings_by_wall = {}
    for o in room.get("openings", []):
        openings_by_wall.setdefault(int(o["wall"]), []).append(o)
    for lst in openings_by_wall.values():
        lst.sort(key=lambda o: float(o["offset"]))

    wall_count = 0
    opening_count = 0
    for wall in room_walls(room):
        ux, uz = wall["dir"]
        nx, nz = wall["inward"]
        ax, az = wall["a"]
        length = wall["length"]
        if length <= 1e-4:
            continue
        angle_z = math.atan2(-uz, ux)

        def put_segment(prefix, mat, u0, u1, y0, y1, thickness, offset_inward, target_col):
            seg_w = u1 - u0
            seg_h = y1 - y0
            if seg_w <= 1e-4 or seg_h <= 1e-4:
                return None
            um = (u0 + u1) * 0.5
            wx = ax + ux * um + nx * offset_inward
            wz = az + uz * um + nz * offset_inward
            return create_wall_box(prefix, wx, -wz, elev + (y0 + y1) * 0.5, seg_w, thickness, seg_h, angle_z, mat, target_col)

        cursor = 0.0
        widx = wall["index"]
        for o in openings_by_wall.get(widx, []):
            off = float(o["offset"])
            ow = float(o["width"])
            oh = float(o["height"])
            kind = o["kind"]
            sill = float(o["sill"]) if "sill" in o else (0.9 if kind == "window" else 0.0)
            top = min(h, sill + oh)
            end = min(length, off + ow)

            if off > cursor + 1e-4:
                put_segment(f"RC_Wall_{rid}_{widx}_{wall_count}", wall_mat, cursor, off, 0.0, h, t, t * 0.5, col_level)
                put_segment(f"RC_Base_{rid}_{widx}_{wall_count}", palette["trim"], cursor, off, 0.0, 0.076, 0.012, t + 0.006, col_level)
                wall_count += 1

            if sill > 1e-4:
                put_segment(f"RC_Sill_{rid}_{o['id']}", wall_mat, off, end, 0.0, sill, t, t * 0.5, col_level)
                put_segment(f"RC_BaseSill_{rid}_{o['id']}", palette["trim"], off, end, 0.0, 0.076, 0.012, t + 0.006, col_level)

            if top < h - 1e-4:
                put_segment(f"RC_Lintel_{rid}_{o['id']}", wall_mat, off, end, top, h, t, t * 0.5, col_level)

            frame_t = t * 1.15
            bar = min(0.04, (end - off) * 0.12, (top - sill) * 0.12)
            if kind == "window":
                put_segment(f"RC_WinBot_{rid}_{o['id']}", palette["frame"], off, end, sill, sill + bar, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_WinTop_{rid}_{o['id']}", palette["frame"], off, end, top - bar, top, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_WinL_{rid}_{o['id']}", palette["frame"], off, off + bar, sill + bar, top - bar, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_WinR_{rid}_{o['id']}", palette["frame"], end - bar, end, sill + bar, top - bar, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_Glass_{rid}_{o['id']}", palette["glass"], off + bar, end - bar, sill + bar, top - bar, 0.012, t * 0.5, col_openings)
                opening_count += 1
            elif kind == "door":
                put_segment(f"RC_DoorL_{rid}_{o['id']}", palette["frame"], off, off + bar, sill, top, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_DoorR_{rid}_{o['id']}", palette["frame"], end - bar, end, sill, top, frame_t, t * 0.5, col_openings)
                put_segment(f"RC_DoorTop_{rid}_{o['id']}", palette["frame"], off + bar, end - bar, top - bar, top, frame_t, t * 0.5, col_openings)
                opening_count += 1
            else:
                opening_count += 1
            cursor = end

        if cursor < length - 1e-4:
            put_segment(f"RC_Wall_{rid}_{widx}_{wall_count}", wall_mat, cursor, length, 0.0, h, t, t * 0.5, col_level)
            put_segment(f"RC_Base_{rid}_{widx}_{wall_count}", palette["trim"], cursor, length, 0.0, 0.076, 0.012, t + 0.006, col_level)
            wall_count += 1

    return wall_count, opening_count


def build_items(project, assets_dir, palette, col_furniture):
    rooms_by_id = {r["id"]: r for r in project.get("rooms", [])}
    imported = 0
    slots = 0
    for item in project.get("items", []):
        room = rooms_by_id.get(item["room"])
        if room is None:
            continue
        b = room_bounds(room)
        elev = float(room.get("elevation", 0.0))
        px, py, pz = [float(v) for v in item["position"]]
        world_loc = rc_to_bl(b["x"] + px, elev + py, b["z"] + pz)
        rot = item.get("rotation") or [0.0, 0.0, 0.0]
        # Room Canvas Y 轴偏航映射到 Blender Z 轴旋转
        euler = Euler((float(rot[0]), -float(rot[2]), float(rot[1])), "XYZ")
        scale = tuple(float(v) for v in (item.get("scale") or [1.0, 1.0, 1.0]))

        asset = item.get("asset")
        asset_path = os.path.join(assets_dir, asset) if asset else None
        if asset_path and os.path.isfile(asset_path):
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=asset_path)
            added = [o for o in bpy.data.objects if o not in before]
            anchor = bpy.data.objects.new(f"RC_Item_{item['id']}", None)
            anchor.location = world_loc
            anchor.rotation_euler = euler
            anchor.scale = scale
            anchor["rc_item_id"] = item["id"]
            anchor["rc_room_id"] = item["room"]
            if item.get("source"):
                anchor["rc_source"] = item["source"]
            link_obj(anchor, col_furniture)
            for obj in added:
                link_obj(obj, col_furniture)
                if obj.parent is None:
                    obj.parent = anchor
            imported += 1
        else:
            sw, sh, sd = [float(v) for v in (item.get("size") or [0.8, 0.8, 0.8])]
            slot = create_wall_box(
                f"RC_Slot_{item['id']}",
                world_loc.x, world_loc.y, world_loc.z + sh * 0.5,
                sw, sd, sh, euler.z, palette["slot"], col_furniture
            )
            slot.display_type = "WIRE"
            slot["rc_item_id"] = item["id"]
            slot["rc_item_name"] = item["name"]
            slot["rc_room_id"] = item["room"]
            slot["rc_source"] = item.get("source", "blenderkit")
            slots += 1
    return imported, slots


def setup_world_and_lights(project, col_lights):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("RC_World")
    scene.world = world
    if bpy.app.version < (5, 0, 0) and hasattr(world, "use_nodes"):
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 0.85
    sky = nt.nodes.new("ShaderNodeTexSky")
    for st in ("NISHITA", "PREETHAM"):
        try:
            sky.sky_type = st
            break
        except Exception:
            pass
    if hasattr(sky, "sun_elevation"):
        sky.sun_elevation = math.radians(38.0)
    if hasattr(sky, "sun_rotation"):
        sky.sun_rotation = math.radians(35.0)
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # 主太阳光
    sun_data = bpy.data.lights.new(name="RC_Sun", type="SUN")
    sun_data.energy = 3.2
    sun_data.angle = math.radians(1.5)
    sun_obj = bpy.data.objects.new(name="RC_Sun", object_data=sun_data)
    sun_obj.rotation_euler = Euler((math.radians(52.0), 0.0, math.radians(-35.0)), "XYZ")
    link_obj(sun_obj, col_lights)

    # 每个房间放置柔和吸顶面光
    for room in project.get("rooms", []):
        b = room_bounds(room)
        h = float(room["height"])
        elev = float(room.get("elevation", 0.0))
        area_data = bpy.data.lights.new(name=f"RC_Light_{room['id']}", type="AREA")
        area_data.shape = "RECTANGLE"
        area_data.size = min(1.4, b["width"] * 0.45)
        area_data.size_y = min(1.4, b["depth"] * 0.45)
        area_data.energy = 65.0
        area_data.color = (1.0, 0.96, 0.90)
        area_obj = bpy.data.objects.new(name=f"RC_Light_{room['id']}", object_data=area_data)
        area_obj.location = rc_to_bl(b["x"] + b["width"] * 0.5, elev + h - 0.08, b["z"] + b["depth"] * 0.5)
        link_obj(area_obj, col_lights)


def setup_cameras(project, col_cameras):
    scene = bpy.context.scene
    cams = list(project.get("cameras", []))
    if not cams:
        for room in project.get("rooms", []):
            b = room_bounds(room)
            h = float(room["height"])
            elev = float(room.get("elevation", 0.0))
            cams.append({
                "id": f"auto_{room['id']}",
                "name": f"{room['name']}默认机位",
                "position": [b["x"] + b["width"] * 0.5, elev + min(1.55, h * 0.56), b["max_z"] - min(0.35, b["depth"] * 0.15)],
                "target": [b["x"] + b["width"] * 0.5, elev + min(1.15, h * 0.42), b["z"] + b["depth"] * 0.3],
                "fov": 52,
            })

    first_cam = None
    for cam in cams:
        cam_data = bpy.data.cameras.new(name=f"RC_Cam_{cam['id']}")
        cam_data.lens_unit = "FOV"
        cam_data.angle = math.radians(float(cam.get("fov", 50.0)))
        cam_data.clip_start = 0.05
        cam_data.clip_end = 200.0
        cam_obj = bpy.data.objects.new(name=f"RC_Cam_{cam['id']}", object_data=cam_data)
        pos = rc_to_bl(*[float(v) for v in cam["position"]])
        tgt = rc_to_bl(*[float(v) for v in cam["target"]])
        cam_obj.location = pos
        cam_obj.rotation_euler = (tgt - pos).to_track_quat("-Z", "Y").to_euler()
        cam_obj["rc_camera_id"] = cam["id"]
        cam_obj["rc_camera_name"] = cam.get("name", cam["id"])
        link_obj(cam_obj, col_cameras)
        if first_cam is None:
            first_cam = cam_obj

    if first_cam is not None:
        scene.camera = first_cam
    return len(cams)


def configure_render(project):
    scene = bpy.context.scene
    cfg = project.get("render") or {}
    want_engine = cfg.get("engine", "cycles")
    available_engines = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}

    if want_engine == "eevee":
        for candidate in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
            if candidate in available_engines:
                scene.render.engine = candidate
                break
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = int(cfg.get("samples", 128))
        scene.cycles.use_denoising = bool(cfg.get("denoise", True))
        if sys.platform == "darwin":
            try:
                prefs = bpy.context.preferences.addons["cycles"].preferences
                prefs.compute_device_type = "METAL"
                prefs.get_devices()
                has_gpu = False
                for dev in prefs.devices:
                    if dev.type == "METAL":
                        dev.use = True
                        has_gpu = True
                if has_gpu:
                    scene.cycles.device = "GPU"
            except Exception:
                pass

    res = cfg.get("resolution") or [1920, 1080]
    scene.render.resolution_x = int(res[0])
    scene.render.resolution_y = int(res[1])
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"


def build_from_project(project_path: str, output_blend: str, export_glb: str = None):
    project_abs = os.path.abspath(project_path)
    with open(project_abs, "r", encoding="utf-8") as f:
        project = json.load(f)
    assets_dir = os.path.join(os.path.dirname(project_abs), "assets")

    clear_scene()
    col_arch = ensure_collection("RC_Architecture")
    col_openings = ensure_collection("RC_Openings")
    col_furniture = ensure_collection("RC_Furniture")
    col_lights = ensure_collection("RC_Lights")
    col_cameras = ensure_collection("RC_Cameras")

    mats, palette = build_materials(project, assets_dir)
    total_walls = 0
    total_openings = 0
    for room in project.get("rooms", []):
        wc, oc = build_room_geometry(room, mats, palette, col_arch, col_openings)
        total_walls += wc
        total_openings += oc

    imported_items, slot_items = build_items(project, assets_dir, palette, col_furniture)
    setup_world_and_lights(project, col_lights)
    cam_count = setup_cameras(project, col_cameras)
    configure_render(project)

    os.makedirs(os.path.dirname(os.path.abspath(output_blend)), exist_ok=True)
    try:
        bpy.ops.file.pack_all()
    except Exception:
        pass
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(output_blend))

    glb_written = None
    if export_glb:
        os.makedirs(os.path.dirname(os.path.abspath(export_glb)), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=os.path.abspath(export_glb),
            export_format="GLB",
            export_yup=True,
            export_apply=True,
        )
        glb_written = os.path.abspath(export_glb)

    summary = {
        "blenderVersion": bpy.app.version_string,
        "rooms": len(project.get("rooms", [])),
        "walls": total_walls,
        "openings": total_openings,
        "importedItems": imported_items,
        "slotItems": slot_items,
        "cameras": cam_count,
        "blendPath": os.path.abspath(output_blend),
        "glbPath": glb_written,
    }
    print("RC_BUILD_RESULT:" + json.dumps(summary, ensure_ascii=False))
    return summary


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Blender scene from Room Canvas project.json")
    parser.add_argument("--project", required=True, help="Path to project.json")
    parser.add_argument("--output", required=True, help="Output .blend path")
    parser.add_argument("--export-glb", default=None, help="Optional preview .glb export path")
    args = parser.parse_args(argv)
    build_from_project(args.project, args.output, args.export_glb)


if __name__ == "__main__":
    main()
