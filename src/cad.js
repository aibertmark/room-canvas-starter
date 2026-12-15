import { decomposeDefaultFurniture } from './furnish.js'
import { formatLevel, roomArea, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { generateArchitecturalMep } from './mep.js'

const mm = v => Number((v * 1000).toFixed(1))
const round2 = v => Number(Number(v).toFixed(2))
const escXml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const SHEET_LABELS = {
  all: '全套施工图合集（建施+布置+水电）',
  arch: '建筑平面尺寸与墙体定位图',
  furn: '平面家具布置图',
  mep: '给排水与强弱电综合水电施工图',
  combined: '建筑+家具+水电综合总图'
}

const MEP_META = {
  water: { layer: 'M-WATER', label: '给水管路(蓝/走顶)', aci: 5, ltype: 'DASHED', colorLight: '#1565c0', colorBlue: '#60b5ff' },
  power: { layer: 'E-POWER', label: '强电插座(橙/走地)', aci: 30, ltype: 'CONTINUOUS', colorLight: '#d85b0a', colorBlue: '#ff9d4d' },
  light: { layer: 'E-LIGHT', label: '照明开关(黄/走顶)', aci: 2, ltype: 'DASHED', colorLight: '#c48a00', colorBlue: '#ffd95a' },
  network: { layer: 'E-NET', label: '弱电网络(绿/分槽)', aci: 3, ltype: 'CONTINUOUS', colorLight: '#1c8a4e', colorBlue: '#6ce5a3' }
}

const DXF_LAYERS = [
  ['A-WALL', 7, 'CONTINUOUS'],
  ['A-WALL-IN', 8, 'CONTINUOUS'],
  ['A-DOOR', 3, 'CONTINUOUS'],
  ['A-WIND', 4, 'CONTINUOUS'],
  ['A-FURN', 8, 'CONTINUOUS'],
  ['A-GRID', 8, 'CENTER'],
  ['A-DIMS', 2, 'CONTINUOUS'],
  ['A-ANNO-TEXT', 7, 'CONTINUOUS'],
  ['M-WATER', 5, 'DASHED'],
  ['E-POWER', 30, 'CONTINUOUS'],
  ['E-LIGHT', 2, 'DASHED'],
  ['E-NET', 3, 'CONTINUOUS'],
  ['A-TITLE', 7, 'CONTINUOUS']
]

function clusterCoords(vals, eps = 0.06) {
  const sorted = [...vals].sort((a, b) => a - b)
  const out = []
  for (const v of sorted) {
    if (!out.length || v - out[out.length - 1] > eps) out.push(v)
    else out[out.length - 1] = (out[out.length - 1] + v) / 2
  }
  return out
}

function axisLetter(idx) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  return idx < letters.length ? letters[idx] : 'A' + (idx + 1)
}

function getEffectiveRoutes(project) {
  if (Array.isArray(project?.routes) && project.routes.length > 0) return project.routes
  return generateArchitecturalMep(project)
}

function getRoomFurniture(project, room) {
  const existing = (project.items || []).filter(it => it.room === room.id)
  if (room.customFurnished || existing.length > 0) return existing
  if (room.kind === 'empty') return []
  return decomposeDefaultFurniture(room)
}

/** 汇总全屋施工明细表（房间面积、门窗表、水电回路表），供 DXF/SVG 图表与前端预览共用。 */
export function collectCadSchedules(project, { level = null } = {}) {
  const allRooms = project?.rooms || []
  const rooms = level == null ? allRooms : allRooms.filter(r => roomLevel(r) === level)
  const routes = getEffectiveRoutes(project)

  const roomRows = rooms.map((r, i) => {
    const b = roomBounds(r)
    const lv = roomLevel(r)
    const elev = roomElevation(r)
    return {
      index: i + 1,
      id: r.id,
      level: lv,
      levelLabel: formatLevel(lv),
      name: r.name,
      widthMm: Math.round(b.width * 1000),
      depthMm: Math.round(b.depth * 1000),
      heightMm: Math.round(r.height * 1000),
      elevStr: (elev >= 0 ? '+' : '') + elev.toFixed(3),
      area: round2(roomArea(r))
    }
  })

  const openingMap = new Map()
  for (const r of rooms) {
    for (const o of r.openings || []) {
      const codePrefix = o.kind === 'door' ? 'M' : o.kind === 'window' ? 'C' : 'DK'
      const wMm = Math.round(o.width * 1000)
      const hMm = Math.round(o.height * 1000)
      const sillMm = Math.round((o.sill || 0) * 1000)
      const key = `${codePrefix}-${wMm}x${hMm}-${sillMm}`
      if (!openingMap.has(key)) {
        openingMap.set(key, {
          kind: o.kind,
          kindLabel: o.kind === 'door' ? '室内/入户门' : o.kind === 'window' ? '建筑外窗' : '敞开门洞',
          code: `${codePrefix}${String(wMm).slice(0, 2)}${String(hMm).slice(0, 2)}`,
          widthMm: wMm,
          heightMm: hMm,
          sillMm,
          count: 0,
          rooms: new Set()
        })
      }
      const entry = openingMap.get(key)
      entry.count++
      entry.rooms.add(r.name)
    }
  }
  const openingRows = [...openingMap.values()].map(o => ({ ...o, rooms: [...o.rooms].join('、') }))

  const elevMin = rooms.length ? Math.min(...rooms.map(roomElevation)) - 0.25 : -Infinity
  const elevMax = rooms.length ? Math.max(...rooms.map(r => roomElevation(r) + r.height)) + 0.25 : Infinity
  const mepRows = routes
    .filter(rt => level == null || (rt.points || []).some(p => p[1] >= elevMin && p[1] <= elevMax))
    .map((rt, idx) => {
      const pts = rt.points || []
      let len = 0
      for (let i = 0; i < pts.length - 1; i++) {
        len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2])
      }
      return {
        index: idx + 1,
        id: rt.id,
        kind: rt.kind,
        kindLabel: MEP_META[rt.kind]?.label || rt.kind,
        name: rt.name,
        lengthM: round2(len),
        pointCount: pts.length,
        detail: rt.detail || ''
      }
    })

  const totalArea = round2(roomRows.reduce((s, r) => s + r.area, 0))
  return { rooms: roomRows, openings: openingRows, mep: mepRows, totalArea }
}

/** 构造单张图纸所需的建筑、门窗、轴网、尺寸、家具与水电几何图元（坐标单位：毫米，+X 向右，+Y 向上）。 */
function buildSheetPrimitives(project, floorRooms, allRoutes, sheetKind, options = {}) {
  const wallT = Math.max(80, Math.min(360, Number(options.wallThicknessMm || 180)))
  const showArch = true
  const showDims = sheetKind === 'arch' || sheetKind === 'combined'
  const showFurn = sheetKind === 'furn' || sheetKind === 'combined'
  const showMep = sheetKind === 'mep' || sheetKind === 'combined'

  const boxes = floorRooms.map(roomBounds)
  const minX = Math.min(...boxes.map(b => b.x))
  const maxX = Math.max(...boxes.map(b => b.maxX))
  const minZ = Math.min(...boxes.map(b => b.z))
  const maxZ = Math.max(...boxes.map(b => b.maxZ))

  // 将 Room Canvas 世界坐标 (wx, wz) 转换为标准 CAD 局部坐标（毫米，原点在楼层西南角，+X向东，+Y向北）
  const toCad = (wx, wz) => [mm(wx - minX), mm(maxZ - wz)]
  const modelW = mm(maxX - minX)
  const modelH = mm(maxZ - minZ)

  const lines = []    // { layer, x1, y1, x2, y2, dash? }
  const arcs = []     // { layer, cx, cy, r, a1, a2 } (degrees, CCW in CAD)
  const circles = []  // { layer, cx, cy, r, fill? }
  const texts = []    // { layer, x, y, h, text, rot?, align? }

  const addLine = (layer, x1, y1, x2, y2, dash = false) => lines.push({ layer, x1, y1, x2, y2, dash })
  const addRect = (layer, x, y, w, h, dash = false) => {
    addLine(layer, x, y, x + w, y, dash)
    addLine(layer, x + w, y, x + w, y + h, dash)
    addLine(layer, x + w, y + h, x, y + h, dash)
    addLine(layer, x, y + h, x, y, dash)
  }

  // 1. 建筑轴网（①②③... / A B C...）
  const rawX = []
  const rawZ = []
  for (const r of floorRooms) {
    for (const [px, pz] of roomContour(r)) {
      rawX.push(px)
      rawZ.push(pz)
    }
  }
  const xAxes = clusterCoords(rawX, 0.08)
  const zAxes = clusterCoords(rawZ, 0.08) // minZ (北) -> maxZ (南)
  const gridExt = 1550
  const bubbleR = 260

  if (showDims) {
    xAxes.forEach((ax, i) => {
      const cx = mm(ax - minX)
      addLine('A-GRID', cx, -gridExt + bubbleR, cx, modelH + gridExt - bubbleR, true)
      for (const cy of [-gridExt, modelH + gridExt]) {
        circles.push({ layer: 'A-GRID', cx, cy, r: bubbleR })
        texts.push({ layer: 'A-GRID', x: cx, y: cy, h: 200, text: String(i + 1), align: 'center' })
      }
    })
    // Z 轴从南向北标 A, B, C...（符合国标建筑制图习惯）
    const zSouthToNorth = [...zAxes].reverse()
    zSouthToNorth.forEach((az, i) => {
      const cy = mm(maxZ - az)
      addLine('A-GRID', -gridExt + bubbleR, cy, modelW + gridExt - bubbleR, cy, true)
      for (const cx of [-gridExt, modelW + gridExt]) {
        circles.push({ layer: 'A-GRID', cx, cy, r: bubbleR })
        texts.push({ layer: 'A-GRID', x: cx, y: cy, h: 200, text: axisLetter(i), align: 'center' })
      }
    })

    // 外部两道标准尺寸链（第一道：轴间尺寸；第二道：总宽/总深）
    const drawDimH = (x1, x2, y, label) => {
      if (Math.abs(x2 - x1) < 120) return
      addLine('A-DIMS', x1, y, x2, y)
      for (const x of [x1, x2]) {
        addLine('A-DIMS', x, y - 160, x, y + 160)
        addLine('A-DIMS', x - 85, y - 85, x + 85, y + 85)
      }
      texts.push({ layer: 'A-DIMS', x: (x1 + x2) / 2, y: y + 130, h: 170, text: label, align: 'center' })
    }
    const drawDimV = (y1, y2, x, label) => {
      if (Math.abs(y2 - y1) < 120) return
      addLine('A-DIMS', x, y1, x, y2)
      for (const y of [y1, y2]) {
        addLine('A-DIMS', x - 160, y, x + 160, y)
        addLine('A-DIMS', x - 85, y - 85, x + 85, y + 85)
      }
      texts.push({ layer: 'A-DIMS', x: x - 150, y: (y1 + y2) / 2, h: 170, text: label, rot: 90, align: 'center' })
    }
    for (let i = 0; i < xAxes.length - 1; i++) {
      const x1 = mm(xAxes[i] - minX), x2 = mm(xAxes[i + 1] - minX)
      drawDimH(x1, x2, -620, String(Math.round(x2 - x1)))
      drawDimH(x1, x2, modelH + 620, String(Math.round(x2 - x1)))
    }
    drawDimH(0, modelW, -1060, `总宽 ${Math.round(modelW)}`)
    drawDimH(0, modelW, modelH + 1060, `总宽 ${Math.round(modelW)}`)

    for (let i = 0; i < zSouthToNorth.length - 1; i++) {
      const y1 = mm(maxZ - zSouthToNorth[i]), y2 = mm(maxZ - zSouthToNorth[i + 1])
      drawDimV(y1, y2, -620, String(Math.round(y2 - y1)))
      drawDimV(y1, y2, modelW + 620, String(Math.round(y2 - y1)))
    }
    drawDimV(0, modelH, -1060, `总深 ${Math.round(modelH)}`)
    drawDimV(0, modelH, modelW + 1060, `总深 ${Math.round(modelH)}`)
  }

  // 2. 双线建筑墙体 + 门窗开口符号 + 房间标注
  if (showArch) {
    for (const room of floorRooms) {
      const walls = roomWalls(room)
      const openingsByWall = new Map()
      for (const o of room.openings || []) {
        if (!openingsByWall.has(o.wall)) openingsByWall.set(o.wall, [])
        openingsByWall.get(o.wall).push(o)
      }
      for (const list of openingsByWall.values()) list.sort((a, b) => a.offset - b.offset)

      for (const wall of walls) {
        const [ux, uz] = wall.dir
        const [nx, nz] = wall.inward
        // CAD 单位向量
        const cux = ux, cuy = -uz
        const cnx = nx, cny = -nz
        const [ax, ay] = toCad(wall.a[0], wall.a[1])
        const lenMm = mm(wall.length)
        const halfT = wallT * 0.5

        const drawWallSeg = (u0, u1) => {
          if (u1 - u0 < 10) return
          const sx = ax + cux * u0, sy = ay + cuy * u0
          const ex = ax + cux * u1, ey = ay + cuy * u1
          addLine('A-WALL', sx, sy, ex, ey)
          addLine('A-WALL-IN', sx + cnx * halfT, sy + cny * halfT, ex + cnx * halfT, ey + cny * halfT)
          addLine('A-WALL', sx, sy, sx + cnx * halfT, sy + cny * halfT)
          addLine('A-WALL', ex, ey, ex + cnx * halfT, ey + cny * halfT)
        }

        let cursor = 0
        for (const o of openingsByWall.get(wall.index) || []) {
          const o0 = mm(o.offset)
          const o1 = mm(o.offset + o.width)
          drawWallSeg(cursor, o0)
          const p1x = ax + cux * o0, p1y = ay + cuy * o0
          const p2x = ax + cux * o1, p2y = ay + cuy * o1
          const ow = o1 - o0

          if (o.kind === 'window') {
            addLine('A-WIND', p1x, p1y, p2x, p2y)
            addLine('A-WIND', p1x + cnx * halfT, p1y + cny * halfT, p2x + cnx * halfT, p2y + cny * halfT)
            addLine('A-WIND', p1x + cnx * halfT * 0.5, p1y + cny * halfT * 0.5, p2x + cnx * halfT * 0.5, p2y + cny * halfT * 0.5)
          } else if (o.kind === 'door') {
            const sign = o.swing === 'out' ? -1 : 1
            const lx = p1x + cnx * sign * ow
            const ly = p1y + cny * sign * ow
            addLine('A-DOOR', p1x, p1y, lx, ly)
            if (o.swing !== 'none') {
              let aWall = Math.atan2(cuy, cux) * 180 / Math.PI
              let aLeaf = Math.atan2(ly - p1y, lx - p1x) * 180 / Math.PI
              const norm = a => ((a % 360) + 360) % 360
              aWall = norm(aWall)
              aLeaf = norm(aLeaf)
              const diff = norm(aLeaf - aWall)
              if (diff <= 180) arcs.push({ layer: 'A-DOOR', cx: p1x, cy: p1y, r: ow, a1: aWall, a2: aLeaf })
              else arcs.push({ layer: 'A-DOOR', cx: p1x, cy: p1y, r: ow, a1: aLeaf, a2: aWall })
            }
          } else {
            addLine('A-DOOR', p1x, p1y, p2x, p2y, true)
          }
          cursor = o1
        }
        drawWallSeg(cursor, lenMm)

        // 单段墙体内部毫米标注
        if (showDims && lenMm >= 900) {
          const mx = ax + cux * (lenMm * 0.5) + cnx * 240
          const my = ay + cuy * (lenMm * 0.5) + cny * 240
          let rot = Math.atan2(cuy, cux) * 180 / Math.PI
          if (rot > 90) rot -= 180
          if (rot < -90) rot += 180
          texts.push({ layer: 'A-DIMS', x: mx, y: my, h: 130, text: String(Math.round(lenMm)), rot, align: 'center' })
        }
      }

      // 房间名称 + 面积 + 层高/标高注释
      const [rcx, rcz] = roomCentroid(room)
      const [tx, ty] = toCad(rcx, rcz)
      const elev = roomElevation(room)
      const area = roomArea(room).toFixed(2)
      const elevTag = (elev >= 0 ? '+' : '') + elev.toFixed(2)
      texts.push({ layer: 'A-ANNO-TEXT', x: tx, y: ty + 140, h: 210, text: room.name, align: 'center' })
      texts.push({ layer: 'A-ANNO-TEXT', x: tx, y: ty - 110, h: 145, text: `${area}m²  H=${Math.round(room.height * 1000)}  标高${elevTag}`, align: 'center' })
    }
  }

  // 3. 平面家具布置图元
  if (showFurn) {
    for (const room of floorRooms) {
      const b = roomBounds(room)
      const items = getRoomFurniture(project, room)
      for (const item of items) {
        const [sw, , sd] = item.size || [0.9, 0.8, 0.9]
        const [sx, , sz] = item.scale || [1, 1, 1]
        const fw = mm(sw * sx), fd = mm(sd * sz)
        const [cx, cy] = toCad(b.x + item.position[0], b.z + item.position[2])
        const ry = item.rotation?.[1] || 0
        // Three.js +Y 旋转在 CAD (+X东, +Y北) 中对应逆时针旋转 +ry
        const cos = Math.cos(ry), sin = Math.sin(ry)
        const rotPt = (lx, ly) => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]
        const corners = [
          rotPt(-fw / 2, -fd / 2),
          rotPt(fw / 2, -fd / 2),
          rotPt(fw / 2, fd / 2),
          rotPt(-fw / 2, fd / 2)
        ]
        for (let i = 0; i < 4; i++) {
          const p = corners[i], q = corners[(i + 1) % 4]
          addLine('A-FURN', p[0], p[1], q[0], q[1])
        }
        // 正面指示线（Three.js +Z 对应 CAD -Y）
        const f1 = rotPt(-fw * 0.35, -fd * 0.5 + Math.min(90, fd * 0.16))
        const f2 = rotPt(fw * 0.35, -fd * 0.5 + Math.min(90, fd * 0.16))
        addLine('A-FURN', f1[0], f1[1], f2[0], f2[1])
        const shortLbl = item.name.length > 8 ? item.name.slice(0, 7) + '…' : item.name
        texts.push({ layer: 'A-FURN', x: cx, y: cy, h: Math.min(130, Math.max(85, Math.min(fw, fd) * 0.22)), text: shortLbl, align: 'center' })
      }
    }
  }

  // 4. 给排水、强电、照明、弱电施工图元（含立管双圈、开关/插座/灯具/AP 工程图例符号）
  const mepUsed = []
  if (showMep && allRoutes.length) {
    const elevMin = Math.min(...floorRooms.map(roomElevation)) - 0.2
    const elevMax = Math.max(...floorRooms.map(r => roomElevation(r) + r.height)) + 0.2
    for (const rt of allRoutes) {
      const meta = MEP_META[rt.kind]
      if (!meta) continue
      const pts = rt.points || []
      let hit = false
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1]
        const inBand = (a[1] >= elevMin && a[1] <= elevMax) || (b[1] >= elevMin && b[1] <= elevMax) ||
          (Math.min(a[1], b[1]) <= elevMin && Math.max(a[1], b[1]) >= elevMax)
        if (!inBand) continue
        hit = true
        const [ax, ay] = toCad(a[0], a[2])
        const [bx, by] = toCad(b[0], b[2])
        const hDist = Math.hypot(b[0] - a[0], b[2] - a[2])
        const vDist = Math.abs(b[1] - a[1])
        if (hDist > 0.02) {
          const isCeil = Math.min(a[1], b[1]) > elevMin + 1.8
          addLine(meta.layer, ax, ay, bx, by, isCeil)
        } else if (vDist > 1.8) {
          // 跨层立管双圈符号
          circles.push({ layer: meta.layer, cx: ax, cy: ay, r: 150 })
          circles.push({ layer: meta.layer, cx: ax, cy: ay, r: 70, fill: true })
        } else if (vDist > 0.15) {
          // 末端功能点位工程符号
          if (rt.kind === 'light') {
            circles.push({ layer: meta.layer, cx: bx, cy: by, r: 105 })
            addLine(meta.layer, bx - 75, by - 75, bx + 75, by + 75)
            addLine(meta.layer, bx - 75, by + 75, bx + 75, by - 75)
          } else if (rt.kind === 'power') {
            circles.push({ layer: meta.layer, cx: bx, cy: by, r: 95 })
            addLine(meta.layer, bx - 95, by, bx + 95, by)
          } else if (rt.kind === 'water') {
            circles.push({ layer: meta.layer, cx: bx, cy: by, r: 85, fill: true })
          } else {
            addRect(meta.layer, bx - 85, by - 85, 170, 170)
          }
        }
      }
      if (hit) mepUsed.push(rt)
    }
  }

  // 5. 工程图框、指北针、图例与图签
  const padL = 2200
  const padR = showMep ? 5800 : 2200
  const padB = 2600
  const padT = 2200
  const frameX = -padL
  const frameY = -padB
  const frameW = modelW + padL + padR
  const frameH = modelH + padB + padT

  addRect('A-TITLE', frameX, frameY, frameW, frameH)
  addRect('A-TITLE', frameX + 180, frameY + 180, frameW - 360, frameH - 360)

  // 指北针（右上角）
  const nx = frameX + frameW - 950
  const ny = frameY + frameH - 950
  circles.push({ layer: 'A-TITLE', cx: nx, cy: ny, r: 320 })
  addLine('A-TITLE', nx, ny - 260, nx, ny + 320)
  addLine('A-TITLE', nx, ny + 320, nx - 120, ny + 40)
  addLine('A-TITLE', nx, ny + 320, nx + 120, ny + 40)
  texts.push({ layer: 'A-TITLE', x: nx, y: ny + 470, h: 220, text: 'N', align: 'center' })

  // 水电工程图例栏（右侧，仅在水电/综合图显示）
  if (showMep) {
    const lx = modelW + 1700
    const lyTop = frameY + frameH - 1800
    addRect('A-TITLE', lx, lyTop - 3600, 3600, 3600)
    texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 220, text: '水电施工图例与回路', align: 'center' })
    addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
    const legendOrder = ['water', 'power', 'light', 'network']
    legendOrder.forEach((k, idx) => {
      const m = MEP_META[k]
      const y = lyTop - 820 - idx * 420
      addLine(m.layer, lx + 220, y, lx + 920, y, m.ltype === 'DASHED')
      circles.push({ layer: m.layer, cx: lx + 570, cy: y, r: 75 })
      texts.push({ layer: 'A-TITLE', x: lx + 1100, y, h: 155, text: m.label, align: 'left' })
    })
    addLine('A-TITLE', lx, lyTop - 2460, lx + 3600, lyTop - 2460)
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2740, h: 135, text: '双圈=跨层立管  ⊗=照明点  ○=插座', align: 'left' })
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3040, h: 135, text: '实线=走地/下返  虚线=顶棚暗敷', align: 'left' })
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3340, h: 135, text: `本层回路数：${mepUsed.length} 路（强弱电错槽≥480mm）`, align: 'left' })
  }

  // 图签栏（右下角）
  const tbW = Math.min(frameW - 500, 7400)
  const tbH = 1200
  const tbX = frameX + frameW - 180 - tbW
  const tbY = frameY + 180
  addRect('A-TITLE', tbX, tbY, tbW, tbH)
  addLine('A-TITLE', tbX, tbY + 600, tbX + tbW, tbY + 600)
  addLine('A-TITLE', tbX + tbW * 0.56, tbY, tbX + tbW * 0.56, tbY + tbH)
  addLine('A-TITLE', tbX + tbW * 0.80, tbY, tbX + tbW * 0.80, tbY + tbH)

  const lv = roomLevel(floorRooms[0])
  const floorArea = round2(floorRooms.reduce((s, r) => s + roomArea(r), 0))
  const scaleTxt = `1:${options.paperScale || 50}`
  const dateTxt = new Date().toISOString().slice(0, 10)
  const titleSheet = `${formatLevel(lv)} ${SHEET_LABELS[sheetKind] || sheetKind}`

  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 900, h: 210, text: `项目：${project.title || 'Room Canvas'}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 300, h: 200, text: `图名：${titleSheet}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.56 + 150, y: tbY + 900, h: 165, text: `楼层：${formatLevel(lv)}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.56 + 150, y: tbY + 300, h: 165, text: `面积：${floorArea} m²`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.80 + 140, y: tbY + 900, h: 155, text: `比例 ${scaleTxt}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + tbW * 0.80 + 140, y: tbY + 300, h: 155, text: `单位 mm · ${dateTxt}`, align: 'left' })

  return {
    title: titleSheet,
    level: lv,
    sheetKind,
    bounds: { x: frameX, y: frameY, w: frameW, h: frameH },
    lines,
    arcs,
    circles,
    texts
  }
}

/** 生成汇总施工明细表图块（房间面积表 + 门窗表 + 水电回路表），附加在多图合集底部。 */
function buildScheduleSheet(project, options = {}) {
  const sched = collectCadSchedules(project, { level: options.level ?? null })
  const lines = []
  const texts = []
  const w = 16000
  const rowH = 380
  const totalRows = 4 + sched.rooms.length + Math.max(1, sched.openings.length) + Math.min(24, sched.mep.length) + 6
  const h = Math.max(5200, totalRows * rowH + 1600)

  const addLine = (x1, y1, x2, y2) => lines.push({ layer: 'A-TITLE', x1, y1, x2, y2 })
  const addRect = (x, y, rw, rh) => {
    addLine(x, y, x + rw, y); addLine(x + rw, y, x + rw, y + rh)
    addLine(x + rw, y + rh, x, y + rh); addLine(x, y + rh, x, y)
  }

  addRect(0, 0, w, h)
  addRect(180, 180, w - 360, h - 360)
  let y = h - 680
  texts.push({ layer: 'A-TITLE', x: w / 2, y, h: 300, text: `${project.title || 'Room Canvas'} · 全屋建筑与水电施工明细总表（总面积 ${sched.totalArea} m²）`, align: 'center' })
  y -= 520

  // 1. 房间尺寸面积表
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `一、各楼层房间尺寸与面积统计（共 ${sched.rooms.length} 间）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 155, text: '楼层    房间名称                        宽×深×高 (mm)              标高(m)       面积(m²)', align: 'left' })
  y -= 280
  for (const r of sched.rooms) {
    const row = `${r.levelLabel.padEnd(6)}  ${r.name.padEnd(20)}  ${r.widthMm} × ${r.depthMm} × ${r.heightMm}          ${r.elevStr.padEnd(9)}  ${r.area.toFixed(2)}`
    texts.push({ layer: 'A-ANNO-TEXT', x: 520, y, h: 145, text: row, align: 'left' })
    y -= rowH
  }

  // 2. 门窗统计表
  y -= 240
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `二、门窗洞口统计表（共 ${sched.openings.reduce((s, o) => s + o.count, 0)} 樘）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  for (const o of sched.openings) {
    const row = `${o.code}  ${o.kindLabel}  洞口 ${o.widthMm}×${o.heightMm}mm  窗台 ${o.sillMm}mm  数量 ${o.count}  位置：${o.rooms}`
    texts.push({ layer: 'A-ANNO-TEXT', x: 520, y, h: 145, text: row, align: 'left' })
    y -= rowH
  }

  // 3. 水电回路统计表
  y -= 240
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `三、给排水与强弱电施工回路明细（共 ${sched.mep.length} 路）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  for (const m of sched.mep.slice(0, 24)) {
    const row = `${String(m.index).padStart(2, '0')}. [${m.kindLabel}] ${m.name}  估算管长 ${m.lengthM}m`
    texts.push({ layer: MEP_META[m.kind]?.layer || 'A-ANNO-TEXT', x: 520, y, h: 145, text: row, align: 'left' })
    y -= rowH
  }

  return {
    title: '施工明细总表',
    bounds: { x: 0, y: 0, w, h },
    lines,
    arcs: [],
    circles: [],
    texts
  }
}

function collectSheets(project, options = {}) {
  const sheetMode = options.sheet || 'all'
  const allRooms = project?.rooms || []
  if (!allRooms.length) return []
  const routes = getEffectiveRoutes(project)
  const levels = options.level == null
    ? [...new Set(allRooms.map(roomLevel))].sort((a, b) => a - b)
    : [Number(options.level)]

  const kinds = sheetMode === 'all' ? ['arch', 'furn', 'mep'] : [sheetMode]
  const rows = []
  for (const lv of levels) {
    const lvRooms = allRooms.filter(r => roomLevel(r) === lv)
    if (!lvRooms.length) continue
    const rowSheets = kinds.map(k => buildSheetPrimitives(project, lvRooms, routes, k, options))
    rows.push(rowSheets)
  }

  // 排布每张图纸在统一世界空间中的偏移量 (dx, dy)
  const placed = []
  const gapX = 2400
  const gapY = 2600
  let cursorY = 0
  for (const row of rows) {
    const rowH = Math.max(...row.map(s => s.bounds.h))
    let cursorX = 0
    for (const s of row) {
      const dx = cursorX - s.bounds.x
      const dy = cursorY - s.bounds.y
      placed.push({ ...s, dx, dy })
      cursorX += s.bounds.w + gapX
    }
    cursorY -= (rowH + gapY)
  }

  if (sheetMode === 'all' || sheetMode === 'mep') {
    const sched = buildScheduleSheet(project, options)
    placed.push({ ...sched, dx: 0, dy: cursorY - sched.bounds.h })
  }
  return placed
}

/** 导出标准 AutoCAD R12 DXF (AC1009, 毫米单位, 完整分层与建筑/家具/水电施工图元)。 */
export function generateCadDxf(project, options = {}) {
  const sheets = collectSheets(project, options)
  if (!sheets.length) throw new Error('当前项目没有可导出的房间。')

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const s of sheets) {
    minX = Math.min(minX, s.bounds.x + s.dx)
    minY = Math.min(minY, s.bounds.y + s.dy)
    maxX = Math.max(maxX, s.bounds.x + s.dx + s.bounds.w)
    maxY = Math.max(maxY, s.bounds.y + s.dy + s.bounds.h)
  }

  const out = []
  const pair = (code, val) => { out.push(String(code), String(val)) }
  const fmt = n => Number(n).toFixed(2)

  // HEADER
  pair(0, 'SECTION'); pair(2, 'HEADER')
  pair(9, '$ACADVER'); pair(1, 'AC1009')
  pair(9, '$INSUNITS'); pair(70, 4)
  pair(9, '$MEASUREMENT'); pair(70, 1)
  pair(9, '$LTSCALE'); pair(40, 100)
  pair(9, '$EXTMIN'); pair(10, fmt(minX)); pair(20, fmt(minY)); pair(30, '0.0')
  pair(9, '$EXTMAX'); pair(10, fmt(maxX)); pair(20, fmt(maxY)); pair(30, '0.0')
  pair(0, 'ENDSEC')

  // TABLES (LTYPE + LAYER)
  pair(0, 'SECTION'); pair(2, 'TABLES')
  pair(0, 'TABLE'); pair(2, 'LTYPE'); pair(70, 3)
  // CONTINUOUS
  pair(0, 'LTYPE'); pair(2, 'CONTINUOUS'); pair(70, 0); pair(3, 'Solid line'); pair(72, 65); pair(73, 0); pair(40, '0.0')
  // DASHED
  pair(0, 'LTYPE'); pair(2, 'DASHED'); pair(70, 0); pair(3, 'Dashed __ __'); pair(72, 65); pair(73, 2); pair(40, '180.0'); pair(49, '110.0'); pair(49, '-70.0')
  // CENTER
  pair(0, 'LTYPE'); pair(2, 'CENTER'); pair(70, 0); pair(3, 'Center ____ _ ____'); pair(72, 65); pair(73, 4); pair(40, '360.0'); pair(49, '220.0'); pair(49, '-50.0'); pair(49, '40.0'); pair(49, '-50.0')
  pair(0, 'ENDTAB')

  pair(0, 'TABLE'); pair(2, 'LAYER'); pair(70, DXF_LAYERS.length)
  for (const [name, color, ltype] of DXF_LAYERS) {
    pair(0, 'LAYER'); pair(2, name); pair(70, 0); pair(62, color); pair(6, ltype)
  }
  pair(0, 'ENDTAB')
  pair(0, 'ENDSEC')

  // ENTITIES
  pair(0, 'SECTION'); pair(2, 'ENTITIES')
  for (const s of sheets) {
    const { dx, dy } = s
    for (const l of s.lines) {
      pair(0, 'LINE')
      pair(8, l.layer)
      if (l.dash) { pair(6, l.layer === 'A-GRID' ? 'CENTER' : 'DASHED') }
      pair(10, fmt(l.x1 + dx)); pair(20, fmt(l.y1 + dy)); pair(30, '0.0')
      pair(11, fmt(l.x2 + dx)); pair(21, fmt(l.y2 + dy)); pair(31, '0.0')
    }
    for (const a of s.arcs) {
      pair(0, 'ARC')
      pair(8, a.layer)
      pair(10, fmt(a.cx + dx)); pair(20, fmt(a.cy + dy)); pair(30, '0.0')
      pair(40, fmt(a.r))
      pair(50, fmt(a.a1)); pair(51, fmt(a.a2))
    }
    for (const c of s.circles) {
      pair(0, 'CIRCLE')
      pair(8, c.layer)
      pair(10, fmt(c.cx + dx)); pair(20, fmt(c.cy + dy)); pair(30, '0.0')
      pair(40, fmt(c.r))
    }
    for (const t of s.texts) {
      const tx = t.x + dx
      const ty = t.y + dy
      pair(0, 'TEXT')
      pair(8, t.layer)
      pair(10, fmt(tx)); pair(20, fmt(ty)); pair(30, '0.0')
      pair(40, fmt(t.h))
      pair(1, String(t.text).replace(/[\r\n]+/g, ' '))
      if (t.rot) pair(50, fmt(t.rot))
      if (t.align === 'center') {
        pair(72, 1); pair(73, 2)
        pair(11, fmt(tx)); pair(21, fmt(ty)); pair(31, '0.0')
      }
    }
  }
  pair(0, 'ENDSEC')
  pair(0, 'EOF')
  return out.join('\r\n') + '\r\n'
}

/** 导出高清晰矢量施工蓝图/白图 SVG（支持网页全屏预览与直接打印为高清矢量 PDF）。 */
export function generateCadSvg(project, options = {}) {
  const sheets = collectSheets(project, options)
  if (!sheets.length) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"></svg>'
  const blueprint = options.theme === 'blueprint'

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const s of sheets) {
    minX = Math.min(minX, s.bounds.x + s.dx)
    minY = Math.min(minY, s.bounds.y + s.dy)
    maxX = Math.max(maxX, s.bounds.x + s.dx + s.bounds.w)
    maxY = Math.max(maxY, s.bounds.y + s.dy + s.bounds.h)
  }
  const pad = 400
  const vx = minX - pad
  const vw = (maxX - minX) + pad * 2
  const vh = (maxY - minY) + pad * 2
  // 将 CAD +Y 向上翻转到 SVG +Y 向下：sy = (maxY + pad) - cy
  const mapY = cy => Number(((maxY + pad) - cy).toFixed(1))
  const mapX = cx => Number((cx - vx).toFixed(1))

  const colors = blueprint
    ? {
        bg: '#0d2847', 'A-WALL': '#ffffff', 'A-WALL-IN': '#b9d6f2', 'A-DOOR': '#7be3a6', 'A-WIND': '#74d7f7',
        'A-FURN': '#8fb3d4', 'A-GRID': '#5d84ab', 'A-DIMS': '#ffe07d', 'A-ANNO-TEXT': '#f4f8fc', 'A-TITLE': '#d7e8f7',
        'M-WATER': MEP_META.water.colorBlue, 'E-POWER': MEP_META.power.colorBlue,
        'E-LIGHT': MEP_META.light.colorBlue, 'E-NET': MEP_META.network.colorBlue
      }
    : {
        bg: '#ffffff', 'A-WALL': '#18221e', 'A-WALL-IN': '#586660', 'A-DOOR': '#1f7a52', 'A-WIND': '#247199',
        'A-FURN': '#8a6b48', 'A-GRID': '#94a3b8', 'A-DIMS': '#8a5a10', 'A-ANNO-TEXT': '#1e293b', 'A-TITLE': '#1e293b',
        'M-WATER': MEP_META.water.colorLight, 'E-POWER': MEP_META.power.colorLight,
        'E-LIGHT': MEP_META.light.colorLight, 'E-NET': MEP_META.network.colorLight
      }

  const strokeWidth = layer => {
    if (layer === 'A-WALL') return 36
    if (layer === 'A-TITLE') return 26
    if (layer.startsWith('M-') || layer.startsWith('E-')) return 30
    if (layer === 'A-DOOR' || layer === 'A-WIND') return 22
    if (layer === 'A-FURN') return 18
    return 14
  }

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw.toFixed(1)} ${vh.toFixed(1)}" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif">`,
    `<rect x="0" y="0" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" fill="${colors.bg}"/>`
  ]

  for (const s of sheets) {
    const { dx, dy } = s
    for (const l of s.lines) {
      const col = colors[l.layer] || colors['A-TITLE']
      const dash = l.dash ? (l.layer === 'A-GRID' ? ' stroke-dasharray="220 80 50 80"' : ' stroke-dasharray="140 80"') : ''
      parts.push(`<line x1="${mapX(l.x1 + dx)}" y1="${mapY(l.y1 + dy)}" x2="${mapX(l.x2 + dx)}" y2="${mapY(l.y2 + dy)}" stroke="${col}" stroke-width="${strokeWidth(l.layer)}" stroke-linecap="round"${dash}/>`)
    }
    for (const a of s.arcs) {
      const col = colors[a.layer] || colors['A-DOOR']
      const r1 = (a.a1 * Math.PI) / 180
      const r2 = (a.a2 * Math.PI) / 180
      const x1 = mapX(a.cx + dx + Math.cos(r1) * a.r)
      const y1 = mapY(a.cy + dy + Math.sin(r1) * a.r)
      const x2 = mapX(a.cx + dx + Math.cos(r2) * a.r)
      const y2 = mapY(a.cy + dy + Math.sin(r2) * a.r)
      const diff = (((a.a2 - a.a1) % 360) + 360) % 360
      const large = diff > 180 ? 1 : 0
      // CAD CCW 映射到 SVG Y 翻转后为 sweep=0
      parts.push(`<path d="M${x1} ${y1} A${a.r.toFixed(1)} ${a.r.toFixed(1)} 0 ${large} 0 ${x2} ${y2}" fill="none" stroke="${col}" stroke-width="${strokeWidth(a.layer)}" stroke-dasharray="70 55"/>`)
    }
    for (const c of s.circles) {
      const col = colors[c.layer] || colors['A-TITLE']
      const fill = c.fill ? col : (c.layer === 'A-GRID' ? colors.bg : 'none')
      parts.push(`<circle cx="${mapX(c.cx + dx)}" cy="${mapY(c.cy + dy)}" r="${c.r.toFixed(1)}" fill="${fill}" stroke="${col}" stroke-width="${strokeWidth(c.layer)}"/>`)
    }
    for (const t of s.texts) {
      const col = colors[t.layer] || colors['A-ANNO-TEXT']
      const sx = mapX(t.x + dx)
      const sy = mapY(t.y + dy)
      const anchor = t.align === 'center' ? 'middle' : 'start'
      const rot = t.rot ? ` transform="rotate(${(-t.rot).toFixed(1)} ${sx} ${sy})"` : ''
      parts.push(`<text x="${sx}" y="${sy}" fill="${col}" font-size="${(t.h * 1.05).toFixed(1)}" text-anchor="${anchor}" dominant-baseline="central"${rot}>${escXml(t.text)}</text>`)
    }
  }
  parts.push('</svg>')
  return parts.join('')
}
