import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { furnish } from './furnish.js'
import { openingSill, pointInPolygon, roomBounds, roomCentroid, roomContour, roomElevation, roomLevel, roomWalls } from './geometry.js'
import { createSurfaces } from './surfaces.js'

const { clamp, lerp, smoothstep } = THREE.MathUtils
const routeColors = { water: 0x2684b5, power: 0xc15f35, light: 0xaa7513, network: 0x7255a8 }
const axes = ['floor', 'wall', 'wood']
const up = new THREE.Vector3(0, 1, 0)
const plain = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.87, ...extra })

function buildRoom(data, surfaces, palette, roomItems, loadModel, onDynamicMesh, redraw) {
  const contour = roomContour(data)
  const bounds = roomBounds(data)
  const centroid = roomCentroid(data)
  const elev = roomElevation(data)
  const level = roomLevel(data)
  const isOutdoor = data.kind === 'courtyard' || data.kind === 'terrace'
  const isTerrace = data.kind === 'terrace'
  const { width: w, depth: d } = bounds
  const h = data.height
  const root = new THREE.Group()
  root.position.set(bounds.x, elev, bounds.z)
  const materials = Object.fromEntries(axes.map(key => [key, surfaces.create(key)]))

  const localPts = contour.map(([px, pz]) => [px - bounds.x, pz - bounds.z])
  const floorShape = new THREE.Shape()
  localPts.forEach(([lx, lz], i) => {
    if (i === 0) floorShape.moveTo(lx, -lz)
    else floorShape.lineTo(lx, -lz)
  })
  floorShape.closePath()

  const ceilShape = new THREE.Shape()
  localPts.forEach(([lx, lz], i) => {
    if (i === 0) ceilShape.moveTo(lx, lz)
    else ceilShape.lineTo(lx, lz)
  })
  ceilShape.closePath()

  const slabGeo = new THREE.ExtrudeGeometry(floorShape, { depth: 0.13, bevelEnabled: false })
  const slab = new THREE.Mesh(slabGeo, palette.edge)
  slab.rotation.x = -Math.PI / 2
  slab.position.y = -0.135
  root.add(slab)

  const floorGeo = new THREE.ShapeGeometry(floorShape)
  const pos = floorGeo.attributes.position
  const uv = floorGeo.attributes.uv
  // 地面 UV 按全屋米制网格统一映射，相邻房间接缝纹理连续。
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (bounds.x + pos.getX(i)) / 2, (bounds.z - pos.getY(i)) / 2)
  }
  const floor = new THREE.Mesh(floorGeo, materials.floor)
  floor.rotation.x = -Math.PI / 2
  root.add(floor)

  const ceiling = new THREE.Mesh(new THREE.ShapeGeometry(ceilShape), palette.trim)
  ceiling.rotation.x = Math.PI / 2
  ceiling.position.y = h
  ceiling.visible = false
  if (!isOutdoor) root.add(ceiling)

  const wallsGroup = new THREE.Group()
  root.add(wallsGroup)
  const sectionParts = []
  const t = Math.min(0.055, w / 12, d / 12)
  const openingsByWall = new Map()
  for (const o of data.openings || []) {
    if (!openingsByWall.has(o.wall)) openingsByWall.set(o.wall, [])
    openingsByWall.get(o.wall).push(o)
  }
  for (const list of openingsByWall.values()) list.sort((a, b) => a.offset - b.offset)

  const walls = roomWalls(data)
  for (const wall of walls) {
    const [ux, uz] = wall.dir
    const [nx, nz] = wall.inward
    const theta = Math.atan2(uz, ux)
    const front = nz < -0.5

    function wallBox(mat, u0, u1, y0, y1, thickness, offsetFromOuter, sectional = true, isGlass = false) {
      const segW = u1 - u0
      const segH = y1 - y0
      if (segW <= 1e-4 || segH <= 1e-4) return null
      const um = (u0 + u1) / 2
      const cx = (wall.a[0] - bounds.x) + ux * um + nx * offsetFromOuter
      const cz = (wall.a[1] - bounds.z) + uz * um + nz * offsetFromOuter
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(segW, 1, thickness), mat)
      mesh.position.set(cx, y0 + segH / 2, cz)
      mesh.rotation.y = -theta
      mesh.scale.y = segH
      mesh.userData.isGlass = isGlass
      wallsGroup.add(mesh)
      if (sectional) sectionParts.push({ mesh, y0, y1, front })
      return mesh
    }

    function baseboard(u0, u1) {
      if (!isOutdoor) wallBox(palette.trim, u0, u1, 0, 0.076, 0.012, t + 0.006, false)
    }

    const wallOpenings = openingsByWall.get(wall.index) || []
    if (isTerrace && wallOpenings.length === 0) {
      // 露天露台：1.15m 极窄黑金框钢化玻璃护栏
      const railH = Math.min(h, 1.15)
      wallBox(palette.frame, 0, wall.length, 0, 0.06, t, t / 2, false)
      wallBox(palette.glass, 0, wall.length, 0.06, railH - 0.04, 0.018, t / 2, false, true)
      wallBox(palette.frame, 0, wall.length, railH - 0.04, railH, t * 1.1, t / 2, false)
      continue
    }
    let cursor = 0
    for (const o of wallOpenings) {
      if (o.offset > cursor + 1e-4) {
        wallBox(materials.wall, cursor, o.offset, 0, h, t, t / 2)
        baseboard(cursor, o.offset)
      }
      const sill = openingSill(o)
      const top = Math.min(h, sill + o.height)
      const end = Math.min(wall.length, o.offset + o.width)
      if (sill > 1e-4) {
        wallBox(materials.wall, o.offset, end, 0, sill, t, t / 2)
        baseboard(o.offset, end)
      }
      if (top < h - 1e-4) {
        wallBox(materials.wall, o.offset, end, top, h, t, t / 2)
      }
      const frameThick = t * 1.12
      const bar = Math.min(0.036, (end - o.offset) * 0.12, (top - sill) * 0.12)
      if (o.kind === 'window') {
        wallBox(palette.frame, o.offset, end, sill, sill + bar, frameThick, t / 2)
        wallBox(palette.frame, o.offset, end, top - bar, top, frameThick, t / 2)
        wallBox(palette.frame, o.offset, o.offset + bar, sill + bar, top - bar, frameThick, t / 2)
        wallBox(palette.frame, end - bar, end, sill + bar, top - bar, frameThick, t / 2)
        wallBox(palette.glass, o.offset + bar, end - bar, sill + bar, top - bar, 0.012, t / 2, true, true)
      } else if (o.kind === 'door') {
        wallBox(palette.frame, o.offset, o.offset + bar, sill, top, frameThick, t / 2)
        wallBox(palette.frame, end - bar, end, sill, top, frameThick, t / 2)
        wallBox(palette.frame, o.offset + bar, end - bar, top - bar, top, frameThick, t / 2)
      }
      cursor = end
    }
    if (cursor < wall.length - 1e-4) {
      wallBox(materials.wall, cursor, wall.length, 0, h, t, t / 2)
      baseboard(cursor, wall.length)
    }
  }

  const furniture = new THREE.Group()
  root.add(furniture)
  let greyMode = false
  const meshes = []

  function registerMesh(obj) {
    if (!obj.isMesh) return
    obj.castShadow = obj !== ceiling && obj !== floor && !obj.userData.isGlass
    obj.receiveShadow = !obj.userData.isGlass
    const entry = [obj, obj.material]
    meshes.push(entry)
    if (greyMode) {
      obj.material = obj === floor ? palette.slab : obj.userData.isGlass ? palette.glassGrey : palette.clay
    }
    onDynamicMesh(obj, data.id)
  }

  if (roomItems.length > 0) {
    for (const item of roomItems) {
      const holder = new THREE.Group()
      holder.position.set(...item.position)
      if (item.rotation) holder.rotation.set(...item.rotation)
      if (item.scale) holder.scale.set(...item.scale)
      furniture.add(holder)

      const [sw, sh, sd] = item.size || [0.7, 0.7, 0.7]
      const placeholder = new THREE.Mesh(new THREE.BoxGeometry(sw, sh, sd), palette.placeholder)
      placeholder.position.y = sh / 2
      holder.add(placeholder)

      if (item.asset) {
        loadModel(item.asset).then(sceneObj => {
          if (!sceneObj) return
          placeholder.visible = false
          const clone = sceneObj.clone(true)
          holder.add(clone)
          clone.traverse(registerMesh)
          redraw()
        })
      }
    }
  } else if (!Array.isArray(data.contour)) {
    furnish(furniture, { ...data, width: w, depth: d }, materials.wood)
  } else if (data.kind !== 'empty') {
    // 多边形房间：仅当内置家具的四个底角均落于多边形内部时放置示意家具，避免穿墙。
    const fx0 = bounds.x + w * 0.2, fx1 = bounds.x + w * 0.8
    const fz0 = bounds.z + 0.15, fz1 = bounds.z + d * 0.75
    const fits = [[fx0, fz0], [fx1, fz0], [fx1, fz1], [fx0, fz1]].every(([x, z]) => pointInPolygon(x, z, contour))
    if (fits) furnish(furniture, { ...data, width: w, depth: d }, materials.wood)
  }

  root.traverse(obj => {
    if (!obj.isMesh) return
    obj.castShadow = obj !== ceiling && obj !== floor && !obj.userData.isGlass
    obj.receiveShadow = !obj.userData.isGlass
    meshes.push([obj, obj.material])
  })

  const marker = document.createElement('button')
  marker.type = 'button'
  marker.className = 'room-marker'
  marker.dataset.room = data.id
  marker.textContent = data.name
  Object.assign(marker.style, { position: 'absolute', transform: 'translate(-50%, -50%)' })
  const center = new THREE.Vector3(centroid[0], elev + 0.5, centroid[1])

  function section(progress, forceFull = false) {
    const sillCut = isOutdoor ? h : Math.min(0.72, h * 0.38)
    const cutMain = forceFull ? h : lerp(sillCut, h, smoothstep(progress, 0.6, 0.94))
    const cutFront = forceFull ? h : lerp(sillCut, h, smoothstep(progress, 0.94, 1))
    for (const part of sectionParts) {
      const cut = part.front ? cutFront : cutMain
      if (part.y0 >= cut - 1e-4) {
        part.mesh.visible = false
      } else {
        const topY = Math.min(part.y1, cut)
        const segH = Math.max(0.001, topY - part.y0)
        part.mesh.visible = true
        part.mesh.scale.y = segH
        part.mesh.position.y = part.y0 + segH / 2
      }
    }
    ceiling.visible = !isOutdoor && (forceFull || progress > 0.97)
  }
  function shade(grey) {
    greyMode = grey
    for (const [mesh, material] of meshes) {
      mesh.material = grey ? (mesh === floor ? palette.slab : mesh.userData.isGlass ? palette.glassGrey : palette.clay) : material
    }
  }
  return { data, bounds, elev, level, root, materials, meshes, marker, center, section, shade }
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
  for (const room of rooms) {
    const box = roomBounds(room)
    const elev = roomElevation(room)
    bounds.expandByPoint(new THREE.Vector3(box.x, elev, box.z))
    bounds.expandByPoint(new THREE.Vector3(box.maxX, elev + room.height, box.maxZ))
  }
  const center = bounds.getCenter(new THREE.Vector3())
  const minY = bounds.min.y
  const size = bounds.getSize(new THREE.Vector3())
  if (size.y <= 4.5) center.y = minY + 0.58
  return { center, size, minY, extent: Math.max(size.length(), 2) }
}

export function createScene(host, project, { onRoom = () => {}, onError = () => {} } = {}) {
  const scene = new THREE.Scene()
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.04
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
  const palette = {
    trim: plain(0xf3eee6, { roughness: 0.68 }),
    edge: plain(0xa9a299, { roughness: 0.88 }),
    slab: plain(0xd0d5da),
    clay: plain(0xe4e7e8),
    frame: plain(0x3a342f, { roughness: 0.38, metalness: 0.45 }),
    glass: new THREE.MeshStandardMaterial({
      color: 0xd4e6ee, roughness: 0.08, metalness: 0.15, transparent: true, opacity: 0.26, depthWrite: false
    }),
    glassGrey: new THREE.MeshStandardMaterial({
      color: 0xcbd5dc, roughness: 0.25, transparent: true, opacity: 0.22, depthWrite: false
    }),
    placeholder: new THREE.MeshStandardMaterial({
      color: 0x8da69c, roughness: 0.75, transparent: true, opacity: 0.55
    })
  }

  const gltfLoader = new GLTFLoader()
  const modelCache = new Map()
  function loadModel(assetName) {
    if (!modelCache.has(assetName)) {
      const url = '/assets/' + encodeURIComponent(assetName)
      const promise = gltfLoader.loadAsync(url).then(gltf => {
        if (disposed) return null
        return gltf.scene
      }).catch(() => {
        if (!disposed) onError('三维模型未能载入，已使用占位盒显示。')
        return null
      })
      modelCache.set(assetName, promise)
    }
    return modelCache.get(assetName)
  }

  const itemsByRoom = new Map()
  for (const item of project.items || []) {
    if (!itemsByRoom.has(item.room)) itemsByRoom.set(item.room, [])
    itemsByRoom.get(item.room).push(item)
  }

  const { center, size, minY, extent } = fit(project.rooms)
  const hits = new Map()
  const rooms = project.rooms.map(room => buildRoom(
    room, surfaces, palette, itemsByRoom.get(room.id) || [], loadModel,
    (mesh, roomId) => hits.set(mesh, roomId), redraw
  ))
  const lookup = new Map(rooms.map(room => [room.data.id, room]))
  for (const room of rooms) {
    scene.add(room.root)
    for (const [mesh] of room.meshes) hits.set(mesh, room.data.id)
    host.append(room.marker)
    listen(room.marker, 'click', () => onRoom(room.data.id))
  }
  const routes = new Map()
  const receiver = new THREE.Mesh(new THREE.PlaneGeometry(extent * 4, extent * 4), new THREE.ShadowMaterial({ opacity: 0.16 }))
  receiver.position.set(center.x, minY - 0.14, center.z)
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

  let state = { mode: 'real', lighting: 'day', finishes: {}, reduced: false, route: null, room: null, level: null }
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
      const b = active.bounds
      const look = new THREE.Quaternion().setFromEuler(new THREE.Euler(-interior.tilt, interior.yaw, 0, 'YXZ'))
      const distance = b.depth * 0.59
      const eye = new THREE.Vector3(active.center.x, active.elev + Math.min(1.55, r.height * 0.58), b.z + b.depth - Math.min(0.23, b.depth * 0.18))
      const focus = new THREE.Vector3(0, 0, -distance).applyQuaternion(look).add(eye)
      const field = clamp(2 * Math.atan(0.62 * b.width / (aspect * distance)), 1.08, 1.67) / interior.zoom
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
      lamp.position.y = active.elev + active.data.height - 0.18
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
    const topLevel = state.level != null ? state.level : Math.max(...rooms.map(r => r.level))
    for (const room of rooms) {
      const visibleFloor = active ? true : (state.level == null || room.level <= state.level)
      room.root.visible = visibleFloor
      const isLowerStory = !active && room.level < topLevel
      room.section(room === active ? travel : 0, isLowerStory)
      let hidden = !visibleFloor || !!active || routes.has(state.route) || (state.level != null && room.level !== state.level)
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
    modelCache.clear()
    surfaces.dispose()
    sun.shadow.dispose()
    renderer.dispose()
    canvas.remove()
  }

  return { update, snapshot, dispose }
}
