import * as THREE from 'three'
import { furnish } from './furnish.js'
import { createSurfaces } from './surfaces.js'

const { clamp, lerp, smoothstep } = THREE.MathUtils
const routeColors = { water: 0x2684b5, power: 0xc15f35, light: 0xaa7513, network: 0x7255a8 }
const axes = ['floor', 'wall', 'wood']
const up = new THREE.Vector3(0, 1, 0)
const plain = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.87 })

function buildRoom(data, surfaces, palette) {
  const { width: w, depth: d, height: h } = data
  const root = new THREE.Group()
  root.position.set(data.x, 0, data.z)
  const materials = Object.fromEntries(axes.map(key => [key, surfaces.create(key)]))

  function place(parent, geometry, material, x, y, z) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(x, y, z)
    parent.add(mesh)
    return mesh
  }
  function box(parent, mat, x, y, z, width, height, depth) {
    return place(parent, new THREE.BoxGeometry(width, height, depth), mat, x, y, z)
  }

  box(root, palette.edge, w / 2, -0.07, d / 2, w, 0.13, d)
  const floor = place(root, new THREE.PlaneGeometry(w, d), materials.floor, w / 2, 0, d / 2)
  floor.rotation.x = -Math.PI / 2
  // Ground UVs stay on a common metre grid across room boundaries.
  const uv = floor.geometry.attributes.uv
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (data.x + uv.getX(i) * w) / 2, (data.z + (1 - uv.getY(i)) * d) / 2)
  }

  const ceiling = place(root, new THREE.PlaneGeometry(w, d), palette.trim, w / 2, h, d / 2)
  ceiling.rotation.x = Math.PI / 2
  ceiling.visible = false
  const walls = new THREE.Group()
  const front = new THREE.Group()
  root.add(walls, front)
  const t = Math.min(0.055, w / 12, d / 12)
  for (const sign of [-1, 1]) {
    const x = w / 2 + sign * (w - t) / 2
    const z = d / 2 + sign * (d - t) / 2
    const side = sign > 0 ? front : walls
    box(walls, materials.wall, x, 0.5, d / 2, t, 1, d)
    box(side, materials.wall, w / 2, 0.5, z, w - t * 2, 1, t)
    box(root, palette.trim, x - sign * t * 0.6, 0.038, d / 2, 0.012, 0.076, d - t * 2)
    box(root, palette.trim, w / 2, 0.038, z - sign * t * 0.6, w - t * 2, 0.076, 0.012)
  }
  const furniture = new THREE.Group()
  root.add(furniture)
  furnish(furniture, data, materials.wood)
  const meshes = []
  root.traverse(obj => {
    if (!obj.isMesh) return
    obj.castShadow = obj !== ceiling && obj !== floor
    obj.receiveShadow = true
    meshes.push([obj, obj.material])
  })
  const marker = document.createElement('button')
  marker.type = 'button'
  marker.className = 'room-marker'
  marker.dataset.room = data.id
  marker.textContent = data.name
  Object.assign(marker.style, { position: 'absolute', transform: 'translate(-50%, -50%)' })
  const center = new THREE.Vector3(data.x + w / 2, 0.5, data.z + d / 2)

  function section(progress) {
    const sill = Math.min(0.68, h * 0.38)
    walls.scale.y = lerp(sill, h, smoothstep(progress, 0.6, 0.94))
    front.scale.y = lerp(sill, h, smoothstep(progress, 0.94, 1))
    ceiling.visible = progress > 0.97
  }
  function shade(grey) {
    for (const [mesh, material] of meshes) {
      mesh.material = grey ? (mesh === floor ? palette.slab : palette.clay) : material
    }
  }
  return { data, root, materials, meshes, marker, center, section, shade }
}

function makeRoute(route, radius) {
  const group = new THREE.Group()
  const points = route.points.map(p => new THREE.Vector3(...p))
  const sphere = new THREE.SphereGeometry(1, 16, 10)
  const tube = new THREE.CylinderGeometry(1, 1, 1, 12)
  // Two depth-independent passes keep the run legible behind furniture.
  for (const outline of [true, false]) {
    const width = radius * (outline ? 1.65 : 1)
    const material = new THREE.MeshBasicMaterial({
      color: outline ? 0xffffff : routeColors[route.kind], depthTest: false, depthWrite: false,
      transparent: true, toneMapped: false
    })
    function put(shape, point) {
      const mesh = new THREE.Mesh(shape, material)
      mesh.renderOrder = outline ? 100 : 101
      mesh.position.copy(point)
      group.add(mesh)
      return mesh
    }
    points.forEach((point, i) => {
      const end = i === 0 || i === points.length - 1
      put(sphere, point).scale.setScalar(end ? radius * 2 + width : width)
      if (!i) return
      const diff = point.clone().sub(points[i - 1])
      const length = diff.length()
      if (length === 0) return
      const run = put(tube, point.clone().lerp(points[i - 1], 0.5))
      run.scale.set(width, length, width)
      run.quaternion.setFromUnitVectors(up, diff.normalize())
    })
  }
  return group
}

function fit(rooms) {
  const bounds = new THREE.Box3()
  for (const { x, z, width, depth, height } of rooms) {
    bounds.expandByPoint(new THREE.Vector3(x, 0, z))
    bounds.expandByPoint(new THREE.Vector3(x + width, height, z + depth))
  }
  const center = bounds.getCenter(new THREE.Vector3())
  center.y = 0.58
  const size = bounds.getSize(new THREE.Vector3())
  return { center, size, extent: Math.max(size.length(), 2) }
}

export function createScene(host, project, { onRoom = () => {}, onError = () => {} } = {}) {
  const scene = new THREE.Scene()
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  const canvas = renderer.domElement
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none', cursor: 'grab' })
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', '三维空间，拖动旋转，滚轮缩放，方向键调整视角')
  host.append(canvas)
  const handlers = new AbortController()
  const listen = (element, type, fn) => element.addEventListener(type, fn, { signal: handlers.signal, passive: false })

  let disposed = false
  let frame = 0
  function redraw() {
    if (!disposed && !frame) frame = requestAnimationFrame(tick)
  }
  const surfaces = createSurfaces(project.materials, redraw, onError)
  const palette = { trim: plain(0xf4f1ea), edge: plain(0xb9b8b5), slab: plain(0xd0d5da), clay: plain(0xe4e7e8) }
  const { center, size, extent } = fit(project.rooms)
  const rooms = project.rooms.map(room => buildRoom(room, surfaces, palette))
  const lookup = new Map(rooms.map(room => [room.data.id, room]))
  const hits = new Map()
  for (const room of rooms) {
    scene.add(room.root)
    for (const [mesh] of room.meshes) hits.set(mesh, room.data.id)
    host.append(room.marker)
    listen(room.marker, 'click', () => onRoom(room.data.id))
  }
  const routes = new Map()
  const receiver = new THREE.Mesh(new THREE.PlaneGeometry(extent * 4, extent * 4), new THREE.ShadowMaterial({ opacity: 0.16 }))
  receiver.position.set(center.x, -0.14, center.z)
  receiver.rotation.x = -Math.PI / 2
  receiver.receiveShadow = true
  scene.add(receiver)

  const sky = new THREE.HemisphereLight(0xfffcf8, 0xc7d2e1)
  const sun = new THREE.DirectionalLight()
  sun.target.position.copy(center)
  sun.position.copy(center).addScaledVector(new THREE.Vector3(-0.56, 1, 0.42), extent)
  sun.castShadow = true
  const s = extent * 0.63
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 0.1, far: extent * 3 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.mapSize.set(1536, 1536)
  sun.shadow.bias = -0.00018
  sun.shadow.normalBias = 0.012
  const lamp = new THREE.PointLight(0xffdfb8, 0)
  scene.add(sky, sun, sun.target, lamp)
  const day = new THREE.Color(0xeff1f3)
  const night = new THREE.Color(0x343b48)
  const warm = new THREE.Color(0xffd5a1)
  const neutral = new THREE.Color(0xfff6e5)
  scene.background = day.clone()

  let state = { mode: 'real', lighting: 'day', finishes: {}, reduced: false, route: null, room: null }
  let initialized = false
  let active = null
  let target = null
  let travel = 0
  let light = 1
  let movement = null
  let relight = null
  const orbit = { yaw: 0.5, tilt: 0.83, zoom: 1 }
  const interior = { yaw: 0, tilt: 0.2, zoom: 1 }
  const ortho = new THREE.OrthographicCamera()
  const lens = new THREE.PerspectiveCamera()
  let camera = ortho
  let width = 1
  let height = 1

  function aim(next, instant) {
    target = next
    if (instant) {
      active = next
      travel = next ? 1 : 0
      movement = null
    } else {
      if (!active || travel === 0) active = next
      const to = active && active === next ? 1 : 0
      movement = travel === to ? null : {
        from: travel, to, start: performance.now(), duration: 850 * Math.abs(travel - to)
      }
    }
    if (active === next && next) Object.assign(interior, { yaw: 0, tilt: 0.2, zoom: 1 })
  }

  function update(patch) {
    if (disposed) return
    const before = state
    state = { ...before, ...patch }
    const instant = !initialized || state.reduced
    for (const room of rooms) {
      if (!initialized || state.mode !== before.mode) room.shade(state.mode === 'model')
      const data = room.data
      for (const key of axes) {
        const id = state.finishes?.[data.id]?.[key] ?? data.finishes[key]
        surfaces.select(room.materials[key], id, !instant)
      }
    }
    const route = project.routes.find(r => r.id === state.route)
    if (route && !routes.has(route.id)) {
      const layer = makeRoute(route, extent * 0.0026)
      scene.add(layer)
      routes.set(route.id, layer)
    }
    for (const [id, layer] of routes) layer.visible = id === route?.id
    const next = route ? null : lookup.get(state.room) || null
    if (!initialized || next !== target || (movement && instant)) aim(next, instant)
    const sunlight = state.lighting === 'day' ? 1 : 0
    if (instant) {
      light = sunlight
      relight = null
    } else if (before.lighting !== state.lighting) {
      relight = { from: light, to: sunlight, start: performance.now(), duration: 420 }
    }
    initialized = true
    redraw()
  }

  function placeCamera() {
    const aspect = width / height
    const c = Math.abs(Math.cos(orbit.yaw))
    const s = Math.abs(Math.sin(orbit.yaw))
    const across = (size.x * c + size.z * s) / aspect
    const depth = (size.x * s + size.z * c) * Math.sin(orbit.tilt) + Math.min(size.y, 1.8) * Math.cos(orbit.tilt)
    const half = Math.max(across, depth) * 0.59 / orbit.zoom
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(-orbit.tilt, orbit.yaw, 0, 'YXZ'))
    if (!active || travel < 0.002) {
      camera = ortho
      Object.assign(camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half, near: 0.01, far: extent * 5 })
      camera.quaternion.copy(rotation)
      camera.position.set(0, 0, extent * 2).applyQuaternion(rotation).add(center)
    } else {
      camera = lens
      const r = active.data
      const look = new THREE.Quaternion().setFromEuler(new THREE.Euler(-interior.tilt, interior.yaw, 0, 'YXZ'))
      const distance = r.depth * 0.59
      const eye = new THREE.Vector3(active.center.x, Math.min(1.55, r.height * 0.58), r.z + r.depth - Math.min(0.23, r.depth * 0.18))
      const focus = new THREE.Vector3(0, 0, -distance).applyQuaternion(look).add(eye)
      const field = clamp(2 * Math.atan(0.62 * r.width / (aspect * distance)), 1.08, 1.67) / interior.zoom
      const span = half * Math.pow(distance * Math.tan(field / 2) / half, travel)
      // A dolly zoom joins the parallel projection to the eye-level lens.
      const angle = field * travel
      const range = span / Math.tan(angle / 2)
      camera.quaternion.slerpQuaternions(rotation, look, travel)
      camera.position.set(0, 0, range).applyQuaternion(camera.quaternion)
      camera.position.add(center.clone().lerp(focus, smoothstep(travel, 0, 0.88)))
      camera.fov = THREE.MathUtils.radToDeg(angle)
      camera.aspect = aspect
      camera.near = Math.max(0.022, range - extent * 2)
      camera.far = range + extent * 3
    }
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }

  function illuminate() {
    scene.background.copy(night).lerp(day, light)
    sky.intensity = lerp(1.05, 2.15, light)
    sun.color.copy(warm).lerp(neutral, light)
    sun.intensity = lerp(1.4, 1.96, light)
    lamp.intensity = 0
    if (active) {
      lamp.position.copy(active.center)
      lamp.position.y = active.data.height - 0.18
      lamp.intensity = lerp(3.9, 0.65, light) * smoothstep(travel, 0.45, 1)
    }
  }

  function paint(now) {
    const value = t => lerp(t.from, t.to, smoothstep(now, t.start, t.start + t.duration))
    if (movement) {
      travel = value(movement)
      if (travel === movement.to) {
        movement = null
        if (!travel) {
          active = null
          if (target) aim(target, false)
        }
      }
    }
    if (relight) {
      light = value(relight)
      if (light === relight.to) relight = null
    }
    const blending = surfaces.advance(now, state.reduced)
    placeCamera()
    illuminate()
    for (const room of rooms) {
      room.section(room === active ? travel : 0)
      let hidden = !!active || routes.has(state.route)
      if (!hidden) {
        const pos = room.center.clone().project(camera)
        room.marker.style.left = ((pos.x + 1) * width / 2) + 'px'
        room.marker.style.top = ((1 - pos.y) * height / 2) + 'px'
        hidden = Math.abs(pos.x) > 0.98 || Math.abs(pos.y) > 0.98
      }
      room.marker.hidden = hidden
      room.marker.style.display = hidden ? 'none' : ''
    }
    renderer.render(scene, camera)
    if (blending || movement || relight) redraw()
  }

  function tick(now) {
    frame = 0
    if (!disposed) paint(now)
  }

  function resize() {
    width = Math.max(1, host.clientWidth)
    height = Math.max(1, host.clientHeight)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4000000 / (width * height))))
    renderer.setSize(width, height, false)
    redraw()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()

  const ray = new THREE.Raycaster()
  const buildings = rooms.map(room => room.root)
  function pick(event) {
    if (active || movement) return
    const b = canvas.getBoundingClientRect()
    ray.setFromCamera(new THREE.Vector2(
      2 * (event.clientX - b.left) / b.width - 1,
      1 - 2 * (event.clientY - b.top) / b.height
    ), camera)
    const hit = ray.intersectObjects(buildings, true).find(({ object }) => object.visible && hits.has(object))
    if (hit) onRoom(hits.get(hit.object))
  }

  function rotate(dx, dy) {
    const view = active ? interior : orbit
    view.yaw -= dx
    view.tilt = active ? clamp(view.tilt - dy, -1.32, 1.32) : clamp(view.tilt + dy, 0.31, 1.49)
    redraw()
  }
  function zoom(factor) {
    const view = active ? interior : orbit
    view.zoom = clamp(view.zoom * factor, active ? 0.83 : 0.52, active ? 2.35 : 3.2)
    redraw()
  }
  const pointers = new Map()
  const spacing = () => {
    const [a, b] = pointers.values()
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  listen(canvas, 'pointerdown', e => {
    if (e.button !== 0 || movement) return
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, movement: 0 })
    if (pointers.size > 1) for (const p of pointers.values()) p.movement = Infinity
    canvas.style.cursor = 'grabbing'
  })
  listen(canvas, 'pointermove', e => {
    const p = pointers.get(e.pointerId)
    if (!p || movement) return
    const gap = pointers.size === 2 ? spacing() : 0
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    p.x = e.clientX
    p.y = e.clientY
    p.movement += Math.hypot(dx, dy)
    if (gap > 1) zoom(spacing() / gap)
    else if (pointers.size === 1 && p.movement > 4) rotate(dx * 0.006, dy * 0.006)
  })
  function release(e) {
    const p = pointers.get(e.pointerId)
    pointers.delete(e.pointerId)
    if (!pointers.size) canvas.style.cursor = 'grab'
    if (e.type === 'pointerup' && p?.movement <= 4) pick(e)
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(canvas, type, release)
  listen(canvas, 'wheel', e => {
    e.preventDefault()
    if (movement) return
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1
    zoom(Math.exp(-clamp(e.deltaY * scale, -170, 170) * 0.0016))
  })
  listen(canvas, 'keydown', e => {
    if (movement || e.altKey || e.ctrlKey || e.metaKey) return
    const keys = {
      ArrowLeft: () => rotate(-0.09, 0), ArrowRight: () => rotate(0.09, 0),
      ArrowUp: () => rotate(0, -0.07), ArrowDown: () => rotate(0, 0.07),
      '+': () => zoom(1.12), '=': () => zoom(1.12), '-': () => zoom(1 / 1.12)
    }
    if (Object.hasOwn(keys, e.key)) {
      e.preventDefault()
      keys[e.key]()
    }
  })
  listen(canvas, 'webglcontextlost', e => {
    e.preventDefault()
    onError('图形渲染暂时中断，请稍后重试。')
  })
  listen(canvas, 'webglcontextrestored', redraw)

  function snapshot() {
    if (disposed) throw new Error('场景已关闭。')
    paint(performance.now())
    return canvas.toDataURL('image/png')
  }

  function dispose() {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(frame)
    handlers.abort()
    observer.disconnect()
    for (const room of rooms) {
      room.shade(false)
      room.marker.remove()
    }
    const geometries = new Set()
    const materials = new Set(Object.values(palette))
    const shared = new Set(rooms.flatMap(room => Object.values(room.materials)))
    scene.traverse(obj => {
      if (obj.geometry) geometries.add(obj.geometry)
      if (obj.material) for (const mat of [obj.material].flat()) if (!shared.has(mat)) materials.add(mat)
    })
    for (const geo of geometries) geo.dispose()
    const textures = new Set()
    for (const mat of materials) {
      for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value)
      mat.dispose()
    }
    for (const texture of textures) texture.dispose()
    surfaces.dispose()
    sun.shadow.dispose()
    renderer.dispose()
    canvas.remove()
  }

  return { update, snapshot, dispose }
}
