import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { collectCadSchedules, generateBoqCsv, generateCadDxf, generateCadSvg } from '../src/cad.js'
import { parseDxf } from '../src/dxf.js'

const exampleSrc = await readFile(new URL('../example/project.json', import.meta.url), 'utf8')
const exampleProject = () => JSON.parse(exampleSrc)

test('generateCadDxf 导出合法 AutoCAD R12 毫米级施工图，包含建筑墙体、轴网、尺寸、家具与水电全专业图层', () => {
  const proj = exampleProject()
  const dxf = generateCadDxf(proj, { sheet: 'all', paperScale: 50 })
  assert.ok(dxf.includes('AC1009'), '应声明 R12 标准版本 AC1009')
  assert.ok(dxf.includes('$INSUNITS\r\n70\r\n4'), '应设置为毫米单位 ($INSUNITS=4)')
  for (const layer of ['A-WALL', 'A-GRID', 'A-DIMS', 'A-FURN', 'A-CEIL', 'A-CEIL-COVE', 'A-ELEV', 'E-SW-LINK', 'M-WATER', 'E-POWER', 'E-LIGHT', 'E-NET', 'A-TITLE']) {
    assert.ok(dxf.includes(`\r\n${layer}\r\n`), `DXF 应包含标准图层 ${layer}`)
  }
  assert.ok(dxf.includes('\r\nLINE\r\n'))
  assert.ok(dxf.includes('\r\nCIRCLE\r\n'))
  assert.ok(dxf.includes('\r\nTEXT\r\n'))
  assert.ok(dxf.trim().endsWith('EOF'))

  // 验证导出的 DXF 可被解析器无错解析并识别为毫米单位
  const parsed = parseDxf(dxf)
  assert.equal(parsed.unitGuess, 'mm')
  assert.ok(parsed.lineCount > 20)
})

test('generateCadSvg 与 collectCadSchedules 生成完整矢量施工蓝图、统计明细与水电回路表', () => {
  const proj = exampleProject()
  const sched = collectCadSchedules(proj)
  assert.equal(sched.rooms.length, 4)
  assert.ok(sched.totalArea > 50)
  assert.equal(sched.mep.length, 4)

  const svgLight = generateCadSvg(proj, { sheet: 'mep', theme: 'light' })
  assert.ok(svgLight.startsWith('<svg '))
  assert.ok(svgLight.includes('水电施工图例与回路'))
  assert.ok(svgLight.includes('</svg>'))

  const svgBlue = generateCadSvg(proj, { sheet: 'all', theme: 'blueprint' })
  assert.ok(svgBlue.includes('#0d2847'))
  assert.ok(svgBlue.includes('配电箱水电施工明细总表'))

  // 验证天花吊顶图、开关灯控虚线图与室内立面展开图均正常出图
  for (const sheet of ['ceiling', 'switch', 'elevation']) {
    const s = generateCadSvg(proj, { sheet })
    assert.ok(s.startsWith('<svg ') && s.includes('</svg>'), `图纸 ${sheet} 应生成合法 SVG`)
    const d = generateCadDxf(proj, { sheet })
    assert.ok(d.includes('AC1009') && d.trim().endsWith('EOF'), `图纸 ${sheet} 应生成合法 DXF`)
  }
  assert.ok(sched.breakerSchedule.rows.length >= 4)

  // 验证 DXF 中文已采用 AutoCAD 通用 \U+XXXX 转义防乱码，且 BOQ CSV 含 BOM 与主材/水电汇总
  const dxfAll = generateCadDxf(proj, { sheet: 'arch' })
  assert.ok(dxfAll.includes('\\U+'), 'DXF 中文标注应使用 AutoCAD \\U+XXXX 转义')
  const boq = generateBoqCsv(proj)
  assert.ok(boq.startsWith('\uFEFF'), 'BOQ CSV 应带 UTF-8 BOM 以防 Excel 乱码')
  assert.ok(boq.includes('地面净面积') && boq.includes('配电箱总计'))
})
