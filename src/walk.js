import {isFlat} from './models.js'
import {roomLevel,roomElevation,roomContour,roomBounds,roomWalls,slabHoles,openingSill,pointInPolygon} from './geometry.js'

export const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
export const along=(w,u,v=0)=>w.a.map((x,i)=>x+w.dir[i]*u+w.inward[i]*v)
export const clamp=(v,a,b)=>Math.min(b,Math.max(a,v))
export function segmentGap([x,z],[a,b],[c,d]) {
  const dx=c-a,dz=d-b,t=clamp(((x-a)*dx+(z-b)*dz)/(dx*dx+dz*dz||1),0,1)
  return Math.hypot(x-a-dx*t,z-b-dz*t)
}
export const presets={
  回家:[80,65,85,3200,true,false,true],
  会客:[100,90,100,4000,true,false,true],
  观影:[0,16,0,2600,false,true,true],
  睡眠:[0,5,0,2100,false,false,true],
  离家:[0,0,0,3500,false,false,false]
}
export function mood(name) {
  const [down,cove,main,k,curtain,tv,ac]=presets[name]
  return {down,cove,main,k,curtain,sheer:curtain,tv,ac,fridge:false,bar:false,window:false}
}
export function stairPath(core,flight,up=true) {
  const {angles,base,riser,rise}=flight
  const point=(v,y)=>[...core.local(core.edge+.38,v),y]
  const path=[point(-core.dir*(core.half+core.rIn)/2,base)]
  for(let i=1;i<angles.length;i++) {
    const s=(angles[i-1]+angles[i])/2
    path.push([...core.at(s,(core.rIn+core.reach(s))/2),base+i*riser])
  }
  path.push(point(core.dir*(core.half+core.rIn)/2,base+rise))
  return up?path:path.reverse()
}
export function liftStops(p) {
  const c=p._stair
  if(c && c.style.elevator!=='none') return c.floors.map(f=>({...f,at:c.local(.53,0),exit:c.local(1.07,0),center:c.center}))
  const stops=[]
  const links=(p.links||[]).filter(l=>['lift','retrofit'].includes(l.type))
  const group=new Map()
  for(const link of links) {
    const ids=new Set([link.a,link.b,...(group.get(link.a)||[]),...(group.get(link.b)||[])])
    for(const id of ids) group.set(id,ids)
  }
  for(const l of links) {
    for(const [id,at] of [[l.a,l.start],[l.b,l.end]]) {
      const r=p.rooms.find(r=>r.id===id)
      if(r&&!stops.some(s=>s.room===id)) {
        const b=roomBounds(r),sign=at[0]<b.x+b.width/2?1:-1
        stops.push({room:id,shaft:group.get(id),at,exit:[at[0]+sign*.62,at[1]],center:[at[0]-sign*.52,at[1]],level:roomLevel(r),elev:roomElevation(r)})
      }
    }
  }
  return stops.sort((a,b)=>a.elev-b.elev)
}

// Input is the resolved scene model, including mirrored openings and preview furniture.
export function navigation(p) {
  const lines=[],openings=[],boxes=[],zones=[],radius=.19
  function wall(r,w,ops,thick) {
    const level=roomLevel(r)
    let cursor=0
    const solid=end=>{if(end>cursor) lines.push({level,a:along(w,cursor),b:along(w,end),thick})}
    for(const o of [...ops].sort((a,b)=>a.offset-b.offset)) {
      const left=along(w,o.offset),right=along(w,o.offset+o.width)
      const center=along(w,o.offset+o.width/2)
      const id='opening:'+JSON.stringify([level,...center.map(v=>Math.round(v*1000))])
      if(!openings.some(v=>v.id===id)) openings.push({id,o,w,level,r,left,right,center})
      if(o.kind==='window'||openingSill(o)>.05||o.height<1.7) continue
      solid(o.offset+.04)
      cursor=o.offset+o.width-.04
    }
    solid(w.length)
  }
  for(const r of p.rooms) {
    const level=roomLevel(r),b=roomBounds(r)
    zones.push({r,level,b,ring:roomContour(r),holes:slabHoles(r)})
    for(const w of roomWalls(r)) if(!r.openWalls?.includes(w.index))
      wall(r,w,(r.openings||[]).filter(o=>o.wall===w.index),(p.wallThicknessMm??180)/2000)
    for(const it of p.items||[]) {
      if(it.room!==r.id||it.position[1]>1.72||isFlat(it)) continue
      const [width,height,depth]=(it.size||[.6,1,.6]).map((v,i)=>v*(it.scale?.[i]??1))
      if(height<.045) continue
      boxes.push({level,center:[b.x+it.position[0],b.z+it.position[2]],width,depth,yaw:it.rotation?.[1]||0})
    }
  }
  for(const w of p.walls||[]) {
    const length=distance(w.a,w.b)
    if(!length) continue
    const dir=w.a.map((v,i)=>(w.b[i]-v)/length)
    wall(w,{...w,length,dir,inward:[-dir[1],dir[0]]},w.openings||[],(w.thickness||.1)/2)
  }
  const doors=openings.filter(v=>v.o.kind==='door')
  const adjacent=(a,b)=>a===b||!!(a&&b&&Math.abs(roomElevation(a)-roomElevation(b))<.12)
  const inRoom=(q,l)=>zones.find(v=>v.level===l&&pointInPolygon(...q,v.ring))?.r
  function clear(q,l,ignoreDoors=false,pad=radius) {
    const zone=zones.find(v=>v.level===l&&pointInPolygon(...q,v.ring))
    if(!zone) return false
    const [x,z]=q
    if(zone.holes.some(([a,,b])=>x>a[0]-pad&&x<b[0]+pad&&z>a[1]-pad&&z<b[1]+pad)) return false
    const well=p._stair?.rect
    if(well&&x>well.x0-pad&&x<well.x1+pad&&z>well.z0-pad&&z<well.z1+pad) return false
    for(const v of lines) if(v.level===l&&segmentGap(q,v.a,v.b)<pad+v.thick) return false
    if(!ignoreDoors) for(const v of doors) {
      if(v.level===l&&segmentGap(q,...doorSegment(v,v.progress||0))<pad+.025) return false
    }
    for(const v of boxes) if(v.level===l) {
      if(v.sample&&!nav.showSamples) continue
      const dx=x-v.center[0],dz=z-v.center[1],c=Math.cos(v.yaw),s=Math.sin(v.yaw)
      if(Math.abs(dx*c-dz*s)<v.width/2+pad&&Math.abs(dx*s+dz*c)<v.depth/2+pad) return false
    }
    return true
  }
  function spawn(r,near) {
    const b=roomBounds(r),l=roomLevel(r),center=near||[b.x+b.width/2,b.z+b.depth/2]
    const step=Math.max(.16,Math.max(b.width,b.depth)/70)
    let best=null,min=Infinity
    for(let u=.2;u<b.width;u+=step) for(let v=.2;v<b.depth;v+=step) {
      const q=[u+b.x,v+b.z],d=distance(q,center)
      if(d<min&&inRoom(q,l)===r&&clear(q,l)) { best=q;min=d }
    }
    return best
  }
  function move(q,l,dx,dz) {
    const steps=Math.ceil(Math.hypot(dx,dz)/.07)
    for(let i=0;i<steps;i++) {
      for(const a of [[dx/steps,0],[0,dz/steps]]) {
        const next=[q[0]+a[0],q[1]+a[1]]
        if(clear(next,l)&&adjacent(inRoom(next,l),inRoom(q,l))) q=next
      }
    }
    return q
  }
  const nav={zones,lines,boxes,openings,doors,inRoom,clear,spawn,move,showSamples:true}
  return nav
}
export function doorSegment(v,f) {
  const {o,w}=v,sign=o.swing==='right'?-1:1
  const u=o.offset+(sign<0?o.width:0)
  if(v.sliding) return [0,1].map(k=>along(w,o.offset+o.width*(k+f)))
  return [along(w,u),along(w,u+sign*o.width*Math.cos(f*Math.PI/2),(o.swing==='out'?-1:1)*o.width*Math.sin(f*Math.PI/2))]
}

// Grid path for the guided tour. No direct interpolation through blocked cells.
export function routeTo(nav,start,r) {
  const level=roomLevel(r),goal=nav.spawn(r)
  if(!goal) return null
  const queue=[{q:start}],seen=new Set(),step=.16
  for(let n=0;n<queue.length&&n<9000;n++) {
    const node=queue[n]
    if(distance(node.q,goal)<step) {
      const path=[]
      for(let v=node;v;v=v.prev) path.push(v.q)
      return path.reverse()
    }
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const q=[node.q[0]+dx*step,node.q[1]+dz*step],key=q.map(u=>Math.round(u/step)).join(',')
      if(seen.has(key)) continue
      seen.add(key)
      if(nav.clear(q,level)&&Math.abs(roomElevation(nav.inRoom(q,level))-roomElevation(nav.inRoom(node.q,level)))<.12) queue.push({q,prev:node})
    }
  }
  return null
}
