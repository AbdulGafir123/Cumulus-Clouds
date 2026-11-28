import assert from 'node:assert/strict';
import {createRenderPlan,createLiveRenderPlan,sameRenderPlan} from '../../src/performance.js';
import {LiveFrameState} from '../../src/live-frame.js';
import {LightingCacheState} from '../../src/refinement.js';

for(const device of [{mobile:true,lowMemory:false,dpr:3},{mobile:false,lowMemory:false,dpr:2}])for(const quality of ['auto','balanced','high','ultra','performance']) {
 const old=createRenderPlan(390,844,quality,{device,photographic:quality!=='performance'});
 const live=createLiveRenderPlan(390,844,quality,{device});
 for(const factor of [.4,.5,1])for(const interacting of [true,false]) {
  const next=createLiveRenderPlan(390,844,quality,{device,factor,interacting});
  assert.equal(sameRenderPlan(live,next),true,'No motion/adaptation quality or allocation change');
  for(const k of ['width','height','steps','detail','shadowSteps','cutoff','lightGrid'])assert.equal(next[k],old[k],`${quality}: preserve photographic ${k}`);
  assert.equal(next.samplesPerFrame,2);assert.equal(next.progressive,false);assert.equal(next.adaptive,false);assert.equal(next.interactive,false);assert.equal(next.live,true);
 }
}
const phone=createLiveRenderPlan(390,844,'auto',{device:{mobile:true,dpr:3}});
assert.deepEqual([phone.width,phone.height,phone.steps,phone.detail],[448,970,128,2]);
const desktop=createLiveRenderPlan(1440,900,'auto',{device:{mobile:false,dpr:2}});
assert.equal(desktop.steps,144);assert.ok(desktop.width*desktop.height<=1200000);
assert.ok(!sameRenderPlan(phone,{...phone,steps:36}));assert.ok(!sameRenderPlan(phone,{...phone,lightGrid:32}));
assert.ok(!sameRenderPlan(phone,{...phone,width:phone.width+1}));

const frame=new LiveFrameState(),data=new Float32Array(64);data.set([320,480,0,0]);data[31]=20;
assert.equal(frame.same(data),false);frame.begin(data,320,480);
assert.equal(frame.same(data),true);data[2]=99;data[3]=123;data[31]=80;assert.equal(frame.same(data),true,'Unused time/frame and inactive gust do not re-integrate');
for(const index of [4,5,6,8,9,10,12,13,14,16,17,18,19,20,21,22,24,25,26,27,32,33,34,36,38,40,41,42,43,44,45,46,48,63]) {
 const changed=new Float32Array(data);changed[index]+=.00001;
 assert.equal(frame.same(changed),false,`Actual camera/material input ${index} must produce fresh 3-D rays`);
}
data[31]=1.2;frame.begin(data,320,480);data[31]=1.3;assert.equal(frame.same(data),false);
const snapshot=frame.begin(data,320,480);const density=snapshot[24];data[24]=.99;assert.equal(snapshot[24],density,'Atomic frame owns an immutable world snapshot');
frame.reset();assert.equal(frame.same(data),false);

const cache=new LightingCacheState();data[31]=20;data[7]=1800;
assert.equal(cache.lightChanged(data,0),true);assert.equal(cache.skyChanged(data,0),true);
for(let t=1;t<=100;t++){data[4]+=.01;data[6]-=.01;data[19]+=.0001;assert.equal(cache.lightChanged(data,t*20),false);assert.equal(cache.skyChanged(data,t*20),false);}
data[21]+=.1;assert.equal(cache.lightChanged(data,5000),true);assert.equal(cache.skyChanged(data,5000),true);
console.log('Live quality invariant across input size/adaptation; unchanged full photographic budgets and both samples; precise camera/material snapshot invalidation; no cross-view history; persistent sky/lighting caches.');
