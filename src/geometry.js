// 二维/三维共用的房间轮廓与多边形几何工具，所有长度单位均为米（X 向右、Z 向下）。
export const EPS = 1e-8

export function roomContour(room) {
  if (Array.isArray(room.contour) && room.contour.length >= 3) return room.contour
  const { x, z, width, depth } = room
  return [[x, z], [x + width, z], [x + width, z + depth], [x, z + depth]]
}

export function signedArea(contour) {
  let sum = 0
  for (let i = 0; i < contour.length; i++) {
    const [x1, z1] = contour[i]
    const [x2, z2] = contour[(i + 1) % contour.length]
    sum += x1 * z2 - x2 * z1
  }
  return sum / 2
}

export function roomArea(room) {
  return Math.abs(signedArea(roomContour(room)))
}

export function contourBounds(contour) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const [x, z] of contour) {
    if (x < minX) minX = x
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (z > maxZ) maxZ = z
  }
  return { x: minX, z: minZ, width: maxX - minX, depth: maxZ - minZ, maxX, maxZ }
}

export function roomBounds(room) {
  if (!Array.isArray(room.contour) || room.contour.length < 3) {
    return {
      x: room.x, z: room.z, width: room.width, depth: room.depth,
      maxX: room.x + room.width, maxZ: room.z + room.depth
    }
  }
  return contourBounds(room.contour)
}

export function contourWalls(contour) {
  const orient = signedArea(contour) >= 0 ? 1 : -1
  const walls = []
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i]
    const b = contour[(i + 1) % contour.length]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const length = Math.hypot(dx, dz)
    const dir = length > 0 ? [dx / length, dz / length] : [0, 0]
    const inward = length > 0 ? [-orient * dz / length, orient * dx / length] : [0, 0]
    walls.push({ index: i, a, b, length, dir, inward })
  }
  return walls
}

export function roomWalls(room) {
  return contourWalls(roomContour(room))
}

export function pointOnSegment(px, pz, a, b, eps = EPS) {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const lenSq = dx * dx + dz * dz
  if (lenSq <= eps * eps) return Math.hypot(px - a[0], pz - a[1]) <= eps
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / lenSq))
  return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz)) <= eps
}

function rayInside(px, pz, contour) {
  let inside = false
  for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
    const [xi, zi] = contour[i]
    const [xj, zj] = contour[j]
    if (((zi > pz) !== (zj > pz)) && (px < (xj - xi) * (pz - zi) / (zj - zi) + xi)) {
      inside = !inside
    }
  }
  return inside
}

export function pointInPolygon(px, pz, contour, eps = EPS) {
  for (let i = 0; i < contour.length; i++) {
    if (pointOnSegment(px, pz, contour[i], contour[(i + 1) % contour.length], eps)) return true
  }
  return rayInside(px, pz, contour)
}

export function pointStrictlyInside(px, pz, contour, eps = 1e-6) {
  for (let i = 0; i < contour.length; i++) {
    if (pointOnSegment(px, pz, contour[i], contour[(i + 1) % contour.length], eps)) return false
  }
  return rayInside(px, pz, contour)
}

function cross(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function segmentsProperlyIntersect(a, b, c, d, eps = EPS) {
  const o1 = cross(a, b, c)
  const o2 = cross(a, b, d)
  const o3 = cross(c, d, a)
  const o4 = cross(c, d, b)
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
}

function segmentsTouchOrIntersect(a, b, c, d, eps = EPS) {
  if (segmentsProperlyIntersect(a, b, c, d, eps)) return true
  return pointOnSegment(c[0], c[1], a, b, eps) ||
    pointOnSegment(d[0], d[1], a, b, eps) ||
    pointOnSegment(a[0], a[1], c, d, eps) ||
    pointOnSegment(b[0], b[1], c, d, eps)
}

export function isSimplePolygon(contour, eps = EPS) {
  const n = contour.length
  if (n < 3) return false
  for (let i = 0; i < n; i++) {
    const a = contour[i]
    const b = contour[(i + 1) % n]
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= eps) return false
  }
  if (Math.abs(signedArea(contour)) <= eps) return false
  for (let i = 0; i < n; i++) {
    const a = contour[i]
    const b = contour[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (segmentsTouchOrIntersect(a, b, contour[j], contour[(j + 1) % n], eps)) return false
    }
  }
  return true
}

function polygonInteriorSamples(contour) {
  const samples = [contourCentroid(contour)]
  for (const wall of contourWalls(contour)) {
    const mx = (wall.a[0] + wall.b[0]) / 2
    const mz = (wall.a[1] + wall.b[1]) / 2
    const step = Math.min(1e-3, wall.length * 0.05)
    const sx = mx + wall.inward[0] * step
    const sz = mz + wall.inward[1] * step
    if (pointStrictlyInside(sx, sz, contour, 1e-7)) samples.push([sx, sz])
  }
  return samples
}

export function polygonsOverlap(contourA, contourB, eps = EPS) {
  const boxA = contourBounds(contourA)
  const boxB = contourBounds(contourB)
  if (!(boxA.x < boxB.maxX - eps && boxB.x < boxA.maxX - eps &&
        boxA.z < boxB.maxZ - eps && boxB.z < boxA.maxZ - eps)) {
    return false
  }
  for (let i = 0; i < contourA.length; i++) {
    const a1 = contourA[i]
    const a2 = contourA[(i + 1) % contourA.length]
    for (let j = 0; j < contourB.length; j++) {
      const b1 = contourB[j]
      const b2 = contourB[(j + 1) % contourB.length]
      if (segmentsProperlyIntersect(a1, a2, b1, b2, eps)) return true
    }
  }
  for (const [x, z] of contourA) {
    if (pointStrictlyInside(x, z, contourB, 1e-6)) return true
  }
  for (const [x, z] of contourB) {
    if (pointStrictlyInside(x, z, contourA, 1e-6)) return true
  }
  for (const [x, z] of polygonInteriorSamples(contourA)) {
    if (pointStrictlyInside(x, z, contourB, 1e-6)) return true
  }
  for (const [x, z] of polygonInteriorSamples(contourB)) {
    if (pointStrictlyInside(x, z, contourA, 1e-6)) return true
  }
  return false
}

export function contourCentroid(contour) {
  const area2 = signedArea(contour) * 6
  if (Math.abs(area2) > EPS) {
    let cx = 0, cz = 0
    for (let i = 0; i < contour.length; i++) {
      const [x1, z1] = contour[i]
      const [x2, z2] = contour[(i + 1) % contour.length]
      const crossTerm = x1 * z2 - x2 * z1
      cx += (x1 + x2) * crossTerm
      cz += (z1 + z2) * crossTerm
    }
    const candidate = [cx / area2, cz / area2]
    if (pointStrictlyInside(candidate[0], candidate[1], contour, 1e-5)) return candidate
  }
  // 凹多边形质心落在外部时，沿多条水平扫描线选取最长内部线段中点。
  const zs = [...new Set(contour.map(p => p[1]))].sort((a, b) => a - b)
  let bestSpan = -1
  let bestPoint = [(contourBounds(contour).x + contourBounds(contour).maxX) / 2,
    (contourBounds(contour).z + contourBounds(contour).maxZ) / 2]
  for (let i = 0; i < zs.length - 1; i++) {
    const z = (zs[i] + zs[i + 1]) / 2
    const xs = []
    for (let j = 0; j < contour.length; j++) {
      const [x1, z1] = contour[j]
      const [x2, z2] = contour[(j + 1) % contour.length]
      if ((z1 > z) !== (z2 > z)) xs.push(x1 + (z - z1) * (x2 - x1) / (z2 - z1))
    }
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k]
      if (span > bestSpan) {
        bestSpan = span
        bestPoint = [(xs[k] + xs[k + 1]) / 2, z]
      }
    }
  }
  return bestPoint
}

export function roomCentroid(room) {
  return contourCentroid(roomContour(room))
}

export function openingSill(opening) {
  return typeof opening.sill === 'number' ? opening.sill : (opening.kind === 'window' ? 0.9 : 0)
}

export function roomElevation(room) {
  return typeof room.elevation === 'number' ? room.elevation : 0
}

export function roomLevel(room) {
  return Number.isInteger(room.level) ? room.level : 1
}

export function formatLevel(level) {
  return level < 0 ? 'B' + Math.abs(level) : level + 'F'
}

/** 两个房间仅在垂直高度区间有交集时，才可能发生实体空间重叠（天然支持上下楼层与挑空空间）。 */
export function roomsVerticallyOverlap(a, b, eps = EPS) {
  const a0 = roomElevation(a), a1 = a0 + a.height
  const b0 = roomElevation(b), b1 = b0 + b.height
  return a0 < b1 - eps && b0 < a1 - eps
}
