import { decomposeDefaultFurniture } from './furnish.js'
import { formatLevel, roomArea, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { buildBreakerSchedule, generateArchitecturalMep } from './mep.js'

const mm = v => Number((v * 1000).toFixed(1))
const round2 = v => Number(Number(v).toFixed(2))
const escXml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** 将中文等非 ASCII 字符转为 AutoCAD 通用 \\U+XXXX 编码，彻底杜绝天正/各版本 AutoCAD 乱码。 */
const encodeDxfText = s => Array.from(String(s ?? '').replace(/[\r\n]+/g, ' ')).map(ch => {
  const cp = ch.codePointAt(0)
  return cp > 127 && cp <= 0xffff ? '\\U+' + cp.toString(16).toUpperCase().padStart(4, '0') : ch
}).join('')

const SHEET_LABELS = {
  all: '全套专业施工图合集（建施+布置+吊顶+灯控+水电排水+立面）',
  demolition: '00 墙体拆改图（红虚线拆除 / 黄双线新砌）',
  arch: '01 建筑平面尺寸与墙体定位图',
  furn: '02 平面家具布置图',
  ceiling: '03 天花吊顶布置图（含灯槽与风口）',
  switch: '04 开关灯具控制虚线图',
  mep: '05 给排水与强弱电综合水电施工图（含排水坡度与地漏）',
  elevation: '06 室内主要墙面展开立面图',
  combined: '建筑+家具+水电排水综合总图'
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
  ['A-DEMO', 1, 'DASHED'],
  ['A-NEW-WALL', 2, 'CONTINUOUS'],
  ['A-DOOR', 3, 'CONTINUOUS'],
  ['A-WIND', 4, 'CONTINUOUS'],
  ['A-FURN', 8, 'CONTINUOUS'],
  ['A-CEIL', 6, 'CONTINUOUS'],
  ['A-CEIL-COVE', 4, 'DASHED'],
  ['A-ELEV', 7, 'CONTINUOUS'],
  ['A-GRID', 8, 'CENTER'],
  ['A-DIMS', 2, 'CONTINUOUS'],
  ['A-ANNO-TEXT', 7, 'CONTINUOUS'],
  ['M-WATER', 5, 'DASHED'],
  ['M-DRAIN', 6, 'DASHED'],
  ['E-POWER', 30, 'CONTINUOUS'],
  ['E-LIGHT', 2, 'DASHED'],
  ['E-SW-LINK', 1, 'DASHED'],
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
  const breakerSchedule = buildBreakerSchedule(project)
  return { rooms: roomRows, openings: openingRows, mep: mepRows, breakerSchedule, totalArea }
}

/** 辅助：在两点之间画一条优雅的圆弧虚线（用于开关-灯具控制连线），兼容 DXF ARC 与 SVG Path。 */
function makeControlArc(layer, x1, y1, x2, y2, bulge = 0.24) {
  const dx = x2 - x1, dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (dist < 80) return null
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2
  const nx = -dy / dist, ny = dx / dist
  const sag = dist * bulge
  const r = (dist * dist) / (8 * sag) + sag / 2
  const h = r - sag
  const cx = mx - nx * h
  const cy = my - ny * h
  const norm = a => ((a % 360) + 360) % 360
  const a1 = norm(Math.atan2(y1 - cy, x1 - cx) * 180 / Math.PI)
  const a2 = norm(Math.atan2(y2 - cy, x2 - cx) * 180 / Math.PI)
  const diff = norm(a2 - a1)
  return diff <= 180
    ? { layer, cx, cy, r, a1, a2, dash: true }
    : { layer, cx, cy, r, a1: a2, a2: a1, dash: true }
}

/** 构造单张图纸所需的建筑、门窗、轴网、尺寸、家具、天花吊顶、开关灯控与水电图元（坐标单位：毫米）。 */
function buildSheetPrimitives(project, floorRooms, allRoutes, sheetKind, options = {}) {
  if (sheetKind === 'elevation') return buildElevationSheet(project, floorRooms, options)
  if (sheetKind === 'demolition') return buildDemolitionSheet(project, floorRooms, options)
  const wallT = Math.max(80, Math.min(360, Number(options.wallThicknessMm || 180)))
  const showArch = true
  const showDims = sheetKind === 'arch' || sheetKind === 'combined' || sheetKind === 'ceiling'
  const showFurn = sheetKind === 'furn' || sheetKind === 'combined'
  const showCeiling = sheetKind === 'ceiling'
  const showSwitch = sheetKind === 'switch'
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

      const openWallSet = new Set(Array.isArray(room.openWalls) ? room.openWalls : [])
      for (const wall of walls) {
        const [ux, uz] = wall.dir
        const [nx, nz] = wall.inward
        // CAD 单位向量
        const cux = ux, cuy = -uz
        const cnx = nx, cny = -nz
        const [ax, ay] = toCad(wall.a[0], wall.a[1])
        const lenMm = mm(wall.length)
        const halfT = wallT * 0.5
        if (openWallSet.has(wall.index)) {
          // 去掉的敞开墙边：仅画虚线分区界线，不画实体墙
          addLine('A-WALL-IN', ax, ay, ax + cux * lenMm, ay + cuy * lenMm)
          continue
        }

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
    // 用户自定义室内隔墙（project.walls，含门窗开口）同步绘制到 CAD A-WALL / A-DOOR / A-WIND 图层
    for (const cw of (project.walls || []).filter(w => (Number.isInteger(w.level) ? w.level : 1) === lv)) {
      const [ax, ay] = toCad(cw.a[0], cw.a[1])
      const [bx, by] = toCad(cw.b[0], cw.b[1])
      const dx = bx - ax, dy = by - ay
      const lenMm = Math.hypot(dx, dy)
      if (lenMm < 50) continue
      const ux = dx / lenMm, uy = dy / lenMm
      const nx = -uy, ny = ux
      const halfT = mm(cw.thickness || 0.12) * 0.5
      const lay = cw.material === 'glass' ? 'A-WIND' : 'A-WALL'
      const drawWallSeg = (u0, u1) => {
        if (u1 - u0 < 10) return
        const p0x = ax + ux * u0, p0y = ay + uy * u0
        const p1x = ax + ux * u1, p1y = ay + uy * u1
        addLine(lay, p0x + nx * halfT, p0y + ny * halfT, p1x + nx * halfT, p1y + ny * halfT)
        addLine(lay, p0x - nx * halfT, p0y - ny * halfT, p1x - nx * halfT, p1y - ny * halfT)
        addLine(lay, p0x + nx * halfT, p0y + ny * halfT, p0x - nx * halfT, p0y - ny * halfT)
        addLine(lay, p1x + nx * halfT, p1y + ny * halfT, p1x - nx * halfT, p1y - ny * halfT)
      }
      const ops = [...(cw.openings || [])].sort((a, b) => a.offset - b.offset)
      let cur = 0
      for (const o of ops) {
        const s = Math.max(cur, Math.min(lenMm, mm(o.offset)))
        const e = Math.max(s, Math.min(lenMm, mm(o.offset + o.width)))
        drawWallSeg(cur, s)
        const sx = ax + ux * s, sy = ay + uy * s
        const ex = ax + ux * e, ey = ay + uy * e
        if (o.kind === 'window') {
          addLine('A-WIND', sx + nx * halfT, sy + ny * halfT, ex + nx * halfT, ey + ny * halfT)
          addLine('A-WIND', sx - nx * halfT, sy - ny * halfT, ex - nx * halfT, ey - ny * halfT)
          addLine('A-WIND', sx, sy, ex, ey)
        } else if (o.kind === 'door') {
          const wMm = e - s
          const sign = o.swing === 'out' ? -1 : 1
          addLine('A-DOOR', sx, sy, sx + nx * sign * wMm, sy + ny * sign * wMm)
          if (o.swing !== 'none') {
            const a0 = Math.atan2(ey - sy, ex - sx) * 180 / Math.PI
            const a1 = Math.atan2(ny * sign, nx * sign) * 180 / Math.PI
            const diff = ((a1 - a0 + 540) % 360) - 180
            arcs.push({ layer: 'A-DOOR', cx: sx, cy: sy, r: wMm, a0: diff >= 0 ? a0 : a1, a1: diff >= 0 ? a1 : a0 })
          }
        }
        cur = e
      }
      drawWallSeg(cur, lenMm)
      if (showDims && lenMm >= 400) {
        let rot = Math.atan2(uy, ux) * 180 / Math.PI
        if (rot > 90) rot -= 180
        if (rot < -90) rot += 180
        texts.push({ layer: 'A-DIMS', x: (ax + bx) * 0.5 + nx * (halfT + 180), y: (ay + by) * 0.5 + ny * (halfT + 180), h: 120, text: String(Math.round(lenMm)), rot, align: 'center' })
      }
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

  // 3.5 天花吊顶布置图（二级吊顶灯槽、窗帘盒、中央空调送回风口、筒灯与主吊灯点位）
  if (showCeiling || showSwitch) {
    const drawLampMain = (cx, cy, layer = 'E-LIGHT') => {
      circles.push({ layer, cx, cy, r: 145 })
      addLine(layer, cx - 102, cy - 102, cx + 102, cy + 102)
      addLine(layer, cx - 102, cy + 102, cx + 102, cy - 102)
    }
    const drawSpot = (cx, cy, layer = 'E-LIGHT') => {
      circles.push({ layer, cx, cy, r: 72 })
      circles.push({ layer, cx, cy, r: 24, fill: true })
    }
    const drawSwitchSym = (sx, sy, label) => {
      circles.push({ layer: 'E-SW-LINK', cx: sx, cy: sy, r: 78 })
      addLine('E-SW-LINK', sx + 45, sy + 55, sx + 175, sy + 185)
      addLine('E-SW-LINK', sx + 115, sy + 125, sx + 175, sy + 105)
      if (/2|双/.test(label)) addLine('E-SW-LINK', sx + 145, sy + 155, sx + 205, sy + 135)
      texts.push({ layer: 'E-SW-LINK', x: sx + 220, y: sy + 185, h: 120, text: label, align: 'left' })
    }

    for (const room of floorRooms) {
      if (['courtyard', 'terrace'].includes(room.kind)) continue
      const b = roomBounds(room)
      const [x0, yTop] = toCad(b.x, b.z)
      const [x1, yBot] = toCad(b.maxX, b.maxZ)
      const rw = x1 - x0, rh = yTop - yBot
      const [rcx, rcy] = toCad(b.x + b.width * 0.5, b.z + b.depth * 0.5)

      // 吊顶反光灯槽内框 + 空调送回风口 + 窗帘盒（仅天花图）
      const inset = Math.min(420, rw * 0.16, rh * 0.16)
      if (showCeiling && rw > 1200 && rh > 1200) {
        addRect('A-CEIL', x0 + inset, yBot + inset, rw - inset * 2, rh - inset * 2)
        addRect('A-CEIL-COVE', x0 + inset + 90, yBot + inset + 90, rw - (inset + 90) * 2, rh - (inset + 90) * 2, true)
        const ceilH = Math.round((room.height - 0.14) * 1000)
        texts.push({ layer: 'A-CEIL', x: rcx, y: rcy - 320, h: 135, text: `二级吊顶完成面 H=${ceilH}mm`, align: 'center' })
        // 中央空调线型风口
        if (rw > 2200) {
          const ventW = Math.min(1200, rw * 0.36)
          addRect('A-CEIL', rcx - ventW / 2, yTop - inset + 40, ventW, 140)
          addLine('A-CEIL', rcx - ventW / 2, yTop - inset + 110, rcx + ventW / 2, yTop - inset + 110)
          texts.push({ layer: 'A-CEIL', x: rcx, y: yTop - inset + 230, h: 95, text: 'AC 送/回风口', align: 'center' })
        }
        // 靠窗墙体标出 200mm 暗藏电动窗帘盒
        const walls = roomWalls(room)
        for (const o of room.openings || []) {
          if (o.kind !== 'window' || !walls[o.wall]) continue
          const wObj = walls[o.wall]
          const [waX, waY] = toCad(wObj.a[0], wObj.a[1])
          const [wbX, wbY] = toCad(wObj.b[0], wObj.b[1])
          const cnx = wObj.inward[0], cny = -wObj.inward[1]
          addLine('A-CEIL', waX + cnx * 200, waY + cny * 200, wbX + cnx * 200, wbY + cny * 200, true)
        }
      }

      // 房间顶棚灯具阵列（主灯 + 防眩筒灯）
      const fixtures = []
      if (room.kind === 'open_hall') {
        const p1 = toCad(b.x + b.width * 0.56, b.z + b.depth * 0.78)
        const p2 = toCad(b.x + b.width * 0.65, b.z + b.depth * 0.48)
        const p3 = toCad(b.x + b.width * 0.28, b.z + b.depth * 0.16)
        drawLampMain(p1[0], p1[1])
        // 餐桌雪花石线性主吊灯
        addRect('E-LIGHT', p2[0] - 90, p2[1] - 750, 180, 1500)
        drawLampMain(p2[0], p2[1])
        drawSpot(p3[0], p3[1])
        fixtures.push(p1, p2, p3)
      } else {
        drawLampMain(rcx, rcy)
        fixtures.push([rcx, rcy])
        if (rw > 2400 && rh > 2400) {
          for (const fx of [x0 + inset + 320, x1 - inset - 320]) {
            for (const fy of [yBot + inset + 320, yTop - inset - 320]) {
              drawSpot(fx, fy)
              fixtures.push([fx, fy])
            }
          }
        }
      }

      // 开关灯具控制虚线图：门旁开关 -> 灯具弧形虚线 + 卧室床头双控
      if (showSwitch) {
        const walls = roomWalls(room)
        const door = (room.openings || []).find(o => o.kind === 'door' || o.kind === 'archway')
        let swPt
        if (door && walls[door.wall]) {
          const wObj = walls[door.wall]
          const u = Math.min(wObj.length - 0.18, Math.max(0.18, door.offset + door.width + 0.18))
          swPt = toCad(wObj.a[0] + wObj.dir[0] * u + wObj.inward[0] * 0.12, wObj.a[1] + wObj.dir[1] * u + wObj.inward[1] * 0.12)
        } else {
          swPt = [x0 + 240, yTop - 320]
        }
        const swLbl = room.kind === 'sleep' ? 'S2双控' : fixtures.length > 2 ? 'S3三开' : 'S1单控'
        drawSwitchSym(swPt[0], swPt[1], swLbl)
        // 连接门旁开关到主灯与首颗筒灯
        const mainF = fixtures[0]
        const arc1 = makeControlArc('E-SW-LINK', swPt[0], swPt[1], mainF[0], mainF[1], 0.22)
        if (arc1) arcs.push(arc1)
        for (let fi = 1; fi < fixtures.length; fi++) {
          const prev = fi === 1 ? swPt : fixtures[fi - 1]
          const arcN = makeControlArc('E-SW-LINK', prev[0], prev[1], fixtures[fi][0], fixtures[fi][1], 0.16)
          if (arcN) arcs.push(arcN)
        }
        // 卧室增加床头双控开关并虚弧连至主灯
        if (room.kind === 'sleep') {
          const bedSw = toCad(b.maxX - 0.22, b.z + b.depth * 0.45)
          drawSwitchSym(bedSw[0], bedSw[1], 'S2床头双控')
          const arcBed = makeControlArc('E-SW-LINK', bedSw[0], bedSw[1], mainF[0], mainF[1], -0.24)
          if (arcBed) arcs.push(arcBed)
        }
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

    // 4.5 排水系统（DN110 排污立管 + 马桶坑距 305mm + DN50 防臭地漏 DL + 台盆/厨房排水支管与 i=1.5% 坡度）
    for (const room of floorRooms) {
      const isBath = room.kind === 'bath'
      const isKit = room.kind === 'kitchen' || room.kind === 'open_hall'
      const isUtil = /家政|洗衣/.test(room.name)
      if (!isBath && !isKit && !isUtil) continue
      const b = roomBounds(room)
      if (isBath) {
        const [sx, sy] = toCad(b.x + 0.16, b.z + 0.22) // DN110 排污立管
        const [tx, ty] = toCad(b.x + 0.31, b.z + b.depth * 0.52) // 马桶坑距 305mm
        const [dx, dy] = toCad(b.maxX - 0.35, b.maxZ - 0.35) // 淋浴防臭地漏 DL
        const [vx, vy] = toCad(b.x + 0.25, b.z + Math.min(0.65, b.depth * 0.25)) // 台盆排水
        circles.push({ layer: 'M-DRAIN', cx: sx, cy: sy, r: 165 })
        circles.push({ layer: 'M-DRAIN', cx: sx, cy: sy, r: 95 })
        texts.push({ layer: 'M-DRAIN', x: sx + 220, y: sy, h: 100, text: 'DN110污立管', align: 'left' })
        // 马桶坑距与排污支管
        circles.push({ layer: 'M-DRAIN', cx: tx, cy: ty, r: 110 })
        addLine('M-DRAIN', tx, ty, sx, ty, true)
        addLine('M-DRAIN', sx, ty, sx, sy, true)
        texts.push({ layer: 'M-DRAIN', x: tx + 160, y: ty, h: 95, text: '坑距305', align: 'left' })
        // 防臭地漏 + 1.5% 坡度线
        circles.push({ layer: 'M-DRAIN', cx: dx, cy: dy, r: 85 })
        addLine('M-DRAIN', dx - 60, dy - 60, dx + 60, dy + 60)
        addLine('M-DRAIN', dx - 60, dy + 60, dx + 60, dy - 60)
        addLine('M-DRAIN', dx, dy, sx, dy, true)
        addLine('M-DRAIN', sx, dy, sx, sy, true)
        texts.push({ layer: 'M-DRAIN', x: dx, y: dy - 140, h: 95, text: 'DL地漏 i=1.5%', align: 'center' })
        addLine('M-DRAIN', vx, vy, sx, sy, true)
      } else if (isKit) {
        const [kx, ky] = toCad(b.x + Math.min(1.15, b.width * 0.32), b.z + 0.22)
        const [rx, ry] = toCad(b.x + 0.16, b.z + 0.22)
        circles.push({ layer: 'M-DRAIN', cx: rx, cy: ry, r: 130 })
        addLine('M-DRAIN', kx, ky, rx, ry, true)
        texts.push({ layer: 'M-DRAIN', x: kx, y: ky - 150, h: 95, text: 'DN50厨房排水 i=1.5%', align: 'center' })
      } else {
        const [ux, uy] = toCad(b.x + 0.22, b.z + b.depth * 0.5)
        circles.push({ layer: 'M-DRAIN', cx: ux, cy: uy, r: 85 })
        texts.push({ layer: 'M-DRAIN', x: ux + 130, y: uy, h: 95, text: '洗衣机地漏', align: 'left' })
      }
    }
  }

  // 5. 工程图框、指北针、图例与图签
  const hasLegend = showMep || showCeiling || showSwitch
  const padL = 2200
  const padR = hasLegend ? 5800 : 2200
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
    addRect('A-TITLE', lx, lyTop - 4050, 3600, 4050)
    texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 220, text: '给排水与强弱电图例', align: 'center' })
    addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
    const legendOrder = ['water', 'power', 'light', 'network']
    legendOrder.forEach((k, idx) => {
      const m = MEP_META[k]
      const y = lyTop - 820 - idx * 420
      addLine(m.layer, lx + 220, y, lx + 920, y, m.ltype === 'DASHED')
      circles.push({ layer: m.layer, cx: lx + 570, cy: y, r: 75 })
      texts.push({ layer: 'A-TITLE', x: lx + 1100, y, h: 155, text: m.label, align: 'left' })
    })
    addLine('M-DRAIN', lx + 220, lyTop - 2500, lx + 920, lyTop - 2500, true)
    circles.push({ layer: 'M-DRAIN', cx: lx + 570, cy: lyTop - 2500, r: 85 })
    texts.push({ layer: 'A-TITLE', x: lx + 1100, y: lyTop - 2500, h: 155, text: '排污/地漏(DN110/50 · i=1.5%)', align: 'left' })
    addLine('A-TITLE', lx, lyTop - 2840, lx + 3600, lyTop - 2840)
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3140, h: 135, text: '双圈=跨层立管  ⊗=照明/地漏  ○=插座', align: 'left' })
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3440, h: 135, text: '实线=走地/下返  虚线=走顶/排水坡管', align: 'left' })
    texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 3740, h: 135, text: `本层回路数：${mepUsed.length} 路（强弱电错槽≥480mm）`, align: 'left' })
  } else if (showCeiling || showSwitch) {
    const lx = modelW + 1700
    const lyTop = frameY + frameH - 1800
    addRect('A-TITLE', lx, lyTop - 3200, 3600, 3200)
    texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 210, text: showSwitch ? '开关灯具控制图例' : '天花吊顶布置图例', align: 'center' })
    addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
    circles.push({ layer: 'E-LIGHT', cx: lx + 480, cy: lyTop - 860, r: 110 })
    addLine('E-LIGHT', lx + 402, lyTop - 938, lx + 558, lyTop - 782)
    addLine('E-LIGHT', lx + 402, lyTop - 782, lx + 558, lyTop - 938)
    texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 860, h: 150, text: '主吊灯 / 雪花石艺术灯', align: 'left' })
    circles.push({ layer: 'E-LIGHT', cx: lx + 480, cy: lyTop - 1340, r: 72 })
    circles.push({ layer: 'E-LIGHT', cx: lx + 480, cy: lyTop - 1340, r: 24, fill: true })
    texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 1340, h: 150, text: '防眩深杯筒灯 / 射灯', align: 'left' })
    if (showSwitch) {
      addLine('E-SW-LINK', lx + 240, lyTop - 1840, lx + 740, lyTop - 1840, true)
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 1840, h: 150, text: '开关控制逻辑虚线', align: 'left' })
      texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2360, h: 140, text: 'S1=单控  S2=卧室双控  S3=多路面板', align: 'left' })
      texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2740, h: 140, text: '所有开关盒安装高度 1300mm，预留零线', align: 'left' })
    } else {
      addLine('A-CEIL-COVE', lx + 240, lyTop - 1840, lx + 740, lyTop - 1840, true)
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 1840, h: 150, text: '2700K 暗藏线性反光灯槽', align: 'left' })
      addRect('A-CEIL', lx + 240, lyTop - 2400, 500, 140)
      texts.push({ layer: 'A-TITLE', x: lx + 920, y: lyTop - 2330, h: 150, text: '中央空调极窄送/回风口', align: 'left' })
      texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2820, h: 135, text: '轻钢龙骨双层耐水石膏板 · 窗帘盒宽200mm', align: 'left' })
    }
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

/** 生成墙体拆改图（对比原始结构快照 baseline vs 当前设计，红虚线=拆除墙体，黄双线=新砌墙体）。 */
function buildDemolitionSheet(project, floorRooms, options = {}) {
  const lv = roomLevel(floorRooms[0])
  const baseRooms = (options.baseline?.rooms || []).filter(r => roomLevel(r) === lv)
  const allBoxes = [...floorRooms, ...baseRooms].map(roomBounds)
  const minX = Math.min(...allBoxes.map(b => b.x))
  const maxX = Math.max(...allBoxes.map(b => b.maxX))
  const minZ = Math.min(...allBoxes.map(b => b.z))
  const maxZ = Math.max(...allBoxes.map(b => b.maxZ))
  const toCad = (wx, wz) => [mm(wx - minX), mm(maxZ - wz)]
  const modelW = mm(maxX - minX)
  const modelH = mm(maxZ - minZ)
  const lines = [], arcs = [], circles = [], texts = []
  const addLine = (layer, x1, y1, x2, y2, dash = false) => lines.push({ layer, x1, y1, x2, y2, dash })
  const addRect = (layer, x, y, w, h, dash = false) => {
    addLine(layer, x, y, x + w, y, dash); addLine(layer, x + w, y, x + w, y + h, dash)
    addLine(layer, x + w, y + h, x, y + h, dash); addLine(layer, x, y + h, x, y, dash)
  }

  const wallMatches = (wA, listB) => {
    const midA = [(wA.a[0] + wA.b[0]) / 2, (wA.a[1] + wA.b[1]) / 2]
    return listB.some(wB => {
      const sameDir = Math.abs(wA.dir[0] * wB.dir[0] + wA.dir[1] * wB.dir[1]) > 0.96
      if (!sameDir) return false
      const dx = midA[0] - wB.a[0], dz = midA[1] - wB.a[1]
      const perp = Math.abs(dx * (-wB.dir[1]) + dz * wB.dir[0])
      const proj = dx * wB.dir[0] + dz * wB.dir[1]
      return perp < 0.08 && proj >= -0.08 && proj <= wB.length + 0.08
    })
  }

  const curWalls = floorRooms.flatMap(r => roomWalls(r).map(w => ({ ...w, h: r.height })))
  const oldWalls = baseRooms.flatMap(r => roomWalls(r).map(w => ({ ...w, h: r.height })))
  let demoLen = 0, demoArea = 0, newLen = 0, newArea = 0

  if (oldWalls.length) {
    // 1. 拆除墙体（存在于原始基准但不在当前设计中 -> 红虚线 + 斜线剖面）
    for (const w of oldWalls) {
      if (wallMatches(w, curWalls)) continue
      const [ax, ay] = toCad(w.a[0], w.a[1])
      const [bx, by] = toCad(w.b[0], w.b[1])
      const nx = w.inward[0] * 90, ny = -w.inward[1] * 90
      addLine('A-DEMO', ax, ay, bx, by, true)
      addLine('A-DEMO', ax + nx, ay + ny, bx + nx, by + ny, true)
      texts.push({ layer: 'A-DEMO', x: (ax + bx) / 2, y: (ay + by) / 2 + 120, h: 120, text: `拆除 ${Math.round(w.length * 1000)}`, align: 'center' })
      demoLen += w.length; demoArea += w.length * w.h
    }
    // 2. 新砌墙体与保留墙体
    for (const w of curWalls) {
      const [ax, ay] = toCad(w.a[0], w.a[1])
      const [bx, by] = toCad(w.b[0], w.b[1])
      const nx = w.inward[0] * 90, ny = -w.inward[1] * 90
      const isNew = !wallMatches(w, oldWalls)
      const layer = isNew ? 'A-NEW-WALL' : 'A-WALL'
      addLine(layer, ax, ay, bx, by)
      addLine(isNew ? 'A-NEW-WALL' : 'A-WALL-IN', ax + nx, ay + ny, bx + nx, by + ny)
      if (isNew) {
        texts.push({ layer: 'A-NEW-WALL', x: (ax + bx) / 2, y: (ay + by) / 2 - 120, h: 120, text: `新砌 ${Math.round(w.length * 1000)}`, align: 'center' })
        newLen += w.length; newArea += w.length * w.h
      }
    }
    // 3. 门窗洞口拆改对比（封堵旧门窗 / 新开门洞）
    const collectOpeningsWorld = list => {
      const res = []
      for (const r of list) {
        const ws = roomWalls(r)
        for (const o of r.openings || []) {
          const w = ws[o.wall]
          if (!w) continue
          const cx = w.a[0] + w.dir[0] * (o.offset + o.width * 0.5)
          const cz = w.a[1] + w.dir[1] * (o.offset + o.width * 0.5)
          res.push({ o, w, cx, cz })
        }
      }
      return res
    }
    const oldOps = collectOpeningsWorld(baseRooms)
    const curOps = collectOpeningsWorld(floorRooms)
    const hasMatchOp = (item, list) => list.some(x => x.o.kind === item.o.kind && Math.hypot(x.cx - item.cx, x.cz - item.cz) < 0.28)
    for (const item of oldOps) {
      if (hasMatchOp(item, curOps)) continue
      const [oxC, oyC] = toCad(item.cx, item.cz)
      const ow = mm(item.o.width) * 0.5
      addRect('A-DEMO', oxC - ow * 0.5, oyC - 110, ow, 220, true)
      texts.push({ layer: 'A-DEMO', x: oxC, y: oyC + 170, h: 105, text: `封堵${item.o.kind === 'window' ? '窗' : '门'}`, align: 'center' })
    }
    for (const item of curOps) {
      if (hasMatchOp(item, oldOps)) continue
      const [oxC, oyC] = toCad(item.cx, item.cz)
      const ow = mm(item.o.width) * 0.5
      addRect('A-NEW-WALL', oxC - ow * 0.5, oyC - 110, ow, 220)
      texts.push({ layer: 'A-NEW-WALL', x: oxC, y: oyC - 170, h: 105, text: `新开${item.o.kind === 'window' ? '窗' : '门洞'}`, align: 'center' })
    }
  } else {
    for (const w of curWalls) {
      const [ax, ay] = toCad(w.a[0], w.a[1])
      const [bx, by] = toCad(w.b[0], w.b[1])
      addLine('A-WALL', ax, ay, bx, by)
    }
  }

  for (const r of floorRooms) {
    const [rcx, rcz] = roomCentroid(r)
    const [tx, ty] = toCad(rcx, rcz)
    texts.push({ layer: 'A-ANNO-TEXT', x: tx, y: ty, h: 185, text: r.name, align: 'center' })
  }

  const padL = 1800, padR = 5400, padB = 2200, padT = 1800
  const frameX = -padL, frameY = -padB, frameW = modelW + padL + padR, frameH = modelH + padB + padT
  addRect('A-TITLE', frameX, frameY, frameW, frameH)
  addRect('A-TITLE', frameX + 180, frameY + 180, frameW - 360, frameH - 360)

  const lx = modelW + 1200, lyTop = frameY + frameH - 1600
  addRect('A-TITLE', lx, lyTop - 3200, 3600, 3200)
  texts.push({ layer: 'A-TITLE', x: lx + 1800, y: lyTop - 260, h: 210, text: '墙体拆改图例与工程量', align: 'center' })
  addLine('A-TITLE', lx, lyTop - 480, lx + 3600, lyTop - 480)
  addLine('A-WALL', lx + 220, lyTop - 860, lx + 880, lyTop - 860)
  texts.push({ layer: 'A-TITLE', x: lx + 1040, y: lyTop - 860, h: 150, text: '原有保留结构墙体', align: 'left' })
  addLine('A-DEMO', lx + 220, lyTop - 1340, lx + 880, lyTop - 1340, true)
  texts.push({ layer: 'A-DEMO', x: lx + 1040, y: lyTop - 1340, h: 150, text: `拆除墙体：${demoLen.toFixed(2)}m（约 ${demoArea.toFixed(1)}m²）`, align: 'left' })
  addLine('A-NEW-WALL', lx + 220, lyTop - 1820, lx + 880, lyTop - 1820)
  texts.push({ layer: 'A-NEW-WALL', x: lx + 1040, y: lyTop - 1820, h: 150, text: `新砌隔墙：${newLen.toFixed(2)}m（约 ${newArea.toFixed(1)}m²）`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: lx + 180, y: lyTop - 2460, h: 130, text: oldWalls.length ? '已对比原始结构基准（严禁拆除承重墙与剪力墙）' : '提示：点“锁定原始结构基准”后修改墙体即自动算量', align: 'left' })

  const tbW = Math.min(frameW - 500, 7000), tbH = 1100
  const tbX = frameX + frameW - 180 - tbW, tbY = frameY + 180
  addRect('A-TITLE', tbX, tbY, tbW, tbH)
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 680, h: 200, text: `项目：${project.title || 'Room Canvas'}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 260, h: 190, text: `图名：${formatLevel(lv)} ${SHEET_LABELS.demolition}`, align: 'left' })
  return { title: `${formatLevel(lv)} 墙体拆改图`, level: lv, sheetKind: 'demolition', bounds: { x: frameX, y: frameY, w: frameW, h: frameH }, lines, arcs, circles, texts }
}

/** 生成室内主要墙面真实毫米比例展开立面图（支持指定任意房间输出完整 A/B/C/D 四面立面）。 */
function buildElevationSheet(project, floorRooms, options = {}) {
  const focusRoom = options.elevationRoomId ? (project.rooms || []).find(r => r.id === options.elevationRoomId) : null
  const indoor = floorRooms.filter(r => !['courtyard', 'terrace'].includes(r.kind))
  const list = focusRoom ? [focusRoom] : (indoor.length ? indoor : floorRooms).slice(0, 4)
  const lines = []
  const arcs = []
  const circles = []
  const texts = []
  const addLine = (layer, x1, y1, x2, y2, dash = false) => lines.push({ layer, x1, y1, x2, y2, dash })
  const addRect = (layer, x, y, w, h, dash = false) => {
    addLine(layer, x, y, x + w, y, dash)
    addLine(layer, x + w, y, x + w, y + h, dash)
    addLine(layer, x + w, y + h, x, y + h, dash)
    addLine(layer, x, y + h, x, y, dash)
  }

  // 若指定了单房间则输出该房间完整 A/B/C/D 全墙面立面；否则每间挑 2 面代表墙
  const panels = []
  const dirLabel = wall => {
    const [nx, nz] = wall.inward
    if (nz > 0.5) return '北墙立面'
    if (nz < -0.5) return '南墙立面'
    if (nx > 0.5) return '西墙立面'
    return '东墙立面'
  }
  for (const room of list) {
    const walls = roomWalls(room)
    if (!walls.length) continue
    const byOpening = new Map()
    for (const o of room.openings || []) {
      if (!byOpening.has(o.wall)) byOpening.set(o.wall, [])
      byOpening.get(o.wall).push(o)
    }
    if (focusRoom) {
      const sorted = [...walls].sort((a, b) => a.index - b.index).slice(0, 6)
      let markedFeature = false
      for (const w of sorted) {
        const ops = byOpening.get(w.index) || []
        const isFeat = !markedFeature && ops.length === 0
        if (isFeat) markedFeature = true
        panels.push({ room, wall: w, openings: ops, isFeature: isFeat })
      }
    } else {
      const sorted = [...walls].sort((a, b) => b.length - a.length)
      const featureWall = sorted.find(w => !(byOpening.get(w.index)?.length)) || sorted[0]
      const secondWall = sorted.find(w => w.index !== featureWall.index && byOpening.get(w.index)?.length) || sorted.find(w => w.index !== featureWall.index)
      panels.push({ room, wall: featureWall, openings: byOpening.get(featureWall.index) || [], isFeature: true })
      if (secondWall) panels.push({ room, wall: secondWall, openings: byOpening.get(secondWall.index) || [], isFeature: false })
    }
  }

  const colGap = 2400
  const rowGap = 2100
  const maxSpanW = Math.max(4600, ...panels.map(p => Math.min(8200, mm(p.wall.length))))
  const maxSpanH = Math.max(3200, ...panels.map(p => mm(p.room.height)))
  const cellW = maxSpanW + 1400
  const cellH = maxSpanH + 1400
  const cols = panels.length > 1 ? 2 : 1
  const rowsCount = Math.ceil(panels.length / cols)
  const contentW = cols * cellW + (cols - 1) * colGap
  const contentH = rowsCount * cellH + (rowsCount - 1) * rowGap

  panels.forEach((p, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const ox = col * (cellW + colGap) + 900
    const oy = contentH - (row + 1) * cellH - row * rowGap + 550
    const wMm = Math.min(8200, mm(p.wall.length))
    const hMm = mm(p.room.height)
    const coveH = 140
    const baseH = 100
    const scaleX = wMm / Math.max(1, mm(p.wall.length))
    const code = String.fromCharCode(65 + (idx % 26))

    // 墙体主外轮廓 + 地坪基准线 + 踢脚线 + 吊顶灯槽线
    addRect('A-ELEV', ox, oy, wMm, hMm)
    addLine('A-WALL', ox - 320, oy, ox + wMm + 320, oy)
    addLine('A-ELEV', ox, oy + baseH, ox + wMm, oy + baseH)
    addLine('A-CEIL', ox, oy + hMm - coveH, ox + wMm, oy + hMm - coveH)
    addLine('A-CEIL-COVE', ox + 120, oy + hMm - coveH - 40, ox + wMm - 120, oy + hMm - coveH - 40, true)

    // 门窗真实立面绘制
    for (const o of p.openings) {
      const oX = ox + mm(o.offset) * scaleX
      const oW = mm(o.width) * scaleX
      const oSill = mm(o.sill || 0)
      const oH = Math.min(hMm - coveH - oSill, mm(o.height))
      if (o.kind === 'window') {
        addRect('A-WIND', oX, oy + oSill, oW, oH)
        addRect('A-WIND', oX + 60, oy + oSill + 60, Math.max(60, oW - 120), Math.max(60, oH - 120))
        addLine('A-WIND', oX + oW / 2, oy + oSill + 60, oX + oW / 2, oy + oSill + oH - 60)
        texts.push({ layer: 'A-WIND', x: oX + oW / 2, y: oy + oSill + oH / 2, h: 120, text: `窗 ${Math.round(o.width * 1000)}×${Math.round(o.height * 1000)}`, align: 'center' })
      } else {
        addRect('A-DOOR', oX, oy, oW, oH)
        if (o.kind === 'door') {
          addRect('A-DOOR', oX + 55, oy, Math.max(60, oW - 110), Math.max(100, oH - 55))
          circles.push({ layer: 'A-DOOR', cx: oX + oW - 140, cy: oy + 1020, r: 35 })
        }
        texts.push({ layer: 'A-DOOR', x: oX + oW / 2, y: oy + oH * 0.55, h: 120, text: `${o.kind === 'door' ? '门' : '门洞'} ${Math.round(o.width * 1000)}×${Math.round(o.height * 1000)}`, align: 'center' })
      }
    }

    // 特色背景墙与固定柜体立面造型
    if (p.isFeature && !p.openings.length) {
      const kind = p.room.kind
      if (kind === 'open_hall' || kind === 'lounge') {
        const fluteW = Math.min(wMm - 400, 3200)
        const fx0 = ox + (wMm - fluteW) / 2
        for (let gx = fx0; gx <= fx0 + fluteW; gx += 160) {
          addLine('A-FURN', gx, oy + baseH, gx, oy + hMm - coveH)
        }
        addRect('A-ELEV', ox + wMm / 2 - 1200, oy + 220, 2400, 260) // 悬浮电视柜
        addRect('A-ELEV', ox + wMm / 2 - 780, oy + 960, 1560, 880)  // 电视屏
        texts.push({ layer: 'A-ANNO-TEXT', x: ox + wMm / 2, y: oy + 1400, h: 120, text: '胡桃木格栅+奢石电视背景墙', align: 'center' })
      } else if (kind === 'sleep') {
        const hw = Math.min(wMm - 400, 2400)
        addRect('A-FURN', ox + (wMm - hw) / 2, oy, hw, 1080)
        for (const s of [-1, 1]) {
          addRect('A-FURN', ox + wMm / 2 + s * (hw / 2 + 320) - 250, oy + 180, 500, 340)
          addLine('E-LIGHT', ox + wMm / 2 + s * (hw / 2 + 320), oy + hMm - coveH, ox + wMm / 2 + s * (hw / 2 + 320), oy + 1240)
          circles.push({ layer: 'E-LIGHT', cx: ox + wMm / 2 + s * (hw / 2 + 320), cy: oy + 1160, r: 85 })
        }
        texts.push({ layer: 'A-ANNO-TEXT', x: ox + wMm / 2, y: oy + 580, h: 120, text: '意式软包床头 + 吊灯 H=1160', align: 'center' })
      } else if (kind === 'bath') {
        addRect('A-FURN', ox + wMm / 2 - 600, oy + 520, 1200, 320)
        circles.push({ layer: 'A-FURN', cx: ox + wMm / 2, cy: oy + 1420, r: 360 })
        texts.push({ layer: 'A-ANNO-TEXT', x: ox + wMm / 2, y: oy + 1420, h: 110, text: '防雾圆镜 H=1420', align: 'center' })
      } else if (kind === 'kitchen' || kind === 'work') {
        addRect('A-FURN', ox + 200, oy + baseH, Math.min(2600, wMm - 400), 860)
        addRect('A-FURN', ox + 200, oy + 1450, Math.min(2600, wMm - 400), hMm - coveH - 1450)
      }
    }

    // 真实独立家具投影（将贴近该墙 1.25m 内的 project.items 按实测坐标与宽高投影到立面）
    const roomItems = (project.items || []).filter(it => it.room === p.room.id)
    if (roomItems.length) {
      const rb = roomBounds(p.room)
      const [ux, uz] = p.wall.dir
      const [nx, nz] = p.wall.inward
      for (const it of roomItems) {
        const wx = rb.x + it.position[0], wz = rb.z + it.position[2]
        const dx = wx - p.wall.a[0], dz = wz - p.wall.a[1]
        const distIn = dx * nx + dz * nz
        const along = dx * ux + dz * uz
        if (distIn < -0.15 || distIn > 1.25 || along < -0.2 || along > p.wall.length + 0.2) continue
        const [sw, sh, sd] = it.size || [0.9, 0.8, 0.9]
        const [sx, sy, sz] = it.scale || [1, 1, 1]
        const ry = it.rotation?.[1] || 0
        const fw = Math.abs(Math.cos(ry) * ux - Math.sin(ry) * uz) * (sw * sx) + Math.abs(Math.sin(ry) * ux + Math.cos(ry) * uz) * (sd * sz)
        const fWMm = Math.min(wMm - 100, mm(fw) * scaleX)
        const fHMm = Math.min(hMm - coveH - 40, mm(sh * sy))
        const fX = Math.max(ox + 20, Math.min(ox + wMm - fWMm - 20, ox + mm(along) * scaleX - fWMm / 2))
        addRect('A-FURN', fX, oy, fWMm, fHMm)
        const lbl = it.name.length > 8 ? it.name.slice(0, 7) + '…' : it.name
        texts.push({ layer: 'A-FURN', x: fX + fWMm / 2, y: oy + fHMm * 0.5, h: Math.min(115, Math.max(80, fHMm * 0.16)), text: `${lbl} H=${Math.round(sh * sy * 1000)}`, align: 'center' })
      }
    }

    // 墙面水电安装高度点位标记（插座 H=450、开关 H=1300）
    circles.push({ layer: 'E-POWER', cx: ox + Math.min(520, wMm * 0.25), cy: oy + 450, r: 65 })
    texts.push({ layer: 'E-POWER', x: ox + Math.min(520, wMm * 0.25) + 95, y: oy + 450, h: 105, text: '插座 H=450', align: 'left' })
    circles.push({ layer: 'E-LIGHT', cx: ox + Math.min(wMm - 320, Math.max(700, wMm * 0.8)), cy: oy + 1300, r: 65 })
    texts.push({ layer: 'E-LIGHT', x: ox + Math.min(wMm - 320, Math.max(700, wMm * 0.8)) - 95, y: oy + 1300, h: 105, text: '开关 H=1300', align: 'center' })

    // 左侧竖向毫米高度标尺 + 底部宽度标尺 + 立面图名
    const dxL = ox - 420
    addLine('A-DIMS', dxL, oy, dxL, oy + hMm)
    for (const yTick of [0, 450, 1300, hMm - coveH, hMm]) {
      addLine('A-DIMS', dxL - 90, oy + yTick, dxL + 90, oy + yTick)
    }
    texts.push({ layer: 'A-DIMS', x: dxL - 120, y: oy + hMm / 2, h: 135, text: `净高 ${Math.round(hMm)}`, rot: 90, align: 'center' })
    addLine('A-DIMS', ox, oy - 320, ox + wMm, oy - 320)
    addLine('A-DIMS', ox, oy - 420, ox, oy - 220)
    addLine('A-DIMS', ox + wMm, oy - 420, ox + wMm, oy - 220)
    texts.push({ layer: 'A-DIMS', x: ox + wMm / 2, y: oy - 470, h: 145, text: `立面 ${code}-${code} · ${p.room.name}（${dirLabel(p.wall)} · 宽 ${Math.round(mm(p.wall.length))}mm）`, align: 'center' })
  })

  const padL = 1200, padR = 1200, padB = 2200, padT = 1600
  const frameX = -padL, frameY = -padB
  const frameW = Math.max(9000, contentW + padL + padR)
  const frameH = Math.max(6000, contentH + padB + padT)
  addRect('A-TITLE', frameX, frameY, frameW, frameH)
  addRect('A-TITLE', frameX + 180, frameY + 180, frameW - 360, frameH - 360)

  const lv = roomLevel(floorRooms[0])
  const titleSheet = `${formatLevel(lv)} ${SHEET_LABELS.elevation}`
  const tbW = Math.min(frameW - 500, 7200), tbH = 1100
  const tbX = frameX + frameW - 180 - tbW, tbY = frameY + 180
  addRect('A-TITLE', tbX, tbY, tbW, tbH)
  addLine('A-TITLE', tbX, tbY + 550, tbX + tbW, tbY + 550)
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 820, h: 200, text: `项目：${project.title || 'Room Canvas'}`, align: 'left' })
  texts.push({ layer: 'A-TITLE', x: tbX + 180, y: tbY + 270, h: 190, text: `图名：${titleSheet}（比例 1:${options.paperScale || 50} · 单位 mm）`, align: 'left' })

  return {
    title: titleSheet,
    level: lv,
    sheetKind: 'elevation',
    bounds: { x: frameX, y: frameY, w: frameW, h: frameH },
    lines, arcs, circles, texts
  }
}

/** 生成汇总施工明细与配电箱系统总表（房间面积表 + 门窗表 + 配电箱空开/线径/负荷表），附加在多图合集底部。 */
function buildScheduleSheet(project, options = {}) {
  const sched = collectCadSchedules(project, { level: options.level ?? null })
  const brk = sched.breakerSchedule
  const lines = []
  const texts = []
  const w = 18500
  const rowH = 380
  const totalRows = 6 + sched.rooms.length + Math.max(1, sched.openings.length) + Math.min(30, brk.rows.length) + 6
  const h = Math.max(5800, totalRows * rowH + 1800)

  const addLine = (x1, y1, x2, y2) => lines.push({ layer: 'A-TITLE', x1, y1, x2, y2 })
  const addRect = (x, y, rw, rh) => {
    addLine(x, y, x + rw, y); addLine(x + rw, y, x + rw, y + rh)
    addLine(x + rw, y + rh, x, y + rh); addLine(x, y + rh, x, y)
  }

  addRect(0, 0, w, h)
  addRect(180, 180, w - 360, h - 360)
  let y = h - 680
  texts.push({ layer: 'A-TITLE', x: w / 2, y, h: 300, text: `${project.title || 'Room Canvas'} · 全屋建筑与配电箱水电施工明细总表（总面积 ${sched.totalArea} m²）`, align: 'center' })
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

  // 3. 配电箱系统与给排水管路明细表
  y -= 240
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 210, text: `三、配电箱系统回路、线径空开与给排水明细（装机 ${brk.totalInstalledKw}kW · 计算负荷 ${brk.demandKw}kW · 推荐：${brk.recommendedMain}）`, align: 'left' })
  y -= 320
  addLine(460, y + 140, w - 460, y + 140)
  texts.push({ layer: 'A-TITLE', x: 520, y, h: 150, text: '编号     回路名称                          线缆/管径规格              空开/阀门配置          负荷      估长', align: 'left' })
  y -= 280
  for (const m of brk.rows.slice(0, 30)) {
    const kwStr = m.powerKw > 0 ? `${m.powerKw}kW` : '-'
    const row = `${m.code.padEnd(7)}  ${m.name.slice(0, 18).padEnd(20)}  ${m.wire.slice(0, 22).padEnd(24)}  ${m.breaker.slice(0, 18).padEnd(20)}  ${kwStr.padEnd(7)}  ${m.lengthM}m`
    texts.push({ layer: MEP_META[m.kind]?.layer || 'A-ANNO-TEXT', x: 520, y, h: 140, text: row, align: 'left' })
    y -= rowH
  }

  return {
    title: '施工明细与配电箱系统总表',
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

  const kinds = sheetMode === 'all'
    ? (options.baseline?.rooms?.length ? ['demolition', 'arch', 'furn', 'ceiling', 'switch', 'mep', 'elevation'] : ['arch', 'furn', 'ceiling', 'switch', 'mep', 'elevation'])
    : [sheetMode]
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
      if (a.dash) pair(6, 'DASHED')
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
      pair(1, encodeDxfText(t.text))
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
        bg: '#0d2847', 'A-WALL': '#ffffff', 'A-WALL-IN': '#b9d6f2', 'A-DEMO': '#ff6b6b', 'A-NEW-WALL': '#ffd166',
        'A-DOOR': '#7be3a6', 'A-WIND': '#74d7f7',
        'A-FURN': '#8fb3d4', 'A-CEIL': '#d0a8ff', 'A-CEIL-COVE': '#6be6ff', 'A-ELEV': '#ffffff',
        'A-GRID': '#5d84ab', 'A-DIMS': '#ffe07d', 'A-ANNO-TEXT': '#f4f8fc', 'A-TITLE': '#d7e8f7',
        'M-WATER': MEP_META.water.colorBlue, 'M-DRAIN': '#4fd1c5', 'E-POWER': MEP_META.power.colorBlue,
        'E-LIGHT': MEP_META.light.colorBlue, 'E-SW-LINK': '#ff7d70', 'E-NET': MEP_META.network.colorBlue
      }
    : {
        bg: '#ffffff', 'A-WALL': '#18221e', 'A-WALL-IN': '#586660', 'A-DEMO': '#d63031', 'A-NEW-WALL': '#d97706',
        'A-DOOR': '#1f7a52', 'A-WIND': '#247199',
        'A-FURN': '#8a6b48', 'A-CEIL': '#6b4fa3', 'A-CEIL-COVE': '#0b84a5', 'A-ELEV': '#18221e',
        'A-GRID': '#94a3b8', 'A-DIMS': '#8a5a10', 'A-ANNO-TEXT': '#1e293b', 'A-TITLE': '#1e293b',
        'M-WATER': MEP_META.water.colorLight, 'M-DRAIN': '#00897b', 'E-POWER': MEP_META.power.colorLight,
        'E-LIGHT': MEP_META.light.colorLight, 'E-SW-LINK': '#d9483b', 'E-NET': MEP_META.network.colorLight
      }

  const strokeWidth = layer => {
    if (layer === 'A-WALL' || layer === 'A-ELEV') return 32
    if (layer === 'A-TITLE') return 26
    if (layer.startsWith('M-') || layer.startsWith('E-')) return 28
    if (layer === 'A-DOOR' || layer === 'A-WIND' || layer === 'A-CEIL' || layer === 'A-CEIL-COVE') return 22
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

/** 导出主材面积、门窗统计与水电管线/空开工程量清单（UTF-8 BOM CSV，Excel 直接打开不乱码）。 */
export function generateBoqCsv(project, { level = null } = {}) {
  const sched = collectCadSchedules(project, { level })
  const allRooms = project?.rooms || []
  const rooms = level == null ? allRooms : allRooms.filter(r => roomLevel(r) === level)
  const matName = id => (project?.materials || []).find(m => m.id === id)?.name || id
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"'
  const lines = []
  const row = (...cols) => lines.push(cols.map(esc).join(','))

  row('Room Canvas 工程量与主材预算明细表 (BOQ)', project?.title || '', '导出日期', new Date().toISOString().slice(0, 10))
  row('')
  row('一、房间硬装主材工程量（含 5% 地面/墙面施工损耗参考）')
  row('楼层', '房间名称', '地面材质', '地面净面积(m²)', '含5%损耗(m²)', '墙面材质', '墙面扣洞净面积(m²)', '踢脚线周长(m)', '吊顶面积(m²)')
  let sumFloor = 0, sumWall = 0, sumBase = 0, sumCeil = 0
  const accentRows = []
  for (const r of rooms) {
    const floorA = round2(roomArea(r))
    const walls = roomWalls(r)
    let mainWallNet = 0
    for (const w of walls) {
      const wOps = (r.openings || []).filter(o => o.wall === w.index)
      const opA = wOps.reduce((s, o) => s + o.width * o.height, 0)
      const wNet = round2(Math.max(0, w.length * r.height - opA))
      const wfId = r.wallFinishes?.[String(w.index)]
      if (wfId) {
        accentRows.push({ level: formatLevel(roomLevel(r)), room: r.name, wallNo: `第${w.index + 1}面背景墙`, mat: matName(wfId), area: wNet })
      } else {
        mainWallNet += wNet
      }
    }
    const perim = walls.reduce((s, w) => s + w.length, 0)
    const doorW = (r.openings || []).filter(o => o.kind !== 'window').reduce((s, o) => s + o.width, 0)
    const wallNet = round2(mainWallNet)
    const baseLen = round2(Math.max(0, perim - doorW))
    const isOut = ['courtyard', 'terrace'].includes(r.kind)
    const ceilA = isOut ? 0 : floorA
    sumFloor += floorA; sumWall += wallNet; sumBase += baseLen; sumCeil += ceilA
    row(formatLevel(roomLevel(r)), r.name, matName(r.finishes?.floor), floorA, round2(floorA * 1.05), matName(r.finishes?.wall), wallNet, isOut ? 0 : baseLen, ceilA)
  }
  row('合计', `${rooms.length} 间`, '', round2(sumFloor), round2(sumFloor * 1.05), '', round2(sumWall), round2(sumBase), round2(sumCeil))

  if (accentRows.length) {
    row('')
    row('一（附）、单面特色背景墙 / 护墙板独立主材面积')
    row('楼层', '房间名称', '墙面位置', '背景墙材质', '净面积(m²)', '含5%损耗(m²)')
    for (const a of accentRows) row(a.level, a.room, a.wallNo, a.mat, a.area, round2(a.area * 1.05))
  }

  row('')
  row('二、门窗洞口采购统计表')
  row('编号', '类型', '宽(mm)', '高(mm)', '窗台高(mm)', '数量(樘)', '所在位置')
  for (const o of sched.openings) row(o.code, o.kindLabel, o.widthMm, o.heightMm, o.sillMm, o.count, o.rooms)

  row('')
  row('三、给排水与强弱电管线/配电箱工程量清单（含 10% 走线余量）')
  row('回路编号', '回路名称', '专业', '线缆/管径规格', '穿管/保护', '空开/阀门配置', '负荷(kW)', '净长(m)', '含10%余量(m)')
  for (const b of sched.breakerSchedule.rows) {
    row(b.code, b.name, MEP_META[b.kind]?.label || b.kind, b.wire, b.conduit, b.breaker, b.powerKw, b.lengthM, round2(b.lengthM * 1.1))
  }
  row('配电箱总计', sched.breakerSchedule.recommendedMain, '', '', '', '', `装机${sched.breakerSchedule.totalInstalledKw}kW / 计算${sched.breakerSchedule.demandKw}kW`, '', '')

  // 四、水电点位与排水辅材开料统计（底盒/开关/插座/地漏/角阀/DN110排污）
  const routes = getEffectiveRoutes(project)
  let swCount = 0, sockCount = 0, valveCount = 0, apCount = 0
  for (const rt of routes) {
    const pts = rt.points || []
    for (let i = 0; i < pts.length - 1; i++) {
      const hD = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2])
      const vD = Math.abs(pts[i + 1][1] - pts[i][1])
      if (hD <= 0.02 && vD > 0.15 && vD <= 1.8) {
        if (rt.kind === 'light') swCount++
        else if (rt.kind === 'power') sockCount++
        else if (rt.kind === 'water') valveCount++
        else if (rt.kind === 'network') apCount++
      }
    }
  }
  const bathCnt = rooms.filter(r => r.kind === 'bath').length
  const kitCnt = rooms.filter(r => r.kind === 'kitchen' || r.kind === 'open_hall').length
  const utilCnt = rooms.filter(r => /家政|洗衣/.test(r.name)).length
  const drainFloorCnt = bathCnt * 2 + utilCnt
  const box86Cnt = Math.max(rooms.length * 2, Math.ceil((swCount + sockCount + apCount) * 0.5))
  row('')
  row('四、水电点位与排水辅材开料估算（施工采购参考）')
  row('材料名称', '规格/说明', '估算数量', '单位')
  row('86 型暗装接线底盒', '阻燃 PVC 深化底盒', box86Cnt, '个')
  row('照明开关面板（单/双/三控）', '含卧室床头双控', Math.max(rooms.length, Math.ceil(swCount * 0.5)), '个')
  row('五孔/大功率/防水插座面板', '含厨卫防溅盒', Math.max(rooms.length * 2, Math.ceil(sockCount * 0.5)), '个')
  row('冷热水三角阀与内丝弯头', '全铜防爆角阀', Math.max((bathCnt * 4 + kitCnt * 3), Math.ceil(valveCount * 0.5)), '套')
  row('全铜防臭深水封地漏', 'DN50 干区/湿区/洗衣机', drainFloorCnt, '个')
  row('DN110 静音排污管 / DN50 排水管', '含存水弯与 1.5% 坡度配件', round2(bathCnt * 4.5 + kitCnt * 2.5), '米')

  // 五、软装家具采购清单 (FF&E Schedule)
  const roomIds = new Set(rooms.map(r => r.id))
  const roomMap = new Map(rooms.map(r => [r.id, r]))
  const furnItems = (project.items || []).filter(it => roomIds.has(it.room))
  if (furnItems.length) {
    row('')
    row('五、软装家具与 3D 模型采购清单 (FF&E Schedule)')
    row('楼层', '所在房间', '家具名称', '宽 W(m)', '深 D(m)', '高 H(m)', '来源/资产')
    for (const it of furnItems) {
      const rm = roomMap.get(it.room)
      const [sw, sh, sd] = it.size || [0.9, 0.8, 0.9]
      const [sx, sy, sz] = it.scale || [1, 1, 1]
      row(formatLevel(roomLevel(rm)), rm?.name || it.room, it.name, round2(sw * sx), round2(sd * sz), round2(sh * sy), it.asset || it.source || 'procedural')
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
