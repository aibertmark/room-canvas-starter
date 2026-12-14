const svgNS = 'http://www.w3.org/2000/svg'
const accent = '#325c50'
const ink = '#303d38'
const muted = '#5b6963'
const observers = new WeakMap()

function attrs(node, values) {
  for (const [key, value] of Object.entries(values)) node.setAttribute(key, value)
}

function add(parent, tag, values = {}, text) {
  const node = parent.ownerDocument.createElementNS(svgNS, tag)
  attrs(node, values)
  if (text !== undefined) node.textContent = text
  parent.append(node)
  return node
}

// 窄空间优先保留房名。完整名称和面积始终可通过悬停或辅助技术获取。
function fit(name, width, size) {
  const chars = Array.from(name)
  const units = chars.map(c => c.codePointAt(0) > 255 ? 1.05 : 0.72)
  const limit = width / size
  if (units.reduce((a, b) => a + b, 0) <= limit) return name
  let n = 0, used = 1
  while (n < chars.length && used + units[n] <= limit) used += units[n++]
  return n ? chars.slice(0, n).join('') + '…' : ''
}

function dimension(group, length, label, size, transform) {
  const y = -1.55 * size
  const half = length / 2
  const gap = size * (label.length * 0.33 + 0.55)
  const tick = size * 0.25
  const g = add(group, 'g', { transform })
  if (half <= gap + tick) return
  add(g, 'path', {
    d: `M0 -7 V${y - 6} M${length} -7 V${y - 6} M0 ${y} H${half - gap} M${half + gap} ${y} H${length}`,
    stroke: '#9da9a2', fill: 'none'
  })
  for (const x of [0, length]) {
    add(g, 'path', { d: `M${x - tick} ${y + tick} l${2 * tick} ${-2 * tick}`, stroke: muted, 'stroke-width': 1.5 })
  }
  add(g, 'text', { x: half, y, fill: muted, 'font-size': size, 'font-weight': 500 }, label)
}

/** 世界坐标按同一比例映射到平面，x 向右、z 向下。selected 为当前房间 ID。 */
export function drawPlan(host, project, onRoom, selected = null) {
  observers.get(host)?.disconnect()
  host.replaceChildren()
  const { rooms, materials } = project
  const left = Math.min(...rooms.map(r => r.x))
  const top = Math.min(...rooms.map(r => r.z))
  const width = Math.max(...rooms.map(r => r.x + r.width)) - left
  const depth = Math.max(...rooms.map(r => r.z + r.depth)) - top
  const colors = new Map(materials.map(m => [m.id, m.color]))
  const wide = width.toFixed(2) + ' m'
  const deep = depth.toFixed(2) + ' m'
  const svg = add(host, 'svg', {
    class: 'plan-view', width: '100%', height: '100%', role: 'group',
    'aria-label': '平面图，总宽 ' + wide + '，总深 ' + deep,
    'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-family': 'inherit'
  })
  svg.style.display = 'block'
  svg.style.userSelect = 'none'
  const guides = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  const walls = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none', fill: 'none', stroke: ink })
  const plots = rooms.map(room => {
    const active = selected === room.id
    const area = (room.width * room.depth).toFixed(2) + ' m²'
    const wall = add(walls, 'rect')
    const group = add(svg, 'g', {
      class: 'plan-room', 'data-room': room.id, role: 'button', tabindex: 0,
      'aria-pressed': active, 'aria-label': room.name, 'aria-description': area, cursor: 'pointer'
    })
    add(group, 'title', {}, room.name + ' · ' + area)
    const base = add(group, 'rect', { fill: '#fdfdfa', stroke: ink, 'stroke-width': 1.6 })
    const tint = add(group, 'rect', { 'pointer-events': 'none' })
    const outline = add(group, 'rect', { fill: 'none', stroke: accent, 'pointer-events': 'none' })
    const title = add(group, 'text', { 'font-weight': 600, 'pointer-events': 'none' })
    const note = add(group, 'text', { fill: active ? accent : muted, 'pointer-events': 'none' }, area)
    let hover = false, focus = false
    function highlight() {
      const emphasized = hover || focus
      attrs(tint, {
        fill: active || emphasized ? accent : colors.get(room.finishes.floor),
        opacity: active ? 0.17 : emphasized ? 0.09 : 0.14
      })
      attrs(outline, { 'stroke-width': focus ? 3 : active ? 2 : 1, opacity: active || emphasized ? 1 : 0 })
      title.setAttribute('fill', active || emphasized ? accent : ink)
    }
    highlight()
    group.addEventListener('pointerenter', () => { hover = true; highlight() })
    group.addEventListener('pointerleave', () => { hover = false; highlight() })
    group.addEventListener('focus', () => { focus = true; highlight() })
    group.addEventListener('blur', () => { focus = false; highlight() })
    group.addEventListener('click', () => onRoom(room.id))
    group.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      if (!event.repeat) onRoom(room.id)
    })

    return (x, y, scale, size) => {
      const w = room.width * scale, h = room.depth * scale
      const box = { width: w, height: h }
      const padding = Math.min(4, w / 4, h / 4)
      const font = Math.max(11, Math.min(size * 1.42, w / 4.5, h / 3))
      const both = h > font * 3 && w > size * (area.length * 0.62 + 1.3)
      attrs(wall, { x, y, ...box, 'stroke-width': size * 0.44 })
      group.setAttribute('transform', `translate(${x} ${y})`)
      attrs(base, box)
      attrs(tint, box)
      attrs(outline, { x: padding, y: padding, width: w - 2 * padding, height: h - 2 * padding })
      attrs(title, { x: w / 2, y: h / 2 - (both ? font * 0.64 : 0), 'font-size': font })
      title.textContent = h >= font + 10 ? fit(room.name, w - 16, font) : ''
      attrs(note, { x: w / 2, y: h / 2 + font * 0.75, 'font-size': size, display: both ? 'inline' : 'none' })
    }
  })

  function layout(w, h) {
    if (!w || !h) return
    const edge = Math.min(w, h)
    const size = Math.max(11, Math.min(15, edge / 45))
    const margin = Math.min(edge * 0.15, size * 2.4 + edge * 0.028)
    const scale = Math.min((w - 2 * margin) / width, (h - 2 * margin) / depth)
    const x = (w - width * scale) / 2, y = (h - depth * scale) / 2
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    guides.replaceChildren()
    dimension(guides, width * scale, wide, size, `translate(${x} ${y})`)
    dimension(guides, depth * scale, deep, size, `translate(${x} ${y + depth * scale}) rotate(-90)`)
    rooms.forEach((room, i) => plots[i](x + (room.x - left) * scale, y + (room.z - top) * scale, scale, size))
  }
  layout(host.clientWidth, host.clientHeight)
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(([entry]) => {
      if (svg.parentNode !== host) return observer.disconnect()
      layout(entry.contentRect.width, entry.contentRect.height)
    })
    observer.observe(host)
    observers.set(host, observer)
  }
}
