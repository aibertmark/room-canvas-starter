import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

// Read the index, including any files added with git add --force.
const allowed = new Set([
  '.gitignore',
  'AGENTS.md',
  'LICENSE',
  'README.md',
  'blender/asset_qa.py',
  'blender/assets_helper.py',
  'blender/bake_walk.py',
  'blender/build_scene.py',
  'blender/render_scene.py',
  'cloud/Dockerfile.runpod',
  'cloud/colab_drive_runner.py',
  'cloud/colab_render_worker.py',
  'cloud/modal_blender.py',
  'cloud/runpod_handler.py',
  'src/surface-field.js',
  'src/render/flow.js',
  'src/render/drive.js',
  'cloud/drive_walk.py',
  'tests/drive.test.mjs',
  'tests/drive-auth.test.mjs',
  'tests/entry.test.mjs',
  'tests/hd-flow.test.mjs',
  'src/render/walk-jobs.js',
  'src/render/cloud-walk.js',
  'cloud/walk_worker.py',
  'tests/walk-cloud.test.mjs',
  'docs/ARCHITECTURE.md',
  'docs/BLENDER_MCP.md',
  'docs/CLOUD_RENDER.md',
  'docs/DATA.md',
  'example/project.json',
  'example/tour.json',
  'index.html',
  'mcp/describe.mjs',
  'mcp/interaction.mjs',
  'mcp/library.mjs',
  'mcp/server.mjs',
  'mcp/store.mjs',
  'mcp/tools.mjs',
  'package-lock.json',
  'package.json',
  'scripts/check-public.mjs',
  'server.mjs',
  'src/blender.js',
  'src/cad.js',
  'src/calibrate.js',
  'src/ceiling.js',
  'src/facade.js',
  'src/facade-light.js',
  'blender/bake_facade.py',
  'tests/facade-light.test.mjs',
  'tests/field-fill.test.mjs',
  'tests/reflection-depth.test.mjs',
  'src/design.js',
  'src/review.js',
  'src/detail.js',
  'src/visual.js',
  'src/lighting.js',
  'src/stair.js',
  'src/walk.js',
  'src/devices.js',
  'src/interactions.js',
  'src/appliances.js',
  'src/interaction-panel.js',
  'tests/interaction.test.mjs',
  'src/immersive.js',
  'tests/walk.test.mjs',
  'src/studio.js',
  'src/studio-panel.js',
  'src/detail-panel.js',
  'tests/detail.test.mjs',
  'tests/studio.test.mjs',
  'src/review-panel.js',
  'tests/review.test.mjs',
  'src/dxf.js',
  'src/editor.js',
  'src/furnish.js',
  'src/furniture-ai.js',
  'src/geometry.js',
  'src/library.js',
  'src/main.js',
  'src/mep-ai.js',
  'src/mep.js',
  'src/models.js',
  'src/pano-viewer.js',
  'src/plan-tools.js',
  'src/plan.js',
  'src/render-extras.js',
  'src/render/asset-qa.js',
  'src/render/colab-cli.js',
  'src/render/colab-drive.js',
  'src/render/config.js',
  'src/render/enhance.js',
  'src/render/local-metal.js',
  'src/render/manager.js',
  'src/render/modal.js',
  'src/render/runpod.js',
  'src/scene.js',
  'src/style.css',
  'src/surfaces.js',
  'src/validate.js',
  'src/vision.js',
  'tests/ai-plan.test.mjs',
  'tests/cad.test.mjs',
  'tests/ceiling.test.mjs',
  'tests/facade.test.mjs',
  'tests/enhance.test.mjs',
  'tests/calibrate.test.mjs',
  'tests/design.test.mjs',
  'tests/dxf.test.mjs',
  'tests/mcp.test.mjs',
  'tests/mep.test.mjs',
  'tests/models.test.mjs',
  'tests/plan-tools.test.mjs',
  'tests/render-qa.test.mjs',
  'tests/render.test.mjs',
  'tests/server.test.mjs',
  'tests/stair.test.mjs',
  'tests/validate.test.mjs',
  'tests/vision.test.mjs',
  'blender/photo_bake.py',
  'blender/photo_common.py',
  'blender/photo_denoise.py',
  'blender/photo_export.py',
  'blender/photo_flipfix.py',
  'blender/photo_geom.py',
  'blender/photo_grade.py',
  'blender/photo_mats.py',
  'blender/photo_pack.py',
  'blender/photo_prep.py',
  'blender/photo_probe.py',
  'blender/photo_requirements.txt',
  'blender/photo_shell.py',
  'blender/photo_zone.py',
  'skills/photoreal/SKILL.md',
  'src/photo-panel.js',
  'src/photo-walk.js',
  'src/render/photo-jobs.js',
  'tests/photo-walk.test.mjs',
  'tests/photo-jobs.test.mjs'
])
const exampleHash = '4733fd8bacf2364595f96a6d9ea9fcab4ac152776c4a7f62df75555be420bfd4'
const git = (...args) => execFileSync('git', args, { maxBuffer: 1024 * 1024 * 4 })
const entries = git('ls-files', '--stage', '-z').toString('utf8').split('\0').filter(Boolean)
let unsafe = 0
for (const entry of entries) {
  const match = /^100644 ([a-f0-9]+) 0\t(.+)$/.exec(entry)
  if (!match || !allowed.delete(match[2])) {
    unsafe++
    continue
  }
  const [, oid, name] = match
  const size = Number(git('cat-file', '-s', oid))
  if (size > 192 * 1024) { unsafe++; continue }
  const bytes = git('cat-file', 'blob', oid)
  const text = bytes.toString('utf8')
  const risk = [
    /\x00|\ufffd/,
    /(?:^|\s|["'\x60])(?:\/(?:Users|home)\/|[a-z]:[\\/]|file:\/\/)/im,
    /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i,
    /https?:\/\/(?:drive|docs)\.google\.com/i,
    /(?:github_pat_|gh[pousr]_|sk-)[\w-]{15,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/
  ].some(rule => rule.test(text))
  const expected = name === 'example/tour.json' ? 'df6a47688f32b45b01be79d93dfd989370933aa7bc98bf7e448065acc923b446' : name === 'example/project.json' ? exampleHash : null
  const changed = expected && createHash('sha256').update(bytes).digest('hex') !== expected
  if (risk || changed) {
    console.error(name, changed ? '示例与公开版本不一致' : '可能包含个人资料或密钥')
    unsafe++
  }
}
if (unsafe || allowed.size) {
  console.error('发布检查未通过。异常项', unsafe, '缺失项', allowed.size)
  process.exitCode = 1
} else {
  console.log('暂存文件通过清单检查。请继续人工复核代码、示例与提交身份。')
}
