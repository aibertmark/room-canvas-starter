import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildBlenderScene } from '../blender.js'
import { localMetalBackend } from './local-metal.js'

const safeRenderPng = /^[a-z0-9][a-z0-9_-]{0,95}\.png$/i
const maxJobs = 50

function makeStubBackend(id, name, description) {
  return {
    id,
    name,
    kind: 'cloud',
    description,
    async detect() {
      return { available: false, reason: '预留云端插槽（模块 5 接入配置与执行驱动）' }
    },
    async run() {
      throw Object.assign(new Error(`渲染后端 ${name} 将在模块 5 接入，当前可先使用「本机 Metal GPU」。`), { status: 501 })
    }
  }
}

async function ensureOrdinaryDir(dir) {
  try {
    const s = await lstat(dir)
    if (!s.isDirectory()) throw new Error('渲染目录不能是文件或符号链接')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    await mkdir(dir, { recursive: true })
  }
}

async function fileExists(filePath) {
  try {
    const s = await lstat(filePath)
    return s.isFile()
  } catch {
    return false
  }
}

export function createRenderManager({ root, backends = null } = {}) {
  const registry = new Map()
  const defaults = backends || [
    localMetalBackend,
    makeStubBackend('modal', 'Modal Serverless GPU API', '按秒计费全自动云端 Blender Cycles GPU 渲染（L4/A10G/A100）。'),
    makeStubBackend('runpod', 'RunPod Serverless GPU API', '按秒计费 RunPod 无服务器 GPU 渲染集群。'),
    makeStubBackend('colab-cli', 'Colab (google-colab-cli / 大模型调度)', '通过官方 colab CLI 或交由 Antigravity / Codex / Claude 调度 Colab GPU 渲染。'),
    makeStubBackend('colab-drive', 'Colab + Google Drive 队列', '打包任务写入 Google Drive 队列，由 Colab Notebook 批量渲染回传。')
  ]
  for (const b of defaults) registry.set(b.id, b)

  const rendersDir = path.join(root, 'private', 'renders')
  const jobsFile = path.join(rendersDir, 'jobs.json')
  const activeControllers = new Map()
  let jobs = []
  let loaded = false

  async function loadJobs() {
    if (loaded) return jobs
    loaded = true
    try {
      const s = await lstat(jobsFile)
      if (!s.isFile()) return jobs
      const parsed = JSON.parse(await readFile(jobsFile, 'utf8'))
      if (Array.isArray(parsed)) {
        jobs = parsed.map(j => (j.status === 'running' || j.status === 'queued')
          ? { ...j, status: 'failed', error: '服务重启中断了未完成的渲染任务。' }
          : j)
      }
    } catch {
      jobs = []
    }
    return jobs
  }

  async function saveJobs() {
    await ensureOrdinaryDir(path.join(root, 'private'))
    await ensureOrdinaryDir(rendersDir)
    const trimmed = jobs.slice(0, maxJobs)
    const tmp = path.join(rendersDir, '.jobs-' + process.pid + '-' + Date.now() + '.tmp')
    await writeFile(tmp, JSON.stringify(trimmed, null, 2) + '\n', 'utf8')
    await rename(tmp, jobsFile)
  }

  function registerBackend(backend) {
    registry.set(backend.id, backend)
  }

  async function listBackends() {
    const out = []
    for (const backend of registry.values()) {
      const status = await backend.detect({ root }).catch(err => ({
        available: false,
        reason: err.message || '检测失败'
      }))
      out.push({
        id: backend.id,
        name: backend.name,
        kind: backend.kind,
        description: backend.description,
        ...status
      })
    }
    return out
  }

  async function listJobs() {
    await loadJobs()
    return jobs
  }

  function normalizeParams(raw = {}) {
    const backendId = String(raw.backend || 'local-metal')
    if (!registry.has(backendId)) throw Object.assign(new Error('不支持的渲染后端。'), { status: 400 })
    const engine = raw.engine === 'eevee' ? 'eevee' : 'cycles'
    const samples = Number.isInteger(raw.samples) ? raw.samples : Number(raw.samples || 64)
    if (!Number.isInteger(samples) || samples < 1 || samples > 4096) {
      throw Object.assign(new Error('采样数须为 1 至 4096 之间的整数。'), { status: 400 })
    }
    const width = Number.isInteger(raw.width) ? raw.width : Number(raw.width || 1280)
    const height = Number.isInteger(raw.height) ? raw.height : Number(raw.height || 720)
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 128 || width > 7680 || height < 128 || height > 7680) {
      throw Object.assign(new Error('分辨率须在 128 至 7680 像素之间。'), { status: 400 })
    }
    const camera = raw.camera ? String(raw.camera).trim() : ''
    if (camera && !/^[a-z0-9_-]{1,64}$/i.test(camera)) {
      throw Object.assign(new Error('相机 ID 格式不合法。'), { status: 400 })
    }
    return {
      backend: backendId,
      engine,
      samples,
      width,
      height,
      denoise: raw.denoise !== false,
      camera,
      autoBuild: Boolean(raw.autoBuild)
    }
  }

  async function submitJob(rawParams) {
    await loadJobs()
    const params = normalizeParams(rawParams)
    const backend = registry.get(params.backend)
    const detection = await backend.detect({ root })
    if (!detection.available) {
      throw Object.assign(new Error(detection.reason || `后端 ${backend.name} 当前不可用。`), { status: 501 })
    }

    const id = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
    const outputFile = 'render_' + id + '.png'
    const job = {
      id,
      backend: params.backend,
      backendName: backend.name,
      engine: params.engine,
      samples: params.samples,
      width: params.width,
      height: params.height,
      denoise: params.denoise,
      camera: params.camera || '',
      status: 'queued',
      progress: 0,
      stage: '排队中…',
      device: '',
      outputFile: null,
      outputUrl: null,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: 0
    }
    jobs.unshift(job)
    await saveJobs()

    const controller = new AbortController()
    activeControllers.set(id, controller)
    const startedAt = Date.now()

    ;(async () => {
      try {
        job.status = 'running'
        const blendPath = path.join(root, 'private', 'scene.blend')
        if (params.autoBuild || !(await fileExists(blendPath))) {
          job.stage = '正在自动同步生成 scene.blend…'
          job.progress = 3
          await buildBlenderScene({ root, exportGlb: false })
        }
        await ensureOrdinaryDir(rendersDir)
        const outputPath = path.join(rendersDir, outputFile)
        const result = await backend.run(job, {
          root,
          blendPath,
          outputPath,
          signal: controller.signal,
          onProgress(patch) {
            if (typeof patch.progress === 'number') job.progress = patch.progress
            if (patch.stage) job.stage = patch.stage
            if (patch.device) job.device = patch.device
          }
        })
        if (result?.device) job.device = result.device
        job.status = 'completed'
        job.progress = 100
        job.stage = '渲染完成'
        job.outputFile = outputFile
        job.outputUrl = '/renders/' + encodeURIComponent(outputFile)
        job.durationMs = Date.now() - startedAt
        job.finishedAt = new Date().toISOString()
      } catch (err) {
        job.status = err?.cancelled ? 'cancelled' : 'failed'
        job.stage = err?.cancelled ? '已取消' : '渲染失败'
        job.error = err?.message || '未知错误'
        job.durationMs = Date.now() - startedAt
        job.finishedAt = new Date().toISOString()
      } finally {
        activeControllers.delete(id)
        await saveJobs().catch(() => {})
      }
    })()

    return job
  }

  async function cancelJob(id) {
    const controller = activeControllers.get(id)
    if (!controller) return { ok: false, reason: '任务不存在或已结束。' }
    controller.abort()
    return { ok: true, id }
  }

  async function resolveRenderFile(filename) {
    if (typeof filename !== 'string' || !safeRenderPng.test(filename)) return null
    const filePath = path.join(rendersDir, filename)
    try {
      const s = await lstat(filePath)
      if (!s.isFile() || s.size > 64 * 1024 * 1024) return null
      return filePath
    } catch {
      return null
    }
  }

  return { registerBackend, listBackends, listJobs, submitJob, cancelJob, resolveRenderFile }
}
