import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

// Layout envelopes in metres, measured from the back of each arrangement.
const envelopes = {
  lounge: [4.15, 2.64, 1.95],
  sleep: [3.65, 2.34, 1.62],
  work: [3.65, 2.12, 1.93],
  dining: [3.58, 2.76, 1.92]
}

/**
 * Add a freestanding furniture arrangement in the room's local coordinate space.
 * Keep the supplied wood material live so finish changes affect every timber part.
 */
export function furnish(group, room, wood) {
  if (!Object.hasOwn(envelopes, room.kind)) return
  const [width, depth, height] = envelopes[room.kind]
  const scale = Math.min(
    (room.width - 0.24) / width,
    (room.depth * 0.75 - 0.12) / depth,
    (room.height - 0.1) / height
  )
  if (!(scale > 0) || !Number.isFinite(scale)) return

  const layout = new THREE.Group()
  layout.position.set(room.width / 2, 0, 0.12)
  layout.scale.setScalar(scale)
  group.add(layout)

  const pi = Math.PI
  const vector = (a) => new THREE.Vector3(...a)
  const finish = (color, roughness = 0.78, metalness = 0) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness })

  const sand = finish(0xdac6a9, 0.95)
  const ecru = finish(0xf1eadb, 0.91)
  const fjord = finish(0x637d8a, 0.93)
  const denim = finish(0x394f5b, 0.87)
  const clay = finish(0xb4674c, 0.89)
  const ochre = finish(0xd49d54)
  const iron = finish(0x303739, 0.46, 0.38)
  const brass = finish(0xb49565, 0.35, 0.62)
  const glaze = finish(0xf4eee1, 0.25)
  const sage = finish(0x7b916a)
  const olive = finish(0x496849)

  // Batch repeated parts by geometry and material, within this room only.
  const shapes = new Map()
  const batches = new Map()
  const frame = new THREE.Matrix4()
  const unit = new THREE.Vector3(1, 1, 1)
  const axis = new THREE.Vector3(0, 1, 0)
  const rotation = (x = 0, y = 0, z = 0) =>
    new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'))

  function shape(key, make) {
    if (!shapes.has(key)) shapes.set(key, make())
    return shapes.get(key)
  }

  function place(material, geometry, center, orientation = rotation(), size = unit) {
    if (!batches.has(material)) batches.set(material, new Map())
    const byShape = batches.get(material)
    if (!byShape.has(geometry)) byShape.set(geometry, [])
    const transform = new THREE.Matrix4().compose(vector(center), orientation, size)
    byShape.get(geometry).push(transform.premultiply(frame))
  }

  function turn(x, z, yaw, build) {
    const saved = frame.clone()
    frame.multiply(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, 0, z))
    build()
    frame.copy(saved)
  }

  function box(mat, x, y, z, w, h, d, radius = 0, angles = []) {
    if (!radius) {
      const g = shape('block', () => new THREE.BoxGeometry())
      place(mat, g, [x, y, z], rotation(...angles), new THREE.Vector3(w, h, d))
      return
    }
    const key = [w, h, d, radius].join('/')
    const g = shape(key, () => new RoundedBoxGeometry(w, h, d, radius > 0.035 ? 2 : 1, radius))
    place(mat, g, [x, y, z], rotation(...angles))
  }

  function round(mat, x, y, z, top, bottom, h, ratio = 1) {
    const taper = top / bottom
    const g = shape('round/' + taper, () => new THREE.CylinderGeometry(taper, 1, 1, 32))
    place(mat, g, [x, y, z], rotation(), new THREE.Vector3(bottom, h, bottom * ratio))
  }

  function strut(mat, start, end, radius, endRadius = radius) {
    const a = vector(start)
    const b = vector(end)
    const delta = b.clone().sub(a)
    const length = delta.length()
    const taper = endRadius / radius
    const geometry = shape('rod/' + taper, () => new THREE.CylinderGeometry(taper, 1, 1, 12))
    place(mat, geometry, a.lerp(b, 0.5).toArray(),
      new THREE.Quaternion().setFromUnitVectors(axis, delta.normalize()),
      new THREE.Vector3(radius, length, radius))
  }

  function legs(x, z, halfWidth, halfDepth, top, radius, splay = 0.04, mat = wood) {
    for (const i of [-1, 1]) for (const j of [-1, 1]) {
      strut(mat,
        [x + i * (halfWidth + splay), 0, z + j * (halfDepth + splay)],
        [x + i * halfWidth, top, z + j * halfDepth],
        radius * 0.68, radius)
    }
  }

  function plant(x, y, z, size) {
    const pot = size * 0.28
    round(clay, x, y + pot / 2, z, size * 0.142, size * 0.11, pot)
    round(clay, x, y + pot * 0.94, z, size * 0.149, size * 0.149, size * 0.025)
    round(iron, x, y + pot, z, size * 0.127, size * 0.127, size * 0.006)
    const leaf = shape('leaf', () => new THREE.SphereGeometry(1, 9, 6))
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4
      const spread = size * (0.08 + 0.022 * i)
      const offX = Math.cos(a) * spread
      const offZ = Math.sin(a) * spread
      const tip = y + size * (0.91 - 0.064 * i)
      strut(olive, [x, y + pot, z], [x + offX, tip, z + offZ], size * 0.005)
      place(i % 3 ? olive : sage, leaf, [x + offX, tip, z + offZ],
        rotation(0, -a, 0.78 - i * 0.085),
        new THREE.Vector3(size * 0.137, size * 0.016, size * 0.056))
    }
  }

  function vessel(x, y, z, h, mat = glaze) {
    const profile = [[0, 0], [0.26, 0], [0.34, 0.09], [0.36, 0.44],
      [0.31, 0.6], [0.15, 0.76], [0.14, 1], [0.106, 1], [0.105, 0.75], [0, 0.7]]
    const g = shape('vessel', () => new THREE.LatheGeometry(
      profile.map(([r, t]) => new THREE.Vector2(r, t)), 28
    ))
    place(mat, g, [x, y, z], rotation(), new THREE.Vector3(h, h, h))
  }

  function books(x, y, z) {
    for (let i = 0; i < 3; i++) {
      const yaw = [-0.08, 0.12, 0.035][i]
      const w = 0.27 - 0.02 * i
      const d = 0.19 - 0.012 * i
      box([denim, clay, sand][i], x, y + 0.016, z, w, 0.032, d, 0.003, [0, yaw, 0])
      box(ecru, x + 0.005, y + 0.016, z, w - 0.018, 0.022, d + 0.002, 0, [0, yaw, 0])
      y += 0.032
    }
  }

  function cabinet(x, z, w, h, d, count) {
    const foot = 0.145
    legs(x, z, w / 2 - 0.067, d / 2 - 0.065, foot, 0.023, 0.021)
    box(wood, x, (h + foot) / 2, z, w, h - foot, d, 0.009)
    box(iron, x, (h + foot) / 2, z + d / 2, w - 0.031, h - foot - 0.028, 0.005)
    const pitch = (w - 0.034) / count
    for (let i = 0; i < count; i++) {
      const u = x + (i + 0.5 - count / 2) * pitch
      box(wood, u, (h + foot) / 2, z + d / 2 + 0.012,
        pitch - 0.005, h - foot - 0.036, 0.018, 0.003)
      strut(brass, [u, h - 0.079, z + d / 2 + 0.021],
        [u, h - 0.079, z + d / 2 + 0.047], 0.011, 0.016)
    }
  }

  function chair(x, z, yaw, mat) {
    turn(x, z, yaw, () => {
      legs(0, 0, 0.162, 0.144, 0.414, 0.024)
      box(wood, 0, 0.418, 0, 0.465, 0.047, 0.43, 0.022)
      box(mat, 0, 0.459, -0.01, 0.446, 0.065, 0.408, 0.03)
      for (const sign of [-1, 1]) {
        strut(wood, [sign * 0.177, 0.404, 0.142], [sign * 0.194, 0.797, 0.215], 0.017)
      }
      const back = shape('chair-back', () => {
        const path = new THREE.Shape()
        const a = -pi / 2
        path.absarc(0, 0, 0.38, a - 0.74, a + 0.74, false)
        path.absarc(0, 0, 0.35, a + 0.74, a - 0.74, true)
        path.closePath()
        return new THREE.ExtrudeGeometry(path, {
          depth: 0.151, bevelThickness: 0.005, bevelSize: 0.004,
          bevelSegments: 2, curveSegments: 12
        }).rotateX(-pi / 2)
      })
      place(wood, back, [0, 0.684, -0.092])
    })
  }

  if (room.kind === 'lounge') {
    legs(0, 0.575, 1.127, 0.353, 0.168, 0.04)
    box(wood, 0, 0.183, 0.575, 2.52, 0.093, 0.967, 0.022)
    box(fjord, 0, 0.309, 0.566, 2.53, 0.223, 0.964, 0.065)
    box(denim, 0, 0.592, 0.191, 2.438, 0.758, 0.219, 0.077, [-0.082])
    for (const side of [-1, 1]) {
      box(fjord, side * 1.172, 0.49, 0.618, 0.213, 0.484, 0.921, 0.081)
      box(fjord, side * 0.529, 0.455, 0.663, 1.046, 0.181, 0.865, 0.078)
      box(fjord, side * 0.524, 0.745, 0.359, 1.044, 0.593, 0.262, 0.114, [-0.164])
      box(side < 0 ? clay : ecru, side * 0.839, 0.78, 0.609, 0.451, 0.449, 0.174,
        0.084, [-0.22, side * 0.19, side * 0.16])
    }
    box(sand, -0.33, 0.674, 0.656, 0.635, 0.269, 0.193, 0.093, [-0.18])
    plant(-1.681, 0, 0.562, 1.214)
    cabinet(1.663, 0.486, 0.55, 0.545, 0.476, 1)
    vessel(1.661, 0.545, 0.493, 0.267, ochre)
    turn(0.018, 1.973, -0.1, () => {
      for (const s of [-1, 1]) {
        box(wood, 0.43 * s, 0.18, 0, 0.081, 0.36, 0.467, 0.015, [0, s * 0.14])
      }
      round(wood, 0, 0.371, 0, 0.764, 0.747, 0.054, 0.546)
      books(-0.233, 0.398, 0.013)
      vessel(0.243, 0.398, -0.035, 0.183)
    })
  }

  if (room.kind === 'sleep') {
    box(wood, 0, 0.681, 0.111, 2.002, 1.237, 0.083, 0.028)
    for (const s of [-1, 1]) {
      box(sand, s * 0.47, 0.81, 0.171, 0.925, 0.803, 0.118, 0.044)
      cabinet(1.334 * s, 0.364, 0.551, 0.511, 0.462, 1)
    }
    books(-1.325, 0.511, 0.374)
    plant(1.336, 0.511, 0.386, 0.48)
    legs(0, 1.177, 0.803, 0.865, 0.224, 0.047, 0.012)
    box(wood, 0, 0.247, 1.177, 1.91, 0.148, 2.054, 0.042)
    box(ecru, 0, 0.433, 1.183, 1.842, 0.261, 1.985, 0.086)
    box(ecru, 0, 0.552, 1.523, 1.924, 0.185, 1.442, 0.082)
    box(sand, 0, 0.634, 0.896, 1.917, 0.088, 0.233, 0.042)
    for (const s of [-1, 1]) {
      box(ecru, s * 0.442, 0.67, 0.439, 0.825, 0.239, 0.463, 0.105,
        [-0.36, s * 0.05, 0])
      box(fjord, s * 0.386, 0.696, 0.661, 0.598, 0.243, 0.226, 0.095,
        [-0.26, -s * 0.1, s * 0.027])
      box(clay, s * 0.959, 0.469, 1.785, 0.052, 0.378, 0.497, 0.024)
    }
    box(clay, 0, 0.641, 1.785, 1.957, 0.065, 0.498, 0.031)
    for (const s of [-1, 1]) {
      box(ochre, 0, 0.674, 1.785 + s * 0.176, 1.911, 0.003, 0.013)
    }
  }

  if (room.kind === 'work') {
    legs(-0.394, 0.541, 0.834, 0.312, 0.742, 0.04, 0.049)
    box(wood, -0.394, 0.743, 0.548, 1.964, 0.065, 0.85, 0.015)
    box(wood, -0.394, 0.645, 0.235, 1.653, 0.151, 0.038, 0.009)
    box(iron, -0.417, 0.79, 0.394, 0.312, 0.029, 0.193, 0.012)
    strut(iron, [-0.417, 0.79, 0.356], [-0.417, 1.17, 0.356], 0.024)
    box(iron, -0.417, 1.186, 0.42, 0.88, 0.508, 0.054, 0.021, [-0.045])
    box(denim, -0.417, 1.19, 0.449, 0.853, 0.475, 0.008, 0.004, [-0.045])
    box(denim, -0.355, 0.78, 0.724, 0.802, 0.008, 0.332, 0.004)
    box(ecru, -0.415, 0.794, 0.717, 0.475, 0.022, 0.167, 0.008)
    for (let i = 0; i < 4; i++) {
      box(sand, -0.415, 0.806, 0.657 + i * 0.037, 0.428, 0.003, 0.021)
    }
    box(glaze, -0.066, 0.798, 0.735, 0.069, 0.036, 0.111, 0.018)
    books(-1.067, 0.776, 0.608)
    plant(0.351, 0.776, 0.407, 0.517)
    chair(-0.417, 1.38, -0.13, clay)
    cabinet(1.181, 0.461, 0.872, 0.842, 0.5, 2)
    vessel(1.392, 0.842, 0.445, 0.359, fjord)
    for (let i = 0; i < 5; i++) {
      const h = 0.221 + (i * 3 % 5) * 0.019
      box([clay, ecru, denim, sand, ochre][i], 0.887 + i * 0.049,
        0.842 + h / 2, 0.452, 0.047, h, 0.179, 0.003)
    }
  }

  if (room.kind === 'dining') {
    turn(0, 1.504, 0, () => {
      legs(0, 0, 0.82, 0.311, 0.731, 0.043, 0.048)
      box(wood, 0, 0.736, 0, 1.971, 0.069, 0.964, 0.031)
      for (const s of [-1, 1]) {
        box(wood, 0, 0.673, s * 0.323, 1.647, 0.095, 0.037, 0.01)
        for (const x of [-0.468, 0.468]) chair(x, s * 0.796, s > 0 ? 0 : pi, s > 0 ? fjord : sand)
      }
      vessel(0.09, 0.771, -0.041, 0.261, glaze)
      round(clay, -0.28, 0.799, 0.023, 0.127, 0.091, 0.056)
      round(ochre, -0.28, 0.828, 0.023, 0.103, 0.103, 0.003)
    })
    plant(1.399, 0, 0.51, 1.055)
  }

  for (const [material, byShape] of batches) {
    for (const [geometry, transforms] of byShape) {
      const repeated = transforms.length > 1
      const mesh = repeated
        ? new THREE.InstancedMesh(geometry, material, transforms.length)
        : new THREE.Mesh(geometry, material)
      if (repeated) {
        transforms.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
        mesh.instanceMatrix.needsUpdate = true
      } else {
        transforms[0].decompose(mesh.position, mesh.quaternion, mesh.scale)
      }
      mesh.castShadow = true
      mesh.receiveShadow = true
      layout.add(mesh)
    }
  }
}
