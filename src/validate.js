// 所有坐标均为米。房间从 (x, 0, z) 向坐标正方向延伸，共用边界不算重叠。
const EPS = 1e-8
const surfaces = ['floor', 'wall', 'wood']
const reservedIds = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype'])
const reservedFiles = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i
const imageFile = /^[a-z0-9][a-z0-9_-]{0,95}\.(?:png|jpe?g|webp)$/i
const drawingFile = /^[a-z0-9][a-z0-9_-]{0,95}\.(?:png|jpe?g|webp|pdf)$/i

// 只在错误中使用协议规定的字段名和数组下标，不回显输入内容。
function fail(path, reason) {
  throw new Error(path + ' ' + reason)
}

function fields(value, path, required, optional = []) {
  if (!value || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail(path, '应为对象')
  }
  for (const key of Reflect.ownKeys(value)) {
    if (!required.includes(key) && !optional.includes(key)) fail(path, '含有未定义的字段')
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')) {
      fail(path + '.' + key, '应为普通数据字段')
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail(path + '.' + key, '缺少必填字段')
  }
}

function list(value, path, minimum, maximum) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    fail(path, '应为数组，元素数量应在 ' + minimum + ' 至 ' + maximum + ' 之间')
  }
}

function text(value, path, maximum) {
  if (typeof value !== 'string' || value.length > maximum || !value.trim() ||
      /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value)) {
    fail(path, '应为非空单行文本，最多 ' + maximum + ' 个字符')
  }
}

function choice(value, path, allowed) {
  if (!allowed.includes(value)) fail(path, '仅支持 ' + allowed.join('、'))
}

function range(value, path, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    fail(path, '应为 ' + minimum + ' 至 ' + maximum + ' 之间的有限数值，单位为米')
  }
}

function file(value, path, drawing) {
  if (typeof value !== 'string' || !(drawing ? drawingFile : imageFile).test(value) ||
      reservedFiles.test(value)) {
    const formats = 'PNG、JPG、JPEG、WebP' + (drawing ? '、PDF' : '')
    fail(path, '应使用本地文件名，主名为 1 至 96 个英数字、短横线或下划线，以英数字开头，支持 ' + formats)
  }
}

function group(items, path, minimum, maximum, required, optional, check) {
  list(items, path, minimum, maximum)
  const index = new Map()
  for (let i = 0; i < items.length; i++) {
    const row = items[i]
    const at = path + '[' + i + ']'
    fields(row, at, ['id', 'name', ...required], optional)
    if (typeof row.id !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/i.test(row.id) || reservedIds.has(row.id)) {
      fail(at + '.id', '须用非保留名称，以英文字母开头，仅含英数字、下划线或短横线，最多 48 个字符')
    }
    if (index.has(row.id)) fail(at + '.id', '与同一列表内的其他 ID 重复')
    text(row.name, at + '.name', 80)
    check(row, at, index)
    index.set(row.id, row)
  }
  return index
}

function overlaps(a, b) {
  return a.x < b.x + b.width - EPS && b.x < a.x + a.width - EPS &&
    a.z < b.z + b.depth - EPS && b.z < a.z + a.depth - EPS
}

function contains(room, [x, y, z]) {
  return x >= room.x - EPS && x <= room.x + room.width + EPS &&
    z >= room.z - EPS && z <= room.z + room.depth + EPS && y <= room.height + EPS
}

/** 校验从 JSON 解析的完整项目。成功时返回输入对象，不修改原数据。 */
export function validateProject(value) {
  fields(value, '项目', ['version', 'title', 'rooms', 'materials', 'routes'])
  if (value.version !== 1) fail('version', '当前仅支持数字版本 1')
  text(value.title, 'title', 100)

  const materials = group(value.materials, 'materials', 3, 256,
    ['surface', 'color'], ['pattern', 'texture'], (item, at) => {
      choice(item.surface, at + '.surface', surfaces)
      if (typeof item.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(item.color)) {
        fail(at + '.color', '应为六位十六进制颜色 #rrggbb')
      }
      if (Object.hasOwn(item, 'pattern')) choice(item.pattern, at + '.pattern', ['oak', 'stone', 'plain'])
      if (Object.hasOwn(item, 'texture')) file(item.texture, at + '.texture', false)
    })

  const rooms = group(value.rooms, 'rooms', 1, 128,
    ['x', 'z', 'width', 'depth', 'height', 'kind', 'finishes'], ['drawing'], (room, at, previous) => {
      choice(room.kind, at + '.kind', ['lounge', 'sleep', 'work', 'dining', 'empty'])
      range(room.x, at + '.x', -1000, 1000)
      range(room.z, at + '.z', -1000, 1000)
      range(room.width, at + '.width', 0.5, 100)
      range(room.depth, at + '.depth', 0.5, 100)
      range(room.height, at + '.height', 1, 20)
      if (room.x + room.width > 1000 + EPS) fail(at + '.width', '房间右边界超出 1000 米')
      if (room.z + room.depth > 1000 + EPS) fail(at + '.depth', '房间下边界超出 1000 米')
      if (Object.hasOwn(room, 'drawing')) file(room.drawing, at + '.drawing', true)
      fields(room.finishes, at + '.finishes', surfaces)
      for (const surface of surfaces) {
        const material = materials.get(room.finishes[surface])
        const field = at + '.finishes.' + surface
        if (!material) fail(field, '未找到引用的材质')
        if (material.surface !== surface) fail(field, '引用的材质用途不匹配')
      }
      let n = 0
      for (const other of previous.values()) {
        if (overlaps(room, other)) fail(at, '与 rooms[' + n + '] 的平面范围重叠')
        n++
      }
    })

  group(value.routes, 'routes', 0, 512,
    ['kind', 'room', 'detail', 'points'], [], (route, at) => {
      choice(route.kind, at + '.kind', ['water', 'power', 'light', 'network'])
      const owner = rooms.get(route.room)
      if (!owner) fail(at + '.room', '未找到引用的房间')
      text(route.detail, at + '.detail', 300)
      list(route.points, at + '.points', 2, 256)
      // 允许跨房间的折线。仅核对给定顶点，未推断顶点之间的可通行性。
      let touchesOwner = false
      for (let i = 0; i < route.points.length; i++) {
        const point = route.points[i]
        const field = at + '.points[' + i + ']'
        if (!Array.isArray(point) || point.length !== 3) fail(field, '应为 [x, y, z] 三个坐标')
        range(point[0], field + '[0]', -1000, 1000)
        range(point[1], field + '[1]', 0, 20)
        range(point[2], field + '[2]', -1000, 1000)
        if (contains(owner, point)) touchesOwner = true
        else if (!value.rooms.some(room => contains(room, point))) fail(field, '超出所有房间的空间范围')
        if (i > 0 && point.every((v, k) => v === route.points[i - 1][k])) fail(field, '与前一个点重合')
      }
      if (!touchesOwner) fail(at + '.points', '至少一个点须位于所属房间内或边界上')
    })
  return value
}
