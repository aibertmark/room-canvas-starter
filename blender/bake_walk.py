"""Bake per-room indirect irradiance and linear reflection panoramas in a disposable scene."""
import json
import math
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).parent))
from build_scene import build_from_project, room_bounds, room_contour, point_in_polygon_rc


def bake_floor(obj, box, filename):
    mesh = obj.data
    uv = mesh.uv_layers.new(name="WalkLight")
    mesh.uv_layers.active = uv
    for loop in mesh.loops:
        pt = obj.matrix_world @ mesh.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = ((pt.x - box["x"]) / box["width"],
                                  (-pt.y - box["z"]) / box["depth"])
    original = mesh.materials[0]
    white = bpy.data.materials.new("Bake diffuse receiver")
    white.use_nodes = True
    mesh.materials[0] = white
    image = bpy.data.images.new("Indirect", width=256, height=256, float_buffer=True)
    node = white.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    white.node_tree.nodes.active = node
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"INDIRECT"}, margin=4, uv_layer=uv.name)
    image.filepath_raw = str(filename)
    image.file_format = "PNG"
    image.save()
    mesh.materials[0] = original
    mesh.uv_layers.remove(uv)
    bpy.data.materials.remove(white)
    bpy.data.images.remove(image)


def capture(scene, room, box, filename):
    # Choose an interior point even for concave footprints.
    pts = room_contour(room)
    candidates = [(box["x"] + box["width"]*i/12, box["z"] + box["depth"]*j/12)
                  for i in range(1, 12) for j in range(1, 12)]
    x, z = min((v for v in candidates if point_in_polygon_rc(*v, pts)),
               key=lambda v: math.dist(v, candidates[len(candidates)//2]))
    camera = scene.camera
    camera.location = (x, -z, room.get("elevation", 0) + min(1.55, room["height"]*.6))
    camera.rotation_euler = (math.pi/2, 0, 0)
    camera.data.type = "PANO"
    camera.data.panorama_type = "EQUIRECTANGULAR"
    scene.render.image_settings.file_format = "HDR"
    scene.render.filepath = str(filename)
    bpy.ops.render.render(write_still=True)


def main(source):
    data = json.loads(source.read_text())
    build_from_project(str(source), str(source.with_suffix(".blend")))
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = data["_samples"]
    scene.cycles.max_bounces = 5
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = 512, 256
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    if not scene.camera:
        scene.camera = bpy.data.objects.new("Probe", bpy.data.cameras.new("Probe"))
        scene.collection.objects.link(scene.camera)
    for entry in data["_walk"]:
        room = next(r for r in data["rooms"] if r["id"] == entry["room"])
        box = room_bounds(room)
        floor = bpy.data.objects["RC_Floor_" + room["id"]]
        bake_floor(floor, box, source.parent / "assets" / entry["light"])
        capture(scene, room, box, source.parent / "assets" / entry["probe"])


if __name__ == "__main__":
    main(Path(sys.argv[sys.argv.index("--")+1]))
