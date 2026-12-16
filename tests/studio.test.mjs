import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {estimate} from '../src/design.js'
import {generateCadDxf,generateBoqCsv} from '../src/cad.js'
import {validateProject} from '../src/validate.js'
import {holePattern} from '../src/detail.js'
const fixture=()=>JSON.parse(readFileSync(new URL('../example/tour.json',import.meta.url)))
test('隔墙扣洞、双面损耗、玻璃单面与分层报价',()=>{
  const p=fixture()
  p.materials.find(m=>m.id==='almond').unitPrice=80
  const before=estimate(p).total
  p.walls=[{id:'part',name:'实墙',a:[0,0],b:[4,0],height:3,material:'almond',openings:[{id:'door',offset:1,kind:'door',height:2,width:1}]},
    {id:'glass1',name:'玻璃',a:[0,0],b:[0,3],height:2,material:'glass',level:-1,unitPrice:200}]
  validateProject(p)
  assert.equal(estimate(p).total-before,21*80+1200)
  assert.equal(estimate(p,-1).total,1200)
  assert.match(generateBoqCsv(p),/玻璃净面积/)
  const dxf=generateCadDxf(p,{sheet:'arch'})
  for(const type of ['DIMENSION','HATCH']) assert.ok(dxf.includes('0\r\n'+type+'\r\n'))
  assert.doesNotMatch(dxf,/NaN|undefined/)
})
test('成组生成系统孔、杯孔、配合孔，保留 A 面坐标和指定面',()=>{
  const spec={part:'侧板1',face:'B',axis:'y',x:36,y:40,d:5,depth:10,count:3,pitch:160,offset:-9,spacing:45,pilot:4,pilotDepth:8}
  assert.deepEqual(holePattern({...spec,kind:'system'}).map(h=>h.y),[40,72,104])
  const hinge=holePattern({...spec,kind:'hinge'})
  assert.equal(hinge.length,9)
  assert.equal(hinge[0].d,35)
  assert.equal(hinge[1].x,27)
  assert.equal(holePattern({...spec,kind:'cam',mate:'侧板2',mateX:10,mateY:30})[3].y,190)
  assert.throws(()=>holePattern({...spec,kind:'cam',mate:spec.part}))
})
