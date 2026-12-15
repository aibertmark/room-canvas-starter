import { createEditor } from './editor.js'
import { roomArea, roomBounds } from './geometry.js'
import { drawPlan } from './plan.js'
import { createScene } from './scene.js'

const $ = selector => document.querySelector(selector)
const all = selector => document.querySelectorAll(selector)
const surfaces = { floor: '地面', wall: '墙面', wood: '木饰面' }
const kinds = { water: '给水', power: '强电', light: '照明', network: '弱电' }
const motion = matchMedia('(prefers-reduced-motion: reduce)')

function el(tag, text = '', cls = '') {
  const item = document.createElement(tag)
  item.textContent = text
  if (cls) item.className = cls
  return item
}
function button(text, fn, cls) {
  const b = el('button', text, cls)
  b.addEventListener('click', fn)
  return b
}
function pressed(item, value) {
  item.setAttribute('aria-pressed', String(value))
}
let notifyTimer = 0
function notify(text, persist = false) {
  clearTimeout(notifyTimer)
  $('#status').textContent = text
  $('#status').hidden = !text
  if (text && !persist) notifyTimer = setTimeout(() => { $('#status').hidden = true }, 3200)
}
function download(project) {
  const a = el('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }))
  a.download = 'project.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function start({ project, source }) {
  const panel = $('#panel')
  const getRoom = id => project.rooms.find(r => r.id === id)
  let base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
  const plans = { A: structuredClone(base), B: structuredClone(base) }
  let mode = 'real', room = null, route = null, tool = '', scheme = 'A'
  let lighting = 'day', surface = 'wood', scope = '', reduced = false
  let scene, canRender = true

  function syncRoomCatalog() {
    const sel = $('#rooms')
    sel.replaceChildren(new Option('全屋视角', ''))
    const validIds = new Set(project.rooms.map(r => r.id))
    for (const r of project.rooms) {
      sel.add(new Option(r.name, r.id))
      if (!base[r.id]) base[r.id] = structuredClone(r.finishes)
      if (!plans.A[r.id]) plans.A[r.id] = structuredClone(r.finishes)
      if (!plans.B[r.id]) plans.B[r.id] = structuredClone(r.finishes)
    }
    for (const id of Object.keys(base)) {
      if (!validIds.has(id)) {
        delete base[id]
        delete plans.A[id]
        delete plans.B[id]
      }
    }
    if (room && !validIds.has(room)) room = null
    if (scope && !validIds.has(scope)) scope = ''
  }

  async function persistProject(payload) {
    try {
      const res = await fetch('/api/project', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || '当前处于只读模式，无法写入本地项目。')
      base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
      document.body.dataset.source = body.source || 'private'
      notify('已保存到 private/project.json（自动保留历史备份）。')
      return true
    } catch (err) {
      notify(err.message || '保存失败，请检查本地项目配置。')
      return false
    }
  }

  const editor = createEditor({
    getProject: () => project,
    getRoom: () => room,
    setRoom: id => { room = id || null },
    onMutate({ rebuildScene = false } = {}) {
      syncRoomCatalog()
      if (rebuildScene && scene) {
        scene.dispose()
        scene = null
      }
      render()
    },
    async onSave() {
      const next = { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }
      for (const r of project.rooms) r.finishes = structuredClone(plans[scheme][r.id] || r.finishes)
      return persistProject(next)
    },
    notify
  })

  function enter(id) {
    route = null
    room = id || null
    scope = room || ''
    if (mode === 'plan') {
      if (tool !== 'edit') tool = room ? 'sheet' : ''
    } else if (tool !== 'finish') tool = ''
    render()
  }
  function home() {
    mode = 'real'
    tool = ''
    editor.reset()
    enter(null)
  }
  function switchMode(next) {
    if (tool === 'edit') editor.reset()
    tool = ''
    route = null
    mode = next
    if (mode === 'plan') room = null
    render()
  }
  function show(next) {
    if (tool === 'edit' && next !== 'edit') editor.reset()
    tool = tool === next ? '' : next
    route = null
    if (tool === 'finish') {
      mode = 'real'
      scope = room || ''
    } else if (tool === 'lines') {
      mode = 'model'
      room = null
    } else if (tool === 'edit') {
      mode = 'plan'
    } else if (mode === 'plan') room = null
    render()
  }

  function finishes() {
    const rooms = project.rooms
    const target = el('select')
    target.setAttribute('aria-label', '应用范围')
    target.add(new Option('全屋同步', ''))
    for (const r of rooms) target.add(new Option('仅' + r.name, r.id))
    target.value = scope
    target.onchange = () => { scope = target.value; render() }

    const tabs = el('div', '', 'tabs categories')
    for (const [id, label] of Object.entries(surfaces)) {
      const b = button(label, () => { surface = id; render() })
      b.dataset.surface = id
      pressed(b, surface === id)
      tabs.append(b)
    }
    const selected = rooms.filter(r => !scope || scope === r.id)
    const grid = el('div', '', 'samples')
    for (const m of project.materials.filter(m => m.surface === surface)) {
      const b = button('', () => {
        for (const r of selected) plans[scheme][r.id][surface] = m.id
        render()
      })
      b.dataset.material = m.id
      const swatch = el('i', '', m.pattern || 'plain')
      swatch.style.backgroundColor = m.color
      if (m.texture) swatch.style.backgroundImage = 'url("/assets/' + encodeURIComponent(m.texture) + '")'
      b.append(swatch, el('strong', m.name), el('small', m.color.toUpperCase()))
      pressed(b, selected.every(r => plans[scheme][r.id][surface] === m.id))
      grid.append(b)
    }
    const exportBtn = button('导出方案 ' + scheme + ' JSON', () => {
      download({ ...project, rooms: rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] })) })
    }, 'muted full')
    const saveLocal = button('保存方案 ' + scheme + ' 到本地项目', async () => {
      const next = { ...project, rooms: rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] })) }
      const ok = await persistProject(next)
      if (ok) {
        for (const r of rooms) r.finishes = structuredClone(plans[scheme][r.id])
      }
    }, 'primary')
    panel.append(target, tabs, grid,
      button('恢复所选范围的' + surfaces[surface], () => {
        for (const r of selected) plans[scheme][r.id][surface] = base[r.id][surface]
        render()
      }, 'muted'),
      saveLocal, exportBtn, el('p', 'A、B 独立试配。可直接保存到 private/project.json，或导出 JSON 文件。'))
  }

  function lines() {
    for (const [key, title] of Object.entries(kinds)) {
      const list = project.routes.filter(r => r.kind === key)
      if (!list.length) continue
      panel.append(el('h3', title))
      for (const line of list) {
        const b = button(line.name, () => { route = line.id === route ? null : line.id; render() }, 'line')
        b.dataset.route = line.id
        b.dataset.kind = key
        pressed(b, line.id === route)
        panel.append(b)
        if (route === line.id) {
          const info = el('section', '', 'detail')
          info.append(el('strong', getRoom(line.room).name), el('p', line.detail))
          for (const [i, point] of line.points.entries()) {
            const name = i === 0 ? '起点' : i === line.points.length - 1 ? '终点' : '转折'
            info.append(el('p', name + '　' + point.map(v => +v.toFixed(3)).join(' / ') + ' m'))
          }
          panel.append(info)
        }
      }
    }
    panel.append(el('p', project.routes.length ? '坐标按 X / 高度 / Z 排列。路径仅供查看。' : '当前项目没有录入线路。'))
  }

  function sheet() {
    const data = getRoom(room)
    if (!data) return
    const box = roomBounds(data)
    const area = roomArea(data)
    const label = Array.isArray(data.contour) ? '包络宽 ' : '宽 '
    panel.append(el('h3', '房间尺寸'),
      el('p', label + (+box.width.toFixed(2)) + ' m　进深 ' + (+box.depth.toFixed(2)) + ' m'),
      el('p', '层高 ' + data.height + ' m　面积 ' + area.toFixed(2) + ' m²'))
    if (data.openings?.length) {
      const doors = data.openings.filter(o => o.kind === 'door').length
      const windows = data.openings.filter(o => o.kind === 'window').length
      const arches = data.openings.filter(o => o.kind === 'archway').length
      const parts = []
      if (doors) parts.push(doors + ' 扇门')
      if (windows) parts.push(windows + ' 扇窗')
      if (arches) parts.push(arches + ' 处门洞')
      panel.append(el('p', '墙体开口：' + parts.join(' · ')))
    }
    const roomItems = (project.items || []).filter(i => i.room === data.id)
    if (roomItems.length) {
      panel.append(el('p', '独立模型：' + roomItems.length + ' 件'))
    }
    if (data.drawing) {
      const a = el('a', '打开本地图纸')
      a.href = '/assets/' + encodeURIComponent(data.drawing)
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      if (!/\.pdf$/i.test(data.drawing)) {
        const img = el('img')
        img.src = a.href
        img.alt = data.name + '图纸'
        a.prepend(img)
      }
      panel.append(a)
    }
    panel.append(button('进入 3D 实景', () => switchMode('real'), 'primary'))
  }

  function render() {
    const planar = mode === 'plan'
    const less = motion.matches || reduced
    const focused = document.activeElement?.dataset
    const scroll = panel.scrollTop
    document.body.classList.toggle('reduce', less)
    $('#title').textContent = room ? getRoom(room)?.name || '空间画布' : '空间画布'
    $('#source').textContent = room ? '返回全屋 · Esc' : project.title
    $('#back').hidden = !room
    $('#rooms').value = room || ''
    $('#view').hidden = planar
    $('#plan').hidden = !planar
    $('#time').hidden = mode !== 'real'
    $('#schemes').hidden = mode !== 'real'
    $('#snapshot').disabled = planar
    $('#reduce').disabled = motion.matches
    pressed($('#reduce'), less)
    pressed($('#edit'), tool === 'edit')
    pressed($('#materials'), tool === 'finish')
    pressed($('#lines'), tool === 'lines')
    for (const b of all('[data-mode]')) pressed(b, b.dataset.mode === mode)
    for (const b of all('[data-light]')) pressed(b, b.dataset.light === lighting)
    for (const b of all('[data-scheme]')) pressed(b, b.dataset.scheme === scheme)
    $('.work').classList.toggle('open', !!tool)
    $('aside').inert = !tool
    $('#hint').textContent = tool === 'edit' ? '编辑模式：点选/拖角点 · 校准底图 · 画房间加门窗' :
      planar ? '点房间查看尺寸和图纸' : room ? '拖动环视 · 滚轮变焦 · Esc 返回' :
      route ? '拖动查看走向 · Esc 收起线路' : '点房间进入 · 拖动旋转 · 滚轮缩放'
    $('#heading').textContent = tool === 'edit' ? '平面图与户型编辑' :
      tool === 'finish' ? '材质搭配' : tool === 'lines' ? '水电追踪' : getRoom(room)?.name || ''
    panel.replaceChildren()
    if (tool === 'edit') editor.renderPanel(panel)
    if (tool === 'finish') finishes()
    if (tool === 'lines') lines()
    if (tool === 'sheet') sheet()
    panel.scrollTop = scroll
    for (const key of ['material', 'surface', 'route']) {
      if (focused?.[key]) panel.querySelector('[data-' + key + '="' + focused[key] + '"]')?.focus({ preventScroll: true })
    }
    if (planar) {
      drawPlan($('#plan'), project, enter, room, tool === 'edit' ? editor.getPlanState() : null)
      return
    }
    if (!canRender) return switchMode('plan')
    if (!scene) {
      try {
        scene = createScene($('#view'), project, { onRoom: enter, onError: notify })
      } catch {
        canRender = false
        notify('当前浏览器无法启动三维视图，请检查 WebGL 2。平面仍可用。', true)
        return switchMode('plan')
      }
    }
    scene.update({ mode, room, lighting, finishes: plans[scheme], route, reduced: less })
  }

  syncRoomCatalog()
  $('#rooms').onchange = e => enter(e.target.value)
  $('#back').onclick = home
  $('#edit').onclick = () => show('edit')
  $('#materials').onclick = () => show('finish')
  $('#lines').onclick = () => show('lines')
  $('#close').onclick = () => show('')
  $('#reduce').onclick = () => { reduced = !reduced; render() }
  for (const b of all('[data-mode]')) b.onclick = () => switchMode(b.dataset.mode)
  for (const b of all('[data-light]')) b.onclick = () => { lighting = b.dataset.light; render() }
  for (const b of all('[data-scheme]')) b.onclick = () => { scheme = b.dataset.scheme; render() }
  const picture = $('#picture')
  $('#snapshot').onclick = () => {
    try {
      $('#save').href = $('#picture img').src = scene.snapshot()
      picture.showModal()
    } catch { notify('暂时无法取景，请等待画面就绪再试。') }
  }
  $('#cancel').onclick = () => picture.close()
  picture.onclose = () => {
    $('#picture img').removeAttribute('src')
    $('#save').removeAttribute('href')
  }
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing || picture.open) return
    if (tool === 'edit' && editor.isBusy()) return editor.cancelActive()
    if (room && tool !== 'edit') home()
    else if (tool) show('')
  })
  motion.addEventListener('change', render)
  window.addEventListener('pagehide', e => { if (!e.persisted) scene?.dispose() })
  document.body.dataset.source = source
  notify('')
  render()
}

fetch('/api/project').then(r => {
  if (!r.ok) throw Error()
  return r.json()
}).then(start).catch(() => notify('空间加载失败，请运行 npm run check 检查本地数据。', true))
