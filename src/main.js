import { createEditor } from './editor.js'
import { formatLevel, roomArea, roomBounds, roomElevation, roomLevel } from './geometry.js'
import { drawPlan } from './plan.js'
import { createScene } from './scene.js'

const $ = selector => document.querySelector(selector)
const all = selector => document.querySelectorAll(selector)
const surfaces = { floor: '地面', wall: '墙面', wood: '木饰面' }
const kinds = { water: '给水', power: '强电', light: '照明', network: '弱电' }
const motion = matchMedia('(prefers-reduced-motion: reduce)')

function el(tag, text = '', cls = '') {
  const item = document.createElement(tag)
  item.textContent = text
  if (cls) item.className = cls
  return item
}
function button(text, fn, cls) {
  const b = el('button', text, cls)
  b.addEventListener('click', fn)
  return b
}
function pressed(item, value) {
  item.setAttribute('aria-pressed', String(value))
}
let notifyTimer = 0
function notify(text, persist = false) {
  clearTimeout(notifyTimer)
  $('#status').textContent = text
  $('#status').hidden = !text
  if (text && !persist) notifyTimer = setTimeout(() => { $('#status').hidden = true }, 3200)
}
function download(project) {
  const a = el('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }))
  a.download = 'project.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function start({ project, source }) {
  const panel = $('#panel')
  const getRoom = id => project.rooms.find(r => r.id === id)
  let base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
  const plans = { A: structuredClone(base), B: structuredClone(base) }
  let mode = 'real', room = null, route = null, tool = '', scheme = 'A', level = null
  let lighting = 'day', surface = 'wood', scope = '', reduced = false
  let scene, canRender = true
  let blenderState = null
  let blenderBusy = false
  let renderBackends = []
  let renderJobs = []
  let cloudConfig = null
  let renderPollTimer = 0
  const renderOpts = {
    backend: project.render?.backend || 'local-metal',
    camera: project.cameras?.[0]?.id || '',
    engine: project.render?.engine || 'cycles',
    resolution: (project.render?.resolution || [1280, 720]).join('x'),
    samples: Number(project.render?.samples || 64),
    denoise: project.render?.denoise !== false
  }

  function distinctLevels() {
    return [...new Set(project.rooms.map(roomLevel))].sort((a, b) => a - b)
  }

  function syncRoomCatalog() {
    const levels = distinctLevels()
    const levelSel = $('#levels')
    levelSel.replaceChildren(new Option('全部楼层', ''))
    for (const lv of levels) levelSel.add(new Option(formatLevel(lv), String(lv)))
    if (level != null && !levels.includes(level)) level = null
    levelSel.hidden = levels.length <= 1
    levelSel.value = level == null ? '' : String(level)

    const sel = $('#rooms')
    sel.replaceChildren(new Option('全屋视角', ''))
    const validIds = new Set(project.rooms.map(r => r.id))
    for (const r of project.rooms) {
      const label = levels.length > 1 ? `[${formatLevel(roomLevel(r))}] ${r.name}` : r.name
      sel.add(new Option(label, r.id))
      if (!base[r.id]) base[r.id] = structuredClone(r.finishes)
      if (!plans.A[r.id]) plans.A[r.id] = structuredClone(r.finishes)
      if (!plans.B[r.id]) plans.B[r.id] = structuredClone(r.finishes)
    }
    for (const id of Object.keys(base)) {
      if (!validIds.has(id)) {
        delete base[id]
        delete plans.A[id]
        delete plans.B[id]
      }
    }
    if (room && !validIds.has(room)) room = null
    if (scope && !validIds.has(scope)) scope = ''
  }

  async function persistProject(payload) {
    try {
      const res = await fetch('/api/project', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || '当前处于只读模式，无法写入本地项目。')
      base = Object.fromEntries(project.rooms.map(r => [r.id, structuredClone(r.finishes)]))
      document.body.dataset.source = body.source || 'private'
      notify('已保存到 private/project.json（自动保留历史备份）。')
      return true
    } catch (err) {
      notify(err.message || '保存失败，请检查本地项目配置。')
      return false
    }
  }

  const editor = createEditor({
    getProject: () => project,
    getRoom: () => room,
    setRoom: id => { room = id || null },
    getLevel: () => level ?? distinctLevels()[0] ?? 1,
    onMutate({ rebuildScene = false } = {}) {
      syncRoomCatalog()
      if (rebuildScene && scene) {
        scene.dispose()
        scene = null
      }
      render()
    },
    async onSave() {
      if (!project.rooms.length) {
        notify('新平面图已加载，请先描出至少 1 个房间（或复制 AI 识图指令自动生成户型），再保存项目。')
        return false
      }
      const next = { ...project, rooms: project.rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] || r.finishes })) }
      for (const r of project.rooms) r.finishes = structuredClone(plans[scheme][r.id] || r.finishes)
      return persistProject(next)
    },
    notify
  })

  function enter(id) {
    route = null
    room = id || null
    scope = room || ''
    if (mode === 'plan') {
      if (tool !== 'edit') tool = room ? 'sheet' : ''
    } else if (tool !== 'finish') tool = ''
    render()
  }
  function home() {
    mode = 'real'
    tool = ''
    editor.reset()
    enter(null)
  }
  function switchMode(next) {
    if (next !== 'plan' && !project.rooms.length) {
      return notify('请先在平面底图上画出至少 1 个房间，再切回 3D 视图。')
    }
    if (tool === 'edit') editor.reset()
    tool = ''
    route = null
    mode = next
    if (mode === 'plan') room = null
    render()
  }
  function show(next) {
    if (tool === 'edit' && next !== 'edit') editor.reset()
    if (tool === 'render' && next !== 'render') clearTimeout(renderPollTimer)
    tool = tool === next ? '' : next
    route = null
    if (tool === 'finish') {
      mode = 'real'
      scope = room || ''
    } else if (tool === 'lines') {
      mode = 'model'
      room = null
    } else if (tool === 'edit') {
      mode = 'plan'
    } else if (tool === 'blender') {
      refreshBlenderStatus()
    } else if (tool === 'render') {
      refreshRenderState()
    } else if (mode === 'plan') room = null
    render()
  }

  async function refreshRenderState() {
    clearTimeout(renderPollTimer)
    try {
      const [bRes, jRes, cRes] = await Promise.all([
        fetch('/api/render/backends'),
        fetch('/api/render/jobs'),
        fetch('/api/render/config')
      ])
      if (bRes.ok) renderBackends = (await bRes.json()).backends || []
      if (jRes.ok) renderJobs = (await jRes.json()).jobs || []
      if (cRes.ok) cloudConfig = (await cRes.json()).config || {}
      if (tool === 'render') {
        render()
        if (renderJobs.some(j => j.status === 'queued' || j.status === 'running')) {
          renderPollTimer = setTimeout(refreshRenderState, 1100)
        }
      }
    } catch { /* ignore */ }
  }

  function buildColabAgentPrompt() {
    const [w, h] = renderOpts.resolution.split('x')
    const gpu = cloudConfig?.colabGpu || 'T4'
    const auth = cloudConfig?.colabAuth || 'oauth2'
    return [
      '请使用官方 google-colab-cli（colab）在 Google Colab GPU 上渲染当前 Room Canvas 场景（详见 docs/CLOUD_RENDER.md）：',
      `1. 检查本机 private/scene.blend（若过期可先运行 Blender build_scene.py 重建）。`,
      `2. 执行 colab --auth=${auth} new -s rc_render --gpu ${gpu}（若高配 GPU 报 400 配额不足，自动降级为 --gpu T4）。`,
      '3. 上传文件：colab upload -s rc_render private/scene.blend /content/scene.blend 与 blender/render_scene.py /content/render_scene.py。',
      `4. 远程渲染：colab exec -s rc_render --env RC_ENGINE=${renderOpts.engine} --env RC_SAMPLES=${renderOpts.samples} --env RC_WIDTH=${w} --env RC_HEIGHT=${h} --env RC_DENOISE=${renderOpts.denoise} --env RC_CAMERA=${renderOpts.camera || ''} -f cloud/colab_render_worker.py。`,
      '5. 下载成图到 private/renders/ 并务必执行 colab stop -s rc_render 释放 GPU，防止空转消耗算力。'
    ].join('\n')
  }

  function renderCloudConfigSection(parent) {
    const cfg = cloudConfig || {}
    const id = renderOpts.backend
    if (id === 'local-metal') return

    const box = el('section', '', 'detail edit-form')
    const saveCfg = async patch => {
      try {
        const res = await fetch('/api/render/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch)
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '保存云端配置失败。')
        cloudConfig = data.config
        renderBackends = data.backends || renderBackends
        notify('云端配置已加密保存至 private/cloud-config.json（不会纳入 Git）。')
        render()
      } catch (err) {
        notify(err.message || '保存配置失败。')
      }
    }

    if (id === 'modal') {
      const urlIn = el('input')
      urlIn.placeholder = 'https://your-app--render.modal.run'
      urlIn.value = cfg.modalEndpointUrl || ''
      const tokIn = el('input')
      tokIn.type = 'password'
      tokIn.placeholder = cfg.hasModalApiToken ? '已保存 Token（留空保持不变）' : '可选 Bearer Token'
      box.append(
        el('small', 'Modal Endpoint URL（部署 cloud/modal_blender.py）'), urlIn,
        el('small', 'Modal Bearer Token'), tokIn,
        button('保存 Modal 配置', () => saveCfg({ modalEndpointUrl: urlIn.value, modalApiToken: tokIn.value }), 'muted full')
      )
    } else if (id === 'runpod') {
      const epIn = el('input')
      epIn.placeholder = '例如 x8a9b2c3d4e5'
      epIn.value = cfg.runpodEndpointId || ''
      const keyIn = el('input')
      keyIn.type = 'password'
      keyIn.placeholder = cfg.hasRunpodApiKey ? '已保存 API Key（留空保持不变）' : 'RunPod API Key'
      box.append(
        el('small', 'RunPod Endpoint ID（部署 cloud/Dockerfile.runpod）'), epIn,
        el('small', 'RunPod API Key'), keyIn,
        button('保存 RunPod 配置', () => saveCfg({ runpodEndpointId: epIn.value, runpodApiKey: keyIn.value }), 'muted full')
      )
    } else if (id === 'colab-cli') {
      const gpuSel = el('select')
      for (const g of ['T4', 'L4', 'A100', 'H100', 'G4', 'CPU']) gpuSel.add(new Option(g, g))
      gpuSel.value = cfg.colabGpu || 'T4'
      const authSel = el('select')
      authSel.add(new Option('oauth2（默认浏览器授权）', 'oauth2'))
      authSel.add(new Option('adc（gcloud 凭据，适合无头 Agent）', 'adc'))
      authSel.value = cfg.colabAuth || 'oauth2'
      box.append(
        el('small', 'Colab 目标 GPU（高配不足自动降级 T4）'), gpuSel,
        el('small', 'google-colab-cli 认证方式'), authSel,
        button('保存 Colab CLI 配置', () => saveCfg({ colabGpu: gpuSel.value, colabAuth: authSel.value }), 'muted full'),
        button('复制大模型 Colab CLI 调度指令', async () => {
          try {
            await navigator.clipboard.writeText(buildColabAgentPrompt())
            notify('已复制官方 colab CLI 调度指令，可直接交给 Antigravity / Codex / Claude 执行。')
          } catch {
            notify('无法访问剪贴板，请直接查看 docs/CLOUD_RENDER.md。')
          }
        }, 'muted full')
      )
    } else if (id === 'colab-drive') {
      const dirIn = el('input')
      dirIn.placeholder = '本地 Google Drive 同步文件夹绝对路径'
      dirIn.value = cfg.colabDrivePath || ''
      box.append(
        el('small', '本地 Google Drive 队列目录（配合 cloud/colab_drive_runner.py）'), dirIn,
        button('保存 Drive 队列路径', () => saveCfg({ colabDrivePath: dirIn.value }), 'muted full')
      )
    }
    parent.append(box)
  }

  function renderPanel() {
    panel.append(el('h3', '算力后端与画质'))
    const form = el('section', '', 'detail edit-form')

    const backendSel = el('select')
    backendSel.setAttribute('aria-label', '渲染算力后端')
    const backends = renderBackends.length ? renderBackends : [{ id: 'local-metal', name: '本机 Metal GPU (Blender)', available: true, reason: '检测中…' }]
    for (const b of backends) {
      backendSel.add(new Option(b.name + (b.available ? '' : '（未就绪）'), b.id))
    }
    if (backends.some(b => b.id === renderOpts.backend)) backendSel.value = renderOpts.backend
    else renderOpts.backend = backends[0].id
    backendSel.onchange = () => { renderOpts.backend = backendSel.value; render() }
    const activeBackend = backends.find(b => b.id === renderOpts.backend)

    const camSel = el('select')
    camSel.add(new Option('默认主相机', ''))
    for (const c of project.cameras || []) camSel.add(new Option(c.name, c.id))
    camSel.value = renderOpts.camera
    camSel.onchange = () => { renderOpts.camera = camSel.value }

    const engineSel = el('select')
    engineSel.add(new Option('Cycles 光追（推荐）', 'cycles'))
    engineSel.add(new Option('EEVEE 快速预览', 'eevee'))
    engineSel.value = renderOpts.engine
    engineSel.onchange = () => { renderOpts.engine = engineSel.value }

    const resSel = el('select')
    for (const [val, label] of [['960x540', '960×540（快速草图）'], ['1280x720', '1280×720（HD 高清）'], ['1920x1080', '1920×1080（Full HD）'], ['3840x2160', '3840×2160（4K 终稿）']]) {
      resSel.add(new Option(label, val))
    }
    if (!['960x540', '1280x720', '1920x1080', '3840x2160'].includes(renderOpts.resolution)) resSel.add(new Option(renderOpts.resolution, renderOpts.resolution))
    resSel.value = renderOpts.resolution
    resSel.onchange = () => { renderOpts.resolution = resSel.value }

    const smpSel = el('select')
    for (const s of [32, 64, 128, 256, 512]) smpSel.add(new Option(s + ' 采样', String(s)))
    if (![32, 64, 128, 256, 512].includes(renderOpts.samples)) smpSel.add(new Option(renderOpts.samples + ' 采样', String(renderOpts.samples)))
    smpSel.value = String(renderOpts.samples)
    smpSel.onchange = () => { renderOpts.samples = Number(smpSel.value) }

    const denoiseLabel = el('label', '', 'render-check')
    const denoiseBox = el('input')
    denoiseBox.type = 'checkbox'
    denoiseBox.checked = renderOpts.denoise
    denoiseBox.onchange = () => { renderOpts.denoise = denoiseBox.checked }
    denoiseLabel.append(denoiseBox, document.createTextNode('开启 OpenImageDenoise AI 降噪'))

    const running = renderJobs.some(j => j.status === 'queued' || j.status === 'running')
    const submitBtn = button(running ? '渲染进行中…' : '开始渲染效果图', async () => {
      const [width, height] = renderOpts.resolution.split('x').map(Number)
      try {
        const res = await fetch('/api/render/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            backend: renderOpts.backend,
            camera: renderOpts.camera,
            engine: renderOpts.engine,
            samples: renderOpts.samples,
            width,
            height,
            denoise: renderOpts.denoise
          })
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '提交渲染失败。')
        notify('已提交渲染任务，正在实时更新进度…')
        await refreshRenderState()
      } catch (err) {
        notify(err.message || '提交渲染任务失败。')
      }
    }, 'primary')
    submitBtn.disabled = running || !activeBackend?.available

    form.append(
      el('small', '渲染算力方案（可插拔）'), backendSel,
      el('p', activeBackend?.reason || ''),
      el('small', '相机机位'), camSel,
      el('small', '渲染引擎'), engineSel,
      el('small', '输出分辨率'), resSel,
      el('small', '采样数'), smpSel,
      denoiseLabel,
      submitBtn
    )
    panel.append(form)
    renderCloudConfigSection(panel)

    panel.append(el('h3', '任务队列与效果图画廊（' + renderJobs.length + '）'))
    if (!renderJobs.length) {
      panel.append(el('p', '暂无渲染记录。点击上方「开始渲染效果图」即可使用本机 Metal GPU 出图。'))
      return
    }
    for (const job of renderJobs.slice(0, 12)) {
      const card = el('article', '', 'render-card')
      const head = el('header')
      const badgeCls = job.status === 'completed' ? 'badge ok' : job.status === 'failed' ? 'badge err' : 'badge'
      const badgeText = job.status === 'completed' ? '已完成' : job.status === 'failed' ? '失败' : job.status === 'cancelled' ? '已取消' : job.progress + '%'
      head.append(el('strong', `${job.width}×${job.height} · ${job.engine.toUpperCase()}`), el('span', badgeText, badgeCls))
      card.append(head)
      const meta = `${job.backendName} · ${job.samples} 采样` + (job.durationMs ? ` · ${(job.durationMs / 1000).toFixed(1)}s` : '') + (job.device ? ` · ${job.device}` : '')
      card.append(el('small', meta))
      if (job.status === 'queued' || job.status === 'running') {
        const bar = el('div', '', 'render-bar')
        const fill = el('i')
        fill.style.width = Math.max(4, job.progress || 0) + '%'
        bar.append(fill)
        card.append(bar, el('p', job.stage || '渲染中…'), button('取消任务', async () => {
          await fetch('/api/render/cancel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: job.id })
          })
          refreshRenderState()
        }, 'mini'))
      } else if (job.status === 'completed' && job.outputUrl) {
        const img = el('img')
        img.src = job.outputUrl
        img.alt = '渲染效果图 ' + job.id
        img.onclick = () => {
          $('#save').href = $('#picture img').src = job.outputUrl
          $('#save').download = job.outputFile || 'render.png'
          $('#picture').showModal()
        }
        card.append(img)
      } else if (job.error) {
        card.append(el('p', job.error))
      }
      panel.append(card)
    }
  }

  async function refreshBlenderStatus() {
    try {
      const res = await fetch('/api/blender/status')
      if (res.ok) {
        blenderState = await res.json()
        if (tool === 'blender') render()
      }
    } catch { /* ignore */ }
  }

  function buildBlenderMcpPrompt() {
    return [
      '请通过 Blender MCP 操作当前项目场景 private/scene.blend（工作流详见 docs/BLENDER_MCP.md）：',
      '1. 先检查场景结构（get_objects_summary）并确认 RC_Architecture、RC_Openings 与 RC_Furniture 中的 RC_Slot_* 占位盒。',
      '2. 导入 blender/assets_helper.py：可用 check_blenderkit() 确认 BlenderKit 状态，用 search_polyhaven() / apply_polyhaven_hdri() / apply_polyhaven_material() 获取 CC0 免费环境光与 PBR 材质，用 BlenderKit 下载所需家具。',
      '3. 每放置一件家具后调用 replace_slot_with_object() 或 normalize_object() 对齐地面和米制尺寸，避免悬空或比例异常。',
      '4. 调用 render_viewport_to_path 截取多角度视口图自检是否有穿模、朝向错误或过曝；确认无误后保存 private/scene.blend，并用 export_object_glb() 导出轻量 GLB 到 private/assets/ 更新 private/project.json。'
    ].join('\n')
  }

  function blenderPanel() {
    const st = blenderState
    const card = el('section', '', 'detail')
    if (!st) {
      card.append(el('p', '正在检测本机 Blender 环境…'))
    } else if (!st.available) {
      card.append(el('strong', '未检测到本机 Blender'), el('p', '请安装 Blender 5.x 或设置环境变量 BLENDER_BIN。'))
    } else {
      card.append(
        el('strong', st.version || 'Blender 已就绪'),
        el('p', st.hasBlend
          ? '已生成 private/scene.blend（' + (st.blendSize / 1024).toFixed(1) + ' KB）'
          : '尚未生成 private/scene.blend')
      )
    }
    panel.append(el('h3', '本机建模环境'), card)

    const runAction = async (endpoint, payload, workingMsg, doneText) => {
      if (blenderBusy) return
      blenderBusy = true
      notify(workingMsg, true)
      render()
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {})
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || '操作失败。')
        await refreshBlenderStatus()
        notify(typeof doneText === 'function' ? doneText(data) : doneText)
      } catch (err) {
        notify(err.message || '执行失败。')
      } finally {
        blenderBusy = false
        render()
      }
    }

    const buildBtn = button(blenderBusy ? 'Blender 处理中…' : '从当前户型生成 .blend 场景', () =>
      runAction('/api/blender/build', { exportGlb: true }, '正在调用 Blender 5.2 生成三维硬装与预览 GLB…', data => {
        const s = data.summary
        return s
          ? `建模完成（${(data.durationMs / 1000).toFixed(1)}s）：${s.rooms} 房间 · ${s.walls} 墙段 · ${s.openings} 门窗 · ${s.cameras} 机位。`
          : 'Blender 场景已生成。'
      }), 'primary')
    buildBtn.disabled = blenderBusy || !st?.available

    const openBtn = button('在 Blender 应用中打开场景', () =>
      runAction('/api/blender/open', {}, '正在启动 Blender…', '已在 Blender 中打开 private/scene.blend。'), 'muted full')
    openBtn.disabled = blenderBusy || !st?.available || !st?.hasBlend

    const exportBtn = button('导出场景 GLB 到素材目录', () =>
      runAction('/api/blender/export-glb', {}, '正在导出 GLB 预览模型…', data =>
        '已导出 private/assets/' + data.file + '（' + (data.size / 1024).toFixed(1) + ' KB）。'
      ), 'muted full')
    exportBtn.disabled = blenderBusy || !st?.available || !st?.hasBlend

    const copyMcp = button('复制 Blender MCP 软装指令', async () => {
      try {
        await navigator.clipboard.writeText(buildBlenderMcpPrompt())
        notify('已复制 Blender MCP 软装指令，可粘贴给大模型自动摆家具和调灯光。')
      } catch {
        notify('无法访问剪贴板，请直接查看 docs/BLENDER_MCP.md。')
      }
    }, 'muted full')

    panel.append(
      el('h3', '建模与 MCP 联动'),
      buildBtn, openBtn, exportBtn, copyMcp,
      el('p', '硬装墙体、门窗洞、踢脚线、吊顶与相机会按米制坐标自动生成；随后可交给大模型通过 Blender MCP 接入 BlenderKit / Poly Haven 软装并自检穿模。')
    )
  }

  function finishes() {
    const rooms = project.rooms
    const target = el('select')
    target.setAttribute('aria-label', '应用范围')
    target.add(new Option('全屋同步', ''))
    for (const r of rooms) target.add(new Option('仅' + r.name, r.id))
    target.value = scope
    target.onchange = () => { scope = target.value; render() }

    const tabs = el('div', '', 'tabs categories')
    for (const [id, label] of Object.entries(surfaces)) {
      const b = button(label, () => { surface = id; render() })
      b.dataset.surface = id
      pressed(b, surface === id)
      tabs.append(b)
    }
    const selected = rooms.filter(r => !scope || scope === r.id)
    const grid = el('div', '', 'samples')
    for (const m of project.materials.filter(m => m.surface === surface)) {
      const b = button('', () => {
        for (const r of selected) plans[scheme][r.id][surface] = m.id
        render()
      })
      b.dataset.material = m.id
      const swatch = el('i', '', m.pattern || 'plain')
      swatch.style.backgroundColor = m.color
      if (m.texture) swatch.style.backgroundImage = 'url("/assets/' + encodeURIComponent(m.texture) + '")'
      b.append(swatch, el('strong', m.name), el('small', m.color.toUpperCase()))
      pressed(b, selected.every(r => plans[scheme][r.id][surface] === m.id))
      grid.append(b)
    }
    const exportBtn = button('导出方案 ' + scheme + ' JSON', () => {
      download({ ...project, rooms: rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] })) })
    }, 'muted full')
    const saveLocal = button('保存方案 ' + scheme + ' 到本地项目', async () => {
      const next = { ...project, rooms: rooms.map(r => ({ ...r, finishes: plans[scheme][r.id] })) }
      const ok = await persistProject(next)
      if (ok) {
        for (const r of rooms) r.finishes = structuredClone(plans[scheme][r.id])
      }
    }, 'primary')
    panel.append(target, tabs, grid,
      button('恢复所选范围的' + surfaces[surface], () => {
        for (const r of selected) plans[scheme][r.id][surface] = base[r.id][surface]
        render()
      }, 'muted'),
      saveLocal, exportBtn, el('p', 'A、B 独立试配。可直接保存到 private/project.json，或导出 JSON 文件。'))
  }

  function lines() {
    for (const [key, title] of Object.entries(kinds)) {
      const list = project.routes.filter(r => r.kind === key)
      if (!list.length) continue
      panel.append(el('h3', title))
      for (const line of list) {
        const b = button(line.name, () => { route = line.id === route ? null : line.id; render() }, 'line')
        b.dataset.route = line.id
        b.dataset.kind = key
        pressed(b, line.id === route)
        panel.append(b)
        if (route === line.id) {
          const info = el('section', '', 'detail')
          info.append(el('strong', getRoom(line.room).name), el('p', line.detail))
          for (const [i, point] of line.points.entries()) {
            const name = i === 0 ? '起点' : i === line.points.length - 1 ? '终点' : '转折'
            info.append(el('p', name + '　' + point.map(v => +v.toFixed(3)).join(' / ') + ' m'))
          }
          panel.append(info)
        }
      }
    }
    panel.append(el('p', project.routes.length ? '坐标按 X / 高度 / Z 排列。路径仅供查看。' : '当前项目没有录入线路。'))
  }

  function sheet() {
    const data = getRoom(room)
    if (!data) return
    const box = roomBounds(data)
    const area = roomArea(data)
    const label = Array.isArray(data.contour) ? '包络宽 ' : '宽 '
    const lvText = distinctLevels().length > 1 ? ` · ${formatLevel(roomLevel(data))}（标高 ${roomElevation(data)} m）` : ''
    panel.append(el('h3', '房间尺寸' + lvText),
      el('p', label + (+box.width.toFixed(2)) + ' m　进深 ' + (+box.depth.toFixed(2)) + ' m'),
      el('p', '层高 ' + data.height + ' m　面积 ' + area.toFixed(2) + ' m²'))
    if (data.openings?.length) {
      const doors = data.openings.filter(o => o.kind === 'door').length
      const windows = data.openings.filter(o => o.kind === 'window').length
      const arches = data.openings.filter(o => o.kind === 'archway').length
      const parts = []
      if (doors) parts.push(doors + ' 扇门')
      if (windows) parts.push(windows + ' 扇窗')
      if (arches) parts.push(arches + ' 处门洞')
      panel.append(el('p', '墙体开口：' + parts.join(' · ')))
    }
    const roomItems = (project.items || []).filter(i => i.room === data.id)
    if (roomItems.length) {
      panel.append(el('p', '独立模型：' + roomItems.length + ' 件'))
    }
    if (data.drawing) {
      const a = el('a', '打开本地图纸')
      a.href = '/assets/' + encodeURIComponent(data.drawing)
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      if (!/\.pdf$/i.test(data.drawing)) {
        const img = el('img')
        img.src = a.href
        img.alt = data.name + '图纸'
        a.prepend(img)
      }
      panel.append(a)
    }
    panel.append(button('进入 3D 实景', () => switchMode('real'), 'primary'))
  }

  function render() {
    const planar = mode === 'plan'
    const less = motion.matches || reduced
    const focused = document.activeElement?.dataset
    const scroll = panel.scrollTop
    document.body.classList.toggle('reduce', less)
    $('#title').textContent = room ? getRoom(room)?.name || '空间画布' : '空间画布'
    $('#source').textContent = room ? '返回全屋 · Esc' : project.title
    $('#back').hidden = !room
    $('#rooms').value = room || ''
    $('#view').hidden = planar
    $('#plan').hidden = !planar
    $('#time').hidden = mode !== 'real'
    $('#schemes').hidden = mode !== 'real'
    $('#snapshot').disabled = planar
    $('#reduce').disabled = motion.matches
    pressed($('#reduce'), less)
    pressed($('#edit'), tool === 'edit')
    pressed($('#materials'), tool === 'finish')
    pressed($('#lines'), tool === 'lines')
    pressed($('#blender'), tool === 'blender')
    pressed($('#render'), tool === 'render')
    for (const b of all('[data-mode]')) pressed(b, b.dataset.mode === mode)
    for (const b of all('[data-light]')) pressed(b, b.dataset.light === lighting)
    for (const b of all('[data-scheme]')) pressed(b, b.dataset.scheme === scheme)
    $('.work').classList.toggle('open', !!tool)
    $('aside').inert = !tool
    $('#hint').textContent = tool === 'edit' ? '编辑模式：点选/拖角点 · 校准底图 · 画房间加门窗' :
      planar ? '点房间查看尺寸和图纸' : room ? '拖动环视 · 滚轮变焦 · Esc 返回' :
      route ? '拖动查看走向 · Esc 收起线路' : '点房间进入 · 拖动旋转 · 滚轮缩放'
    $('#heading').textContent = tool === 'edit' ? '平面图与户型编辑' :
      tool === 'blender' ? 'Blender 3D 建模与 MCP' :
      tool === 'render' ? '渲染中心与效果图画廊' :
      tool === 'finish' ? '材质搭配' : tool === 'lines' ? '水电追踪' : getRoom(room)?.name || ''
    panel.replaceChildren()
    if (tool === 'edit') editor.renderPanel(panel)
    if (tool === 'blender') blenderPanel()
    if (tool === 'render') renderPanel()
    if (tool === 'finish') finishes()
    if (tool === 'lines') lines()
    if (tool === 'sheet') sheet()
    panel.scrollTop = scroll
    for (const key of ['material', 'surface', 'route']) {
      if (focused?.[key]) panel.querySelector('[data-' + key + '="' + focused[key] + '"]')?.focus({ preventScroll: true })
    }
    if (planar) {
      const levels = distinctLevels()
      const planLevel = levels.length > 1 ? (level ?? levels[0]) : null
      $('#levels').value = planLevel == null ? '' : String(planLevel)
      drawPlan($('#plan'), project, enter, room, tool === 'edit' ? editor.getPlanState() : null, planLevel)
      return
    }
    if (!canRender) return switchMode('plan')
    if (!scene) {
      try {
        scene = createScene($('#view'), project, { onRoom: enter, onError: notify })
      } catch {
        canRender = false
        notify('当前浏览器无法启动三维视图，请检查 WebGL 2。平面仍可用。', true)
        return switchMode('plan')
      }
    }
    scene.update({ mode, room, lighting, finishes: plans[scheme], route, reduced: less, level })
  }

  syncRoomCatalog()
  $('#levels').onchange = e => {
    level = e.target.value === '' ? null : Number(e.target.value)
    if (room && level != null && roomLevel(getRoom(room)) !== level) room = null
    render()
  }
  $('#rooms').onchange = e => enter(e.target.value)
  $('#back').onclick = home
  $('#edit').onclick = () => show('edit')
  $('#materials').onclick = () => show('finish')
  $('#lines').onclick = () => show('lines')
  $('#blender').onclick = () => show('blender')
  $('#render').onclick = () => show('render')
  $('#close').onclick = () => show('')
  $('#reduce').onclick = () => { reduced = !reduced; render() }
  for (const b of all('[data-mode]')) b.onclick = () => switchMode(b.dataset.mode)
  for (const b of all('[data-light]')) b.onclick = () => { lighting = b.dataset.light; render() }
  for (const b of all('[data-scheme]')) b.onclick = () => { scheme = b.dataset.scheme; render() }
  const picture = $('#picture')
  $('#snapshot').onclick = () => {
    try {
      $('#save').download = 'room-view.png'
      $('#save').href = $('#picture img').src = scene.snapshot()
      picture.showModal()
    } catch { notify('暂时无法取景，请等待画面就绪再试。') }
  }
  $('#cancel').onclick = () => picture.close()
  picture.onclose = () => {
    $('#picture img').removeAttribute('src')
    $('#save').removeAttribute('href')
  }
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing || picture.open) return
    if (tool === 'edit' && editor.isBusy()) return editor.cancelActive()
    if (room && tool !== 'edit') home()
    else if (tool) show('')
  })
  motion.addEventListener('change', render)
  window.addEventListener('pagehide', e => { if (!e.persisted) scene?.dispose() })
  document.body.dataset.source = source
  notify('')
  render()
}

fetch('/api/project').then(r => {
  if (!r.ok) throw Error()
  return r.json()
}).then(start).catch(() => notify('空间加载失败，请运行 npm run check 检查本地数据。', true))
