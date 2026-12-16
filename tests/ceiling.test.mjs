import assert from 'node:assert/strict'
import test from 'node:test'
import { ceilingParts, inset } from '../src/ceiling.js'
import { pointInPolygon } from '../src/geometry.js'
import { validateProject } from '../src/validate.js'

const contour = [[0, 0], [6, 0], [6, 3], [4, 3], [4, 5], [0, 5]]
const room = extra => ({ id: 'r', name: '房', kind: 'lounge', contour, height: 3, elevation: 1, finishes: { floor: 'f', wall: 'w', wood: 'o' }, ceiling: { type: 'floating' }, ...extra })

test('悬浮边吊沿 L 形轮廓内缩，灯带藏在翻边之上', () => {
  assert.deepEqual(inset(contour, .5).map(p => p.map(v => +v.toFixed(6))), [[.5, .5], [5.5, .5], [5.5, 2.5], [3.5, 2.5], [3.5, 4.5], [.5, 4.5]])
  const parts = Object.fromEntries(ceilingParts(room()).map(p => [p.material, p]))
  for (const { positions } of Object.values(parts)) for (let i = 0; i < positions.length; i += 3) {
    assert.ok(pointInPolygon(positions[i], positions[i + 2], contour))
    assert.ok(positions[i + 1] >= 1 + 3 - .2 - 1e-9 && positions[i + 1] <= 4)
  }
  const ys = p => p.positions.filter((_, i) => i % 3 === 1)
  // The strip sits above the slab and below the rim of the lip, so it cannot be seen from the floor.
  assert.ok(Math.min(...ys(parts.led)) > Math.min(...ys(parts.plaster)))
  assert.ok(Math.max(...ys(parts.led)) < Math.max(...ys(parts.plaster)))
  assert.equal(parts.wash.alphas.length, parts.wash.positions.length / 3)
})

test('边吊避开楼梯洞口与已去除的墙，平顶房间不生成', () => {
  const hole = { x: .1, z: 1, width: 1.5, depth: 2 }
  for (const { positions } of ceilingParts(room({ _ceilingHoles: [hole] }))) for (let i = 0; i < positions.length; i += 3) {
    assert.ok(!(positions[i] > hole.x && positions[i] < hole.x + hole.width && positions[i + 2] > hole.z && positions[i + 2] < hole.z + hole.depth))
  }
  const size = r => ceilingParts(r).reduce((n, p) => n + p.positions.length, 0)
  assert.ok(size(room({ openWalls: [0] })) < size(room()))
  assert.deepEqual(ceilingParts(room({ ceiling: undefined })), [])
  const project = { version: 2, title: 't', rooms: [room()], routes: [], materials: [['f', 'floor'], ['w', 'wall'], ['o', 'wood']].map(([id, surface]) => ({ id, name: id, surface, color: '#aabbcc' })) }
  validateProject(project)
  project.rooms[0].ceiling.drop = 3
  assert.throws(() => validateProject(project), /drop/)
})
