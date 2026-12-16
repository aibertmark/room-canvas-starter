import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveWalls, inspectDesign, fits, routeInside } from '../src/design.js'
import { generateBoqCsv, generateCadSvg, collectCadSchedules } from '../src/cad.js'
import { validateProject } from '../src/validate.js'

function fixture(n=1) {
  const p = JSON.parse(readFileSync(new URL('../example/project.json', import.meta.url)))
  return { ...p, version:2, rooms:p.rooms.slice(0,n), routes:[] }
}

test('共享墙洞口按邻室方向反算，门表只计一次，移动后无旧洞', () => {
  const p=fixture(2)
  const door={id:'door',kind:'door',offset:1,width:.9,height:2.1,wall:1}
  p.rooms[0].openings=[door]
  const model=resolveWalls(validateProject(p))
  assert.ok(Math.abs(model.rooms[1].openings[0].offset-2.2)<1e-8)
  assert.equal(collectCadSchedules(model).openings[0].count,1)
  door.offset=1.5
  assert.ok(Math.abs(resolveWalls(p).rooms[1].openings[0].offset-1.7)<1e-8)
  assert.equal(p.rooms[1].openings,undefined)
  p.rooms[1].openings=[{...door,wall:3,offset:1.6}]
  assert.throws(()=>validateProject(p),/冲突/)
})

test('开放墙扣除墙面与踢脚，空线路不产生回路、排水或辅材',()=>{
  const p=fixture()
  p.rooms[0].openWalls=[0]
  assert.match(generateBoqCsv(p),/"36.4","13"/)
  assert.equal(collectCadSchedules(p).breakerSchedule.rows.length,0)
  assert.doesNotMatch(generateBoqCsv(p),/地漏|暗装接线底盒/)
})

test('SVG 实际尺寸随比例变化，保持原始毫米坐标',()=>{
  const p=fixture()
  const widths=[50,100].map(paperScale=>{
    const svg=generateCadSvg(p,{sheet:'arch',paperScale})
    const [,mm,units]=svg.match(/width="([\d.]+)mm".*?viewBox="0 0 ([\d.]+)/)
    assert.ok(Math.abs(mm*paperScale-units)<.1)
    return +mm
  })
  assert.equal(widths[0],2*widths[1])
})

test('凹口外的家具与穿越凹口的线段均提示，未经复核不计量',()=>{
  const p=fixture(), room=p.rooms[0]
  for (const k of ['x','z','width','depth']) delete room[k]
  room.contour=[[0,0],[4,0],[4,1],[1,1],[1,3],[0,3]]
  room.customFurnished=true
  p.items=[{id:'desk',name:'桌',room:room.id,position:[3,0,2],size:[.7,.6,.4]}]
  const line={id:'route',room:room.id,name:'示例',kind:'light',detail:'测试',points:[[.5,1,2.5],[3.5,1,.5]]}
  p.routes=[line]
  assert.equal(fits(room,p.items[0]),false)
  assert.equal(routeInside(p,line),false)
  assert.equal(inspectDesign(p).length,2)
  assert.match(generateBoqCsv(p),/未计量/)
  line.status='verified'
  assert.throws(()=>validateProject(p),/中段/)
  line.points.splice(1,0,[.5,1,.5])
  assert.equal(routeInside(validateProject(p),line),true)
})

import { packDesign, unpackDesign, estimate } from '../src/design.js'
import { sheetTitles } from '../src/cad.js'
test('两案独立往返、墙面价格按开放边扣减，拒绝嵌套比选',()=>{
  const {project,other}=unpackDesign(fixture())
  project.rooms[0].wallFinishes={0:'almond'}
  project.rooms[0].openWalls=[1]
  project.materials.find(m=>m.id==='almond').unitPrice=100
  const saved=validateProject(JSON.parse(JSON.stringify(packDesign(project,'B',other))))
  const pair=unpackDesign(saved)
  assert.equal(pair.scheme,'B')
  assert.equal(pair.other.rooms[0].wallFinishes,undefined)
  assert.equal(estimate(pair.project).total,4028)
  assert.equal(estimate(pair.other).total,0)
  saved.comparison.other.comparison={}
  assert.throws(()=>validateProject(saved),/嵌套/)
})
test('图册按单页预览并保留最外侧实测轴线',()=>{
  const p=fixture(4)
  p.rooms[1].width=3.405
  assert.ok(sheetTitles(p,{}).length>4)
  const svg=generateCadSvg(p,{page:0})
  assert.match(svg,/总宽 8205/)
  assert.doesNotMatch(svg,/>3404<|配电箱水电施工明细总表/)
})
