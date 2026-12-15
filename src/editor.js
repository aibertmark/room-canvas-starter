import {
  EPS, contourBounds, isSimplePolygon, polygonsOverlap, roomArea,
  roomContour, roomElevation, roomLevel, roomsVerticallyOverlap, roomWalls, signedArea
} from './geometry.js'
import { generateArchitecturalMep } from './mep.js'

const roomKinds = [
  ['empty', '空房间（待布置）'],
  ['open_hall', '开放式客餐厨大厅'],
  ['lounge', '会客 / 客厅'],
  ['dining', '餐厅 / 水吧'],
  ['kitchen', '开放厨房 / 中岛'],
  ['sleep', '卧室 / 主卧套房'],
  ['work', '书房 / 休闲厅'],
  ['bath', '卫浴 / 主卫'],
  ['stair', '弧梯 / 电梯厅'],
  ['courtyard', '庭院（无顶棚）'],
  ['terrace', '露台（玻璃护栏）']
]

const openingPresets = {
  door: { width: 0.9, height: 2.1, sill: 0, swing: 'in', label: '门' },
  window: { width: 1.8, height: 1.5, sill: 0.85, label: '窗' },
  archway: { width: 1.4, height: 2.2, sill: 0, label: '门洞' }
}

function el(tag, text = '', cls = '') {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}

function btn(text, fn, cls = '') {
  const b = el('button', text, cls)
  b.type = 'button'
  b.addEventListener('click', fn)
  return b
}

function safeAssetFilename(rawName) {
  const match = /\.([a-z0-9]+)$/i.exec(rawName || '')
  const ext = match ? match[1].toLowerCase() : ''
  if (!['png', 'jpg', 'jpeg', 'webp', 'pdf', 'dxf'].includes(ext)) return null
  const stem = (rawName || '').slice(0, -ext.length - 1)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 48)
  const suffix = String(Date.now()).slice(-6)
  return (stem ? stem + '_' + suffix : 'plan_' + suffix) + '.' + ext
}

function nextId(prefix, existing) {
  const used = new Set(existing.map(x => x.id))
  let n = existing.length + 1
  while (used.has(prefix + '_' + n)) n++
  return prefix + '_' + n
}

function defaultFinishes(materials) {
  const pick = surface => materials.find(m => m.surface === surface)?.id
  return { floor: pick('floor'), wall: pick('wall'), wood: pick('wood') }
}

function readImageSize(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => reject(new Error('无法读取底图像素尺寸'))
    img.src = url
  })
}

export function createEditor({ getProject, getRoom, setRoom, getLevel = () => 1, onMutate, onSave, notify }) {
  let mode = 'select' // 'select' | 'calibrate' | 'draw' | 'door' | 'window' | 'archway'
  let calibPoints = []
  let draftPoints = []
  let pendingDxf = null
  let dirty = false
  let hideRooms = false
  let previousSnapshot = null
  let analyzing = false
  let auditReport = null
  let visionCfg = null

  async function loadVisionConfig() {
    try {
      const res = await fetch('/api/render/config')
      if (res.ok) visionCfg = (await res.json()).config || {}
    } catch { /* ignore */ }
  }
  loadVisionConfig()

  function markDirty() {
    dirty = true
    onMutate()
  }

  function setMode(next) {
    mode = next
    if (next !== 'calibrate') calibPoints = []
    if (next !== 'draw') draftPoints = []
    onMutate()
  }

  function finishPolygon() {
    const project = getProject()
    if (draftPoints.length < 3) return notify('多边形房间至少需要 3 个顶点。')
    if (!isSimplePolygon(draftPoints, EPS)) return notify('轮廓存在自交或重复边，请调整顶点。')
    const box = contourBounds(draftPoints)
    if (box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100) {
      return notify('房间包围盒尺寸须在 0.5 至 100 米之间。')
    }
    if (Math.abs(signedArea(draftPoints)) < 0.25) return notify('房间面积过小（至少 0.25 m²）。')
    const activeLevel = getLevel() ?? 1
    const sameLevelRoom = project.rooms.find(r => roomLevel(r) === activeLevel)
    const defaultElev = sameLevelRoom
      ? roomElevation(sameLevelRoom)
      : (activeLevel > 1 ? Number(((activeLevel - 1) * 3.0).toFixed(2)) : activeLevel < 0 ? Number((activeLevel * 3.0).toFixed(2)) : 0)
    const draftMeta = { level: activeLevel, elevation: defaultElev, height: 2.8 }
    for (const existing of project.rooms) {
      if (roomsVerticallyOverlap(draftMeta, existing, EPS) && polygonsOverlap(draftPoints, roomContour(existing), EPS)) {
        return notify('新房间与同高度层的「' + existing.name + '」存在重叠，请贴边绘制或切换楼层。')
      }
    }
    project.version = 2
    const id = nextId('room', project.rooms)
    const room = {
      id,
      name: '新房间 ' + (project.rooms.length + 1),
      kind: 'empty',
      level: activeLevel,
      elevation: defaultElev,
      height: 2.8,
      contour: draftPoints.map(p => [Number(p[0].toFixed(3)), Number(p[1].toFixed(3))]),
      finishes: defaultFinishes(project.materials),
      openings: []
    }
    project.rooms.push(room)
    draftPoints = []
    hideRooms = false
    mode = 'select'
    dirty = true
    setRoom(id)
    notify('已添加「' + room.name + '」，可继续加门窗或保存项目。')
    onMutate({ rebuildScene: true })
  }

  function placeOpening(roomId, wallIndex, clickOffset) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room) return
    const wall = roomWalls(room)[wallIndex]
    if (!wall) return
    const preset = openingPresets[mode]
    if (!preset) return
    const width = Math.min(preset.width, Math.max(0.2, Number((wall.length - 0.1).toFixed(2))))
    if (width < 0.2 || wall.length < 0.25) return notify('该墙段过短，无法放置' + preset.label + '。')
    const height = Math.min(preset.height, Number((room.height - preset.sill - 0.05).toFixed(2)))
    if (height < 0.2) return notify('层高不足，无法放置该开口。')
    const rawOffset = Math.max(0, Math.min(wall.length - width, clickOffset - width / 2))
    const offset = Number(rawOffset.toFixed(2))
    const openings = room.openings || []
    for (const prev of openings) {
      if (prev.wall === wallIndex && offset < prev.offset + prev.width - EPS && prev.offset < offset + width - EPS) {
        return notify('该位置与现有开口重叠，请点墙段空白处。')
      }
    }
    project.version = 2
    room.openings = openings
    const item = {
      id: nextId(mode, openings),
      kind: mode,
      wall: wallIndex,
      offset,
      width,
      height
    }
    if (preset.sill > 0) item.sill = preset.sill
    if (preset.swing) item.swing = preset.swing
    openings.push(item)
    dirty = true
    setRoom(room.id)
    notify('已在「' + room.name + '」添加' + preset.label + '。')
    onMutate({ rebuildScene: true })
  }

  function moveVertex(roomId, vertexIndex, wx, wz) {
    const project = getProject()
    const room = project.rooms.find(r => r.id === roomId)
    if (!room) return
    const nextContour = roomContour(room).map((pt, i) => i === vertexIndex ? [wx, wz] : [...pt])
    if (!isSimplePolygon(nextContour, EPS)) return notify('拖动会导致墙体自交，已撤销。')
    const box = contourBounds(nextContour)
    if (box.width < 0.5 || box.depth < 0.5 || box.width > 100 || box.depth > 100 || Math.abs(signedArea(nextContour)) < 0.25) {
      return notify('房间尺寸超出允许范围，已撤销。')
    }
    for (const other of project.rooms) {
      if (other.id !== room.id && roomsVerticallyOverlap(room, other, EPS) && polygonsOverlap(nextContour, roomContour(other), EPS)) {
        return notify('拖动后与「' + other.name + '」重叠，已撤销。')
      }
    }
    // 若修改墙长导致开口越界，自动拒绝并提示
    const nextWalls = roomWalls({ ...room, contour: nextContour })
    for (const o of room.openings || []) {
      if (o.offset + o.width > nextWalls[o.wall].length + EPS) {
        return notify('拖动后墙段短于已有门窗，请先调整或删除该墙开口。')
      }
    }
    project.version = 2
    room.contour = nextContour
    delete room.x; delete room.z; delete room.width; delete room.depth
    dirty = true
    notify('已更新角点坐标。')
    onMutate({ rebuildScene: true })
  }

  async function uploadFile(file) {
    const safeName = safeAssetFilename(file.name)
    if (!safeName) return notify('仅支持 PNG、JPG、WebP、PDF 或 DXF 平面图文件。')
    notify('正在上传平面图…')
    try {
      const res = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'X-Asset-Name': safeName, 'Content-Type': file.type || 'application/octet-stream' },
        body: await file.arrayBuffer()
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '上传失败。')
      const project = getProject()
      project.version = 2
      if (/\.dxf$/i.test(safeName)) {
        pendingDxf = { file: safeName, ...data.dxf }
        project.floorplan = { file: safeName, pixelsPerMeter: 100, origin: [0, 0] }
        dirty = true
        notify('DXF 解析完成：检测到 ' + (data.dxf?.rooms?.length || 0) + ' 个封闭空间。')
        onMutate()
        return
      }
      if (/\.pdf$/i.test(safeName)) {
        pendingDxf = null
        project.floorplan = { file: safeName, pixelsPerMeter: 100, origin: [0, 0] }
        dirty = true
        notify('PDF 图纸已上传至 private/assets/' + safeName + '，可复制 AI 识图任务提取户型。')
        onMutate()
        return
      }
      const dims = await readImageSize(data.url)
      pendingDxf = null
      if (project.rooms.length) {
        previousSnapshot = structuredClone({
          title: project.title,
          rooms: project.rooms,
          routes: project.routes,
          items: project.items,
          cameras: project.cameras
        })
      }
      project.rooms = []
      project.routes = []
      if (project.items) project.items = []
      if (project.cameras) project.cameras = []
      project.floorplan = {
        file: safeName,
        pixelsPerMeter: Math.max(10, Math.round(dims.width / 10)),
        origin: [0, 0],
        opacity: 0.92,
        widthPx: dims.width,
        heightPx: dims.height
      }
      hideRooms = false
      dirty = true
      mode = 'calibrate'
      calibPoints = []
      setRoom(null)
      notify('已自动清空旧户型并替换为新平面图！先点两点校准比例尺，或直接点「画房间」/ 复制 AI 识图指令建模。')
      onMutate({ rebuildScene: true })
    } catch (err) {
      notify(err.message || '上传平面图失败。')
    }
  }

  function importDxfRooms(replaceAll) {
    if (!pendingDxf?.rooms?.length) return
    const project = getProject()
    project.version = 2
    const targetRooms = replaceAll ? [] : [...project.rooms]
    let added = 0
    for (const candidate of pendingDxf.rooms) {
      if (targetRooms.some(r => polygonsOverlap(candidate.contour, roomContour(r), EPS))) continue
      targetRooms.push({
        id: nextId('dxf', targetRooms),
        name: candidate.name,
        kind: 'empty',
        height: 2.8,
        contour: candidate.contour,
        finishes: defaultFinishes(project.materials),
        openings: []
      })
      added++
    }
    if (!added) return notify('没有可导入的新房间（均与现有空间重叠）。')
    project.rooms = targetRooms
    if (replaceAll && project.items) project.items = []
    project.routes = generateArchitecturalMep(project)
    dirty = true
    setRoom(targetRooms[0]?.id || null)
    notify(`已从 DXF 导入 ${added} 个房间，并自动生成 ${project.routes.length} 条水电走线方案。`)
    onMutate({ rebuildScene: true })
  }

  function buildAiPrompt() {
    const project = getProject()
    const fp = project.floorplan
    const fileLine = fp ? `private/assets/${fp.file}` : '（请先上传平面图文件到 private/assets/）'
    const scaleLine = fp?.pixelsPerMeter
      ? `当前已校准比例尺：${fp.pixelsPerMeter} px/m，底图原点：[${(fp.origin || [0, 0]).join(', ')}] m`
      : '尚未校准比例尺，请先核对图中已知尺寸并换算为米'
    return [
      `请阅读本地平面图 ${fileLine} 和 docs/DATA.md（Schema v2）。`,
      `${scaleLine}。`,
      '1. 先列明图中可确认的房间名称、尺寸（米）、多边形角点与门窗开口，无法确认的部分请向我提问，不要猜测。',
      '2. 将确认后的多边形房间（contour）与门窗（openings）写入 private/project.json（version: 2），保留当前 floorplan 与 materials 配置。',
      '3. 运行 npm run check 校验无误后提醒我刷新查看 2D/3D 效果。'
    ].join('\n')
  }

  async function runVisionAnalyze() {
    const project = getProject()
    const fp = project.floorplan
    if (!fp?.file) return notify('请先上传一张平面图。')
    if (analyzing) return
    analyzing = true
    notify('正在调用多模态视觉模型自动识别尺寸、房间与门窗…', true)
    onMutate()
    try {
      const res = await fetch('/api/floorplan/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: fp.file })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '自动识图失败。')
      auditReport = data
      if (data.rooms?.length) {
        if (project.rooms.length && !previousSnapshot) {
          previousSnapshot = structuredClone({
            title: project.title, rooms: project.rooms, routes: project.routes,
            items: project.items, cameras: project.cameras
          })
        }
        project.version = 2
        project.rooms = data.rooms
        project.routes = generateArchitecturalMep(project)
        if (data.pixelsPerMeter) fp.pixelsPerMeter = data.pixelsPerMeter
        hideRooms = false
        dirty = true
        setRoom(data.rooms[0]?.id || null)
      }
      const warnCount = (data.summary?.errorCount || 0) + (data.summary?.warningCount || 0)
      notify(warnCount
        ? `已识别 ${data.rooms?.length || 0} 个房间，发现 ${warnCount} 处尺寸异常，请在右侧核对并修改！`
        : `自动识图完成：识别 ${data.rooms?.length || 0} 个房间，尺寸核验通过。`)
      onMutate({ rebuildScene: true })
    } catch (err) {
      notify(err.message || '自动识图失败。')
    } finally {
      analyzing = false
      onMutate()
    }
  }

  async function runDimensionAudit() {
    const project = getProject()
    if (!project.rooms.length) return notify('当前还没有房间可核验。')
    try {
      const res = await fetch('/api/floorplan/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rooms: project.rooms,
          annotations: auditReport?.annotations || [],
          materials: project.materials
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || '尺寸核验失败。')
      auditReport = { ...(auditReport || {}), ...data }
      const issues = (data.summary?.errorCount || 0) + (data.summary?.warningCount || 0)
      notify(issues ? `尺寸核验完成：发现 ${issues} 处异常，已在图中橙色标出，请人工修改。` : '尺寸核验通过，未发现重叠或明显异常。')
      onMutate()
    } catch (err) {
      notify(err.message || '尺寸核验失败。')
    }
  }

  function getPlanState() {
    return {
      mode,
      calibPoints,
      draftPoints,
      hideRooms,
      flaggedRoomIds: (auditReport?.warnings || [])
        .filter(w => w.roomId && (w.severity === 'error' || w.severity === 'warning'))
        .map(w => w.roomId),
      onCalibPoint(wx, wz) {
        if (calibPoints.length >= 2) calibPoints = []
        calibPoints.push([wx, wz])
        if (calibPoints.length === 1) notify('已选起点 A，请点击已知尺寸的另一端 B。')
        else notify('已选 A、B 两点，请在右侧输入真实米数并应用比例尺。')
        onMutate()
      },
      onDrawPoint(wx, wz, close) {
        if (close) return finishPolygon()
        draftPoints.push([wx, wz])
        notify('已标第 ' + draftPoints.length + ' 个顶点' + (draftPoints.length >= 3 ? '（点橙色起点或点「闭合生成房间」完成）' : ''))
        onMutate()
      },
      onPlaceOpening: placeOpening,
      onMoveVertex: moveVertex
    }
  }

  function renderPanel(panel) {
    const project = getProject()
    const fp = project.floorplan

    // 一、工具切换条
    panel.append(el('h3', '2D 绘图与门窗'))
    const toolRow = el('div', '', 'edit-tools')
    const modes = [
      ['select', '选择/拖点'],
      ['draw', '画房间'],
      ['door', '加门'],
      ['window', '加窗'],
      ['archway', '加门洞']
    ]
    for (const [id, label] of modes) {
      const b = btn(label, () => setMode(id))
      b.setAttribute('aria-pressed', String(mode === id))
      toolRow.append(b)
    }
    panel.append(toolRow)

    if (mode === 'draw') {
      const box = el('section', '', 'detail')
      box.append(el('p', '在左侧平面图依次点击房间角点（自动吸附 0.05m 与已有墙角），已标 ' + draftPoints.length + ' 点。'))
      const row = el('div', '', 'edit-row')
      const closeBtn = btn('闭合生成房间', finishPolygon, 'primary')
      closeBtn.disabled = draftPoints.length < 3
      row.append(
        btn('撤销一点', () => { draftPoints.pop(); onMutate() }, 'muted'),
        btn('取消', () => setMode('select'), 'muted')
      )
      box.append(closeBtn, row)
      panel.append(box)
    } else if (['door', 'window', 'archway'].includes(mode)) {
      panel.append(el('p', '点击平面图上的任意墙段即可放置' + openingPresets[mode].label + '。'))
    }

    // 二、底图导入与比例尺校准
    panel.append(el('h3', '平面底图与比例尺'))
    const fileInput = el('input')
    fileInput.type = 'file'
    fileInput.accept = '.png,.jpg,.jpeg,.webp,.pdf,.dxf'
    fileInput.hidden = true
    fileInput.onchange = () => {
      if (fileInput.files?.[0]) uploadFile(fileInput.files[0])
      fileInput.value = ''
    }
    panel.append(fileInput, btn(fp ? '更换平面图 (PNG/JPG/PDF/DXF)' : '上传平面图 (PNG/JPG/PDF/DXF)', () => fileInput.click(), 'muted full'))

    if (fp) {
      const meta = el('section', '', 'detail')
      meta.append(el('strong', fp.file), el('p', '当前比例尺：' + fp.pixelsPerMeter + ' px/m'))
      if (fp.widthPx && fp.heightPx) {
        const calBtn = btn(mode === 'calibrate' ? '取消校准' : '两点校准比例尺', () => {
          setMode(mode === 'calibrate' ? 'select' : 'calibrate')
          if (mode === 'calibrate') notify('请依次点击底图上一段已知真实长度的两端 A 和 B。')
        }, 'muted full')
        calBtn.setAttribute('aria-pressed', String(mode === 'calibrate'))
        meta.append(calBtn)

        if (mode === 'calibrate' && calibPoints.length === 2) {
          const curDist = Math.hypot(
            calibPoints[1][0] - calibPoints[0][0],
            calibPoints[1][1] - calibPoints[0][1]
          )
          const calForm = el('div', '', 'edit-cal')
          const lenInput = el('input')
          lenInput.type = 'number'
          lenInput.step = '0.01'
          lenInput.min = '0.1'
          lenInput.max = '200'
          lenInput.value = curDist.toFixed(2)
          lenInput.placeholder = '真实长度（米）'
          const apply = btn('应用比例尺', () => {
            const realM = Number(lenInput.value)
            if (!Number.isFinite(realM) || realM <= 0.05 || realM > 200) {
              return notify('请输入 0.05 至 200 米之间的有效真实长度。')
            }
            const pixelDist = curDist * fp.pixelsPerMeter
            const nextPpm = Number((pixelDist / realM).toFixed(2))
            if (nextPpm < 1 || nextPpm > 10000) return notify('换算比例尺超出 1–10000 px/m 范围，请重新点选两点。')
            fp.pixelsPerMeter = nextPpm
            calibPoints = []
            mode = 'select'
            dirty = true
            notify('比例尺已校准为 ' + nextPpm + ' px/m。')
            onMutate()
          }, 'primary')
          calForm.append(el('small', '输入 A—B 真实长度（米）：'), lenInput, apply)
          meta.append(calForm)
        }

        const opLabel = el('small', '底图透明度：' + Math.round((fp.opacity ?? 0.45) * 100) + '%')
        const opRange = el('input')
        opRange.type = 'range'
        opRange.min = '0'
        opRange.max = '1'
        opRange.step = '0.05'
        opRange.value = String(fp.opacity ?? 0.45)
        opRange.oninput = () => {
          fp.opacity = Number(opRange.value)
          opLabel.textContent = '底图透明度：' + Math.round(fp.opacity * 100) + '%'
          dirty = true
          onMutate()
        }
        const hideLabel = el('label', '', 'render-check')
        const hideBox = el('input')
        hideBox.type = 'checkbox'
        hideBox.checked = hideRooms
        hideBox.onchange = () => {
          hideRooms = hideBox.checked
          onMutate()
        }
        hideLabel.append(hideBox, document.createTextNode('仅看新底图（隐藏已有房间层）'))
        meta.append(opLabel, opRange, hideLabel)
      }
      if (previousSnapshot) {
        meta.append(btn('撤销替换（恢复旧房间）', () => {
          project.title = previousSnapshot.title
          project.rooms = previousSnapshot.rooms
          project.routes = previousSnapshot.routes
          if (previousSnapshot.items) project.items = previousSnapshot.items
          if (previousSnapshot.cameras) project.cameras = previousSnapshot.cameras
          previousSnapshot = null
          hideRooms = false
          dirty = true
          notify('已恢复替换前的房间，可叠加在新底图上核对。')
          onMutate({ rebuildScene: true })
        }, 'muted full'))
      }
      if (project.rooms.length) {
        meta.append(btn('清空当前房间', () => {
          previousSnapshot = structuredClone({
            title: project.title,
            rooms: project.rooms,
            routes: project.routes,
            items: project.items,
            cameras: project.cameras
          })
          project.rooms = []
          project.routes = []
          if (project.items) project.items = []
          if (project.cameras) project.cameras = []
          hideRooms = false
          setRoom(null)
          dirty = true
          mode = 'draw'
          notify('已清空当前房间，可直接沿底图描边（画完至少 1 个房间后即可保存）。')
          onMutate({ rebuildScene: true })
        }, 'muted full'))
      }
      meta.append(btn('移除底图引用', () => {
        delete project.floorplan
        pendingDxf = null
        hideRooms = false
        dirty = true
        onMutate()
      }, 'muted'))
      panel.append(meta)
    }

    if (pendingDxf?.rooms?.length) {
      const box = el('section', '', 'detail')
      box.append(
        el('strong', 'DXF 识别到 ' + pendingDxf.rooms.length + ' 个封闭空间（推测单位 ' + pendingDxf.unitGuess + '）'),
        btn('追加导入到当前项目', () => importDxfRooms(false), 'primary'),
        btn('清空旧房间并替换为 DXF 户型', () => importDxfRooms(true), 'muted full')
      )
      panel.append(box)
    }

    // 三、当前选中房间编辑
    const roomId = getRoom()
    const activeRoom = project.rooms.find(r => r.id === roomId)
    if (activeRoom) {
      panel.append(el('h3', '当前房间属性'))
      const form = el('section', '', 'detail edit-form')
      const nameInput = el('input')
      nameInput.value = activeRoom.name
      nameInput.maxLength = 80
      nameInput.onchange = () => {
        const val = nameInput.value.trim()
        if (!val) { nameInput.value = activeRoom.name; return }
        activeRoom.name = val
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const kindSel = el('select')
      for (const [k, label] of roomKinds) kindSel.add(new Option(label, k))
      kindSel.value = activeRoom.kind
      kindSel.onchange = () => {
        activeRoom.kind = kindSel.value
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const hInput = el('input')
      hInput.type = 'number'
      hInput.step = '0.05'
      hInput.min = '1'
      hInput.max = '20'
      hInput.value = String(activeRoom.height)
      hInput.onchange = () => {
        const h = Number(hInput.value)
        if (!Number.isFinite(h) || h < 1 || h > 20) { hInput.value = String(activeRoom.height); return }
        activeRoom.height = h
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const levelInput = el('input')
      levelInput.type = 'number'
      levelInput.step = '1'
      levelInput.min = '-5'
      levelInput.max = '50'
      levelInput.value = String(roomLevel(activeRoom))
      levelInput.onchange = () => {
        const lv = Number(levelInput.value)
        if (!Number.isInteger(lv) || lv === 0 || lv < -5 || lv > 50) {
          levelInput.value = String(roomLevel(activeRoom))
          return notify('楼层须为非 0 整数（如 -1 表示 B1，1 表示 1F，2 表示 2F）。')
        }
        project.version = 2
        activeRoom.level = lv
        dirty = true
        onMutate({ rebuildScene: true })
      }
      const elevInput = el('input')
      elevInput.type = 'number'
      elevInput.step = '0.1'
      elevInput.min = '-30'
      elevInput.max = '200'
      elevInput.value = String(roomElevation(activeRoom))
      elevInput.onchange = () => {
        const ev = Number(elevInput.value)
        if (!Number.isFinite(ev) || ev < -30 || ev > 200) { elevInput.value = String(roomElevation(activeRoom)); return }
        const probe = { ...activeRoom, elevation: ev }
        for (const other of project.rooms) {
          if (other.id !== activeRoom.id && roomsVerticallyOverlap(probe, other, EPS) && polygonsOverlap(roomContour(activeRoom), roomContour(other), EPS)) {
            elevInput.value = String(roomElevation(activeRoom))
            return notify('修改标高后会与「' + other.name + '」空间重叠，已撤销。')
          }
        }
        project.version = 2
        activeRoom.elevation = ev
        dirty = true
        onMutate({ rebuildScene: true })
      }
      form.append(
        el('small', '房间名称（面积 ' + roomArea(activeRoom).toFixed(2) + ' m²）'), nameInput,
        el('small', '用途预设'), kindSel,
        el('small', '所在楼层（如 -1=B1, 1=1F, 2=2F）'), levelInput,
        el('small', '楼层底面标高（米）'), elevInput,
        el('small', '层高（米）'), hInput
      )

      if (activeRoom.openings?.length) {
        form.append(el('small', '墙体开口（' + activeRoom.openings.length + '）'))
        for (const [idx, o] of activeRoom.openings.entries()) {
          const row = el('div', '', 'edit-opening')
          const tag = o.kind === 'door' ? '门' : o.kind === 'window' ? '窗' : '门洞'
          row.append(el('span', `${tag} #${o.wall + 1} · ${o.width}×${o.height}m`))
          if (o.kind === 'door') {
            row.append(btn(o.swing === 'out' ? '外开' : '内开', () => {
              o.swing = o.swing === 'out' ? 'in' : 'out'
              dirty = true
              onMutate({ rebuildScene: true })
            }, 'mini'))
          }
          row.append(btn('删除', () => {
            activeRoom.openings.splice(idx, 1)
            dirty = true
            onMutate({ rebuildScene: true })
          }, 'mini'))
          form.append(row)
        }
      }

      if (project.rooms.length > 1) {
        form.append(btn('删除该房间', () => {
          project.rooms = project.rooms.filter(r => r.id !== activeRoom.id)
          project.routes = project.routes.filter(rt => rt.room !== activeRoom.id)
          if (project.items) project.items = project.items.filter(it => it.room !== activeRoom.id)
          if (project.cameras) project.cameras = project.cameras.filter(c => c.room !== activeRoom.id)
          dirty = true
          setRoom(null)
          notify('已删除房间「' + activeRoom.name + '」。')
          onMutate({ rebuildScene: true })
        }, 'muted full'))
      }
      panel.append(form)
    }

    // 四、AI 识图接入、尺寸异常核验与保存
    panel.append(el('h3', 'AI 自动识图与尺寸核验'))
    if (fp && /\.(?:png|jpe?g|webp)$/i.test(fp.file)) {
      const aiBtn = btn(analyzing ? 'AI 正在识别尺寸与户型…' : 'AI 自动识别平面图并标尺寸', runVisionAnalyze, 'primary')
      aiBtn.disabled = analyzing
      panel.append(aiBtn)
    }
    if (project.rooms.length) {
      panel.append(btn('核验当前全部尺寸与重叠异常', runDimensionAudit, 'muted full'))
    }

    if (auditReport) {
      const box = el('section', '', 'detail')
      const s = auditReport.summary || {}
      box.append(el('strong', `核验结果：${s.roomCount || 0} 房间 · ${s.errorCount || 0} 错误 · ${s.warningCount || 0} 警告`))
      if (auditReport.annotations?.length) {
        const annLine = auditReport.annotations.slice(0, 8)
          .map(a => `${a.label || a.rawText} ${a.valueMeters}m`).join(' · ')
        box.append(el('p', '识别标注：' + annLine))
      }
      for (const w of auditReport.warnings || []) {
        const row = el('div', '', 'audit-item ' + w.severity)
        const tag = w.severity === 'error' ? '需修正' : w.severity === 'warning' ? '请核对' : '提示'
        row.append(el('span', tag, 'badge ' + (w.severity === 'error' ? 'err' : w.severity === 'warning' ? 'warn' : '')), el('p', w.message))
        if (w.roomId) {
          row.append(btn('定位修改', () => {
            hideRooms = false
            mode = 'select'
            setRoom(w.roomId)
            onMutate()
          }, 'mini'))
        }
        box.append(row)
      }
      if (!(auditReport.warnings || []).length) {
        box.append(el('p', '所有房间尺寸、面积与门窗开口均已通过一致性校验。'))
      }
      panel.append(box)
    }

    const cfgDetails = el('details', '', 'vision-cfg')
    cfgDetails.append(el('summary', '配置自动识图 API Key（Gemini / OpenAI）' + (visionCfg?.hasVisionApiKey ? ' · 已配置' : '')))
    const cfgBox = el('div', '', 'edit-form')
    const provSel = el('select')
    provSel.add(new Option('Gemini Vision API（推荐）', 'gemini'))
    provSel.add(new Option('OpenAI 兼容 Vision API', 'openai'))
    provSel.value = visionCfg?.visionProvider || 'gemini'
    const keyIn = el('input')
    keyIn.type = 'password'
    keyIn.placeholder = visionCfg?.hasVisionApiKey ? '已保存 API Key（留空保持不变）' : '填写 GEMINI_API_KEY 或 OpenAI Key'
    const modelIn = el('input')
    modelIn.placeholder = provSel.value === 'openai' ? 'gpt-4o' : 'gemini-2.5-flash'
    modelIn.value = visionCfg?.visionModel || ''
    provSel.onchange = () => { modelIn.placeholder = provSel.value === 'openai' ? 'gpt-4o' : 'gemini-2.5-flash' }
    cfgBox.append(
      el('small', '视觉模型接口'), provSel,
      el('small', 'API Key（仅存本地 private/cloud-config.json）'), keyIn,
      el('small', '模型名（可选）'), modelIn,
      btn('保存识图配置', async () => {
        try {
          const res = await fetch('/api/render/config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              visionProvider: provSel.value,
              visionApiKey: keyIn.value,
              visionModel: modelIn.value
            })
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error || '保存失败。')
          visionCfg = data.config
          notify('识图 API 配置已保存，点击上方「AI 自动识别平面图并标尺寸」即可使用。')
          onMutate()
        } catch (err) {
          notify(err.message || '保存配置失败。')
        }
      }, 'muted full')
    )
    cfgDetails.append(cfgBox)
    panel.append(cfgDetails)

    const copyAi = btn('复制 AI 识图任务指令（免 Key 给对话助手）', async () => {
      const prompt = buildAiPrompt()
      try {
        await navigator.clipboard.writeText(prompt)
        notify('已复制 AI 识图指令，可直接粘贴给 Antigravity / Codex / Claude。')
      } catch {
        notify('浏览器未授予剪贴板权限，请手动复制下方指令。')
      }
    }, 'muted full')
    const saveBtn = btn(dirty ? '保存到本地项目 *' : '保存到本地项目', async () => {
      const ok = await onSave()
      if (ok) {
        dirty = false
        onMutate()
      }
    }, 'primary')
    panel.append(copyAi, saveBtn, el('p', '保存后会写入 private/project.json 并自动备份，切到「3D 实景」即可实时查看。'))
  }

  return {
    getPlanState,
    renderPanel,
    reset() {
      mode = 'select'
      calibPoints = []
      draftPoints = []
    },
    isBusy() {
      return mode !== 'select'
    },
    cancelActive() {
      setMode('select')
    }
  }
}
