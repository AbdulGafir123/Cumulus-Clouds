import {chromium} from '@playwright/test';
import {build} from 'esbuild';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const html=await readFile(process.argv[2]||'standalone/Cumulus-preview.html','utf8');
const frozen=resolve(process.env.BASELINE_SRC||'src');
const hasFrozen=!!process.env.BASELINE_SRC&&frozen!==resolve('src');
const baselineBundle=(await build({stdin:{contents:`import {WebGLCloudRenderer,loadVolumes} from '${frozen}/renderers.js';globalThis.FrozenRenderer=WebGLCloudRenderer;globalThis.loadFrozenVolumes=loadVolumes;`,resolveDir:resolve('.')},bundle:true,format:'iife',write:false,target:'es2022'})).outputFiles[0].text;
const volumes={size:96,shapeChannels:2};for(const k of ['noise','shape'])volumes[k]=(await readFile(`public/volumes/${k}-96.bin`)).toString('base64');
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']});
try{
 const p=await browser.newPage({viewport:{width:200,height:400},isMobile:true,hasTouch:true}),errors=[],network=[];
 // Pause through the public inspection surface BEFORE the first render.
 // Both rendering contexts then have identical cold lighting/sky history;
 // pausing only afterward can legitimately retain an older wind-cache bake.
 await p.addInitScript(()=>Object.defineProperty(window,'__cumulus',{configurable:true,set(a){a.state.animate=false;a.controls.enableDamping=false;Object.defineProperty(window,'__cumulus',{value:a,writable:true,configurable:true});}}));
 p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});p.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().includes('worker-proof'))network.push(r.url());});
 await p.route('**/worker-proof',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0">'}));await p.goto('http://localhost:3000/worker-proof');
 await p.evaluate(html=>{const f=document.createElement('iframe');f.sandbox='allow-scripts';f.style.cssText='width:100vw;height:100vh;border:0';f.srcdoc=html;document.body.append(f);},html);
 const f=p.frames().find(f=>f!==p.mainFrame());await f.waitForFunction(()=>window.__cumulus?.backend?.hasPresented,null,{timeout:120000});
 await f.evaluate(()=>{__cumulus.state.animate=false;__cumulus.controls.enableDamping=false;__cumulus.invalidate();});await f.waitForFunction(()=>__cumulus.sleeping&&!__cumulus.backend.busy,null,{timeout:180000});
 assert.equal(await f.evaluate(()=>__cumulus.backend.thread),'worker');assert.equal(await f.evaluate(()=>origin),'null');
 // Read actual worker GL objects/pixels and compare with a direct renderer.
 // The default is transport/dataflow parity, not historical-release fidelity.
 await f.evaluate(v=>globalThis.__CUMULUS_VOLUMES__=v,volumes);await f.addScriptTag({content:baselineBundle});
 const fidelity=await f.evaluate(async()=>{
  const a=__cumulus,actual=await a.inspect({readPixels:true,markResources:true}),assets=await loadFrozenVolumes(()=>{},96),canvas=document.createElement('canvas'),b=new FrozenRenderer(canvas,assets),u=new Float32Array(a.uniforms);
  b.resize(a.plan.displayWidth,a.plan.displayHeight,{...a.plan});b.render(u,0);const reference=new Uint8Array(a.plan.width*a.plan.height*4);b.gl.readPixels(0,0,a.plan.width,a.plan.height,b.gl.RGBA,b.gl.UNSIGNED_BYTE,reference);
  let max=0,sum=0,changed=0;for(let i=0;i<reference.length;i++)if((i&3)!==3){let d=Math.abs(reference[i]-actual.pixels[i]);max=Math.max(max,d);sum+=d;if(d)changed++;}
  const error=b.gl.getError();await b.waitForIdle();b.destroy();return{max,mean:sum/(a.plan.width*a.plan.height*3),changedRGBValues:changed,referenceError:error,workerError:actual.glError,rawTargets:actual.activeTargetIds,scratchTargets:actual.scratchTargetIds,workSlices:actual.workSlices,samples:actual.lastFrameSamples,width:actual.width,height:actual.height};
 });
 console.log('Paused/cold-cache worker parity:',JSON.stringify(fidelity));
 assert.equal(fidelity.max,0);assert.equal(fidelity.changedRGBValues,0);assert.equal(fidelity.referenceError,0);assert.equal(fidelity.workerError,0);assert.equal(fidelity.samples,2);assert.equal(fidelity.workSlices,1);
 // Actual CPU/UI event-loop sampling while one real full-quality ray frame
 // runs. No synthetic speed/FPS claim and no injected worker stall.
 const responsive=await f.evaluate(async()=>{
  const a=__cumulus;let done=false,times=[],busy=0;a.camera.position.y+=.035;a.controls.update();a.invalidate();await new Promise(requestAnimationFrame);
  const start=performance.now(),heartbeat=a.backend.request('heartbeat').then(()=>{done=true;return performance.now()-start;});
  await new Promise(resolve=>{const loop=t=>{times.push(t);if(a.backend.busy)busy++;if(t-start<850)requestAnimationFrame(loop);else resolve();};requestAnimationFrame(loop);});
  const heartbeatMs=await heartbeat;return{mainUiRafCallbacks:times.length,callbacksWhileGpuBusy:busy,maxUiRafGapMs:Math.max(0,...times.slice(1).map((v,i)=>v-times[i])),heartbeatMs,environment:'Headless Chromium/SwiftShader; event-loop isolation only, NOT device FPS'};
 });
 assert.ok(responsive.mainUiRafCallbacks>=8,JSON.stringify(responsive));assert.ok(responsive.callbacksWhileGpuBusy>=4,JSON.stringify(responsive));
 await f.waitForFunction(()=>__cumulus.sleeping&&!__cumulus.backend.busy,null,{timeout:180000});const final=await f.evaluate(()=>__cumulus.inspect());
 assert.equal(final.resourceObjectsUnchanged,true);assert.equal(final.glError,0);assert.equal(final.lastFullFrame.samples,2);assert.ok(final.lastFullFrame.completedWallMs>0);assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
 const report={version:await f.evaluate(()=>__cumulus.version),opaqueSandbox:true,inlineWorker:true,independentReleasedReference:hasFrozen?frozen:null,pausedBeforeInitializationForMatchingCacheHistory:true,referenceMode:hasFrozen?'External reference source supplied explicitly':'Current raw renderer; worker transport/dataflow parity only',fidelity,responsive,lastFullFrame:final.lastFullFrame,resourcesStable:true,errors,network};
 await mkdir('artifacts',{recursive:true});await writeFile('artifacts/worker-browser.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{await browser.close();}
