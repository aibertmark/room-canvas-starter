import * as T from 'three'
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js'
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js'
import {SSAOPass} from 'three/addons/postprocessing/SSAOPass.js'
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js'

// Direct diffuse floor irradiance from discrete downlights and sampled linear strips.
// Bake in room coordinates, independent of the material's repeating surface UV.
function bake(room) {
  const points=[]
  for (const l of room.data._lights) {
    if(l.kind==='sun') continue
    const [x,y,z]=l.at
    if(l.kind==='down') points.push([x,y,z,3.2,5])
    else for(let i=0;i<10;i++) points.push([x+l.length*((i+.5)/10-.5),y,z,l.length*.22,1])
  }
  const {width,depth}=room.bounds
  const n=96, data=new Uint8Array(n*n*4)
  for(let j=0;j<n;j++) for(let i=0;i<n;i++) {
    const x=(i+.5)*width/n,z=(j+.5)*depth/n
    let power=0
    for(const [u,h,v,flux,exponent] of points) {
      const d2=(u-x)**2+(v-z)**2+h*h
      power+=flux*(h/Math.sqrt(d2))**exponent/d2
    }
    data.set([255,228,198,255].map(c=>Math.min(255,c*power*.52)),(j*n+i)*4)
  }
  const lightMap=new T.DataTexture(data,n,n)
  lightMap.magFilter=lightMap.minFilter=T.LinearFilter
  lightMap.channel=1
  lightMap.needsUpdate=true
  const geo=room.floor.geometry
  const pos=geo.attributes.position,uv=new Float32Array(pos.count*2)
  for(let i=0;i<pos.count;i++) {uv[2*i]=pos.getX(i)/width;uv[2*i+1]=-pos.getY(i)/depth}
  geo.setAttribute('uv1',new T.BufferAttribute(uv,2))
  Object.assign(room.materials.floor,{lightMap,needsUpdate:true})
}

function windowBeam(l) {
  const [nx,nz]=l.normal
  const height=l.at[1]
  const end=new T.Vector3(nx*height*1.2,-height+.015,nz*height*1.2)
  const geo=new T.CylinderGeometry(l.width*.30,l.width*.48,end.length(),28,1,true)
  const mat=new T.ShaderMaterial({
    transparent:true,depthWrite:false,blending:T.AdditiveBlending,side:T.FrontSide,
    uniforms:{power:{value:0}},
    vertexShader:'varying vec2 v; varying vec3 vN; varying vec3 vV; void main(){ v=uv; vN=normalize(normalMatrix*normal); vec4 mv=modelViewMatrix*vec4(position,1.); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }',
    fragmentShader:'varying vec2 v; varying vec3 vN; varying vec3 vV; uniform float power; void main(){ float edge=pow(clamp(abs(dot(normalize(vN),normalize(vV))),0.,1.),2.2); float fade=smoothstep(0.,0.22,v.y)*smoothstep(1.,0.12,v.y); gl_FragColor=vec4(1.,.89,.70,power*edge*fade); }'
  })
  const mesh=new T.Mesh(geo,mat)
  mesh.position.fromArray(l.at).addScaledVector(end,.5)
  mesh.quaternion.setFromUnitVectors(new T.Vector3(0,-1,0),end.clone().normalize())
  mesh.userData.noSSAO=true
  mesh.raycast=()=>{}
  return mesh
}

/** 灯带洗亮表面的渐变。顶点透明度由几何模块给出。 */
export function washMesh({positions,alphas}) {
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  geo.setAttribute('color',new T.Float32BufferAttribute(alphas.flatMap(a=>[1,1,1,a]),4))
  const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({color:0xffe2b4,vertexColors:true,transparent:true,opacity:.5,depthWrite:false,blending:T.AdditiveBlending,side:T.DoubleSide,toneMapped:false}))
  mesh.userData.noSSAO=true
  mesh.userData.isGlass=true
  mesh.raycast=()=>{}
  return mesh
}

export function roomLighting(room) {
  const rig=new T.Group()
  room.root.add(rig)
  const fixtures=[],beams=[],washes=[]
  const glow=new T.MeshBasicMaterial({color:0xffebc3,toneMapped:false})
  let baked=false
  for(const l of room.data._lights) {
    if(l.kind==='sun') {
      const shaft=windowBeam(l)
      beams.push(shaft)
      rig.add(shaft)
      continue
    }
    const strip=l.kind==='cove'
    // 悬浮边吊下只保留光，不画灯具
    const hidden=Boolean(room.data._ceiling?.length)
    const lamp=new T.Mesh(strip?new T.BoxGeometry(l.length,.018,.035):new T.CylinderGeometry(.06,.06,.016,20),glow)
    lamp.position.fromArray(l.at)
    lamp.userData.fixture={room:room.data.id,kind:l.kind}
    if(!hidden) rig.add(lamp)
    const light=new T.PointLight(0xffebcf,0,Math.max(3,room.data.height*1.45),2)
    light.position.copy(lamp.position)
    // 藏光房间的光源降到边吊以下，避免在天花上留下灯斑
    light.position.y-=hidden?.75:.07
    fixtures.push({light,kind:l.kind,lamp,soft:hidden?.5:1})
    if(fixtures.length>1) lamp.material=glow.clone()
    rig.add(light)
  }
  // 藏光在天花上的渐变光晕
  for(const part of room.data._ceiling||[]) if(part.material==='wash') {
    const mesh=washMesh(part)
    mesh.position.set(-room.bounds.x,-room.elev,-room.bounds.z)
    washes.push(mesh)
    rig.add(mesh)
  }
  rig.visible=false
  return (enabled,color,daylight,controls)=>{
    rig.visible=enabled
    if(enabled && !baked && fixtures.length) { bake(room);baked=true }
    if(baked) room.materials.floor.lightMapIntensity=enabled?(1.15-daylight*.75)*(controls?(controls.down+controls.cove)/200:1):0
    if(!enabled) return
    for(const mesh of washes) {
      mesh.material.color.setHex(color)
      mesh.material.opacity=(.85-daylight*.25)*(controls?controls.cove/100:1)
    }
    for(const {light,kind,lamp,soft} of fixtures) {
      const factor=controls?controls[kind]/100:1
      lamp.material.color.setHex(color).multiplyScalar(.05+.95*factor)
      light.color.setHex(color)
      light.intensity=(1.4-daylight*.85)*factor*soft
    }
    for(const beam of beams) beam.material.uniforms.power.value=.057*daylight
  }
}

export function ambientPass(renderer,scene,camera) {
  const composer=new EffectComposer(renderer)
  composer.setPixelRatio(1)
  const render=new RenderPass(scene,camera), ao=new SSAOPass(scene,camera,1,1,12),output=new OutputPass()
  ao.kernelRadius=.28
  ao.minDistance=.001
  ao.maxDistance=.13
  // SSAO 法线/深度通道排除透明窗光束与玻璃，避免透明光锥在墙面和家具上投下灰色硬边框
  const baseOverride=ao._renderOverride.bind(ao)
  ao._renderOverride=(r,mat,target,clearColor,clearAlpha)=>{
    const hidden=[]
    scene.traverse(obj=>{
      if(obj.isMesh && obj.visible && (obj.userData?.noSSAO || obj.userData?.isGlass)) {
        obj.visible=false
        hidden.push(obj)
      }
    })
    try { baseOverride(r,mat,target,clearColor,clearAlpha) }
    finally { for(const obj of hidden) obj.visible=true }
  }
  for(const pass of [render,ao,output]) composer.addPass(pass)
  return {
    draw(w,h) {
      const scale=Math.min(1,Math.sqrt(1800000/(w*h)))
      const width=Math.round(w*scale),height=Math.round(h*scale)
      if(ao.width!==width || ao.height!==height) composer.setSize(width,height)
      const u=ao.ssaoMaterial.uniforms
      u.cameraNear.value=camera.near
      u.cameraFar.value=camera.far
      u.cameraProjectionMatrix.value.copy(camera.projectionMatrix)
      u.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse)
      composer.render()
    },
    dispose() {
      for(const pass of [render,ao,output,composer]) pass.dispose()
      ao.ssaoMaterial.dispose()
      ao.noiseTexture.dispose()
    }
  }
}
