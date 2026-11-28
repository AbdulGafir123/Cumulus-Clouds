import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {CLOUDS,cloudToWorld} from '../../src/cloud-scene.js';
import {cameraInsideCloudBox,cameraInsideAnyCloudBox} from '../../src/shadow-kernel.js';
import {glslIntegrateCloud} from '../../src/scene-shaders.js';
import {RendererInspection} from '../../src/renderer-inspection.js';

let seed=0x1457f21;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const data=new Float64Array(64);data[63]=6;let checks=0;
for(let id=0;id<CLOUDS.length;id++)for(let i=0;i<2000;i++){
 const local=[random()*13-6.5,random()*9-1,random()*11-5.5],world=cloudToWorld(local,id);data.set(world,4);
 const expected=local[0]>=-5.8&&local[0]<=5.8&&local[1]>=-.1&&local[1]<=7.2&&local[2]>=-4.6&&local[2]<=4.6;
 assert.equal(cameraInsideCloudBox(data,id),expected);checks++;
}
data.set(cloudToWorld([0,2,0],6),4);data[63]=0;assert.equal(cameraInsideAnyCloudBox(data),false);data[63]=6;assert.equal(cameraInsideAnyCloudBox(data),true);
data.set([0,15,0],4);assert.equal(cameraInsideAnyCloudBox(data),false);
data.set([.8,2.05,1.65],4);assert.equal(cameraInsideCloudBox(data,0),true);
data.set([6.816,-.14,15.336],4);assert.equal(cameraInsideCloudBox(data,0),false);
const taps=[...glslIntegrateCloud.matchAll(/vec2\((\.[0-9]+),(\.[0-9]+)\)/g)].slice(0,6).map(m=>m.slice(1).map(Number));
assert.deepEqual(taps,[[.008,.016],[.028,.024],[.060,.040],[.115,.070],[.210,.120],[.395,.250]]);
assert.ok(glslIntegrateCloud.includes('for(int tap=1;tap<count;tap++)'));
assert.ok(glslIntegrateCloud.includes('int count=clamp(nearTapCount,1,6)'));
const renderer=await readFile('src/renderers.js','utf8');assert.equal((renderer.match(/nearTapCount:\{value:6\}/g)||[]).length,1);
assert.equal((renderer.match(/nearTapCount/g)||[]).length,1,'No motion/quality-dependent probe-count assignment');
// CPU-only state/snapshot unit; no graphics context or rendering is simulated.
const mockState={kind:'webgl',canvas:{width:10,height:10},work:{batch:1},refinement:{count:0},fastPool:new Map(),lastNearKernel:'per-domain',volumePasses:null};
const inspector=new RendererInspection(mockState);assert.equal(inspector.snapshot().nearKernelFlags,null);
mockState.volumePasses={kernelFlags:new Int8Array([0,1,-1])};assert.deepEqual(inspector.snapshot().nearKernelFlags,[0,1,-1]);
const report={passed:true,cameraBoxChecks:checks,guardChangesOnlyExecutionLayout:true,sixDetailedProbePairs:taps,firstProbeExplicitPlusFiveRemaining:true,fixedProbeLimit:6,noAdaptiveProbeCount:true,nullableDiagnosticSnapshotCpuOnly:true};
await mkdir('artifacts',{recursive:true});await writeFile('artifacts/shadow-kernel-unit.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
