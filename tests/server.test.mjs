import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { get, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createViewer, loadProject, savePrivateProject } from '../server.mjs'

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'viewer-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return realpath(dir)
}

async function writeProject(root, source) {
  const dir = join(root, source)
  const project = {
    version: 1,
    title: source === 'private' ? '本地测试' : '示例测试',
    rooms: [{
      id: 'box', name: '方格', kind: 'empty', x: 0, z: 0, width: 4, depth: 4, height: 3,
      finishes: { floor: 'sand', wall: 'cloud', wood: 'bark' }, drawing: source + '-plan.png'
    }],
    materials: [
      { id: 'sand', name: '沙色', surface: 'floor', color: '#deb987', texture: 'grain.png' },
      { id: 'cloud', name: '云白', surface: 'wall', color: '#eeeeee' },
      { id: 'bark', name: '树皮', surface: 'wood', color: '#704028' }
    ],
    routes: []
  }
  await mkdir(join(dir, 'assets'), { recursive: true })
  await Promise.all([
    writeFile(join(dir, 'project.json'), JSON.stringify(project)),
    ...['grain.png', project.rooms[0].drawing, 'unused.png'].map(file => writeFile(join(dir, 'assets', file), pixel))
  ])
  return project
}

test('缺少个人项目时读取示例，有个人项目时可显式切回示例', async t => {
  const root = await workspace(t)
  const example = await writeProject(root, 'example')
  await mkdir(join(root, 'private'))
  async function check(options, source, expected) {
    const data = await loadProject({ root, ...options })
    assert.equal(data.source, source)
    assert.deepEqual(data.project, expected)
    assert.ok(data.assets)
  }
  await check({}, 'example', example)
  const personal = await writeProject(root, 'private')
  await check({}, 'private', personal)
  await check({ example: true }, 'example', example)
})

test('个人项目语法或结构无效时拒绝加载，不自动改用示例', async t => {
  const root = await workspace(t)
  const example = await writeProject(root, 'example')
  const personal = await writeProject(root, 'private')
  for (const invalid of ['{', JSON.stringify({ ...personal, rooms: [] })]) {
    await writeFile(join(root, 'private', 'project.json'), invalid)
    await assert.rejects(loadProject({ root }))
    assert.deepEqual((await loadProject({ root, example: true })).project, example)
  }
})

for (const name of ['grain.png', 'private-plan.png']) {
  test('缺少引用的素材时拒绝启动，包括示例目录存在同名文件的情况 ' + name, async t => {
    const root = await workspace(t)
    await Promise.all([writeProject(root, 'example'), writeProject(root, 'private')])
    await rm(join(root, 'private', 'assets', name))
    await assert.rejects(loadProject({ root }))
    await assert.rejects(createViewer({ root }))
  })
}

for (const [part, type] of [['', 'dir'], ['project.json', 'file'], ['assets', 'dir'], ['assets/grain.png', 'file']]) {
  test('拒绝符号链接 private/' + part, async t => {
    const root = await workspace(t)
    await Promise.all([writeProject(root, 'example'), writeProject(root, 'private')])
    const path = join(root, 'private', part)
    const target = join(root, 'target')
    await rename(path, target)
    try {
      await symlink(target, path, type)
    } catch (error) {
      if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('当前环境无法创建符号链接')
      throw error
    }
    await assert.rejects(loadProject({ root }))
  })
}

async function serve(t, root, example = false) {
  const server = await createViewer({ root, example })
  assert.equal(server.listening, false)
  t.after(() => new Promise(resolve => server.close(resolve)))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  function read(path, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = get({ hostname: '127.0.0.1', port, path, headers, agent: false }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      })
      req.setTimeout(5000, () => req.destroy(new Error('本地请求超时')))
      req.on('error', reject)
    })
  }
  return { port, read }
}

for (const source of ['private', 'example']) {
  test('只公开当前项目与清单内的素材 ' + source, async t => {
    const root = await workspace(t)
    const other = source === 'example' ? 'private' : 'example'
    const [project] = await Promise.all([writeProject(root, source), writeProject(root, other)])
    const { read } = await serve(t, root, source === 'example')
    const api = await read('/api/project')
    assert.equal(api.status, 200)
    assert.deepEqual(JSON.parse(api.body.toString()), { project, source })
    // GLTFLoader fetches embedded GLB textures via local object URLs.
    assert.match((await read('/')).headers['content-security-policy'], /; connect-src 'self' blob:;/)
    assert.equal(api.headers['access-control-allow-origin'], undefined)
    for (const file of ['grain.png', project.rooms[0].drawing]) {
      const result = await read('/assets/' + file)
      assert.equal(result.status, 200)
      assert.deepEqual(result.body, pixel)
      assert.equal(result.headers['access-control-allow-origin'], undefined)
    }
    for (const path of ['/private/project.json', '/example/project.json', '/private/assets/grain.png',
      '/assets/unused.png', '/assets/' + other + '-plan.png']) {
      assert.equal((await read(path)).status, 404, path)
    }
  })
}

test('仅接受带本机监听端口的 Host 和同源或无 Origin 的请求', async t => {
  const root = await workspace(t)
  await writeProject(root, 'example')
  const { read, port } = await serve(t, root)
  const origin = 'http://127.0.0.1:' + port
  for (const path of ['/api/project', '/assets/grain.png']) {
    for (const headers of [{}, { Origin: origin }]) {
      const result = await read(path, headers)
      assert.equal(result.status, 200)
      assert.equal(result.headers['access-control-allow-origin'], undefined)
    }
    for (const headers of [
      { Host: 'localhost:' + port }, { Host: '127.0.0.1' }, { Host: '127.0.0.1:' + (port === 8080 ? 8081 : 8080) },
      { Origin: 'null' }, { Origin: 'http://localhost:' + port }, { Origin: 'https://127.0.0.1:' + port }
    ]) {
      const result = await read(path, headers)
      assert.ok(result.status >= 400 && result.status < 500, path + ' 应拒绝非本机来源')
      assert.equal(result.headers['access-control-allow-origin'], undefined)
    }
  }
})


test('savePrivateProject 写入 private/project.json 并自动备份旧版，支持 v2 GLB 资产校验', async t => {
  const root = await workspace(t)
  const base = await writeProject(root, 'private')
  await writeFile(join(root, 'private', 'assets', 'chair.glb'), Buffer.from('glTF'))
  const next = {
    ...base,
    version: 2,
    title: '保存后的 v2 项目',
    items: [{ id: 'chair-1', name: '餐椅', room: 'box', asset: 'chair.glb', position: [1, 0, 1] }]
  }
  const saved = await savePrivateProject(next, { root })
  assert.equal(saved.source, 'private')
  assert.ok(saved.assets.has('chair.glb'))
  const loaded = await loadProject({ root })
  assert.equal(loaded.project.title, '保存后的 v2 项目')
  const backups = await readdir(join(root, 'private', '.backups'))
  assert.equal(backups.length, 1)

  const missingAsset = { ...next, items: [{ id: 'c2', name: '缺失', room: 'box', asset: 'missing.glb', position: [1, 0, 1] }] }
  await assert.rejects(savePrivateProject(missingAsset, { root }))
})

test('PUT /api/project 可写入 private 并热更新 GET，示例模式下保持只读 405', async t => {
  const root = await workspace(t)
  const example = await writeProject(root, 'example')
  const personal = await writeProject(root, 'private')

  function put(port, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path: '/api/project', method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers }, agent: false
      }, res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
      })
      req.on('error', reject)
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
  }

  const normal = await serve(t, root, false)
  const updated = { ...personal, title: '热更新标题' }
  const res = await put(normal.port, updated)
  assert.equal(res.status, 200)
  const after = await normal.read('/api/project')
  assert.equal(JSON.parse(after.body.toString()).project.title, '热更新标题')

  const bad = await put(normal.port, { ...personal, version: 99 })
  assert.equal(bad.status, 400)

  const readOnly = await serve(t, root, true)
  const denied = await put(readOnly.port, { ...example, title: '不应写入' })
  assert.equal(denied.status, 405)
})


test('POST /api/assets 支持安全上传平面图与 DXF 自动解析，示例模式拒绝写入', async t => {
  const root = await workspace(t)
  await writeProject(root, 'example')
  await writeProject(root, 'private')

  function upload(port, name, buf) {
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path: '/api/assets', method: 'POST',
        headers: { 'X-Asset-Name': name, 'Content-Type': 'application/octet-stream' }, agent: false
      }, res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
      })
      req.on('error', reject)
      req.end(buf)
    })
  }

  const normal = await serve(t, root, false)
  const upImg = await upload(normal.port, 'floorplan_01.png', pixel)
  assert.equal(upImg.status, 200)
  assert.equal(upImg.body.file, 'floorplan_01.png')
  const fetched = await normal.read('/assets/floorplan_01.png')
  assert.equal(fetched.status, 200)
  assert.deepEqual(fetched.body, pixel)

  const dxf = Buffer.from([
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'A', '70', '1',
    '10', '0', '20', '0', '10', '4000', '20', '0', '10', '4000', '20', '3000', '10', '0', '20', '3000',
    '0', 'ENDSEC', '0', 'EOF'
  ].join('\n'))
  const upDxf = await upload(normal.port, 'cad_room.dxf', dxf)
  assert.equal(upDxf.status, 200)
  assert.equal(upDxf.body.dxf.rooms.length, 1)
  assert.equal(upDxf.body.dxf.rooms[0].area, 12)

  const badName = await upload(normal.port, '../evil.png', pixel)
  assert.equal(badName.status, 400)

  const readOnly = await serve(t, root, true)
  const denied = await upload(readOnly.port, 'floorplan_02.png', pixel)
  assert.equal(denied.status, 405)
})


test('GET /api/blender/status 返回本机状态，示例模式拒绝 POST /api/blender/*', async t => {
  const root = await workspace(t)
  await writeProject(root, 'example')
  const readOnly = await serve(t, root, true)
  const statusRes = await readOnly.read('/api/blender/status')
  assert.equal(statusRes.status, 200)
  const status = JSON.parse(statusRes.body.toString('utf8'))
  assert.equal(typeof status.available, 'boolean')
  assert.equal(status.hasBlend, false)

  function post(port, path) {
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path, method: 'POST',
        headers: { 'Content-Type': 'application/json' }, agent: false
      }, res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode }))
      })
      req.on('error', reject)
      req.end('{}')
    })
  }
  for (const ep of ['/api/blender/build', '/api/blender/export-glb', '/api/blender/open']) {
    assert.equal((await post(readOnly.port, ep)).status, 405, ep)
  }
})

test('重复保存与失败重试不改实测毫米、真实斜墙、既有线路', async t => {
  const root = await workspace(t)
  const project = await writeProject(root, 'private')
  project.version = 2
  const r = project.rooms[0]
  for (const k of ['x','z','width','depth']) delete r[k]
  r.contour = [[0,0],[4.805,.12],[4.805,3],[0,3]]
  project.routes = [{id:'actual',kind:'water',name:'测试线路',room:r.id,detail:'保留',points:[[1,1,1],[2,1,1]]}]
  for (let i=0;i<2;i++) await savePrivateProject(project,{root})
  const bad = structuredClone(project)
  bad.routes[0].points[1][0] = 8
  await assert.rejects(savePrivateProject(bad,{root}),/routes/)
  assert.deepEqual((await loadProject({root})).project,project)
})
