import * as THREE from 'three'

const grainSize = 512
const roughness = { floor: 0.62, wood: 0.53, wall: 0.86 }

function paper(size) {
  const tile = document.createElement('canvas')
  tile.width = tile.height = size
  return tile.getContext('2d', { alpha: false })
}

// Deterministic patterns keep adjacent rooms and exported views consistent.
function pattern({ color, pattern: kind }) {
  const size = !kind || kind === 'plain' ? 1 : grainSize
  const ctx = paper(size)
  ctx.fillStyle = color
  ctx.fillRect(0, 0, size, size)
  if (size === 1) return ctx.canvas

  let seed = 41
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  if (kind === 'oak' || kind === 'walnut') {
    const dark = kind === 'walnut'
    for (let plank = 0; plank < 8; plank++) {
      const x = plank * size / 8
      ctx.fillStyle = random() < 0.5 ? (dark ? '#140b061a' : '#2916040b') : (dark ? '#d8bfa510' : '#fff8dc12')
      ctx.fillRect(x, 0, size / 8, size)
      ctx.fillStyle = dark ? '#11080448' : '#28140433'
      ctx.fillRect(x, 0, 1, size)
      const joint = Math.floor(random() * size)
      ctx.fillRect(x, joint, size / 8, 1)
      for (let i = 0; i < 90; i++) {
        const start = x + random() * size / 8
        const wave = random() * 5
        ctx.strokeStyle = random() < 0.5 ? (dark ? '#12080420' : '#2812000f') : (dark ? '#e5cdb412' : '#fffce316')
        ctx.beginPath()
        ctx.moveTo(start, 0)
        ctx.bezierCurveTo(start + wave, 165, start - wave, 345, start, size)
        ctx.stroke()
      }
    }
  } else if (kind === 'marble') {
    // 意式鱼肚白/潘多拉大理石纹
    for (let i = 0; i < 16; i++) {
      ctx.strokeStyle = i % 3 === 0 ? '#8c7d6b26' : '#5e60641c'
      ctx.lineWidth = 0.8 + random() * 2.4
      ctx.beginPath()
      let x = random() * size, y = 0
      ctx.moveTo(x, y)
      for (let s = 1; s <= 6; s++) {
        x += (random() - 0.48) * 70
        y = (s / 6) * size
        ctx.lineTo(x, y)
      }
      ctx.stroke()
    }
    ctx.strokeStyle = '#3029211c'
    ctx.lineWidth = 1
    ctx.strokeRect(0, 0, size, size)
  } else if (kind === 'travertine') {
    // 意式洞石横向纹理
    for (let i = 0; i < 180; i++) {
      const y = random() * size
      const h = 1 + random() * 3.5
      ctx.fillStyle = random() < 0.5 ? '#594b3b12' : '#fffaf018'
      ctx.fillRect(0, y, size, h)
    }
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = '#4a3d3018'
      ctx.fillRect(random() * size, random() * size, 3 + random() * 14, 1 + random() * 2)
    }
    ctx.strokeStyle = '#30292120'
    ctx.strokeRect(0, 0, size, size)
  } else {
    for (let i = 0; i < 7000; i++) {
      ctx.fillStyle = random() < 0.5 ? '#faffff16' : '#312a240e'
      const radius = 0.5 + random() * 2
      ctx.fillRect(random() * size, random() * size, radius, radius)
    }
    ctx.strokeStyle = '#30292136'
    ctx.strokeRect(0, 0, size, size)
  }
  return ctx.canvas
}

function tiled(image, item = {}) {
  const texture = new THREE.Texture(image)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.setScalar(2 / (item.tileMeters || 2))
  texture.rotation = THREE.MathUtils.degToRad(item.grainAngle || 0)
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

export function createSurfaces(materials, redraw, report) {
  const library = new Map(materials.map(item => [item.id, item]))
  const cache = new Map()
  const assets = new Map()
  const channels = new Map()
  const pending = new Map()
  const bindings = new Map()
  const blends = new Map()
  let disposed = false

  function create(surface) {
    const mat = new THREE.MeshStandardMaterial({ roughness: roughness[surface] })
    mat.userData.baseRoughness = mat.roughness
    bindings.set(mat, null)
    return mat
  }

  function replace(mat, texture, animate) {
    const previous = blends.get(mat)
    if (previous) blends.delete(mat)
    if (animate && mat.map && mat.map !== texture) {
      // A new fade starts at the last displayed mixture, including an interrupted fade.
      const ctx = paper(256)
      ctx.drawImage(mat.map.image, 0, 0, 256, 256)
      const mixed = tiled(ctx.canvas)
      mixed.repeat.copy(texture.repeat)
      mixed.rotation = texture.rotation
      mixed.generateMipmaps = false
      mixed.minFilter = THREE.LinearFilter
      blends.set(mat, { ctx, mixed, from: mat.map.image, texture, start: performance.now() })
      mat.map = mixed
      mat.needsUpdate = true
    } else {
      mat.map = texture
      mat.needsUpdate = true
    }
    previous?.mixed.dispose()
    redraw()
  }

  function select(mat, id, animate) {
    if (bindings.get(mat)?.id === id) return
    const item = library.get(id)
    if (!item) return
    mat.roughness = item.roughness ?? mat.userData.baseRoughness
    const token = { id }
    bindings.set(mat, token)
    if (!cache.has(id)) cache.set(id, tiled(pattern(item),item))
    const fallback = cache.get(id)
    mat.metalness=item.metalness??0
    mat.bumpMap=item.bumpScale?fallback:null
    mat.bumpScale=item.bumpScale??0
    for (const field of ['normalMap','roughnessMap']) {
      mat[field]=null
      if (!item[field]) continue
      const key=JSON.stringify([item[field],item.tileMeters,item.grainAngle])
      if (!channels.has(key)) {
        channels.set(key,new THREE.ImageLoader().loadAsync('/assets/'+encodeURIComponent(item[field])).then(image=>{
          if(disposed) return null
          const map=tiled(image,item)
          map.colorSpace=THREE.NoColorSpace
          return map
        }).catch(()=>null))
      }
      channels.get(key).then(map=>{
        if(disposed || !map || bindings.get(mat)!==token) return
        mat[field]=map
        if(field==='normalMap') {
          mat.normalScale.setScalar(.55)
          mat.bumpMap=null
        }
        mat.needsUpdate=true
        redraw()
      })
    }
    mat.needsUpdate=true
    if (!item.texture || assets.has(id)) {
      replace(mat, assets.get(id) || fallback, animate)
      return
    }
    if (!mat.map) replace(mat, fallback, false)
    if (!pending.has(id)) {
      const url = '/assets/' + encodeURIComponent(item.texture)
      const loading = new THREE.ImageLoader().loadAsync(url).then(image => {
        if (disposed) return null
        const map = tiled(image,item)
        assets.set(id, map)
        return map
      }).catch(() => null).finally(() => pending.delete(id))
      pending.set(id, { loading, reported: false })
    }
    const request = pending.get(id)
    request.loading.then(map => {
      if (disposed || bindings.get(mat) !== token) return
      if (!map && !request.reported) {
        request.reported = true
        report('纹理未能载入，已使用备用色。')
      }
      replace(mat, map || fallback, animate)
    })
  }

  function advance(time, reduced) {
    for (const [mat, blend] of blends) {
      const p = reduced ? 1 : THREE.MathUtils.clamp((time - blend.start) / 300, 0, 1)
      if (p === 1) {
        mat.map = blend.texture
        mat.needsUpdate = true
        blend.mixed.dispose()
        blends.delete(mat)
        continue
      }
      const { ctx, from, texture, mixed } = blend
      ctx.globalAlpha = 1
      ctx.drawImage(from, 0, 0, 256, 256)
      ctx.globalAlpha = p * p * (3 - 2 * p)
      ctx.drawImage(texture.image, 0, 0, 256, 256)
      mixed.needsUpdate = true
    }
    return blends.size > 0
  }

  function dispose() {
    disposed = true
    for (const mat of bindings.keys()) mat.dispose()
    for (const map of cache.values()) map.dispose()
    for (const map of assets.values()) map.dispose()
    for (const { mixed } of blends.values()) mixed.dispose()
    cache.clear()
    for(const task of channels.values()) task.then(map=>map?.dispose())
    channels.clear()
    assets.clear()
    pending.clear()
    bindings.clear()
    blends.clear()
  }

  function register(item) {
    if (!item?.id) return
    library.set(item.id, item)
    if (cache.has(item.id)) {
      cache.get(item.id).dispose()
      cache.delete(item.id)
    }
    if (assets.has(item.id)) {
      assets.get(item.id).dispose()
      assets.delete(item.id)
    }
    const nextTex = tiled(pattern(item),item)
    cache.set(item.id, nextTex)
    for (const [mat, token] of bindings) {
      if (token?.id === item.id) {
        bindings.set(mat, null)
        select(mat, item.id, false)
      }
    }
    redraw()
  }

  return { create, select, register, advance, dispose }
}
