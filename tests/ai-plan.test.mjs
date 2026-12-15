import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { planFurnitureWithAI } from '../src/furniture-ai.js'
import { buildBreakerSchedule } from '../src/mep.js'
import { planMepWithAI } from '../src/mep-ai.js'
import { validateProject } from '../src/validate.js'

const exampleSrc = await readFile(new URL('../example/project.json', import.meta.url), 'utf8')
const exampleProject = () => JSON.parse(exampleSrc)

test('planMepWithAI 支持自然语言水电需求解析、正交增补回路与配电箱线径/空开计算', async () => {
  const proj = exampleProject()
  const brief = '卧室加电动窗帘盒插座和双控开关，厨房配4平方洗碗机与净水角阀，影音室预埋全景声暗管，地暖分水器'
  const res = await planMepWithAI({ project: proj, brief, preferAI: false })
  assert.equal(res.ok, true)
  assert.equal(res.source, 'local-nlp')
  assert.ok(res.extraCount >= 4, '应解析出至少 4 项定制点位')
  assert.ok(res.routes.length > 4)
  assert.ok(res.notes.length >= 2)
  assert.equal(validateProject({ ...proj, routes: res.routes }).routes.length, res.routes.length)

  const brk = buildBreakerSchedule({ ...proj, routes: res.routes })
  assert.ok(brk.rows.length === res.routes.length)
  assert.ok(brk.totalInstalledKw > 5)
  assert.ok(brk.rows.some(r => /4mm²|C25A/.test(r.wire + ' ' + r.breaker)))
})

test('planFurnitureWithAI 支持自然语言家具软装布局规划，产出合规可拖拽独立件且不越界', async () => {
  const proj = exampleProject()
  const bedroom = proj.rooms.find(r => r.kind === 'sleep')
  const res = await planFurnitureWithAI({
    project: proj,
    roomId: bedroom.id,
    brief: '把双人床改为靠东墙摆放，增加意式胡桃木书桌、休闲单人椅、球形落地灯和橄榄绿植',
    preferAI: false
  })
  assert.equal(res.ok, true)
  assert.ok(res.count >= 6)
  assert.ok(res.items.some(it => /书桌/.test(it.name)))
  assert.ok(res.items.some(it => /单人沙发|休闲/.test(it.name)))
  assert.ok(res.items.some(it => /绿植|橄榄/.test(it.name)))
  for (const it of res.items) {
    assert.ok(it.position[0] > 0 && it.position[0] < bedroom.width)
    assert.ok(it.position[2] > 0 && it.position[2] < bedroom.depth)
  }
  const merged = {
    ...proj,
    version: 2,
    rooms: proj.rooms.map(r => r.id === bedroom.id ? { ...r, customFurnished: true } : r),
    items: res.items
  }
  assert.equal(validateProject(merged), merged)
})
