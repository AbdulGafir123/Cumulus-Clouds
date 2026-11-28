import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyzeShape,fillBounds} from '../../src/volume-bounds.js';
import {GPUWorkBudget} from '../../src/work-scheduler.js';
const n=96,bytes=new Uint8Array(readFileSync(new URL('../../public/volumes/shape-96.bin',import.meta.url)));
const bounds=analyzeShape(bytes,n),min=[-5.6,-.8,-4.2],extent=[11.2,6.8,8.4];
let seed=42819;const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const channels=bytes.length/(n**3);
function sample(q,c=0){
 const f=q.map((v,k)=>(v-min[k])/extent[k]*n-.5),cell=f.map(Math.floor),a=f.map((v,k)=>v-cell[k]);
 let value=0;
 for(let z=0;z<2;z++)for(let y=0;y<2;y++)for(let x=0;x<2;x++){
  const i=Math.max(0,Math.min(n-1,cell[0]+x)),j=Math.max(0,Math.min(n-1,cell[1]+y)),k=Math.max(0,Math.min(n-1,cell[2]+z));
  value+=bytes[((k*n+j)*n+i)*channels+c]*(x?a[0]:1-a[0])*(y?a[1]:1-a[1])*(z?a[2]:1-a[2]);
 }return value*5/255-2;
}
for(let c=0;c<channels;c++)for(let i=0;i<30000;i++){
 const q=min.map((v,k)=>v+extent[k]*(.002+rand()*.996));
 const sdf=sample(q,c);
 if(sdf>=-.70&&q[1]>.19)for(let k=0;k<3;k++)assert.ok(q[k]>=bounds.min[k]&&q[k]<=bounds.max[k],'Every possibly occupied point remains inside conservative bounds');
 const r=q.map((v,k)=>Math.max(min[k],Math.min(min[k]+extent[k],v+(rand()-.5)*.20)));
 const limit=r.reduce((sum,v,k)=>sum+Math.abs(v-q[k])*bounds.gradient[k],.00001);
 assert.ok(Math.abs(sample(r,c)-sdf)<=limit,'Trilinear SDF change never exceeds the proven axis-gradient bound');
}
const empty=analyzeShape(new Uint8Array(4**3),4);assert.equal(empty.empty,true);
const data=new Float32Array(64);fillBounds(data,bounds);assert.equal(data[55],1);assert.equal(data[59],1);
const work=new GPUWorkBudget();
for(let i=0;i<12;i++)work.completed(1,{started:i*20,tiles:work.batch,photo:true,mobile:true,firstImage:false});
assert.ok(work.batch>1&&work.batch<=8,'Spare GPU budget grows work batches, not image quality');
work.completed(40,{started:300,tiles:work.batch,photo:true,mobile:true,firstImage:false});
assert.equal(work.batch,1);assert.ok(work.delay(340)>30,'Expensive work leaves GPU headroom');
work.interrupt();assert.equal(work.delay(340),0,'Input immediately bypasses photographic pacing');
console.log('Conservative SDF support, 60,000 two-field trilinear/Lipschitz checks, empty volumes, adaptive work batching, GPU headroom, and immediate input priority passed.');
