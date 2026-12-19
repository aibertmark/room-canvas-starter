import * as T from 'three'

// The bake stores a tiled 3D grid in a lossless RGBA image. Work in world
// coordinates so the Blender and viewer meshes need not share topology.
const header = `
uniform sampler2D rcField;
uniform vec3 rcOrigin, rcSpan;
uniform float rcTile, rcPower, rcFloor;
vec4 rcLayer(vec2 uv, float h) {
  vec2 tile=vec2(mod(h,8.),floor(h/8.));
  return texture2D(rcField,(tile+(uv*(rcTile-1.)+.5)/rcTile)/8.);
}
`
const apply = `
vec3 rcWorld=cameraPosition-vViewPosition*mat3(viewMatrix);
vec3 rcPoint=(rcWorld-rcOrigin)/rcSpan;
if(all(greaterThanEqual(rcPoint,vec3(-.001))) && all(lessThanEqual(rcPoint,vec3(1.001)))){
  vec3 p=clamp(rcPoint,0.,1.);
  float h=p.y*63.;
  vec4 f=mix(rcLayer(p.xz,floor(h)),rcLayer(p.xz,ceil(h)),fract(h));
  if(f.a>.05){
    float contact=clamp((f.a-.25)/.75,0.,1.);
    reflectedLight.directDiffuse*=1.-.45*rcPower;
    reflectedLight.indirectDiffuse*=mix(.45,1.,contact);
    reflectedLight.indirectSpecular*=mix(.7,1.,contact);
    reflectedLight.indirectDiffuse+=diffuseColor.rgb*(4.*f.rgb*f.rgb)*rcPower*(1.-rcFloor)*RECIPROCAL_PI;
  }
}
`

export function bindField(scene,room,texture,size){
  const {x,z,width,depth}=room.bounds
  const params={
    rcField:{value:texture},rcTile:{value:size/8},rcPower:{value:1},
    rcOrigin:{value:new T.Vector3(x,room.elev,z)},
    rcSpan:{value:new T.Vector3(width,room.data.height,depth)}
  }
  const restore=new Map()
  function attach(obj){
    if(!obj.isMesh)return
    for(const mat of Array.isArray(obj.material)?obj.material:[obj.material]){
      if(!mat?.isMeshStandardMaterial||restore.has(mat)||mat.opacity<.5||mat.transmission>0)continue
      const before=mat.onBeforeCompile,cache=mat.customProgramCacheKey,key=cache.call(mat)
      mat.customProgramCacheKey=()=>key+'-rc-field-v1'
      mat.onBeforeCompile=function(shader,renderer){
        before.call(this,shader,renderer)
        Object.assign(shader.uniforms,params,{rcFloor:{value:mat===room.materials.floor?1:0}})
        shader.fragmentShader=header+shader.fragmentShader.replace('#include <aomap_fragment>','#include <aomap_fragment>\n'+apply)
      }
      mat.needsUpdate=true
      restore.set(mat,()=>{mat.onBeforeCompile=before;mat.customProgramCacheKey=cache;mat.needsUpdate=true})
    }
  }
  scene.traverse(attach)
  let checked=performance.now()
  return {
    update(daylight){
      params.rcPower.value=daylight
      if(performance.now()-checked>1000){scene.traverse(attach);checked=performance.now()}
    },
    dispose(){for(const reset of restore.values())reset();restore.clear()}
  }
}
