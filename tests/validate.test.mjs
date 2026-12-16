import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { decomposeDefaultFurniture } from '../src/furnish.js'
import { validateProject } from '../src/validate.js'

const source = await readFile(new URL('../example/project.json', import.meta.url), 'utf8')
const project = () => JSON.parse(source)

function rejects(field, change) {
  const data = project()
  change(data)
  assert.throws(() => validateProject(data), error => {
    assert.ok(error instanceof Error)
    assert.ok(error.message.includes(field), '错误应指出 ' + field)
    assert.match(error.message, /[\u4e00-\u9fff]/u)
    assert.doesNotMatch(error.message, /Confidential/)
    return true
  })
}

test('示例由四个相邻空间组成，涵盖三类材质和四种路径', () => {
  const data = project()
  assert.equal(validateProject(data), data)
  assert.deepEqual(data, project())
  assert.deepEqual(data.rooms.map(room => room.kind), ['lounge', 'sleep', 'dining', 'work'])
  assert.ok(data.rooms.every(room => room.height === 2.8))
  const area = data.rooms.reduce((sum, room) => sum + room.width * room.depth, 0)
  assert.ok(Math.abs(area - 8.2 * 7.3) < 1e-8)
  assert.equal(data.materials.length, 10)
  assert.deepEqual(new Set(data.materials.map(m => m.surface)), new Set(['floor', 'wall', 'wood']))
  assert.deepEqual(data.routes.map(route => route.kind), ['water', 'power', 'light', 'network'])
})

test('允许空房间、负坐标、无路径和不带纹理的三种基础材质', () => {
  const data = project()
  data.rooms = [{ ...data.rooms[0], kind: 'empty', x: -3, z: -4 }]
  data.routes = []
  data.materials = data.materials.filter(m => Object.values(data.rooms[0].finishes).includes(m.id))
  for (const material of data.materials) delete material.pattern
  assert.doesNotThrow(() => validateProject(data))
})

test('仅接收指定版本和白名单字段，错误信息不包含输入值或自定义键名', () => {
  for (const input of [null, [], 1, 'Confidential']) assert.throws(() => validateProject(input), /项目/)
  rejects('version', p => { p.version = '1' })
  rejects('项目', p => { p.Confidential = 'Confidential' })
  rejects('rooms[0]', p => { p.rooms[0].Confidential = 1 })
  rejects('rooms[0].finishes', p => { p.rooms[0].finishes.Confidential = 1 })
  rejects('materials[0]', p => { p.materials[0].Confidential = true })
  rejects('routes[0]', p => { p.routes[0].Confidential = 'Confidential' })
  rejects('rooms[0]', p => { p.rooms[0] = Object.create(p.rooms[0]) })
  rejects('rooms[0].name', p => {
    Object.defineProperty(p.rooms[0], 'name', { get() { throw new Error('Confidential') } })
  })
  rejects('rooms[0].finishes.wall', p => { delete p.rooms[0].finishes.wall })
  rejects('routes', p => { delete p.routes })
})

test('限制面板文案和各列表的长度', () => {
  rejects('title', p => { p.title = ' '.repeat(5) })
  rejects('title', p => { p.title = 'a'.repeat(101) })
  rejects('rooms[0].name', p => { p.rooms[0].name = 'a'.repeat(81) })
  rejects('materials[0].name', p => { p.materials[0].name = 'Confidential\n' })
  rejects('routes[0].detail', p => { p.routes[0].detail = 'a'.repeat(301) })
  for (const [field, length] of [['rooms', 0], ['rooms', 129], ['materials', 2], ['materials', 257], ['routes', 513]]) {
    rejects(field, p => { p[field].length = length })
  }
  for (const length of [0, 1, 257]) rejects('routes[0].points', p => { p.routes[0].points.length = length })
})

test('ID 使用安全字符，各类列表内无重复', () => {
  for (const id of ['[a]', '0abc', '_a', '有空格 ', 'A'.repeat(49), '__proto__', 'prototype', 'constructor', 'hasOwnProperty', 'toString']) {
    rejects('materials[0].id', p => { p.materials[0].id = id })
  }
  for (const field of ['rooms', 'materials', 'routes']) {
    rejects(field + '[1].id', p => { p[field][1].id = p[field][0].id })
  }
  const data = project()
  data.routes[0].id = 'Line_01-a'
  assert.doesNotThrow(() => validateProject(data))
})

test('房间与路径只引用已知对象，饰面按材质用途匹配', () => {
  rejects('rooms[0].kind', p => { p.rooms[0].kind = 'Confidential' })
  rejects('routes[0].kind', p => { p.routes[0].kind = 'Confidential' })
  rejects('routes[0].room', p => { p.routes[0].room = 'Confidential' })
  rejects('rooms[0].finishes.wall', p => { p.rooms[0].finishes.wall = 'Confidential' })
  rejects('rooms[0].finishes.floor', p => { p.rooms[0].finishes.floor = p.rooms[0].finishes.wood })
  rejects('materials[0].color', p => { p.materials[0].color = '#fff' })
  rejects('materials[0].pattern', p => { p.materials[0].pattern = 'Confidential' })
  rejects('materials[0].surface', p => { p.materials[0].surface = 'Confidential' })
})

test('文件字段只接收安全的本地单文件名，PDF 仅用于图纸', () => {
  for (const extension of ['png', 'JPG', 'jpeg', 'WebP']) {
    const data = project()
    data.rooms[0].drawing = '1_page-2.' + extension
    data.materials[0].texture = 'Map-a_1.' + extension
    assert.doesNotThrow(() => validateProject(data))
  }
  const data = project()
  data.rooms[0].drawing = 'Plan.PDF'
  assert.doesNotThrow(() => validateProject(data))
  rejects('materials[0].texture', p => { p.materials[0].texture = 'Plan.pdf' })
  for (const name of ['', 'A'.repeat(97) + '.png', '../a.png', 'a/b.png', 'a\\b.png', 'a%2fb.png', '.png',
    'a:b.png', 'a.png?x=1', 'a.png#x', 'a.gif', 'a.svg', 'a.js.png', 'NUL.png', 'Lpt2.jpg', 'a b.png', '图.jpg']) {
    rejects('rooms[0].drawing', p => { p.rooms[0].drawing = name })
    rejects('materials[0].texture', p => { p.materials[0].texture = name })
  }
})

test('接缝容忍小数运算误差，拒绝无效尺寸和交叠', () => {
  const data = project()
  data.rooms[1].x = 4.8 - Number.EPSILON * 4
  assert.doesNotThrow(() => validateProject(data))
  rejects('rooms[1]', p => { p.rooms[1].x = 4.79 })
  rejects('rooms[2]', p => { p.rooms[2].z = 4.09 })
  for (const [key, value] of [['x', NaN], ['z', Infinity], ['width', 0], ['depth', -1], ['height', 21], ['height', '2.8']]) {
    rejects('rooms[0].' + key, p => { p.rooms[0][key] = value })
  }
})

test('路径使用世界坐标 [x,y,z]，允许跨房间和贴边，拒绝越界与相邻重复点', () => {
  const data = project()
  data.routes[0].points = [[0, 0, 0], [4.8, 2.8, 4.1], [8.2, 2.8, 7.3]]
  assert.doesNotThrow(() => validateProject(data))
  for (const point of [[1, 2], [1, 1, 2, 3], [NaN, 1, 1], [1, -0.01, 1], [1, 2.81, 1], [1, 2, Infinity], [9, 1, 3]]) {
    rejects('routes[0].points[0]', p => { p.routes[0].points[0] = point })
  }
  rejects('routes[0].points[1]', p => { p.routes[0].points[1] = p.routes[0].points[0] })
  rejects('routes[0].points', p => { p.routes[0].points = [[0, 1, 0], [1, 1, 1]] })
})


test('v2 支持多边形房间、门窗开口、GLB 家具、相机机位、底图与渲染配置', () => {
  const base = project()
  const v2 = {
    version: 2,
    title: 'L 型空间 · v2 测试',
    rooms: [
      {
        id: 'living',
        name: 'L 型客厅',
        kind: 'empty',
        height: 2.9,
        contour: [[0, 0], [6, 0], [6, 3], [3.2, 3], [3.2, 5.4], [0, 5.4]],
        finishes: { floor: 'honey', wall: 'almond', wood: 'cocoa' },
        openings: [
          { id: 'win-n', kind: 'window', wall: 0, offset: 1.2, width: 2.4, height: 1.5, sill: 0.85 },
          { id: 'door-e', kind: 'door', wall: 2, offset: 0.4, width: 0.9, height: 2.1, swing: 'in' },
          { id: 'arch-s', kind: 'archway', wall: 4, offset: 0.8, width: 1.4, height: 2.2 }
        ]
      },
      {
        id: 'study',
        name: '嵌入书房',
        kind: 'work',
        x: 3.2, z: 3, width: 2.8, depth: 2.4, height: 2.9,
        finishes: { floor: 'linen', wall: 'mist', wood: 'birch' },
        openings: [
          { id: 'door-n', kind: 'door', wall: 0, offset: 0.6, width: 0.9, height: 2.1 }
        ]
      }
    ],
    materials: base.materials,
    routes: [
      {
        id: 'power-l',
        name: '客厅插座',
        kind: 'power',
        room: 'living',
        detail: '沿 L 型内角走向的虚构测试线。',
        points: [[0.5, 0.5, 4.8], [2.5, 0.5, 4.8], [2.5, 0.5, 1.2]]
      }
    ],
    items: [
      {
        id: 'sofa-1',
        name: '布艺沙发',
        room: 'living',
        asset: 'nordic_sofa.glb',
        position: [1.5, 0, 1.2],
        rotation: [0, 1.57, 0],
        scale: [1, 1, 1],
        size: [2.2, 0.85, 0.95],
        source: 'blenderkit',
        sourceId: 'bk-demo-001'
      }
    ],
    cameras: [
      { id: 'cam-main', name: '客厅主视角', room: 'living', position: [0.6, 1.5, 4.8], target: [3.2, 1.1, 1.2], fov: 50 }
    ],
    floorplan: {
      file: 'plan_scan.png',
      pixelsPerMeter: 120,
      origin: [0, 0],
      opacity: 0.4,
      widthPx: 1200,
      heightPx: 900
    },
    render: {
      backend: 'colab-cli',
      engine: 'cycles',
      samples: 128,
      resolution: [1920, 1080],
      denoise: true,
      colabDriveDir: 'RoomCanvas/renders'
    }
  }
  assert.equal(validateProject(v2), v2)
})

test('v2 拒绝自交多边形、与凹角重叠的房间、越界或重叠的门窗与非法扩展字段', () => {
  const base = project()
  const makeV2 = () => ({
    version: 2,
    title: '校验测试',
    rooms: [
      {
        id: 'lroom',
        name: 'L 间',
        kind: 'empty',
        height: 2.8,
        contour: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]],
        finishes: { floor: 'honey', wall: 'almond', wood: 'cocoa' },
        openings: [{ id: 'w1', kind: 'window', wall: 0, offset: 1, width: 2, height: 1.2, sill: 0.9 }]
      },
      {
        id: 'nook',
        name: '角落间',
        kind: 'empty',
        x: 3, z: 3, width: 3, depth: 3, height: 2.8,
        finishes: { floor: 'linen', wall: 'mist', wood: 'birch' }
      }
    ],
    materials: base.materials,
    routes: []
  })
  assert.doesNotThrow(() => validateProject(makeV2()))

  // 自交多边形（蝴蝶结）
  const bowtie = makeV2()
  bowtie.rooms[0].contour = [[0, 0], [4, 4], [4, 0], [0, 4]]
  assert.throws(() => validateProject(bowtie), /rooms\[0\]\.contour/)

  // 角落间侵入 L 型房间
  const overlap = makeV2()
  overlap.rooms[1].x = 2.9
  assert.throws(() => validateProject(overlap), /rooms\[1\]/)

  // 门窗超出墙长 / 重叠 / 超出层高
  const wideWin = makeV2()
  wideWin.rooms[0].openings[0].offset = 4.5
  assert.throws(() => validateProject(wideWin), /rooms\[0\]\.openings\[0\]\.width/)

  const dupWin = makeV2()
  dupWin.rooms[0].openings.push({ id: 'w2', kind: 'door', wall: 0, offset: 2.5, width: 1, height: 2 })
  assert.throws(() => validateProject(dupWin), /rooms\[0\]\.openings\[1\]/)

  const tallWin = makeV2()
  tallWin.rooms[0].openings[0].height = 2.2
  assert.throws(() => validateProject(tallWin), /rooms\[0\]\.openings\[0\]\.height/)

  // 非法 GLB 文件名、相机重合点、非法渲染后端、危险 Drive 目录
  const badAsset = makeV2()
  badAsset.items = [{ id: 'a1', name: '椅子', room: 'lroom', position: [1, 0, 1], asset: '../bad.glb' }]
  assert.throws(() => validateProject(badAsset), /items\[0\]\.asset/)

  const badCam = makeV2()
  badCam.cameras = [{ id: 'c1', name: '主视角', position: [1, 1, 1], target: [1, 1, 1] }]
  assert.throws(() => validateProject(badCam), /cameras\[0\]\.target/)

  const badRender = makeV2()
  badRender.render = { backend: 'Confidential' }
  assert.throws(() => validateProject(badRender), err => /render\.backend/.test(err.message) && !/Confidential/.test(err.message))

  const badDrive = makeV2()
  badDrive.render = { colabDriveDir: '../escape' }
  assert.throws(() => validateProject(badDrive), /render\.colabDriveDir/)
})


test('v2 支持多层别墅结构（地下室 B1、1F 挑空客厅、2F 卧室与垂直跨层管线）并拦截挑空空间冲突', () => {
  const base = project()
  const villa = {
    version: 2,
    title: '三层独栋别墅测试',
    rooms: [
      {
        id: 'basement', name: '地下影音室', kind: 'lounge', level: -1, elevation: -3.2,
        x: 0, z: 0, width: 8, depth: 6, height: 3.0,
        finishes: { floor: 'pebble', wall: 'almond', wood: 'cocoa' }
      },
      {
        id: 'atrium', name: '一层挑空客厅', kind: 'lounge', level: 1, elevation: 0,
        contour: [[0, 0], [5, 0], [5, 6], [0, 6]], height: 6.2,
        finishes: { floor: 'honey', wall: 'almond', wood: 'cocoa' }
      },
      {
        id: 'kitchen', name: '一层餐厅', kind: 'dining', level: 1, elevation: 0,
        x: 5, z: 0, width: 3, depth: 6, height: 3.0,
        finishes: { floor: 'linen', wall: 'sage', wood: 'birch' }
      },
      {
        id: 'master2f', name: '二层主卧', kind: 'sleep', level: 2, elevation: 3.2,
        x: 5, z: 0, width: 3, depth: 6, height: 3.0,
        finishes: { floor: 'honey', wall: 'mist', wood: 'birch' }
      }
    ],
    materials: base.materials,
    routes: [
      {
        id: 'riser', name: '跨层给水立管', kind: 'water', room: 'master2f',
        detail: '从 B1 经 1F 升至 2F 主卧的立管。',
        points: [[6, -2.5, 3], [6, 0.5, 3], [6, 4.2, 3]]
      }
    ]
  }
  assert.equal(validateProject(villa), villa)

  // 二层房间若侵入一层 6.2m 挑空客厅范围内，应判为空间重叠
  const conflict = structuredClone(villa)
  conflict.rooms[3].x = 4.5
  assert.throws(() => validateProject(conflict), /rooms\[3\]/)

  // 楼层编号不允许为 0
  const zeroLv = structuredClone(villa)
  zeroLv.rooms[0].level = 0
  assert.throws(() => validateProject(zeroLv), /rooms\[0\]\.level/)

  // 支持房间关闭默认整体软装并改由独立可编辑家具接管
  const customFurn = structuredClone(villa)
  customFurn.rooms[0].customFurnished = true
  assert.equal(validateProject(customFurn), customFurn)
  const badCustomFurn = structuredClone(villa)
  badCustomFurn.rooms[0].customFurnished = 'yes'
  assert.throws(() => validateProject(badCustomFurn), /rooms\[0\]\.customFurnished/)

  // 验证默认软装一键拆解生成的独立家具在各类房型下都通过严格校验
  const allKinds = ['open_hall', 'lounge', 'sleep', 'work', 'dining', 'kitchen', 'bath', 'courtyard', 'terrace', 'stair']
  for (const kind of allKinds) {
    const sample = structuredClone(villa)
    sample.rooms[0].kind = kind
    sample.rooms[0].customFurnished = true
    sample.items = decomposeDefaultFurniture(sample.rooms[0])
    assert.ok(sample.items.length >= 2, `房型 ${kind} 应拆解出至少 2 件独立家具`)
    assert.equal(validateProject(sample), sample)
  }

  // 支持单面墙独立材质（wallFinishes）并拦截非法墙面索引或非墙/木材质
  const accentWall = structuredClone(villa)
  accentWall.rooms[0].wallFinishes = { '0': 'cocoa', '1': 'almond' }
  assert.equal(validateProject(accentWall), accentWall)
  const badWallIdx = structuredClone(villa)
  badWallIdx.rooms[0].wallFinishes = { '9': 'almond' }
  assert.throws(() => validateProject(badWallIdx), /wallFinishes/)
  const badWallMat = structuredClone(villa)
  badWallMat.rooms[0].wallFinishes = { '0': 'honey' }
  assert.throws(() => validateProject(badWallMat), /wallFinishes/)

  // 支持独立室内隔墙（walls：实体墙/木饰面墙/超白玻璃隔断，且支持开洞/加门/加窗）并拦截过短、非法材质或越界开口
  const withWalls = structuredClone(villa)
  withWalls.walls = [
    {
      id: 'w_part1', name: '楼梯口隔墙', level: 2, elevation: 3.2, a: [5.2, 1.0], b: [7.4, 1.0], height: 3.0, thickness: 0.12, material: 'almond',
      openings: [{ id: 'wd1', kind: 'door', offset: 0.4, width: 0.9, height: 2.2, swing: 'in' }]
    },
    { id: 'w_glass1', name: '玻璃屏风', level: 1, elevation: 0, a: [1.0, 2.0], b: [2.6, 2.0], height: 2.4, thickness: 0.03, material: 'glass' }
  ]
  assert.equal(validateProject(withWalls), withWalls)
  const badWallOpening = structuredClone(withWalls)
  badWallOpening.walls[0].openings[0].offset = 1.8
  assert.throws(() => validateProject(badWallOpening), /walls\[0\]\.openings\[0\]\.width/)
  const shortWall = structuredClone(withWalls)
  shortWall.walls[0].b = [5.25, 1.0]
  assert.throws(() => validateProject(shortWall), /walls\[0\]\.b/)
  const badCustomWallMat = structuredClone(withWalls)
  badCustomWallMat.walls[0].material = 'honey'
  assert.throws(() => validateProject(badCustomWallMat), /walls\[0\]\.material/)

  // 支持单面去墙 / 纯地板空间（openWalls）并拦截越界或重复索引
  const openCorridor = structuredClone(villa)
  openCorridor.rooms[0].openWalls = [1, 2]
  openCorridor.kelvin = 3500
  assert.equal(validateProject(openCorridor), openCorridor)
  const badKelvin = structuredClone(openCorridor)
  badKelvin.kelvin = 1200
  assert.throws(() => validateProject(badKelvin), /kelvin/)
  const badOpenWall = structuredClone(villa)
  badOpenWall.rooms[0].openWalls = [9]
  assert.throws(() => validateProject(badOpenWall), /openWalls/)
  const dupOpenWall = structuredClone(villa)
  dupOpenWall.rooms[0].openWalls = [1, 1]
  assert.throws(() => validateProject(dupOpenWall), /openWalls/)
})
