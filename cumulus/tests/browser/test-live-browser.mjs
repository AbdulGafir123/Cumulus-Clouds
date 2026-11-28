// Actual small/big mouse gestures, wheel/optical zoom and Close/Reopen inside
// the same opaque-origin sandbox as the chat preview. No dev server required.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const html=await readFile(resolve(process.argv[2]||'standalone/Cumulus-preview.html'),'utf8');
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:260,height:560},isMobile:true,hasTouch:true});const errors=[],network=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().endsWith('/live-browser-test'))network.push(r.url());});
 await page.route('**/live-browser-test',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"></body>'}));
 await page.goto('http://localhost:3000/live-browser-test');
 await page.evaluate(html=>{const f=document.createElement('iframe');f.sandbox='allow-scripts';f.style.cssText='border:0;width:100vw;height:100vh;display:block';f.srcdoc=html;document.body.append(f);},html);
 const f=page.frames().find(f=>f!==page.mainFrame());
 await f.waitForFunction(()=>window.__cumulus?.frame>0,null,{timeout:120000});
 await f.evaluate(()=>{__cumulus.state.animate=false;__cumulus.controls.enableDamping=false;});
 const settled=()=>f.waitForFunction(()=>__cumulus.sleeping&&!__cumulus.backend.busy,null,{timeout:180000});
 await settled();assert.equal(await f.evaluate(()=>window.origin),'null');
 const hide=await f.addStyleTag({content:'.ui-layer{display:none!important}'});
 await f.evaluate(async()=>{
  const a=__cumulus;await a.inspect({markResources:true});window.liveRead=async()=>{const info=await a.inspect();return({frame:a.frame,rayFrames:a.backend.liveFrames,plans:a.backend.planChanges,targets:a.backend.targetAllocations,ids:info.activeTargetIds,scratchIds:info.scratchTargetIds,sky:a.backend.skyBakes,lights:a.backend.lightBakes,programs:info.programs,nearShadowPolicy:info.nearShadowPolicy,lastNearKernel:info.lastNearKernel,nearKernelFlags:info.nearKernelFlags,width:a.plan.width,height:a.plan.height,steps:a.plan.steps,detail:a.plan.detail,samples:a.backend.lastFrameSamples,live:a.plan.live,progressive:a.plan.progressive,gust:a.uniforms[31],zoom:a.zoom,camera:a.camera.position.toArray()});};
  window.resizes=[];const resize=a.backend.resize.bind(a.backend);a.backend.resize=(w,h,p)=>{resizes.push({width:p.width,height:p.height,steps:p.steps,detail:p.detail});return resize(w,h,p);};
 });
 const initial=await f.evaluate(()=>liveRead());assert.equal(initial.live,true);assert.equal(initial.progressive,false);assert.equal(initial.steps,128);assert.equal(initial.detail,2);assert.equal(initial.samples,2);
 console.log('Live check: initial complete full-quality frame ready.');
 // Mouse-down with no changed view must not trace the volume again.
 await page.mouse.move(120,240);await page.mouse.down();await page.waitForTimeout(220);
 assert.equal(await f.evaluate(()=>__cumulus.backend.liveFrames),initial.rayFrames);
 // A tiny move must present the new full-quality image WHILE still held.
 await page.mouse.move(123,241,{steps:2});
 await f.waitForFunction(n=>__cumulus.backend.liveFrames>n&&!__cumulus.backend.busy,initial.rayFrames,{timeout:120000});
 const tinyHeld=await f.evaluate(()=>liveRead());assert.notDeepEqual(tinyHeld.camera,initial.camera);
 await page.mouse.up();await settled();const tinyReleased=await f.evaluate(()=>liveRead());
 assert.equal(tinyReleased.rayFrames,tinyHeld.rayFrames,'Release must not start a second render/refinement cycle');assert.ok(tinyReleased.gust>=7,'A tiny drag is not a cloud-regenerating tap gust');
 console.log('Live check: tiny drag updated before release, without post-release rebuild or accidental gust.');
 // A large move also presents while the pointer is held; quality stays fixed.
 await page.mouse.move(120,240);await page.mouse.down();await page.mouse.move(210,241,{steps:5});
 await f.waitForFunction(n=>__cumulus.backend.liveFrames>n&&!__cumulus.backend.busy,tinyReleased.rayFrames,{timeout:120000});
 const largeHeld=await f.evaluate(()=>liveRead());await page.mouse.up();await settled();
 assert.ok(largeHeld.rayFrames>tinyHeld.rayFrames);
 await page.mouse.wheel(0,400);await settled();const wheel=await f.evaluate(()=>liveRead());
 // Optical-only motion must continue to update, with no new target/pipeline.
 await f.evaluate(()=>{const a=__cumulus;window.direction=a.camera.position.clone().sub(a.controls.target).normalize();a.camera.position.copy(a.controls.target).addScaledVector(direction,1);a.controls.update();a.invalidate();});
 await settled();const opticalBefore=await f.evaluate(()=>liveRead());assert.equal(opticalBefore.zoom.active,true);
 await page.mouse.wheel(0,-160);await settled();const opticalAfter=await f.evaluate(()=>liveRead());
 assert.ok(opticalAfter.rayFrames>opticalBefore.rayFrames);assert.ok(opticalAfter.zoom.fov<opticalBefore.zoom.fov);
 assert.ok(Math.hypot(...opticalAfter.camera.map((v,i)=>v-opticalBefore.camera[i]))<1e-8);
 for(const state of [tinyHeld,tinyReleased,largeHeld,wheel,opticalBefore,opticalAfter]) {
  for(const k of ['width','height','steps','detail','samples','plans','targets'])assert.equal(state[k],initial[k],`Input changed ${k}`);
  assert.deepEqual(state.ids,initial.ids);assert.deepEqual(state.programs,initial.programs);
 }
 assert.deepEqual(await f.evaluate(()=>resizes),[],'Input caused zero renderer.resize calls');
 assert.equal(await f.evaluate(async()=>(await __cumulus.inspect()).resourceObjectsUnchanged),true,'Actual worker-side raw AND F32 scratch target objects survive input');
 assert.equal(tinyHeld.lights,initial.lights);assert.equal(tinyHeld.sky,initial.sky);
 console.log('Live check: large orbit, wheel and FOV-only zoom use the same full-quality targets and pipelines.');
 // No idle redraws, and reopening reuses the SAME view without integration.
 const idle=await f.evaluate(()=>liveRead());await page.waitForTimeout(300);assert.equal(await f.evaluate(()=>__cumulus.frame),idle.frame);
 await f.locator('#cp-toggle').click();await f.waitForFunction(()=>!__cumulusPreview.isOpen&&__cumulus.sleeping);
 const closed=await f.evaluate(()=>liveRead());await page.waitForTimeout(250);assert.equal(await f.evaluate(()=>__cumulus.frame),closed.frame);
 await f.locator('#cp-reopen').click();await settled();const reopened=await f.evaluate(()=>liveRead());
 assert.equal(reopened.rayFrames,closed.rayFrames);assert.deepEqual(reopened.ids,closed.ids);assert.ok(Math.abs(reopened.zoom.fov-closed.zoom.fov)<1e-8);
 // Preserve explicit interior entry and reset.
 await hide.evaluate(el=>el.remove());await f.locator('#enter-cloud').click();
 await f.waitForFunction(()=>__cumulus.state.inside&&__cumulus.controls.enabled,null,{timeout:120000});await settled();
 assert.equal(await f.evaluate(()=>__cumulus.camera.fov),39);assert.equal(await f.evaluate(()=>__cumulus.zoom.active),false);
 const interiorGuard=await f.evaluate(()=>liveRead());assert.equal(interiorGuard.nearShadowPolicy,'compact-exterior-original-interior');assert.ok(interiorGuard.lastNearKernel==='original'||(interiorGuard.lastNearKernel==='per-domain'&&interiorGuard.nearKernelFlags[0]===0));assert.deepEqual(interiorGuard.programs,initial.programs,'Entering a cloud must not compile another shader');assert.deepEqual(interiorGuard.ids,initial.ids);assert.deepEqual(interiorGuard.scratchIds,initial.scratchIds);
 await f.locator('#reset-view').click();await f.waitForFunction(()=>!__cumulus.state.inside&&__cumulus.controls.enabled,null,{timeout:120000});await settled();
 assert.equal(await f.evaluate(()=>__cumulus.camera.fov),39);
 // A genuine stationary tap must still start the real volumetric gust.
 await f.addStyleTag({content:'.ui-layer{display:none!important}'});
 const beforeTap=await f.evaluate(()=>__cumulus.backend.liveFrames);
 await page.mouse.click(130,250);
 await f.waitForFunction(n=>__cumulus.uniforms[31]<7&&__cumulus.backend.liveFrames>n,beforeTap,{timeout:120000});
 const genuineTap=await f.evaluate(()=>({gustAge:__cumulus.uniforms[31],rayFrames:__cumulus.backend.liveFrames,steps:__cumulus.plan.steps,samples:__cumulus.backend.lastFrameSamples}));
 assert.equal(genuineTap.steps,128);assert.equal(genuineTap.samples,2);
 await f.evaluate(()=>__cumulus.suspend());await f.evaluate(()=>__cumulus.backend.waitForIdle());
 assert.equal(await f.evaluate(()=>__cumulus.checkGpuError()),0);assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
 const report={environment:'Chromium SwiftShader; interaction/correctness test, not physical-phone FPS',version:await f.evaluate(()=>__cumulus.version),opaqueOrigin:true,initial,tinyHeld,tinyReleased,largeHeld,wheel,opticalBefore,opticalAfter,rendererResizesDuringInput:[],noPostReleaseRebuild:true,noAccidentalDragGust:true,closeReopenReusesView:true,interiorAndReset:true,interiorGuard,programsRemainStableAfterInterior:true,genuineTap,errors,network};
 await mkdir('artifacts',{recursive:true});await writeFile('artifacts/live-browser.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{await browser.close();}
