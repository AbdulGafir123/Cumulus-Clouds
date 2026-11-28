import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
import {chooseMeasurement,calibrationPlan} from '../../src/backend-selection.js';
import {createLiveRenderPlan} from '../../src/performance.js';
const m=(engine,path,medianMs,workSlices=1)=>({engine,path,medianMs,workSlices});
assert.equal(chooseMeasurement([m('webgl','single',10),m('webgl','specialized',12),m('webgpu','native',20)]).path,'single');
assert.equal(chooseMeasurement([m('webgl','single',12),m('webgl','specialized',10),m('webgpu','native',10.1)]).path,'specialized');
assert.equal(chooseMeasurement([m('webgl','single',10.2),m('webgl','specialized',10),m('webgpu','native',10)]).path,'single');
assert.equal(chooseMeasurement([m('webgl','single',10),m('webgl','specialized',11),m('webgpu','native',8)]).engine,'webgpu');
assert.equal(chooseMeasurement([{engine:'webgpu',error:'Unsupported'}]),null);
assert.equal(chooseMeasurement([m('webgpu','native',7)]).engine,'webgpu');
assert.equal(chooseMeasurement([m('webgl','single',10,1),m('webgl','single',10.2,4)]).workSlices,4);
assert.equal(chooseMeasurement([m('webgl','single',10,1),m('webgl','single',11,4)]).workSlices,1);
const plans=[];
for(const mobile of [false,true])for(const quality of ['auto','high','ultra']){
 const full=createLiveRenderPlan(1366,768,quality,{device:{mobile,dpr:1.5}}),before=JSON.stringify(full),probe=calibrationPlan(full);
 assert.equal(JSON.stringify(full),before,'Invisible probe must not mutate visible output plan');
 assert.equal(probe.width,full.width);assert.equal(probe.height,full.height);assert.ok(calibrationPlan(full,300000).width*calibrationPlan(full,300000).height<=300000);assert.equal(probe.steps,full.steps);assert.equal(probe.detail,full.detail);assert.equal(probe.samplesPerFrame,2);
 assert.equal(full.live,true);assert.equal(full.progressive,false);assert.equal(full.adaptive,false);
 plans.push({mobile,quality,full:[full.width,full.height,full.steps,full.detail,full.samplesPerFrame],probe:[probe.width,probe.height,probe.steps,probe.detail,probe.samplesPerFrame]});
}
const report={passed:true,newerApiNotAssumedFaster:true,nativeRequires10PercentWin:true,threePercentTiePrefersNoF32Scratch:true,visiblePlanUnmodified:true,hardwareProbeAtFullDisplayedResolution:true,extraDrawsMustMeasureCompetitive:true,plans};
await mkdir('artifacts',{recursive:true});await writeFile('artifacts/backend-selection-unit.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
