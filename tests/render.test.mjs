import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRenderManager } from '../src/render/manager.js'

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

async function tempRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), 'rc-render-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return realpath(dir)
}

test('RenderManager 默认注册 5 种可插拔算力后端并校验非法参数', async t => {
  const root = await tempRoot(t)
  const mgr = createRenderManager({ root })
  const backends = await mgr.listBackends()
  assert.deepEqual(backends.map(b => b.id), ['local-metal', 'modal', 'runpod', 'colab-cli', 'colab-drive'])

  await assert.rejects(() => mgr.submitJob({ backend: 'unknown' }), /不支持的渲染后端/)
  await assert.rejects(() => mgr.submitJob({ backend: 'local-metal', samples: 99999 }), /采样数/)
  await assert.rejects(() => mgr.submitJob({ backend: 'local-metal', width: 50, height: 50 }), /分辨率/)
  await assert.rejects(() => mgr.submitJob({ backend: 'local-metal', camera: '../bad' }), /相机/)
})

test('RenderManager 可执行自定义后端任务、持久化记录并拦截非法文件名', async t => {
  const root = await tempRoot(t)
  await mkdir(join(root, 'private'), { recursive: true })
  await writeFile(join(root, 'private', 'scene.blend'), Buffer.from('BLENDER'))

  const mockBackend = {
    id: 'mock-gpu',
    name: 'Mock GPU',
    kind: 'local',
    description: 'test',
    async detect() { return { available: true, reason: 'ok' } },
    async run(job, ctx) {
      ctx.onProgress({ progress: 50, stage: 'halfway', device: 'MOCK:GPU' })
      await writeFile(ctx.outputPath, pixel)
      return { device: 'MOCK:GPU' }
    }
  }

  const mgr = createRenderManager({ root, backends: [mockBackend] })
  const job = await mgr.submitJob({ backend: 'mock-gpu', engine: 'cycles', samples: 16, width: 640, height: 360 })
  for (let i = 0; i < 40 && (job.status === 'queued' || job.status === 'running'); i++) {
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(job.status, 'completed')
  assert.equal(job.device, 'MOCK:GPU')
  assert.ok(job.outputFile?.endsWith('.png'))

  const resolved = await mgr.resolveRenderFile(job.outputFile)
  assert.ok(resolved)
  assert.equal(await mgr.resolveRenderFile('../scene.blend'), null)
  assert.equal(await mgr.resolveRenderFile('jobs.json'), null)

  // 重新实例化后可从 jobs.json 恢复画廊历史
  const mgr2 = createRenderManager({ root, backends: [mockBackend] })
  const history = await mgr2.listJobs()
  assert.equal(history.length, 1)
  assert.equal(history[0].id, job.id)
  assert.equal(history[0].status, 'completed')
})
