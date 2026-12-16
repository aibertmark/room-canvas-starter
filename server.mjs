import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildBlenderScene, exportBlenderGlb, getBlenderStatus, openInBlender } from './src/blender.js'
import { generateBoqCsv, generateCadDxf, generateCadSvg } from './src/cad.js'
import { calibrateProjectDimensions } from './src/calibrate.js'
import { parseDxf } from './src/dxf.js'
import { planFurnitureWithAI } from './src/furniture-ai.js'
import {
  importBlenderKitModel, importPolyHavenHdri, importPolyHavenModel,
  importPolyHavenTexture, searchBlenderKit, searchPolyHaven
} from './src/library.js'
import { planMepWithAI } from './src/mep-ai.js'
import { getPublicCloudConfig, saveCloudConfig } from './src/render/config.js'
import { enhanceRenderWithAI } from './src/render/enhance.js'
import { createRenderManager } from './src/render/manager.js'
import { collectProjectAssets, validateProject } from './src/validate.js'
import { analyzeFloorplanImage, auditFloorplanData } from './src/vision.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const host = '127.0.0.1'
const maxProjectBytes = 4 * 1024 * 1024
const maxAssetBytes = 32 * 1024 * 1024
const maxModelBytes = 64 * 1024 * 1024
const maxBackups = 20
const safeAssetName = /^[a-z0-9][a-z0-9_-]{0,95}\.(?:png|jpe?g|webp|pdf|dxf|glb|gltf|hdr|exr)$/i
const reservedAssetName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i

const mime = {
  '.mjs':'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.pdf': 'application/pdf', '.svg': 'image/svg+xml; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.dxf': 'application/dxf',
  '.hdr': 'image/vnd.radiance', '.exr': 'image/x-exr'
}

async function ordinary(file, dir = false, size = 0) {
  const stat = await lstat(file)
  if (dir ? !stat.isDirectory() : !stat.isFile() || stat.size > size) throw Error('文件类型或大小不符合要求')
}

async function ensureDir(directory) {
  try {
    await ordinary(directory, true)
  } catch (e) {
    if (e.code !== 'ENOENT') throw Error('目录类型不合法，不能使用符号链接')
    await mkdir(directory)
  }
}

async function hasLocal(root) {
  const folder = path.join(root, 'private')
  try {
    await ordinary(folder, true)
    await lstat(path.join(folder, 'project.json'))
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw Error('请检查 private 目录，不能使用符号链接')
  }
}

async function checkAsset(folder, name) {
  const directory = path.join(folder, 'assets')
  await ordinary(directory, true)
  const file = path.join(directory, name)
  const ext = path.extname(name).toLowerCase()
  const limit = ext === '.glb' || ext === '.gltf' ? maxModelBytes : maxAssetBytes
  await ordinary(file, false, limit)
  return file
}

export async function loadProject({ root = here, example = false } = {}) {
  const source = !example && await hasLocal(root) ? 'private' : 'example'
  const folder = path.join(root, source)
  const filename = example === 'tour' ? 'tour.json' : 'project.json'
  const file = path.join(folder, filename)
  let input
  try {
    await ordinary(folder, true)
    await ordinary(file, false, maxProjectBytes)
    input = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    throw Error('检查 ' + source + '/' + filename + ' 的 JSON 格式、大小和文件类型。')
  }
  const project = validateProject(input,{repair:source==='private'})
  const assets = collectProjectAssets(project)
  try {
    await Promise.all([...assets].map(name => checkAsset(folder, name)))
  } catch {
    throw Error('检查 ' + source + '/assets 中的图纸、贴图和模型，须存在且为合规大小的普通文件。')
  }
  return { source, project, assets }
}

export async function savePrivateProject(input, { root = here } = {}) {
  const project = validateProject(input)
  const serialized = JSON.stringify(project, null, 2) + '\n'
  if (Buffer.byteLength(serialized) > maxProjectBytes) throw Error('格式化后的项目超过 4 MiB，请精简数据后再保存。')
  const privateDir = path.join(root, 'private')
  const assets = collectProjectAssets(project)
  if (assets.size > 0) {
    try {
      await Promise.all([...assets].map(name => checkAsset(privateDir, name)))
    } catch {
      throw Error('检查 private/assets 中的图纸、贴图和模型，须存在且为合规大小的普通文件。')
    }
  }
  await ensureDir(privateDir)
  const target = path.join(privateDir, 'project.json')
  let hasExisting = false
  try {
    await ordinary(target, false, maxProjectBytes)
    hasExisting = true
  } catch (e) {
    if (e.code !== 'ENOENT') throw Error('private/project.json 须为普通文件，不能使用符号链接。')
  }
  if (hasExisting) {
    const backupDir = path.join(privateDir, '.backups')
    await ensureDir(backupDir)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await copyFile(target, path.join(backupDir, 'project-' + stamp + '-' + randomUUID() + '.json'))
    const backups = (await readdir(backupDir))
      .filter(name => /^project-.*\.json$/.test(name))
      .sort()
    for (const stale of backups.slice(0, Math.max(0, backups.length - maxBackups))) {
      await rm(path.join(backupDir, stale), { force: true })
    }
  }
  const temp = path.join(privateDir, 'project.json.tmp-' + randomUUID())
  try {
    await writeFile(temp, serialized, { encoding:'utf8', flag:'wx' })
    await rename(temp, target)
  } finally {
    await rm(temp, {force:true})
  }
  return { source: 'private', project, assets }
}

function readBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > limit) {
        reject(Object.assign(new Error('上传内容超过大小限制'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export async function savePrivateAsset(name, buffer, { root = here } = {}) {
  if (typeof name !== 'string' || !safeAssetName.test(name) || reservedAssetName.test(name)) {
    throw Object.assign(new Error('素材文件名不合法，请使用英数字、短横线或下划线，并采用受支持的扩展名。'), { status: 400 })
  }
  const ext = path.extname(name).toLowerCase()
  const limit = ext === '.glb' || ext === '.gltf' ? maxModelBytes : maxAssetBytes
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > limit) {
    throw Object.assign(new Error('素材文件为空或超出大小限制。'), { status: 400 })
  }
  const privateDir = path.join(root, 'private')
  const assetsDir = path.join(privateDir, 'assets')
  await ensureDir(privateDir)
  await ensureDir(assetsDir)
  const target = path.join(assetsDir, name)
  try {
    await ordinary(target, false, limit)
  } catch (e) {
    if (e.code !== 'ENOENT') throw Object.assign(new Error('目标路径不能是目录或符号链接。'), { status: 400 })
  }
  const temp = path.join(assetsDir, '.upload-' + process.pid + '-' + Date.now() + '-' + name)
  await writeFile(temp, buffer)
  await rename(temp, target)
  const result = { ok: true, file: name, size: buffer.length, url: '/assets/' + encodeURIComponent(name) }
  if (ext === '.dxf') {
    result.dxf = parseDxf(buffer.toString('utf8'))
  }
  return result
}

// Serve only these modules and the current manifest's assets. Never expose a directory.
const modules = new Map([
  ...['main.js','visual.js','lighting.js','studio.js','studio-panel.js', 'detail.js', 'detail-panel.js', 'review-panel.js', 'review.js', 'design.js', 'scene.js', 'surfaces.js', 'furnish.js', 'plan.js', 'geometry.js', 'editor.js', 'dxf.js', 'mep.js', 'calibrate.js', 'cad.js', 'validate.js', 'style.css']
    .map(name => ['/src/' + name, 'src/' + name]),
  ['/vendor/dxf.js','node_modules/@tarikjabiri/dxf/lib/index.mjs'],
  ...['three.module.js', 'three.core.js']
    .map(name => ['/vendor/' + name, 'node_modules/three/build/' + name]),
  ...['postprocessing/EffectComposer','postprocessing/RenderPass','postprocessing/SSAOPass','postprocessing/OutputPass',
    'postprocessing/Pass','postprocessing/MaskPass','postprocessing/ShaderPass','shaders/CopyShader',
    'shaders/SSAOShader','shaders/OutputShader','math/SimplexNoise']
    .map(name=>['/vendor/addons/'+name+'.js','node_modules/three/examples/jsm/'+name+'.js']),
  ['/vendor/addons/geometries/RoundedBoxGeometry.js', 'node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js'],
  ['/vendor/addons/environments/RoomEnvironment.js', 'node_modules/three/examples/jsm/environments/RoomEnvironment.js'],
  ['/vendor/addons/loaders/GLTFLoader.js', 'node_modules/three/examples/jsm/loaders/GLTFLoader.js'],
  ['/vendor/addons/utils/BufferGeometryUtils.js', 'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js']
])

export async function createViewer({ root = here, example = false } = {}) {
  let current = await loadProject({ root, example })
  const uploaded = new Set()
  const renderManager = createRenderManager({ root })
  const html = await readFile(path.join(here, 'index.html'), 'utf8')
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]
  const hash = createHash('sha256').update(map).digest('base64')

  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'sha256-" + hash +
      "'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://cdn.polyhaven.com https://public.blenderkit.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    const send = (status, data, ext = '') => {
      res.writeHead(status, { 'Content-Type': mime[ext] || 'text/plain; charset=utf-8' })
      res.end(data)
    }
    const local = host + ':' + req.socket.localPort
    if (req.headers.host !== local ||
        (req.headers.origin && req.headers.origin !== 'http://' + local) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return send(403, 'Forbidden')
    const url = req.url.split('?')[0]

    if (req.method === 'POST' && url === '/api/assets') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法上传素材。' }), '.json')
      const rawName = String(req.headers['x-asset-name'] || '').trim()
      const ext = path.extname(rawName).toLowerCase()
      const limit = ext === '.glb' || ext === '.gltf' ? maxModelBytes : maxAssetBytes
      try {
        const buffer = await readBuffer(req, limit)
        const saved = await savePrivateAsset(rawName, buffer, { root })
        uploaded.add(saved.file)
        return send(200, JSON.stringify(saved), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '上传素材失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/floorplan/analyze') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法执行自动识图。' }), '.json')
      try {
        const raw = (await readBuffer(req, 256 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await analyzeFloorplanImage({
          root,
          file: String(opts.file || ''),
          materials: current.project?.materials || null
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '自动识图失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/floorplan/audit') {
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : {}
        const audited = auditFloorplanData(payload, { materials: payload.materials || current.project?.materials || null })
        return send(200, JSON.stringify({ ok: true, ...audited }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '尺寸核验失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/library/polyhaven') {
      try {
        const qs = new URL(req.url, 'http://127.0.0.1').searchParams
        const result = await searchPolyHaven({
          type: qs.get('type') || 'textures',
          query: qs.get('q') || '',
          limit: Number(qs.get('limit') || 18)
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 502, JSON.stringify({ error: err.message || 'Poly Haven 查询失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/library/polyhaven/apply') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法下载在线素材。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const type = String(opts.type || 'textures')
        let result
        if (type === 'textures') {
          result = await importPolyHavenTexture({
            root,
            assetId: opts.assetId,
            surface: opts.surface || 'wall',
            name: opts.name || ''
          })
          if (result.maps?.diffuse) uploaded.add(result.maps.diffuse)
        } else if (type === 'hdris') {
          result = await importPolyHavenHdri({ root, assetId: opts.assetId, resolution: opts.resolution || '2k' })
          if (result.file) uploaded.add(result.file)
        } else if (type === 'models') {
          result = await importPolyHavenModel({ root, assetId: opts.assetId, name: opts.name || '' })
          if (result.file) uploaded.add(result.file)
        } else {
          return send(400, JSON.stringify({ error: '不支持的 Poly Haven 素材类型。' }), '.json')
        }
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '下载 Poly Haven 素材失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/library/blenderkit') {
      try {
        const qs = new URL(req.url, 'http://127.0.0.1').searchParams
        const result = await searchBlenderKit({
          query: qs.get('q') || 'sofa',
          assetType: qs.get('type') || 'model',
          freeOnly: qs.get('free') !== 'false',
          limit: Number(qs.get('limit') || 16)
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 502, JSON.stringify({ error: err.message || 'BlenderKit 查询失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/library/blenderkit/import') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法下载 BlenderKit 模型。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await importBlenderKitModel({
          root,
          assetId: opts.assetId,
          downloadUrl: opts.downloadUrl,
          name: opts.name || '',
          dimensions: opts.dimensions
        })
        if (result.file) uploaded.add(result.file)
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '导入 BlenderKit 模型失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/blender/status') {
      const status = await getBlenderStatus({ root })
      return send(200, JSON.stringify(status), '.json')
    }

    if (req.method === 'POST' && url === '/api/blender/build') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，请先保存为个人项目再调用 Blender。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await buildBlenderScene({ root, exportGlb: Boolean(opts.exportGlb) })
        if (result.glbFile) uploaded.add(result.glbFile)
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || 'Blender 建模失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/blender/export-glb') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await exportBlenderGlb({ root, collection: String(opts.collection || '') })
        if (result.file) uploaded.add(result.file)
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '导出 GLB 失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/blender/open') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const result = await openInBlender({ root })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || '打开 Blender 失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/render/backends') {
      const backends = await renderManager.listBackends()
      return send(200, JSON.stringify({ backends }), '.json')
    }

    if (req.method === 'GET' && url === '/api/render/config') {
      if (example) return send(200, JSON.stringify({ config: {} }), '.json')
      const config = await getPublicCloudConfig({ root })
      return send(200, JSON.stringify({ config }), '.json')
    }

    if (req.method === 'PUT' && url === '/api/render/config') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法保存云端配置。' }), '.json')
      if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        return send(415, JSON.stringify({ error: '仅接收 application/json 内容。' }), '.json')
      }
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8')
        const patch = JSON.parse(raw)
        const config = await saveCloudConfig(patch, { root })
        const backends = await renderManager.listBackends()
        return send(200, JSON.stringify({ ok: true, config, backends }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '保存云端配置失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/render/jobs') {
      if (example) return send(200, JSON.stringify({ jobs: [] }), '.json')
      const jobs = await renderManager.listJobs()
      return send(200, JSON.stringify({ jobs }), '.json')
    }

    if (req.method === 'POST' && url === '/api/render/jobs') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法提交渲染任务。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const job = await renderManager.submitJob(opts)
        return send(202, JSON.stringify({ ok: true, job }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '提交渲染任务失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/render/enhance') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法执行 AI 写实精修。' }), '.json')
      try {
        const raw = (await readBuffer(req, 64 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const result = await enhanceRenderWithAI({
          root,
          sourceRenderFile: String(opts.sourceRenderFile || ''),
          referenceAssetFile: String(opts.referenceAssetFile || ''),
          style: String(opts.style || 'italian-luxury'),
          customPrompt: String(opts.customPrompt || '')
        })
        const nowIso = new Date().toISOString()
        const job = await renderManager.recordExternalJob({
          id: result.id,
          backend: 'ai-enhance',
          backendName: 'AI 照片级写实精修 (' + result.model + ')',
          engine: 'photo',
          samples: 1,
          width: 1280,
          height: 720,
          denoise: true,
          camera: opts.camera || result.sourceRenderFile,
          status: 'completed',
          progress: 100,
          stage: 'AI 精修完成',
          device: result.styleLabel,
          outputFile: result.outputFile,
          outputUrl: result.outputUrl,
          error: null,
          createdAt: nowIso,
          finishedAt: nowIso,
          durationMs: result.durationMs
        })
        return send(200, JSON.stringify({ ok: true, job, result }), '.json')
      } catch (err) {
        return send(err.status || 500, JSON.stringify({ error: err.message || 'AI 照片级写实精修失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/render/cancel') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const opts = raw ? JSON.parse(raw) : {}
        const resObj = await renderManager.cancelJob(String(opts.id || ''))
        return send(resObj.ok ? 200 : 404, JSON.stringify(resObj), '.json')
      } catch (err) {
        return send(400, JSON.stringify({ error: err.message || '取消任务失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/mep/plan') {
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : {}
        const targetProj = payload.project && Array.isArray(payload.project.rooms) ? payload.project : current.project
        const result = await planMepWithAI({
          root,
          project: targetProj,
          brief: String(payload.brief || ''),
          preferAI: payload.preferAI !== false
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || 'AI 水电规划失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/furniture/plan') {
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : {}
        const targetProj = payload.project && Array.isArray(payload.project.rooms) ? payload.project : current.project
        const result = await planFurnitureWithAI({
          root,
          project: targetProj,
          roomId: String(payload.roomId || ''),
          brief: String(payload.brief || ''),
          preferAI: payload.preferAI !== false
        })
        return send(200, JSON.stringify(result), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || 'AI 家具布局规划失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/project/calibrate') {
      try {
        const raw = (await readBuffer(req, 512 * 1024)).toString('utf8').trim()
        const spec = raw ? JSON.parse(raw) : {}
        const result = calibrateProjectDimensions(current.project, spec)
        if (spec.apply) {
          if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法写入本地项目。' }), '.json')
          if (!result.ok) {
            return send(400, JSON.stringify({ error: result.validationError || result.conflicts[0] || '尺寸校正存在冲突。', result }), '.json')
          }
          current = await savePrivateProject(result.project, { root })
          return send(200, JSON.stringify({ ok: true, saved: true, project: current.project, result }), '.json')
        }
        return send(200, JSON.stringify({ ok: result.ok, saved: false, result }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '尺寸联动校正失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/cad/export') {
      try {
        const query = new URL(req.url, 'http://localhost').searchParams
        const format = (query.get('format') || 'dxf').toLowerCase()
        const sheet = query.get('sheet') || 'all'
        const lvParam = query.get('level')
        const level = lvParam !== null && lvParam !== '' && Number.isFinite(Number(lvParam)) ? Number(lvParam) : null
        const paperScale = Number(query.get('scale') || 50)
        const wallThicknessMm = Number(query.get('wall') || 180)
        const theme = query.get('theme') === 'blueprint' ? 'blueprint' : 'light'
        const elevationRoomId = query.get('room') || null
        let baseline = null
        if (!example) {
          try {
            const bp = path.join(root, 'private', 'baseline.json')
            await ordinary(bp, false, maxProjectBytes)
            baseline = JSON.parse(await readFile(bp, 'utf8'))
          } catch { /* no baseline yet */ }
        }
        const opts = { sheet, level, paperScale, wallThicknessMm, theme, elevationRoomId, baseline }
        const tag = `${sheet}${level == null ? '_all' : '_L' + level}`
        if (format === 'svg') {
          const svg = generateCadSvg(current.project, opts)
          res.setHeader('Content-Disposition', `attachment; filename="room-canvas-${tag}.svg"`)
          return send(200, svg, '.svg')
        }
        if (format === 'csv' || format === 'boq') {
          const csv = generateBoqCsv(current.project, { level })
          res.setHeader('Content-Disposition', `attachment; filename="room-canvas-boq-${level == null ? 'all' : 'L' + level}.csv"`)
          return send(200, csv, '.csv')
        }
        const dxf = generateCadDxf(current.project, opts)
        res.setHeader('Content-Disposition', `attachment; filename="room-canvas-${tag}.dxf"`)
        return send(200, dxf, '.dxf')
      } catch (err) {
        return send(400, JSON.stringify({ error: err.message || '生成 CAD 施工图失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/baseline') {
      if (example) return send(200, JSON.stringify({ exists: false, baseline: null }), '.json')
      try {
        const bp = path.join(root, 'private', 'baseline.json')
        await ordinary(bp, false, maxProjectBytes)
        const baseline = JSON.parse(await readFile(bp, 'utf8'))
        return send(200, JSON.stringify({ exists: true, baseline }), '.json')
      } catch {
        return send(200, JSON.stringify({ exists: false, baseline: null }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/baseline') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法锁定原始结构基准。' }), '.json')
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const payload = raw ? JSON.parse(raw) : current.project
        const valid = validateProject(payload)
        const privateDir = path.join(root, 'private')
        await ensureDir(privateDir)
        const bp = path.join(privateDir, 'baseline.json')
        const tmp = path.join(privateDir, '.baseline-' + process.pid + '-' + Date.now() + '.json')
        await writeFile(tmp, JSON.stringify(valid, null, 2) + '\n', 'utf8')
        await rename(tmp, bp)
        return send(200, JSON.stringify({ ok: true, roomCount: valid.rooms.length }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '锁定原始结构失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/projects') {
      if (example) return send(200, JSON.stringify({ projects: [] }), '.json')
      try {
        const dir = path.join(root, 'private', 'projects')
        const names = await readdir(dir).catch(() => [])
        const projects = []
        for (const n of names.filter(f => /^[a-z0-9][a-z0-9_-]{0,47}\.json$/i.test(f)).sort()) {
          const fp = path.join(dir, n)
          const st = await lstat(fp).catch(() => null)
          if (!st || !st.isFile() || st.size > maxProjectBytes) continue
          let title = n.replace(/\.json$/i, ''), roomCount = 0
          try {
            const p = JSON.parse(await readFile(fp, 'utf8'))
            title = String(p.title || title)
            roomCount = Array.isArray(p.rooms) ? p.rooms.length : 0
          } catch { /* ignore */ }
          projects.push({ slug: n.replace(/\.json$/i, ''), file: n, title, roomCount, size: st.size, mtime: st.mtime.toISOString() })
        }
        return send(200, JSON.stringify({ projects }), '.json')
      } catch (err) {
        return send(500, JSON.stringify({ error: err.message || '读取方案库失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/projects/save-as') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法另存方案。' }), '.json')
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const title = String(body.title || current.project?.title || '未命名方案').trim().slice(0, 80)
        const rawSlug = String(body.slug || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_')
        const slug = (/^[a-z0-9][a-z0-9_-]{0,47}$/.test(rawSlug) ? rawSlug : 'plan_' + Date.now().toString(36))
        const proj = validateProject({ ...(body.project || current.project), title })
        const dir = path.join(root, 'private', 'projects')
        await ensureDir(path.join(root, 'private'))
        await ensureDir(dir)
        const target = path.join(dir, slug + '.json')
        const tmp = path.join(dir, '.save-' + process.pid + '-' + Date.now() + '.json')
        await writeFile(tmp, JSON.stringify(proj, null, 2) + '\n', 'utf8')
        await rename(tmp, target)
        return send(200, JSON.stringify({ ok: true, slug, title, roomCount: proj.rooms.length }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '另存方案失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/projects/switch') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法切换方案。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const slug = String(body.slug || '')
        if (!/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(slug)) return send(400, JSON.stringify({ error: '方案标识不合法。' }), '.json')
        const fp = path.join(root, 'private', 'projects', slug + '.json')
        await ordinary(fp, false, maxProjectBytes)
        const parsed = JSON.parse(await readFile(fp, 'utf8'))
        current = await savePrivateProject(parsed, { root })
        return send(200, JSON.stringify({ ok: true, project: current.project, slug }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '切换方案失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/projects/delete') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const slug = String(body.slug || '')
        if (!/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(slug)) return send(400, JSON.stringify({ error: '方案标识不合法。' }), '.json')
        const fp = path.join(root, 'private', 'projects', slug + '.json')
        await ordinary(fp, false, maxProjectBytes)
        await rm(fp)
        return send(200, JSON.stringify({ ok: true, deleted: slug }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '删除方案失败。' }), '.json')
      }
    }

    if (req.method === 'GET' && url === '/api/backups') {
      if (example) return send(200, JSON.stringify({ backups: [] }), '.json')
      try {
        const backupDir = path.join(root, 'private', '.backups')
        const names = await readdir(backupDir).catch(() => [])
        const files = names.filter(n => /^project-[a-z0-9_.-]+\.json$/i.test(n)).sort().reverse().slice(0, 20)
        const backups = []
        for (const name of files) {
          const fp = path.join(backupDir, name)
          const st = await lstat(fp).catch(() => null)
          if (!st || !st.isFile() || st.size > maxProjectBytes) continue
          let title = '', roomCount = 0
          try {
            const parsed = JSON.parse(await readFile(fp, 'utf8'))
            title = String(parsed.title || '')
            roomCount = Array.isArray(parsed.rooms) ? parsed.rooms.length : 0
          } catch { /* ignore */ }
          backups.push({ file: name, size: st.size, mtime: st.mtime.toISOString(), title, roomCount })
        }
        return send(200, JSON.stringify({ backups }), '.json')
      } catch (err) {
        return send(500, JSON.stringify({ error: err.message || '读取历史备份失败。' }), '.json')
      }
    }

    if (req.method === 'POST' && url === '/api/backups/restore') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法恢复备份。' }), '.json')
      try {
        const raw = (await readBuffer(req, 16 * 1024)).toString('utf8').trim()
        const body = raw ? JSON.parse(raw) : {}
        const file = String(body.file || '')
        if (!/^project-[a-z0-9_.-]+\.json$/i.test(file)) {
          return send(400, JSON.stringify({ error: '备份文件名不合法。' }), '.json')
        }
        const fp = path.join(root, 'private', '.backups', file)
        await ordinary(fp, false, maxProjectBytes)
        const parsed = JSON.parse(await readFile(fp, 'utf8'))
        current = await savePrivateProject(parsed, { root })
        return send(200, JSON.stringify({ ok: true, project: current.project, restored: file }), '.json')
      } catch (err) {
        return send(err.status || 400, JSON.stringify({ error: err.message || '恢复历史备份失败。' }), '.json')
      }
    }

    if (req.method === 'PUT' && url === '/api/project') {
      if (example) return send(405, JSON.stringify({ error: '示例模式为只读，无法写入本地项目。' }), '.json')
      if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        return send(415, JSON.stringify({ error: '仅接收 application/json 内容。' }), '.json')
      }
      try {
        const raw = (await readBuffer(req, maxProjectBytes)).toString('utf8')
        let parsed
        try { parsed = JSON.parse(raw) } catch { return send(400, JSON.stringify({ error: 'JSON 格式无效。' }), '.json') }
        current = await savePrivateProject(parsed, { root })
        return send(200, JSON.stringify({ ok: true, source: current.source, project: current.project }), '.json')
      } catch (err) {
        const status = err.status || 400
        return send(status, JSON.stringify({ error: err.message || '保存失败。' }), '.json')
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Read only')
    if (url === '/') return send(200, await readFile(path.join(here, 'index.html')), '.html')
    if (url === '/api/project') {
        if (example) res.setHeader('X-Room-Read-Only','1')
      try {
        current = await loadProject({ root, example })
        return send(200, JSON.stringify({ project: current.project, source: current.source }), '.json')
      } catch (err) {
        return send(500, JSON.stringify({ error: err.message || '加载本地项目失败。' }), '.json')
      }
    }
    try {
      let file
      if (modules.has(url)) file = path.join(here, modules.get(url))
      else if (url.startsWith('/assets/')) {
        const name = url.slice(8)
        if (current.assets.has(name)) {
          const folder = path.join(root, current.source)
          await ordinary(folder, true)
          file = await checkAsset(folder, name)
        } else if (!example && uploaded.has(name)) {
          const folder = path.join(root, 'private')
          await ordinary(folder, true)
          file = await checkAsset(folder, name)
        }
      }
      else if (!example && url.startsWith('/renders/')) {
        file = await renderManager.resolveRenderFile(url.slice(9))
      }
      if (file) return send(200, await readFile(file), path.extname(file).toLowerCase())
    } catch { /* No local paths in responses. */ }
    send(404, 'Not found')
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const example = process.argv.includes('--tour') ? 'tour' : process.argv.includes('--example')
  try {
    if (process.argv.includes('--check')) {
      const { project, source } = await loadProject({ example })
      const items = project.items?.length ? ' · ' + project.items.length + ' 件模型' : ''
      console.log(source, '·', project.rooms.length, '个房间 ·', project.materials.length, '种材质 ·', project.routes.length, '条线路' + items)
    } else {
      const port = Number(process.env.PORT || 4178)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口不合法')
      const server = await createViewer({ example })
      server.on('error', () => {
        console.error('启动失败，请更换未占用的 PORT。')
        process.exitCode = 1
      })
      server.listen(port, host, () => console.log('Room Canvas · http://' + host + ':' + port))
    }
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
