// Render panel extras: region test renders and the pre-bake asset QA.

function el(tag, text = '', cls = '') {
  const item = document.createElement(tag)
  item.textContent = text
  if (cls) item.className = cls
  return item
}
function button(text, fn, cls) {
  const b = el('button', text, cls)
  b.type = 'button'
  b.addEventListener('click', fn)
  return b
}

const sampleSteps = [64, 128, 256, 512, 1024, 2048]

/** Drag a box on a finished render and re-render only that part, e.g. with more samples. */
export function pickRegion(job, { backend, notify, refresh }) {
  const dialog = el('dialog', '', 'region-dialog')
  const stage = el('div', '', 'region-stage')
  const img = el('img')
  img.src = job.outputUrl
  img.alt = '框选要试渲的区域'
  img.draggable = false
  const box = el('i')
  box.hidden = true
  stage.append(img, box)
  let start = null, region = null
  const size = el('small', '在图上拖出一个框。只渲染框内画面，分辨率和机位与原图相同，适合用高采样检查细节。')
  const at = e => {
    const r = img.getBoundingClientRect()
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]
  }
  const smp = el('select')
  smp.setAttribute('aria-label', '局部试渲采样数')
  for (const n of sampleSteps) smp.add(new Option(n + ' 采样', String(n)))
  smp.value = String(sampleSteps.find(n => n >= Math.min(2048, (job.samples || 64) * 2)) || 256)
  const go = button('开始局部试渲', async () => {
    go.disabled = true
    try {
      const res = await fetch('/api/render/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          backend, camera: job.camera || '', engine: job.engine, samples: Number(smp.value),
          width: job.width, height: job.height, denoise: job.denoise !== false,
          region: region.map(v => Math.round(v * 10000) / 10000), baseJob: job.id
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw Error(data.error || '提交失败')
      dialog.close()
      notify('已提交局部试渲，完成后会叠在原图上显示。')
      await refresh()
    } catch (err) {
      go.disabled = false
      notify(err.message)
    }
  }, 'primary')
  go.disabled = true
  const draw = () => {
    if (!region) { box.hidden = true; go.disabled = true; return }
    const [x0, y0, x1, y1] = region
    Object.assign(box.style, { left: x0 * 100 + '%', top: y0 * 100 + '%', width: (x1 - x0) * 100 + '%', height: (y1 - y0) * 100 + '%' })
    box.hidden = false
    go.disabled = x1 - x0 < .02 || y1 - y0 < .02
    size.textContent = `局部 ${Math.round((x1 - x0) * job.width)}×${Math.round((y1 - y0) * job.height)} 像素，约为整图的 ${Math.max(1, Math.round((x1 - x0) * (y1 - y0) * 100))}%`
  }
  stage.onpointerdown = e => {
    stage.setPointerCapture(e.pointerId)
    start = at(e)
    region = null
    draw()
  }
  stage.onpointermove = e => {
    if (!start) return
    const p = at(e)
    region = [Math.min(start[0], p[0]), Math.min(start[1], p[1]), Math.max(start[0], p[0]), Math.max(start[1], p[1])]
    draw()
  }
  stage.onpointerup = () => { start = null }
  const actions = el('div', '', 'edit-row')
  actions.append(smp, go, button('取消', () => dialog.close()))
  dialog.append(el('strong', '框选局部试渲'), stage, size, actions)
  dialog.addEventListener('close', () => dialog.remove())
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}

function issueDetail(issue) {
  return issue.file || issue.image || (issue.areaM2 ? `重叠约 ${issue.areaM2} ㎡` : '') ||
    (issue.triangles ? `${Math.round(issue.triangles / 1000)} 千面` : '') || (issue.sizeMb ? issue.sizeMb + ' MB' : '') ||
    (issue.materials || []).join('、') || (issue.objects || []).slice(0, 2).join('、')
}

/** Pre-bake asset QA: the same scene the bake builds, checked for things that spoil a bake. */
export function assetQaSection(panel, { state, scheme, getRoom, set, goRoom }) {
  const box = el('section', '', 'detail edit-form qa-box')
  box.append(el('h3', '烘焙前素材体检'), el('p', '按已保存方案在 Blender 里建场景检查（约半分钟）：模型与贴图缺失或损坏、贴图缺 UV、没有材质、法线朝里、面重叠闪烁、面数过高。'))
  const run = scene => async () => {
    set({ ...state, busy: true, error: '' })
    try {
      const res = await fetch('/api/render/qa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene, scheme }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw Error(data.error || '体检失败')
      set({ busy: false, result: data.result, error: '' })
    } catch (err) {
      set({ busy: false, result: state.result, error: err.message })
    }
  }
  const full = button(state.busy ? '体检中…' : '开始体检', run(true), 'primary')
  const quick = button('只查文件（秒出）', run(false))
  full.disabled = quick.disabled = state.busy
  const row = el('div', '', 'edit-row')
  row.append(full, quick)
  box.append(row)
  if (state.error) box.append(el('p', state.error, 'qa-error'))
  const r = state.result
  if (r) {
    const sceneText = r.scene ? ` · ${r.scene.objects} 个模型 · ${(r.scene.triangles / 1e6).toFixed(1)} 百万面 · ${Math.round(r.durationMs / 1000)} 秒` : ' · 仅文件'
    box.append(el('p', (r.errors ? `${r.errors} 个必须处理` : '没有必须处理的问题') + `，${r.warnings} 个提醒` + sceneText, r.errors ? 'qa-error' : 'qa-ok'))
    if (r.issues.length) {
      const list = el('ul', '', 'qa-list')
      for (const issue of r.issues) {
        const li = el('li', '', issue.severity === 'error' ? 'qa-err' : 'qa-warn')
        const where = [issue.roomName, ...(issue.itemNames || [])].filter(Boolean).join(' · ')
        li.append(el('strong', issue.title), el('small', [where, issueDetail(issue)].filter(Boolean).join(' — ')))
        if (issue.room && getRoom(issue.room)) li.append(button('去看看', () => goRoom(issue.room), 'mini'))
        list.append(li)
      }
      box.append(list)
    }
    if (r.scene?.truncated) box.append(el('small', `另有 ${r.scene.truncated} 条较小的提醒未列出。`))
  }
  panel.append(box)
}
