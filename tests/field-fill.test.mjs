import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'

const python=spawnSync('python3',['-c','import numpy']).status===0
// bake_walk.py imports bpy, so load only the pure functions.
const script=`
import ast, pathlib, struct, tempfile, zlib
import numpy as np
tree=ast.parse(open('blender/bake_walk.py').read())
names={}
exec(compile(ast.Module([n for n in tree.body if getattr(n,'name','') in ('fill_field','pack_field','write_field')],[]),'bake','exec'),names)
size,n=512,64
room=dict(elevation=0,height=3); box=dict(x=0,z=0,width=6,depth=6)
# A floor sampled every third cell, one buried black face per sample, and unbaked texels at the origin.
c=np.arange(0,n,3)/(n-1)*6
x,z=[v.ravel() for v in np.meshgrid(c,c)]
pos=np.stack([x,-z,np.full_like(x,1.5),np.ones_like(x)],1)
pos=np.concatenate([pos,pos,np.tile([0,0,0,1],(50,1))]).astype(np.float32)
k=len(x)
light=np.concatenate([np.ones((k,4)),np.zeros((k+50,4))]).astype(np.float32)
ao=np.concatenate([np.full(k,.8),np.zeros(k+50)]).astype(np.float32)
out=pathlib.Path(tempfile.mkdtemp())/'f.png'
names['write_field'](out,pos,light,ao,box,room,size)
d=out.read_bytes(); i,raw=8,b''
while i<len(d):
    l=struct.unpack('>I',d[i:i+4])[0]
    if d[i+4:i+8]==b'IDAT': raw+=d[i+8:i+8+l]
    i+=12+l
g=np.frombuffer(zlib.decompress(raw),np.uint8).reshape(size,size*4+1)[:,1:].reshape(8,n,8,n,4).transpose(0,2,1,3,4).reshape(64,n,n,4)
h=round(1.5/3*63)
floor=g[h]
assert (floor[...,3]>0).all(), 'gaps remain between samples'
assert floor[...,:3].min()>=127 and floor[...,:3].max()<=128, (floor[...,:3].min(),floor[...,:3].max())
assert abs(float(floor[...,3].mean())/255-(.8*.75+.25))<.01, 'buried faces darken the result'
assert not g[0,...,3].any() and not g[63,...,3].any(), 'light spread into empty space'
# Small rooms can have no AO at all and must keep their light.
names['write_field'](out,pos,light,np.zeros_like(ao),box,room,size)
d=out.read_bytes(); l=struct.unpack('>I',d[33:37])[0]
g=np.frombuffer(zlib.decompress(d[41:41+l]),np.uint8).reshape(size,size*4+1)[:,1:].reshape(8,n,8,n,4).transpose(0,2,1,3,4).reshape(64,n,n,4)
assert (g[h][...,3]>0).all() and g[h][...,:3].min()>=127, 'enclosed room lost its light'
print('ok')
`
test('sparse room samples fill the surface without gaps, buried faces or stray texels',{skip:!python},()=>{
  const r=spawnSync('python3',['-c',script],{encoding:'utf8'})
  assert.equal(r.stdout.trim(),'ok',r.stderr)
})
