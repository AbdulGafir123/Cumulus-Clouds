import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {CloudZoomProbe,InspectionZoom} from '../../src/inspection-zoom.js';
import {CLOUDS,cloudToWorld,worldToCloud} from '../../src/cloud-scene.js';

const state={seed:-.10,clouds:6},current={density:68,billowing:80};
const assets=n=>readFile(new URL(`../../public/volumes/shape-${n}.bin`,import.meta.url)).then(shape=>({size:n,shape:new Uint8Array(shape)}));
const probe=new CloudZoomProbe(await assets(96));
const target=new THREE.Vector3(0,3.70,0),direction=new THREE.Vector3(6.816,-3.84,15.336).normalize();
function make(distance,protectedZoom=true) {
 const camera=new THREE.PerspectiveCamera(39,390/844,.015,300);camera.position.copy(target).addScaledVector(direction,distance);
 const controls=new OrbitControls(camera,null);controls.target.copy(target);controls.minDistance=.38;controls.maxDistance=40;
 controls.enableDamping=true;controls.dampingFactor=.07;controls.update();
 let enabled=true;
 const zoom=protectedZoom?new InspectionZoom(camera,controls,{enabled:()=>enabled,surfaceDistance:(t,d,l)=>probe.distance(t,d,l,state,current)}):null;
 return {camera,controls,zoom,disable:()=>{enabled=false;},enable:()=>{enabled=true;}};
}
function close(a,b,epsilon=1e-9){assert.ok(Math.abs(a-b)<epsilon,`${a} != ${b}`);}
function envelope(world,id,p,s,curr) {
 const l=worldToCloud(world,id),co=Math.cos(s.seed),si=Math.sin(s.seed),q=[co*l[0]+si*l[2],(l[1]-.19)/(.76+.44*curr.billowing/100)+.19,-si*l[0]+co*l[2]];
 if(l[1]<=.19||l[1]>7.2||q.some((v,k)=>v<[-5.6,-.8,-4.2][k]+[11.2,6.8,8.4][k]*.001||v>[-5.6,-.8,-4.2][k]+[11.2,6.8,8.4][k]*.999))return -2;
 const a=Math.max(0,Math.min(1,(q[1]-2.8)/2.2)),cap=a*a*(3-2*a);
 return p.sdf(...q,CLOUDS[id].shape)+(.58-.20*cap)*.5+.05+(curr.density/100-.5)*.16;
}
// Texture filtering is the same trilinear R/G UNORM field as the shaders.
for(const xyz of [[0,0,0],[47,45,66],[95,95,95],[36,31,62]])for(let c=0;c<2;c++) {
 const q=xyz.map((v,k)=>[-5.6,-.8,-4.2][k]+(v+.5)/96*[11.2,6.8,8.4][k]);
 close(probe.sdf(...q,c),probe.bytes[((xyz[2]*96+xyz[1])*96+xyz[0])*2+c]*5/255-2,1e-12);
}
// Regular exterior movement is numerically identical to unmodified controls.
const a=make(16),b=make(16,false);
for(let i=0;i<45;i++) {
 for(const x of [a,b]){x.controls._dollyIn(.98);x.controls._rotateLeft(.001);x.controls.update();}
 assert.deepEqual(a.camera.position.toArray(),b.camera.position.toArray());assert.deepEqual(a.camera.quaternion.toArray(),b.camera.quaternion.toArray());assert.equal(a.camera.fov,39);assert.equal(a.zoom.active,false);
}
// Repeated wheel-style synchronous updates retain cumulative virtual radius.
const z=make(16);
let previous=16;
for(let i=0;i<120;i++) {
 z.controls._dollyIn(.95);z.controls.update();
 assert.ok(z.zoom.virtualDistance<=previous+1e-9);previous=z.zoom.virtualDistance;
 for(let j=0;j<4;j++)z.controls.update();
}
close(z.zoom.virtualDistance,.38);assert.equal(z.zoom.active,true);assert.ok(z.camera.fov<10);
const stable={position:z.camera.position.toArray(),fov:z.camera.fov};
for(let i=0;i<100;i++)z.controls.update();
assert.ok(z.camera.position.distanceTo(new THREE.Vector3(...stable.position))<1e-12);close(z.camera.fov,stable.fov,1e-11);
for(let i=0;i<200;i++){z.controls._dollyOut(.95);z.controls.update();}
assert.equal(z.zoom.active,false);assert.equal(z.camera.fov,39);close(z.camera.position.distanceTo(z.controls.target),40);
// Pure optical motion keeps the exterior eye fixed but changes the lens.
z.camera.position.copy(target).addScaledVector(direction,1);z.controls.update();
const eye=z.camera.position.clone(),fov=z.camera.fov;
z.controls._dollyIn(.9);z.controls.update();
assert.ok(z.camera.position.distanceTo(eye)<1e-10);assert.ok(z.camera.fov<fov);
// Orbit/pan still address a real 3-D field in optical mode.
z.controls._rotateLeft(.1);z.controls._panOffset.set(.1,.04,.03);
for(let i=0;i<90;i++)z.controls.update();
assert.ok(z.controls.target.distanceTo(target)>.05);
for(let id=0;id<7;id++)assert.ok(envelope(z.camera.position.toArray(),id,probe,state,current)<=0);
// Deliberate interior entry and the existing reset/animation bypass the guard.
// Let the ORIGINAL damping settle before comparing explicit camera positions.
for(let i=0;i<360;i++)z.controls.update();
z.disable();z.camera.position.set(.8,2.05,1.65);z.controls.target.set(-.6,2.35,-.9);z.controls.update();
assert.equal(z.camera.fov,39);assert.equal(z.zoom.active,false);close(z.camera.position.x,.8);close(z.camera.position.y,2.05);close(z.camera.position.z,1.65);
z.camera.position.copy(target).addScaledVector(direction,16);z.controls.target.copy(target);z.controls.update();z.enable();z.controls.update();
assert.equal(z.zoom.active,false);assert.equal(z.camera.fov,39);close(z.zoom.virtualDistance,16);
// Check exterior eye safety across all models, resolutions, angles, formation
// rotations and billowing/density controls; no wind-dependent camera breathing.
let seed=72313;const random=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
let rays=0;
for(const n of [64,96,128]) {
 const p=n===96?probe:new CloudZoomProbe(await assets(n));
 for(let i=0;i<180;i++) {
  const id=i%7,s={seed:(random()-.5)*1.15,clouds:6},curr={density:35+random()*65,billowing:35+random()*65};
  const center=new THREE.Vector3(...cloudToWorld([0,3,0],id)),d=new THREE.Vector3(random()-.5,random()-.5,random()-.5).normalize();
  const clearance=p.distance(center,d,40,s,curr),eye=center.clone().addScaledVector(d,Math.max(.38,clearance));
  for(let k=0;k<7;k++)assert.ok(envelope(eye.toArray(),k,p,s,curr)<=1e-7,`Exterior eye intersects cloud ${k}, grid ${n}, ray ${i}`);
  rays++;
 }
}
await mkdir('artifacts',{recursive:true});
const report={passed:true,ordinaryControlsExact:true,grids:[64,96,128],safetyRays:rays,stableIdle:true,reversibleWheel:true,opticalOnlyMotion:true,panAndOrbit:true,interiorAndReset:true};
await writeFile('artifacts/inspection-zoom-unit.json',JSON.stringify(report,null,2));
console.log(report);
