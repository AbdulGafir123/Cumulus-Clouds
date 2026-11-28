// Independent arithmetic/order checks; no rendering approximations or server.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import * as THREE from 'three';
import {CloudZoomProbe} from '../../src/inspection-zoom.js';
import {VolumeOrder} from '../../src/volume-order.js';
import {CLOUDS,cloudToWorld,worldToCloud} from '../../src/cloud-scene.js';
import {fillBounds} from '../../src/volume-bounds.js';
const MIN=[-5.6,-.8,-4.2],SIZE=[11.2,6.8,8.4];
// Independent eight-term trilinear expression, not the optimized implementation.
function originalSdf(x,y,z,channel=0){
 const n=this.n,bytes=this.bytes,c=this.channels;
 let fx=(x-MIN[0])/SIZE[0]*n-.5,fy=(y-MIN[1])/SIZE[1]*n-.5,fz=(z-MIN[2])/SIZE[2]*n-.5;
 const ix=Math.floor(fx),iy=Math.floor(fy),iz=Math.floor(fz);fx-=ix;fy-=iy;fz-=iz;
 let sum=0;
 for(let dz=0;dz<2;dz++)for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
  const xx=Math.max(0,Math.min(n-1,ix+dx)),yy=Math.max(0,Math.min(n-1,iy+dy)),zz=Math.max(0,Math.min(n-1,iz+dz));
  sum+=bytes[((zz*n+yy)*n+xx)*c+Math.min(channel,c-1)]*(dx?fx:1-fx)*(dy?fy:1-fy)*(dz?fz:1-fz);
 }
 return sum*(5/255)-2;
}
const ReferenceProbe=CloudZoomProbe;
let seed=0x7138eb09;const random=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)/4294967296;};
let sdfChecks=0,poses=0,skippedScans=0,oldCalls=0,newCalls=0,ordinaryZeroScans=0;
const cameraCases=[];
for(const n of [64,96,128]){
 const shape=new Uint8Array(await readFile(new URL(`../../public/volumes/shape-${n}.bin`,import.meta.url)));
 const fast=new CloudZoomProbe({size:n,shape}),full=new ReferenceProbe({size:n,shape,bounds:fast.bounds});
 // Even the local reference executes the old interpolation and does NOT pass
 // virtualDistance: this disables the independent support-exit shortcut.
 full.sdf=originalSdf;
 for(let i=0;i<20000;i++){
  const p=MIN.map((v,k)=>v+(random()*1.5-.25)*SIZE[k]),channel=i%3;
  assert.equal(Object.is(fast.sdf(...p,channel),originalSdf.call(fast,...p,channel)),true,'SDF terms changed');sdfChecks++;
 }
 const fs=fast.sdf.bind(fast),os=full.sdf.bind(full);let fc=0,oc=0;
 fast.sdf=(...p)=>{fc++;return fs(...p);};full.sdf=(...p)=>{oc++;return os(...p);};
 for(let j=0;j<85;j++){
  const target=j<20?new THREE.Vector3(0,3.7,0):new THREE.Vector3((random()-.5)*40,random()*9,(random()-.5)*40);
  const direction=j===0?new THREE.Vector3(6.816,-3.84,15.336).normalize():new THREE.Vector3(random()-.5,random()*.8-.4,random()-.5).normalize();
  const state={clouds:j%7,seed:j<20?-.1:random()*6-3},current={density:15+random()*85,billowing:random()*100};
  for(const virtual of [.38,.8,1.5,2.34,4,8,16,40]){
   const limit=Math.max(virtual,j%2?4:40);full.cached=fast.cached=false;fc=oc=0;
   const old=full.distance(target,direction,limit,state,current),value=fast.distance(target,direction,limit,state,current,virtual);
   const before=Math.max(virtual,old),after=Math.max(virtual,value);assert.equal(Object.is(before,after),true,'Final physical eye must be exact');
   const fov=v=>2*Math.atan(Math.tan(39*Math.PI/360)*virtual/v)*180/Math.PI;
   assert.equal(Object.is(fov(before),fov(after)),true,'Optical FOV must be exact');
   assert.equal(fast.distance(target,direction,limit,state,current,virtual),value,'Cache key must include virtual radius');
   oldCalls+=oc;newCalls+=fc;if(fc<oc)skippedScans++;if(virtual>=16&&fc===0&&oc>0)ordinaryZeroScans++;poses++;
  }
 }
 cameraCases.push({grid:n,bounds:fast.bounds});
}
// Shared-ray test, independent slab intersections of the original local domains.
const order=new VolumeOrder(),d=new Float32Array(64);let accepted=0,fallback=0,rays=0,overlappingRays=0,pairChecks=0,rectChecks=0;
const hit=(eye,direction,id)=>{
 const ro=worldToCloud(eye,id),c=CLOUDS[id],rd=[(c.cos*direction[0]+c.sin*direction[2])/c.scale[0],direction[1]/c.scale[1],(-c.sin*direction[0]+c.cos*direction[2])/c.scale[2]],min=[-5.8,-.1,-4.6],max=[5.8,7.2,4.6];
 let a=0,b=Infinity;
 for(let k=0;k<3;k++){
  if(Math.abs(rd[k])<1e-12){if(ro[k]<min[k]||ro[k]>max[k])return null;continue;}
  const x=(min[k]-ro[k])/rd[k],y=(max[k]-ro[k])/rd[k];a=Math.max(a,Math.min(x,y));b=Math.min(b,Math.max(x,y));
 }
 return b>a?[a,b,id]:null;
};
for(let pose=0;pose<900;pose++){
 const eye=[(random()-.5)*100,random()*32-6,(random()-.5)*100];d.fill(0);d.set(eye,4);d[63]=pose%7;
 if(!order.prepare(d,448,970)){fallback++;continue;}accepted++;
 const actualEye=Array.from(d.slice(4,7)),rank=Array.from(order.order.slice(0,order.count));assert.equal(new Set(rank).size,order.count);
 for(let j=0;j<100;j++){
  const target=cloudToWorld([(random()-.5)*10,random()*7,(random()-.5)*8],j%order.count),delta=target.map((v,k)=>v-actualEye[k]),length=Math.hypot(...delta),rd=delta.map(v=>v/length);
  const hits=Array.from({length:order.count},(_,id)=>hit(actualEye,rd,id)).filter(Boolean).sort((a,b)=>a[0]-b[0]);
  if(hits.length>1)overlappingRays++;
  for(let k=1;k<hits.length;k++){
   assert.ok(hits[k-1][1]<=hits[k][0]+1e-6,'Instance domains unexpectedly overlap');
   assert.ok(rank.indexOf(hits[k-1][2])<rank.indexOf(hits[k][2]),'DAG reversed a shared 3-D ray');pairChecks++;
  }
  rays++;
 }
}
// Eye exactly on a separating support plane must conservatively decline.
d.fill(0);d[63]=6;d.set([5.22,2,15],4);assert.equal(order.prepare(d,448,970),false,'Boundary must use original integrator');
// Projection test: random interior points of the conservative per-field box
// must lie within the per-instance rectangle (or outside the viewport).
for(let pose=0;pose<120;pose++){
 const camera=new THREE.PerspectiveCamera(5+random()*70,448/970,.015,300);camera.position.set((random()-.5)*70,random()*15,(random()-.5)*70);camera.lookAt(0,3.7,-9);camera.updateMatrixWorld();
 const m=camera.matrixWorld.elements;d.fill(0);d.set(camera.position.toArray(),4);for(let k=0;k<3;k++){d[8+k]=m[k];d[12+k]=m[4+k];d[16+k]=-m[8+k];}
 d[19]=Math.tan(camera.fov*Math.PI/360);d[36]=448/970;const angle=random()*6;d[44]=Math.cos(angle);d[45]=Math.sin(angle);d[46]=1/(.76+.44*random());fillBounds(d,cameraCases[1].bounds);
 for(let id=0;id<7;id++){
  const rect=new Int32Array(4);order.project(d,448,970,id,rect);
  for(let j=0;j<100;j++){
   const q=Array.from({length:3},(_,k)=>d[52+k]+random()*(d[56+k]-d[52+k])),local=[d[44]*q[0]-d[45]*q[2],(q[1]-.19)/d[46]+.19,d[45]*q[0]+d[44]*q[2]],p=cloudToWorld(local,id).map((v,k)=>v-d[4+k]);
   const dot=offset=>p.reduce((sum,v,k)=>sum+v*d[offset+k],0),z=dot(16);if(z<=.025)continue;
   const x=(.5+.5*dot(8)/(z*d[19]*d[36]))*448,y=(.5+.5*dot(12)/(z*d[19]))*970;
   if(x>=0&&x<448&&y>=0&&y<970){assert.ok(x>=rect[0]&&x<rect[0]+rect[2]&&y>=rect[1]&&y<rect[1]+rect[3],'Support point escaped scissor');rectChecks++;}
  }
 }
}
const report={passed:true,reference:'eight-term expression + full non-shortcut scan',sdfBitExactChecks:sdfChecks,finalCameraAndFovExactChecks:poses,shortcutCases:skippedScans,ordinaryZeroScanCases:ordinaryZeroScans,sdfCalls:{original:oldCalls,optimized:newCalls},order:{acceptedPoses:accepted,conservativeFallbackPoses:fallback,rays,sharedRays:overlappingRays,frontToBackPairChecks:pairChecks,visibleProjectedSupportChecks:rectChecks,boundaryFallback:true}};
await mkdir('artifacts',{recursive:true});await writeFile('artifacts/optimization-math.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
