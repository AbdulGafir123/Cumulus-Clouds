// Branch-coverage test of the real calibration controller. Software guards
// are bypassed IN THIS TEST BUNDLE ONLY; this is NOT Intel/device performance.
import {chromium} from '@playwright/test';
import {build} from 'esbuild';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
const root=resolve('.');
const fixture=async()=>{
 const assets=await loadVolumes(()=>{},64),w=96,h=160,plan={...createLiveRenderPlan(w,h,'auto',{device:{mobile:false,dpr:1}}),width:w,height:h,displayWidth:w,displayHeight:h};
 const camera=new THREE.PerspectiveCamera(39,w/h,.015,300);camera.position.set(4.8,-.14,10.8);camera.lookAt(0,3.7,0);camera.updateMatrixWorld();
 const m=camera.matrixWorld.elements,u=new Float32Array(64),az=146*Math.PI/180,el=38*Math.PI/180,atlas=cloudAtlasLayout(plan.lightGrid);
 u.set([w,h,0,0]);u.set([4.8,-.14,10.8,1800],4);for(let k=0;k<3;k++){u[8+k]=m[k];u[12+k]=m[4+k];u[16+k]=-m[8+k];}
 u[19]=Math.tan(39*Math.PI/360);u.set([Math.cos(az)*Math.cos(el),Math.sin(el),Math.sin(az)*Math.cos(el),0],20);u.set([.68,.8,0,-.1],24);u[31]=20;u.set([0,0,28,plan.steps],32);u.set([w/h,10,2,.004],36);u.set([.075,.153,.272,.99],40);u.set([Math.cos(-.1),Math.sin(-.1),1/(.76+.44*.8),1],44);u.set([plan.lightGrid,1/atlas.width,1/atlas.height,.8],48);fillBounds(u,assets.bounds);u[63]=6;
 const before=JSON.stringify(plan),canvas=new OffscreenCanvas(w,h),b=await selectFullQualityBackend({canvas,assets,preference:'auto',plan,data:u,createProbeCanvas:(w,h)=>new OffscreenCanvas(w,h)});
 b.render(u,0);await waitForRenderer(b);
 const result={environment:'Forced software branch coverage, NOT hardware/Intel performance',testOnlySoftwareGuardBypass:true,selection:b.selection,quality:{width:b.plan.width,height:b.plan.height,steps:b.plan.steps,detail:b.plan.detail,samples:b.lastFrameSamples},visiblePlanUnmodified:JSON.stringify(plan)===before,error:b.kind==='webgl'?b.gl.getError():0};b.destroy();return result;
};
const plugin={name:'test-only-probe-guards',setup(api){api.onLoad({filter:/backend-selection\.js$/},async a=>({loader:'js',contents:(await readFile(a.path,'utf8')).replace('if(identity?.software)','if(false&&identity?.software)').replace('if(gpu.software)','if(false&&gpu.software)')}));}};
const source=`import * as THREE from 'three';import {loadVolumes} from './src/renderers.js';import {selectFullQualityBackend,waitForRenderer} from './src/backend-selection.js';import {createLiveRenderPlan} from './src/performance.js';import {cloudAtlasLayout} from './src/cloud-scene.js';import {fillBounds} from './src/volume-bounds.js';globalThis.runTest=${fixture.toString()};`;
const js=(await build({stdin:{contents:source,resolveDir:root},bundle:true,format:'iife',target:'es2022',write:false,plugins:[plugin]})).outputFiles[0].text;
const volumes={size:64,shapeChannels:2};for(const k of ['noise','shape'])volumes[k]=(await readFile(`public/volumes/${k}-64.bin`)).toString('base64');
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--enable-unsafe-webgpu','--disable-gpu-sandbox']});
try{
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});await p.route('**/calibration-test',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Calibration test</title>'}));await p.goto('http://localhost:3000/calibration-test');await p.evaluate(v=>globalThis.__CUMULUS_VOLUMES__=v,volumes);await p.addScriptTag({content:js});const report=await p.evaluate(()=>runTest());report.errors=errors;
 assert.equal(report.visiblePlanUnmodified,true);assert.deepEqual(report.quality,{width:96,height:160,steps:144,detail:2,samples:2});assert.equal(report.error,0);assert.deepEqual(errors,[]);assert.equal(report.selection.measurements.filter(m=>m.engine==='webgl'&&m.timesMs?.length===3).length,4);assert.equal(report.selection.measurements.length,5);
 await mkdir('artifacts',{recursive:true});await writeFile('artifacts/calibration-controller.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{await browser.close();}
