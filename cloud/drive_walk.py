"""Explicit Colab GPU entry point. Run from a trusted Room Canvas checkout."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sys
import subprocess
import tempfile
import uuid
sys.path.insert(0, str(Path(__file__).resolve().parent))
from colab_render_worker import ensure_blender


def write(path, value):
    temp = path.with_name('.'+str(uuid.uuid4())+'.tmp')
    temp.write_text(json.dumps(value))
    os.replace(temp, path)


def verify(data, state):
    if data['_size'] not in (2048, 4096) or data['_size'] != state['size']:
        raise ValueError("Invalid resolution")
    if not 1 <= data['_samples'] <= 128 or data['_samples'] != state['samples']:
        raise ValueError("Invalid samples")
    for record in [*data.get('materials', []), *data.get('items', []), data.get('render', {})]:
        for key in ('asset', 'texture', 'normalMap', 'roughnessMap', 'hdri'):
            if record.get(key) and not re.fullmatch(r'[a-zA-Z0-9_-]+\.(glb|png|jpg|jpeg|webp|exr|hdr)', record[key], re.I):
                raise ValueError("Only embedded GLB and local image names are allowed")
    if [v['room'] for v in data['_walk']] != state['rooms']:
        raise ValueError("Invalid room list")
    for row in data['_walk']:
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', row['room']):
            raise ValueError("Invalid room")
        for key in ('light','field','probe'):
            if not re.fullmatch(r'(walk|field)-[0-9a-f-]+\.(png|hdr)', row[key]):
                raise ValueError("Invalid destination")


def execute(folder, job):
    state_path = folder / ('state-'+job+'.json')
    state = json.loads(state_path.read_text())
    if state['driveId'] != folder.name or state['job'] != job:
        raise ValueError("Invalid job")
    scene_file = folder / ('scene-'+job+'.json')
    data = json.loads(scene_file.read_text())
    verify(data, state)
    assets = folder / 'assets'
    assets.mkdir(exist_ok=True)
    index = folder / 'maps.json'
    result = json.loads(index.read_text()) if index.exists() else {'maps': [], 'revision': state['revision']}
    if state['revision'] != result['revision']:
        raise ValueError("Snapshot changed")
    script = Path(__file__).resolve().parents[1] / 'blender' / 'bake_walk.py'
    if not script.is_file():
        raise FileNotFoundError("Run from a trusted Room Canvas checkout")
    def complete(row):
        return row in result['maps'] and all((assets/row[k]).is_file() and (assets/row[k]).stat().st_size
                                              for k in ('light','probe','field'))
    rows = [row for row in data['_walk'] if not complete(row)]
    state.update(status='running',done=len(data['_walk'])-len(rows))
    write(state_path, state)
    try:
        if rows:
            blender = ensure_blender()
            with tempfile.TemporaryDirectory() as tmp:
                target = Path(tmp) / 'project.json'
                (Path(tmp) / 'assets').symlink_to(assets.resolve(), target_is_directory=True)
                data['_walk'] = state['rooms']
                target.write_text(json.dumps(data))
                cmd = [blender, '-b', '--factory-startup', '--disable-autoexec']
                python = ['--python-exit-code', '1', '-P', str(script), '--']
                subprocess.run(cmd+python+[str(target), 'pack'], check=True, timeout=1800)
                for row in rows:
                    print('Room Canvas', row['room'], flush=True)
                    output = Path(tmp) / 'result.json'
                    subprocess.run(cmd+[str(target.with_suffix('.blend'))]+python+
                                   ['worker',row['room'],str(output)], check=True, timeout=3600)
                    meta = json.loads(output.read_text())
                    if meta['room'] != row['room'] or meta['size'] != row['bakeSize']:
                        raise ValueError("Worker result mismatch")
                    for name, ext in [('light','.png'),('field','.field.png'),('probe','.hdr')]:
                        src = output.with_suffix(ext)
                        if not src.stat().st_size:
                            raise ValueError("Empty worker output")
                        shutil.copyfile(src, assets/row[name])
                    result['maps'] = [v for v in result['maps'] if v['room'] != row['room']] + [row]
                    write(index, result)
                    state['done'] += 1
                    write(state_path, state)
        state['status'] = 'completed'
    except Exception:
        state['status'] = 'failed'
        raise
    finally:
        write(state_path, state)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('snapshot', type=uuid.UUID)
    parser.add_argument('job', type=uuid.UUID)
    args = parser.parse_args()
    from google.colab import drive
    drive.mount('/content/drive')
    execute(Path('/content/drive/MyDrive/RoomCanvas')/str(args.snapshot), str(args.job))
