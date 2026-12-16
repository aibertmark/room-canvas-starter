import * as T from 'three'
import {roomBounds,roomLevel,roomElevation,roomWalls,openingSill} from './geometry.js'
import {along,doorSegment,distance,clamp} from './walk.js'

const group=(parent,[x,z],y=0,yaw=0)=>{
  const g=new T.Group()
  parent.add(g)
  g.position.set(x,y,z)
  g.rotation.y=yaw
  return g
}
function box(g,w,h,d,x,y,z,color) {
  const m=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color,roughness:.55}))
  m.position.set(x,y,z)
  m.castShadow=true
  g.add(m)
  return m
}
function drape(g,width,h,z,sheer) {
  const mat=new T.MeshStandardMaterial({color:sheer?0xfff7eb:0x948374,roughness:1,side:T.DoubleSide,transparent:sheer,opacity:sheer?.46:1})
  const folds=[-1,1].map(sign=>{
    const geo=new T.PlaneGeometry(width/2,h,96,1)
    const pos=geo.attributes.position
    for(let i=0;i<pos.count;i++) {
      const u=pos.getX(i)/(width/2)
      pos.setXYZ(i,(u-sign*.5)*width/2,pos.getY(i),.025*Math.sin(14*Math.PI*u))
    }
    geo.computeVertexNormals()
    const m=new T.Mesh(geo,mat)
    m.position.set(sign*width/2,h/2+.02,z)
    m.castShadow=!sheer
    g.add(m)
    return m
  })
  return f=>folds.forEach(m=>m.scale.x=1-.9*f)
}

export function devices({scene,p,rooms,nav,stops,settings,doors,act,itemHolders}) {
  const root=group(scene,[0,0]),targets=[],motions=[],lights=[],samples=[],hidden=[]
  const video=document.createElement('video')
  video.loop=true
  video.muted=true
  video.playsInline=true
  const film=new T.VideoTexture(video)
  film.colorSpace=T.SRGBColorSpace
  const art=document.createElement('canvas')
  art.width=640;art.height=360
  const ctx=art.getContext('2d'),texture=new T.CanvasTexture(art)
  texture.colorSpace=T.SRGBColorSpace
  function target(obj,r,key,label) {
    const action=()=>act(r,key)
    obj.userData.use=action
    targets.push({obj,r,key,label,action})
  }
  function animate(check,apply) {
    let f=+!!check()
    apply(f)
    motions.push(dt=>{
      const next=clamp(f+(check()?1:-1)*dt*1.8,0,1)
      if(next!==f) {f=next;apply(f*f*(3-2*f))}
    })
  }
  for(const v of nav.doors) {
    v.sliding=doors[v.id+'slide']??(v.o.swing==='none'||v.o.width>=1.55)
    const y=roomElevation(v.r),g=group(root,v.left,y)
    const h=v.o.height-.06,w=v.o.width-.075
    box(g,w,h,.043,0,h/2+.01,0,0x986b4b)
    for(const sign of [-1,1]) {
      box(g,w*.82,h*.8,.008,0,h*.54,sign*.023,0x83593e)
      box(g,.14,.035,.085,w*(v.o.swing==='right'?-.34:.34),1,sign*.055,0xc29a56)
    }
    target(g,v.r,v.id,'房门')
    const pose=f=>{
      v.progress=f
      const [a,b]=doorSegment(v,f)
      g.position.set((a[0]+b[0])/2,y,(a[1]+b[1])/2)
      g.rotation.y=-Math.atan2(b[1]-a[1],b[0]-a[0])
    }
    v.pose=pose
    animate(()=>doors[v.id],pose)
  }
  for(const v of nav.openings) {
    if(v.o.kind!=='window') continue
    const r=p.rooms.find(q=>q.id===v.r.id)
    if(!r) continue
    const t=settings[r.id],o=v.o
    const g=group(root,along(v.w,o.offset+o.width/2,.14),roomElevation(r),Math.atan2(v.w.inward[0],v.w.inward[1]))
    const h=Math.min(r.height-.08,openingSill(o)+o.height+.15)
    const panel=group(g,[0,0])
    const pane=box(panel,o.width-.07,o.height-.08,.015,0,openingSill(o)+o.height/2,-.06,0xc0e1ed)
    pane.material.transparent=true;pane.material.opacity=o.glass==='frosted'?.88:.22
    if(o.glass==='frosted') pane.material.color.setHex(0xe9eef0)
    pane.castShadow=false
    box(panel,.034,o.height,.035,o.width/2-.04,openingSill(o)+o.height/2,-.05,0x433d37)
    target(panel,r,'window','窗扇')
    animate(()=>t.window,f=>panel.position.x=-o.width*.77*f)
    const original=rooms.find(q=>q.data===r)?.meshes.filter(([m])=>m.userData.windowId===o.id)||[]
    for(const [m] of original) {hidden.push(m);m.visible=false}
    for(const key of ['sheer','curtain']) {
      const rail=group(g,[0,0])
      target(rail,r,key,key==='sheer'?'纱帘':'布帘')
      animate(()=>t[key],drape(rail,o.width+.14,h,key==='sheer'?.04:.12,key==='sheer'))
    }
  }
  for(const r of p.rooms) {
    if(['courtyard','terrace'].includes(r.kind)) continue
    const b=roomBounds(r),e=roomElevation(r),t=settings[r.id],level=roomLevel(r)
    const walls=roomWalls(r).filter(w=>!r.openWalls?.includes(w.index))
    const occupied=[]
    const anchor=(width,y,depth=.14)=>{
      for(const w of walls) for(let u=.28+width/2;u<w.length-width/2-.18;u+=.16) {
        if((r.openings||[]).some(o=>o.wall===w.index&&o.offset<u+width/2+.12&&o.offset+o.width>u-width/2-.12)) continue
        const q=along(w,u,.14+depth/2)
        if(occupied.some(([pt,d])=>distance(q,pt)<(d+width)/2+.1)) continue
        if(![-.4,0,.4].every(s=>nav.clear(along(w,u+s*width,.24+depth),level,false,.08))) continue
        occupied.push([q,width])
        return group(root,q,e+y,Math.atan2(w.inward[0],w.inward[1]))
      }
    }
    const sw=anchor(.12,1.15,.02)
    if(sw) {
      box(sw,.13,.17,.028,0,0,0,0xfaf7ef)
      const rocker=box(sw,.085,.12,.012,0,0,.02,0xddd2bd)
      target(sw,r,'power','墙壁开关')
      animate(()=>t.main||t.down||t.cove,f=>rocker.rotation.x=(f-.5)*.34)
    }
    const items=p.items.filter(it=>it.room===r.id)
    const tv=items.find(i=>/电视|tv/i.test(i.name))
    const screen=tv?group(root,[b.x+tv.position[0],b.z+tv.position[2]],e+tv.position[1],tv.rotation?.[1]||0):anchor(1.32,1.42)
    if(screen) {
      const [w,h,d]=tv?.size||[2,0,.04]
      if(tv?.scale) screen.scale.set(...tv.scale)
      if(!tv) {box(screen,1.31,.76,.04,0,0,0,0x151515);samples.push(screen)}
      // 专用模型自带屏幕，直接贴合其位置与尺寸
      const face=tv?._model?.find(v=>v.material==='screen')
      const panel=face?box(screen,face.size[0],face.size[1],.008,face.center[0],face.center[1],face.center[2]+.008,0x0f151a)
        :box(screen,w*.635,tv ? .79:.71,.01,0,tv?h+.65:0,tv?-.25*d+.028:.03,0x0f151a)
      target(panel,r,'tv','电视')
      const off=panel.material,on=new T.MeshBasicMaterial({map:texture,toneMapped:false})
      motions.push(()=>{panel.material=t.tv?on:off;on.map=video.readyState>=2?film:texture})
      screen.userData.cleanup=()=>{off.dispose();on.dispose()}
    }
    // Use the placed item's transform, temporarily substituting articulated geometry.
    function appliance(pattern,dims,offset=0) {
      const matches=items.filter(i=>!i.cabinet&&i.size&&pattern.test(i.name)&&itemHolders.has(i.id))
      return matches.map(i=>{
        const holder=itemHolders.get(i.id).holder
        hidden.push(holder)
        holder.visible=false
        const g=group(root,[b.x+i.position[0],b.z+i.position[2]],e+i.position[1],i.rotation?.[1]||0)
        g.scale.fromArray(i.size.map((v,j)=>v*(i.scale?.[j]||1)/dims[j]))
        g.position.y+=offset*g.scale.y
        return g
      })
    }
    const units=appliance(/空调|air conditioner/i,[.88,.27,.2],.135)
    if(!units.length) {
      const ac=anchor(.88,Math.min(r.height-.22,2.28))
      if(ac) {samples.push(ac);units.push(ac)}
    }
    for(const ac of units) {
      box(ac,.88,.27,.2,0,0,0,0xf9f7f0)
      const flap=box(ac,.78,.07,.05,0,-.08,.103,0xbdb9ae)
      const led=box(ac,.055,.014,.01,.31,.035,.105,0x222222)
      animate(()=>t.ac,f=>{flap.rotation.x=f*1.23;led.material.emissive.setHex(f>.4?0x41ae9c:0)})
      target(ac,r,'ac','空调')
    }
    for(const key of ['bar','fridge']) {
      // 整面水吧酒柜保留原造型，不替换为小型迷你吧
      if(key==='bar'&&items.some(i=>i._model&&/水吧|酒柜|吧台/.test(i.name))) continue
      const bar=key==='bar',w=bar?.66:.58,h=bar?.93:1.65,d=.43
      const units=appliance(bar?/迷你吧|水吧|mini.?bar/i:/冰箱|fridge|refrigerator/i,[w,h,d])
      if(!units.length) {
        const g=anchor(w,0,d)
        if(!g) continue
        samples.push(g);units.push(g)
        nav.boxes.push({level,width:w,depth:d,center:[g.position.x,g.position.z],yaw:g.rotation.y,sample:true})
      }
      for(const g of units) {
        const color=bar?0x463630:0xb3b1a9
        box(g,w,h,.04,0,h/2,-d/2,color)
        for(const s of [-1,1]) box(g,.033,h,d,s*(w/2-.017),h/2,0,color)
        for(let j=0;j<=3;j++) {
          box(g,w,.027,d,0,.02+j*(h-.04)/3,0,color)
          if(j===3) continue
          for(let i=-1;i<=1;i++) {
            const y=.04+j*(h-.04)/3
            box(g,.09,.16,.09,i*.15,y+.08,.04,i?0x375a44:0xa8794c)
            box(g,.04,.065,.04,i*.15,y+.19,.04,0xb79969)
          }
        }
        const leaf=group(g,[-w/2,d/2])
        box(leaf,w,h,.04,w/2,h/2,0,color)
        box(leaf,.024,h*.34,.05,w-.06,h*.57,.04,0xcba35f)
        animate(()=>t[key],f=>leaf.rotation.y=-f*1.72)
        target(g,r,key,bar?'迷你吧':'冰箱')
      }
    }
    const center=r._lights.filter(l=>l.kind==='down')
    // 藏光房间见光不见灯，不添加吊灯
    if(center.length&&!r.ceiling) {
      const pos=[0,2].map(i=>center.reduce((s,l)=>s+l.at[i],0)/center.length)
      const g=group(root,[b.x+pos[0],b.z+pos[1]],e+r.height-.28)
      box(g,.018,.24,.018,0,.16,0,0x6d5744)
      const shade=box(g,.54,.09,.26,0,0,0,0xd1bda4)
      lights.push({r,shade})
      target(g,r,'main','吊灯')
    }
  }
  for(const t of targets) {
    for(let v=t.obj;v;v=v.parent) if(samples.includes(v)) t.sample=true
  }
  const car=group(root,[0,0])
  box(car,.95,.05,.95,0,-.025,0,0x645348)
  box(car,.95,.08,.95,0,2.1,0,0xb3a286)
  for(const s of stops) {
    const yaw=Math.atan2(s.at[0]-s.center[0],s.at[1]-s.center[1])
    const g=group(root,s.at,s.elev,yaw)
    const cab=group(root,s.center,s.elev,yaw)
    if(!p._stair||p._stair.style.elevator==='none') {
      box(cab,1.06,2.19,.045,0,1.09,-.5,0x514337)
      for(const sign of [-1,1]) box(cab,.04,2.19,1,sign*.52,1.09,0,0x766450)
      nav.boxes.push({level:s.level,center:s.center,width:1.04,depth:1,yaw})
    }
    for(const sign of [-1,1]) {
      const leaf=box(g,.47,2.08,.035,sign*.239,1.04,0,0x9d8974)
      animate(()=>s.open,f=>leaf.position.x=sign*(.239+f*.46))
      target(leaf,p.rooms.find(r=>r.id===s.room),'lift','电梯')
    }
    box(g,.10,.16,.07,.55,1.15,0,0xd7c6ae)
  }
  car.visible=!!stops.length
  const interior=group(car,[0,0])
  for(let j=0;j<4;j++) {
    const side=group(interior,[0,0],0,j*Math.PI/2)
    const wall=box(side,.96,2.1,.025,0,1.05,-.465,0x79695a)
    wall.material.emissive.setHex(0x392c21)
    box(side,.89,.035,.055,0,.87,-.425,0xceab78)
    const light=box(side,.022,1.98,.01,.39,1.05,-.447,0xffe5a9)
    light.material.emissive.setHex(0xffdda2)
  }
  const enclose=on=>{interior.visible=on}
  enclose(false)
  function update(dt,now,room,show) {
    for(const m of samples) m.visible=show
    for(const apply of motions) apply(dt)
    if(settings[room.id].tv&&video.readyState<2) {
      const g=ctx.createLinearGradient(0,0,0,360)
      g.addColorStop(0,'#224866');g.addColorStop(1,'#ffc994')
      ctx.fillStyle=g;ctx.fillRect(0,0,640,360)
      ctx.fillStyle='#fff2c7';ctx.beginPath();ctx.arc(430,158+Math.sin(now/4700)*38,46,0,Math.PI*2);ctx.fill()
      for(let i=0;i<4;i++) {
        ctx.fillStyle=['#859597','#527680','#375469','#123445'][i]
        ctx.beginPath();ctx.moveTo(0,360)
        for(let x=0;x<=640;x+=4) ctx.lineTo(x,190+i*35+28*Math.sin(x/91+i+now/5200)+8*Math.cos(x/33-i))
        ctx.lineTo(640,360);ctx.fill()
      }
      texture.needsUpdate=true
    }
    for(const {r,shade} of lights) shade.material.emissive.setHex(0xffdaaa).multiplyScalar(settings[r.id].main/50)
  }
  let url
  function play(file) {
    if(url) URL.revokeObjectURL(url)
    video.src=url=URL.createObjectURL(file)
    return video.play()
  }
  function dispose() {
    video.pause()
    if(url) URL.revokeObjectURL(url)
    root.removeFromParent()
    for(const m of hidden) m.visible=true
    root.traverse(o=>{o.userData.cleanup?.();o.geometry?.dispose();o.material?.dispose()})
    texture.dispose();film.dispose()
  }
  return {root,car,targets,update,play,video,dispose,enclose}
}
