import * as T from 'three'
import {catalog,identify,supported,stateFor,setState,sceneState,recommend} from './interactions.js'

const rad=Math.PI/180
const charcoal=0x263138, ivory=0xe1e4de, steel=0x9fa9aa, brass=0xb69365
function group(parent,x=0,y=0,z=0) {
  const g=new T.Group()
  g.position.set(x,y,z)
  if(parent) parent.add(g)
  return g
}
function part(g,geo,color,x,y,z) {
  const m=new T.Mesh(geo,new T.MeshStandardMaterial({color,roughness:.36,metalness:color===steel||color===brass?.52:.04}))
  m.position.set(x,y,z)
  g.add(m)
  return m
}
const box=(g,c,w,h,d,x,y,z)=>part(g,new T.BoxGeometry(w,h,d),c,x,y,z)
const disk=(g,c,r,d,x,y,z)=>{
  const m=part(g,new T.CylinderGeometry(r,r,d,36),c,x,y,z)
  m.rotation.x=Math.PI/2
  return m
}

// Local +Z is the operating face. All parts are authored in metres before item scale.
export function applianceModel(item) {
  const type=identify(item)
  if(item._model&&/电视背景墙|影音投影墙|家政柜|洗烘|酒柜|水吧|蒸烤|嵌入式双门冰箱|淋浴房|洗手台|水槽台面/.test(item.name)) return null
  if(!supported(item)||item.asset||['custom','lamp'].includes(type)||type==='tv'&&/电视柜/.test(item.name)) return null
  const [w,h,d]=item.size||catalog[type].size
  const g=group(),z=d/2,fx=catalog[type].effect,a=[]
  const lid=group(g)
  let screen
  const led=(x,y,z)=>{
    const m=box(g,0x203138,w*.1,h*.022,.01,x,y,z)
    a.push(s=>m.material.emissive.setHex(s.power?0x75efbe:0))
  }
  const glow=(m,c=0xff9b42)=>a.push(s=>m.material.emissive.setHex(c).multiplyScalar(s.power?s.level/65:0))
  if(type==='tv') {
    box(g,0x161d21,w,h,d,0,h/2,0)
    screen=box(g,0x080b10,w*.982,h*.964,.005,0,h/2,z+.003)
  } else if(fx==='drum') {
    box(g,ivory,w,h,d*.93,0,h/2,-d*.035)
    box(g,charcoal,w*.88,h*.095,.02,0,h*.89,z-.03)
    led(w*.32,h*.89,z-.012)
    const r=Math.min(w*.36,h*.31)
    disk(g,steel,r,.04,0,h*.44,z-.026)
    const drum=group(g,0,h*.44,z)
    disk(drum,charcoal,r*.85,.008,0,0,0)
    for(let i=0;i<3;i++) {
      const fin=group(drum)
      fin.rotation.z=i*2*Math.PI/3
      box(fin,steel,r*.42,r*.105,.012,r*.57,0,.012)
    }
    a.push((s,f,dt)=>{if(s.power) drum.rotation.z+=dt*s.level*.065})
    lid.position.set(-r,h*.44,z+.03)
    part(lid,new T.TorusGeometry(r*.91,r*.094,10,48),charcoal,r,0,0)
    const glass=disk(lid,0x648597,.84*r,.012,r,0,.005)
    Object.assign(glass.material,{transparent:true,opacity:.32})
    a.push((s,f)=>{lid.rotation.y=-1.88*f})
  } else if(fx==='spin') {
    disk(g,charcoal,w*.39,.04,0,.02,0).rotation.x=0
    box(g,steel,w*.065,h*.74,.05,0,h*.38,0)
    const rotor=group(g,0,h-w*.53,.05)
    for(let i=0;i<5;i++){
      const blade=group(rotor)
      blade.rotation.z=i*2*Math.PI/5
      const m=part(blade,new T.SphereGeometry(1,20,10),ivory,w*.245,0,0)
      m.scale.set(w*.21,w*.09,w*.04);m.rotation.z=.26
    }
    disk(rotor,brass,w*.09,w*.13,0,0,0)
    part(rotor.parent,new T.TorusGeometry(w*.48,w*.018,8,48),steel,0,h-w*.53,.05)
    a.push((s,f,dt)=>{if(s.power) rotor.rotation.z+=dt*s.level*.16})
  } else if(fx==='vent') {
    box(g,ivory,w,h,d,0,h/2,0)
    const y=h*(type==='ac'?.19:.78)
    box(g,charcoal,w*.87,h*.22,.015,0,y,z)
    for(let i=0;i<4;i++) {
      const flap=box(g,steel,w*.84,h*.045,.024,0,y+(i-1.5)*h*.05,z+.01)
      a.push((s,f,dt,now)=>{flap.rotation.x=s.power?.84+.23*Math.sin(now*.001):0})
    }
    led(w*.34,h*.59,z+.01)
  } else if(fx==='pour') {
    const tap=type==='faucet'||type==='shower',height=tap?h*.9:h*.73
    box(g,tap?steel:charcoal,tap?w*.18:w,h,tap?d*.2:d*.42,0,h/2,-d*.27)
    box(g,tap?steel:ivory,w,tap?h*.055:h*.24,d,0,height,0)
    if(!tap) {
      box(g,steel,w,h*.07,d,0,h*.04,0)
      const cup=disk(g,ivory,w*.24,h*.27,0,h*.215,d*.23)
      cup.rotation.x=0
      led(w*.29,height,z+.01)
    }
    const water=group(g,0,height-h*(tap?.03:.12),d*.23)
    const n=type==='shower'?9:1,len=tap?h*.83:h*.28
    for(let i=0;i<n;i++) {
      const flow=box(water,type==='coffee'?0x814421:0x80c5e2,.009,len,.009,(i-(n-1)/2)*w*.1,-len/2,0)
      Object.assign(flow.material,{transparent:true,opacity:.8})
    }
    a.push((s,f,dt,now)=>{water.visible=s.power;water.scale.y=.98+.03*Math.sin(now*.044);water.scale.x=.8+s.level*.003})
  } else if(fx==='lid') {
    box(g,ivory,w*.86,h,d*.24,0,h/2,-d*.38)
    const bowl=part(g,new T.SphereGeometry(1,32,20),ivory,0,h*.3,d*.08)
    bowl.scale.set(w*.48,h*.3,d*.41)
    disk(g,0x86c4cd,w*.31,.02,0,h*.6,d*.09).rotation.x=0
    lid.position.set(0,h*.63,-d*.24)
    box(lid,ivory,w,.038,d*.7,0,0,d*.35)
    led(w*.25,h*.81,-d*.24)
    a.push((s,f)=>{lid.rotation.x=-f*1.55})
  } else {
    const side=['fridge','bar','microwave'].includes(type)
    const shell=type==='bar'?0x653f2b:steel
    box(g,shell,w,h,d*.06,0,h/2,-d*.47)
    for(const i of [-1,1]) {
      box(g,shell,.032,h,d,i*(w/2-.016),h/2,0)
      box(g,shell,w,.032,d,0,h/2+i*(h/2-.016),0)
    }
    for(let i=1;i<=2;i++) box(g,steel,w*.92,.013,d*.89,0,h*i/3,0)
    const light=box(g,ivory,w*.84,.016,d*.75,0,h-.047,0)
    if(fx==='heat') glow(light)
    else a.push((s,f)=>light.material.emissive.setHex(0xffdfaa).multiplyScalar(f))
    if(['bar','fridge'].includes(type)) for(let i=0;i<3;i++) for(let j=-1;j<2;j++) {
      const x=j*w*.24,y=h*i/3+.026
      const bottle=disk(g,j?0x416253:0x9c623c,w*.064,.15,x,y+.075,.04)
      bottle.rotation.x=0
      disk(g,brass,w*.028,.05,x,y+.17,.04).rotation.x=0
    }
    lid.position.set(side?-w/2:0,side?h/2:0,z)
    const cx=side?w/2:0,cy=side?0:h/2
    const face=box(lid,fx==='heat'?charcoal:shell,w,h,.033,cx,cy,0)
    if(fx==='heat') {glow(face,0x562703);Object.assign(face.material,{transparent:true,opacity:.88})}
    box(lid,brass,side?.026:w*.72,side?h*.5:.032,.055,cx+(side?w*.41:0),cy+(side?0:h*.39),.043)
    const indicator=box(lid,0x232623,w*.13,.016,.01,cx-w*.31,cy+h*.38,.021)
    glow(indicator,0x82ead9)
    a.push((s,f)=>{if(side) lid.rotation.y=-f*1.81;else lid.rotation.x=f*1.52})
  }
  g.userData.device={screen,update:(...args)=>a.forEach(fn=>fn(...args))}
  const s=stateFor(item)
  g.userData.device.update(s,+s.open,0,0)
  return g
}

// Keep built-in cabinetry intact. Only movable faces are separated before static meshes merge.
export function builtInMotion(item,part) {
  const [w,,d]=item.size||[.9,.8,.9], [x,y,z]=part.center
  const type=identify(item)
  if(type==='fridge'&&/双门/.test(item.name)&&z>d/2-.024) {
    const sign=x<0?-1:1
    return {pivot:[sign*w/2,0,d/2],axis:'y',angle:sign*1.73}
  }
  if(type==='oven'&&/蒸烤/.test(item.name)&&z>d/2-.021&&y>.715&&y<1.71) {
    return {pivot:[0,y>1.21?1.22:.72,d/2],axis:'x',angle:1.42}
  }
  if(type==='bar'&&/水吧|酒柜/.test(item.name)&&part.material==='wood'&&z>d/2-.02&&y<.86) {
    const width=part.size[0]
    return {pivot:[x-width/2,0,d/2],axis:'y',angle:-1.5}
  }
  if(type==='washer'&&part.shape==='cylinder'&&part.axis==='z'&&part.size[0]>.29) {
    return {pivot:[x-.2,y,d/2],axis:'y',angle:-1.6}
  }
}
export function builtInEffects(g,item,moving) {
  const [w,h,d]=item.size||[.9,.8,.9],type=identify(item),animations=[]
  for(const {pivot,axis,angle} of moving) animations.push((s,f)=>{pivot.rotation[axis]=angle*f})
  if(type==='washer'&&/家政柜|洗烘/.test(item.name)) {
    for(const i of [0,1]) {
      const rotor=group(g,-w/2+.62*(i+.5),.42,d/2+.028)
      for(let j=0;j<3;j++) {
        const blade=group(rotor)
        blade.rotation.z=j*2*Math.PI/3
        box(blade,steel,.068,.018,.006,.104,0,0)
      }
      animations.push((s,f,dt)=>{rotor.visible=f<.1;if(s.power) rotor.rotation.z+=dt*s.level*.06})
    }
  }
  if(['shower','faucet'].includes(type)||type==='bar'&&/水吧/.test(item.name)) {
    const shower=type==='shower',sink=/水槽/.test(item.name),bar=type==='bar'
    const top=shower?h-.11:bar?1.16:sink?h+.34:1.06
    const z=shower?-d/2+.36:bar?.01:-d/2+(sink?.25:.21)
    const len=shower?h-.15:bar?.245:sink?.33:.1
    const xs=shower?[-.08,-.04,0,.04,.08]:bar?[w/2-.36]:sink?[-w*.14]:w>1.35?[-w/4,w/4]:[0]
    for(const x of xs) {
      const jet=box(g,0x6fbddd,.009,len,.009,x,top-len/2,z)
      jet.visible=false
      animations.push(s=>{jet.visible=s.power;jet.scale.x=.4+s.level*.01})
    }
  }
  if(['oven','fridge','washer'].includes(type)) g.traverse(o=>{
    if(o.userData.finish==='screen'||o.userData.finish==='glow') {
      animations.push(s=>o.material.emissive.setHex(s.power?0xffab57:0).multiplyScalar(s.level/70))
    }
  })
  if(animations.length) g.userData.device={update:(...args)=>animations.forEach(fn=>fn(...args))}
}
// Transform a single glTF node without changing the source model or sibling instances.
export function bindMotion(node,b) {
  const p=node.position.clone(),q=node.quaternion.clone(),axis=new T.Vector3()
  axis[b.axis]=1
  const pivot=new T.Vector3(...(b.pivot||[0,0,0])).multiply(node.scale)
  let angle=0
  return {
    apply(f,dt,level) {
      if(b.action==='slide') {node.position.copy(p).addScaledVector(axis.clone().applyQuaternion(q),b.amount*f);return}
      if(b.action==='spin') angle=(angle+b.amount*rad*f*dt*level/100)%(Math.PI*2)
      else angle=b.amount*rad*f
      node.quaternion.copy(q).multiply(new T.Quaternion().setFromAxisAngle(axis,angle))
      node.position.copy(p).add(pivot.clone().applyQuaternion(q)).sub(pivot.clone().applyQuaternion(node.quaternion))
    },
    dispose(){node.position.copy(p);node.quaternion.copy(q)}
  }
}

export function deviceBank({p,itemHolders,saved,act,texture}) {
  const records=new Map()
  for(const item of p.items||[]) {
    if(item.preview||!supported(item)) continue
    const entry=itemHolders.get(item.id)
    if(!entry) continue
    const type=identify(item),config=item.interaction||{},room=p.rooms.find(r=>r.id===item.room)
    const signature=JSON.stringify([type,item.asset,config])
    const cached=saved?.[item.id]
    const state=stateFor(item)
    if(cached?.signature===signature) {
      try {Object.assign(state,setState(item,state,cached.state))}catch{}
    }
    const record={entry,item,type,config,room,state,signature,holder:entry.holder,missing:[],dispose:[],updates:[],f:+state.open,enabled:+state.power}
    records.set(item.id,record)
  }
  function attach(r) {
    const {entry,item,holder,state,room,config,type,updates,dispose}=r
    const model=entry.model||entry.styled
    if(!model||model===r.model) return
    for(const fn of dispose.splice(0).reverse()) fn()
    updates.length=0;r.missing=[];r.model=model
    const setUse=(node,trigger)=>{
      const prev=node.userData.use
      node.userData.use=()=>act(room,'unit:'+item.id,trigger)
      dispose.push(()=>{if(prev) node.userData.use=prev;else delete node.userData.use})
    }
    setUse(holder,catalog[type].openable?'open':'power')
    const animated=model.userData.device
    if(animated?.update) {
      updates.push((dt,now)=>animated.update(state,r.f,dt,now))
      dispose.push(()=>{const s=stateFor(item);animated.update(s,+s.open,0,0)})
    }
    const nodes=new Map()
    model.traverse(o=>{if(Number.isInteger(o.userData.rcNode)) nodes.set(o.userData.rcNode,o)})
    const bindings=config.bindings??recommend([...nodes].map(([node,o])=>({node,name:o.name,mesh:o.isMesh})),type)
    r.bound=bindings
    const videoScreen=mesh=>{
      const backup=mesh.material
      const active=new T.MeshBasicMaterial({map:texture,toneMapped:false,side:T.DoubleSide})
      const off=new T.MeshBasicMaterial({color:0x10171a})
      updates.push(()=>{active.map=r.video?.readyState>=2?r.film:texture;active.color.setScalar(state.level/80);mesh.material=state.power?active:off})
      dispose.push(()=>{mesh.material=backup;active.dispose();off.dispose()})
    }
    if(animated?.screen&&!bindings.some(b=>b.action==='screen')) videoScreen(animated.screen)
    if(type==='tv'&&!animated?.screen&&!item.asset&&!bindings.some(b=>b.action==='screen')) {
      const [w,h,d]=item.size||[2,.48,.45]
      const face=item._model?.find(v=>v.material==='screen'||v.material==='linen')
      const mesh=face?box(model,0x111111,face.size[0],face.size[1],.008,face.center[0],face.center[1],face.center[2]+.008)
        :box(model,0x111111,w*.635,.79,.01,0,h+.65,-d*.25+.03)
      dispose.push(()=>{mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose()})
      videoScreen(mesh)
    }
    for(const b of bindings) {
      const node=b.node===-1?model:nodes.get(b.node)
      if(!node) {r.missing.push(b.node);continue}
      if(b.action==='button'||!bindings.some(v=>v.node===b.node&&v.action==='button')) setUse(node,b.trigger)
      if(['rotate','slide','spin'].includes(b.action)) {
        const motion=bindMotion(node,b)
        updates.push(dt=>motion.apply(b.trigger==='power'?r.enabled:r.f,dt,state.level))
        dispose.push(motion.dispose)
      } else if(b.action==='screen'||b.action==='light') {
        let count=0
        node.traverse(o=>{
          if(!o.isMesh) return
          count++
          if(b.action==='screen') return videoScreen(o)
          const prev=o.material,mats=[prev].flat().map(m=>m.clone())
          o.material=Array.isArray(prev)?mats:mats[0]
          updates.push(()=>{for(const m of mats) {
            if(m.emissive) {m.emissive.set(b.color||'#ffe3ab');m.emissiveIntensity=Math.abs(b.amount)*(b.trigger==='open'?r.f:r.enabled)*state.level/100}
          }})
          dispose.push(()=>{o.material=prev;mats.forEach(m=>m.dispose())})
        })
        if(!count) r.missing.push(b.node)
      }
    }
    if(type==='lamp'&&!item.asset) model.traverse(o=>{
      if(!o.isMesh||!o.material?.emissive||o.material.emissive.getHex()===0) return
      const original=o.material.emissiveIntensity
      updates.push(()=>{o.material.emissiveIntensity=state.power?state.level/60:0})
      dispose.push(()=>{o.material.emissiveIntensity=original})
    })
    if(type==='lamp'||type==='custom'&&!bindings.length) {
      const lamp=new T.PointLight('#ffe0ae',0,3)
      lamp.position.y=(item.size?.[1]||1)*.85
      model.add(lamp)
      updates.push(()=>{lamp.visible=state.power;lamp.intensity=state.level*.045})
      dispose.push(()=>lamp.removeFromParent())
    }
  }
  function release(r) {
    if(!r.video) return
    r.video.pause();URL.revokeObjectURL(r.video.src);r.film.dispose();r.video=null
  }
  function patch(r,values) {
    Object.assign(r.state,setState(r.item,r.state,values))
    if(r.video) {
      if(r.state.power) r.video.play().catch(()=>{})
      else r.video.pause()
    }
  }
  return {
    records,patch,
    scene(name){for(const r of records.values()) patch(r,sceneState(r.item,name))},
    reset(){for(const r of records.values()) patch(r,stateFor(r.item))},
    snapshot(){return Object.fromEntries([...records].map(([id,r])=>[id,{signature:r.signature,state:{...r.state}}]))},
    async play(r,file) {
      release(r)
      const v=r.video=document.createElement('video')
      v.loop=true;v.muted=true;v.playsInline=true
      r.film=new T.VideoTexture(v);r.film.colorSpace=T.SRGBColorSpace
      v.src=URL.createObjectURL(file)
      try {await v.play();r.state.power=true}catch(e){release(r);throw e}
    },
    update(dt,now) {
      let changed=false
      for(const r of records.values()) {
        if(r.model&&r.entry.model&&r.entry.model!==r.model) changed=true
        attach(r)
        r.f=T.MathUtils.damp(r.f,+r.state.open,8,dt)
        r.enabled=T.MathUtils.damp(r.enabled,+r.state.power,8,dt)
        for(const fn of r.updates) fn(dt,now)
      }
      return changed
    },
    dispose(){for(const r of records.values()){release(r);for(const fn of r.dispose.reverse()) fn()}}
  }
}
