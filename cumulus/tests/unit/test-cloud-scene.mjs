import assert from 'node:assert/strict';
import {CLOUDS,cloudAtlasLayout,cloudToWorld,worldToCloud,MAX_SURROUNDING} from '../../src/cloud-scene.js';
import {LightingCacheState,projectedSupportRect} from '../../src/refinement.js';
assert.equal(CLOUDS.length,7);assert.equal(MAX_SURROUNDING,6);
let seed=91473;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
for(let id=0;id<CLOUDS.length;id++)for(let j=0;j<2000;j++) {
 const p=[random()*11.6-5.8,random()*6.5-.1,random()*9.2-4.6];
 const restored=worldToCloud(cloudToWorld(p,id),id);
 p.forEach((v,k)=>assert.ok(Math.abs(v-restored[k])<1e-12));
}
// The exact volume integration domains are disjoint. Near-to-far integration
// of their ray intervals is therefore valid from EVERY viewing direction.
for(let i=0;i<CLOUDS.length;i++)for(let j=0;j<i;j++) {
 const a=CLOUDS[i],b=CLOUDS[j],delta=[a.center[0]-b.center[0],a.center[2]-b.center[2]];
 let separated=false;
 for(const c of [a,b])for(const axis of [[c.cos,c.sin],[-c.sin,c.cos]]) {
  const radius=v=>5.8*v.scale[0]*Math.abs(axis[0]*v.cos+axis[1]*v.sin)+4.6*v.scale[2]*Math.abs(-axis[0]*v.sin+axis[1]*v.cos);
  if(Math.abs(axis[0]*delta[0]+axis[1]*delta[1])>radius(a)+radius(b))separated=true;
 }
 assert.ok(separated,`Volume domains ${i}/${j} must not overlap`);
}
for(const n of [32,48,56]) {
 const l=cloudAtlasLayout(n);assert.equal(l.width,n*8);
 const rects=[[0,0,n*8,n*Math.ceil(n/8)]];
 for(let id=1;id<CLOUDS.length;id++) {
  const k=id-1,w=l.secondary*8,h=l.secondary*Math.ceil(l.secondary/8);
  rects.push([k%l.columns*w,l.primaryHeight+Math.floor(k/l.columns)*h,w,h]);
 }
 for(let i=0;i<rects.length;i++) {
  const [x,y,w,h]=rects[i];assert.ok(x>=0&&y>=0&&x+w<=l.width&&y+h<=l.height);
  for(let j=0;j<i;j++){const [a,b,c,d]=rects[j];assert.ok(x+w<=a||a+c<=x||y+h<=b||b+d<=y);}
 }
}
const cache=new LightingCacheState(),u=new Float32Array(64);u[48]=48;
assert.equal(cache.lightChanged(u,0),true);assert.equal(cache.lightChanged(u,200),false);
u[63]=6;assert.equal(cache.lightChanged(u,400),true,'Cloud amount changes inter-cloud shadow blockers');
const d=new Float32Array(64);d[55]=d[59]=1;d[19]=.39;d[36]=1;d[44]=d[46]=1;d[6]=22;d[8]=d[13]=1;d[18]=-1;d.set([-5.5,.19,-3.5],52);d.set([5.5,5,3.5],56);
const single=projectedSupportRect(d,800,800);d[63]=6;const multiple=projectedSupportRect(d,800,800);
assert.ok(multiple[0]<=single[0]&&multiple[1]<=single[1]);assert.ok(multiple[0]+multiple[2]>=single[0]+single[2]&&multiple[1]+multiple[3]>=single[1]+single[3]);
console.log('14,000 affine round trips; seven disjoint 3-D integration domains; nonoverlapping irradiance caches; cloud-count shadow invalidation; conservative multi-cloud projection passed.');
