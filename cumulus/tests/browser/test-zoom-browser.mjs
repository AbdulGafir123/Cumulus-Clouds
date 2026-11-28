import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const html=await readFile(resolve(process.argv[2]||'standalone/Cumulus-preview.html'),'utf8');
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true});
 const errors=[],network=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().endsWith('/zoom-browser-test'))network.push(r.url());});
 await page.route('**/zoom-browser-test',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"></body>'}));
 await page.goto('http://localhost:3000/zoom-browser-test');
 await page.evaluate(html=>{const f=document.createElement('iframe');f.sandbox='allow-scripts';f.style.cssText='border:0;width:100vw;height:100vh;display:block';f.srcdoc=html;document.body.append(f);},html);
 const f=page.frames().find(f=>f!==page.mainFrame());
 await f.waitForFunction(()=>window.__cumulus?.ready&&__cumulus.frame>0,null,{timeout:120000});
 console.log('Zoom regression: app ready in opaque-origin phone sandbox.');
 assert.equal(await f.evaluate(()=>window.origin),'null');
 const hidden=await f.addStyleTag({content:'.ui-layer{display:none!important}'});
 await f.evaluate(async()=>{
  const a=__cumulus;a.state.animate=false;a.suspend();await a.backend.waitForIdle();a.controls.enableDamping=false;
  window.zoomDirection=a.camera.position.clone().sub(a.controls.target).normalize();
  window.setZoomDistance=d=>{a.camera.position.copy(a.controls.target).addScaledVector(zoomDirection,d);a.controls.update();};
  window.zoomRead=()=>({camera:a.camera.position.toArray(),target:a.controls.target.toArray(),...a.zoom});
 });
 // Real wheel events, not just assigned camera values.
 await page.mouse.move(195,300);await page.mouse.wheel(0,-100000);
 await f.waitForFunction(()=>__cumulus.zoom.active&&__cumulus.zoom.virtualDistance<.381);
 console.log("Zoom regression: wheel reached optical extreme.");
 const extreme=await f.evaluate(()=>zoomRead());
 assert.ok(extreme.distance>extreme.virtualDistance+1);assert.ok(extreme.fov<10);
 await page.mouse.wheel(0,100000);
 await f.waitForFunction(()=>!__cumulus.zoom.active&&__cumulus.zoom.virtualDistance>39.9);
 assert.equal(await f.evaluate(()=>__cumulus.camera.fov),39);
 // Real two-finger phone input must zoom cumulatively through the handoff.
 await f.evaluate(()=>setZoomDistance(4));
 const cdp=await page.context().newCDPSession(page);
 const touches=(left,right)=>[{id:1,x:left,y:310,radiusX:2,radiusY:2,force:1},{id:2,x:right,y:310,radiusX:2,radiusY:2,force:1}];
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:touches(135,255)});
 for(const [left,right] of [[120,270],[95,295],[70,320],[45,345]])await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:touches(left,right)});
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await f.waitForFunction(()=>__cumulus.zoom.virtualDistance<3);
 console.log("Zoom regression: real touch pinch passed.");
 const pinch=await f.evaluate(()=>zoomRead());assert.equal(pinch.active,true);
 const beforeOrbit=pinch.camera;
 await page.mouse.move(190,300);await page.mouse.down();await page.mouse.move(225,317,{steps:5});await page.mouse.up();
 const orbit=await f.evaluate(()=>zoomRead());assert.notDeepEqual(orbit.camera,beforeOrbit);
 // Return to a reproducible optical close-up and allow ORIGINAL phone photo
 // budgets to finish. No high-resolution override is used here.
 await f.evaluate(()=>{__cumulus.controls.target.set(0,3.7,0);setZoomDistance(1);__cumulus.resume();});
 const settled=async()=>{try {await f.waitForFunction(()=>__cumulus.sleeping&&!__cumulus.backend.busy&&__cumulus.plan.live&&__cumulus.backend.photoCycles>=2,null,{timeout:180000});}catch(e){console.error('Photo state:',await f.evaluate(()=>({zoom:zoomRead(),frame:__cumulus.frame,plan:__cumulus.plan,cycles:__cumulus.backend.photoCycles,busy:__cumulus.backend.busy,sleeping:__cumulus.sleeping})));throw e;}};
 console.log('Zoom regression: waiting for one full-resolution close-up photograph.');
 await settled();
 console.log("Zoom regression: full-resolution close-up settled.");
 const photo=await f.evaluate(()=>({zoom:zoomRead(),width:__cumulus.plan.width,height:__cumulus.plan.height,steps:__cumulus.plan.steps,cycles:__cumulus.backend.photoCycles}));
 assert.equal(photo.width,448);assert.equal(photo.height,970);assert.equal(photo.steps,128);
 // Lens-only movement must draw a new full-quality live frame even
 // though the physical camera's position and orientation do not change.
 await f.evaluate(()=>{
  const b=__cumulus.backend,original=b.resize.bind(b);window.zoomResizes=[];
  b.resize=(w,h,p)=>{zoomResizes.push({progressive:p.progressive,interactive:p.interactive});return original(w,h,p);};
 });
 const beforeLens=await f.evaluate(()=>zoomRead());
 const beforeLensFrames=await f.evaluate(()=>__cumulus.backend.liveFrames);
 await page.mouse.wheel(0,-160);
 await f.waitForFunction(n=>__cumulus.backend.liveFrames>n,beforeLensFrames,{timeout:120000});
 assert.deepEqual(await f.evaluate(()=>zoomResizes),[],'Optical zoom does not resize or change quality');
 await f.waitForFunction(()=>Math.abs(__cumulus.uniforms[19]-Math.tan(__cumulus.camera.fov*Math.PI/360))<1e-6);
 const afterLens=await f.evaluate(()=>zoomRead());
 assert.ok(Math.hypot(...afterLens.camera.map((v,i)=>v-beforeLens.camera[i]))<1e-8);assert.ok(afterLens.fov<beforeLens.fov);
 console.log('Zoom regression: FOV-only invalidation passed.');
 // Closing/reopening at high zoom retains the optical pose AND virtual dolly.
 const beforeClose=await f.evaluate(()=>zoomRead());
 await f.locator('#cp-toggle').click();await f.waitForFunction(()=>!__cumulusPreview.isOpen&&__cumulus.sleeping);
 await f.evaluate(()=>__cumulus.backend.waitForIdle());
 const stopped=await f.evaluate(()=>__cumulus.frame);await page.waitForTimeout(350);assert.equal(await f.evaluate(()=>__cumulus.frame),stopped);
 await f.locator('#cp-reopen').click();await f.waitForFunction(prev=>__cumulusPreview.isOpen&&__cumulus.frame>prev,stopped,{timeout:60000});
 const afterClose=await f.evaluate(()=>zoomRead());
 assert.equal(afterClose.active,true);assert.ok(Math.abs(afterClose.virtualDistance-beforeClose.virtualDistance)<1e-8);assert.ok(Math.abs(afterClose.fov-beforeClose.fov)<1e-8);
 assert.ok(Math.hypot(...afterClose.camera.map((v,i)=>v-beforeClose.camera[i]))<1e-8);
 console.log('Zoom regression: close/reopen retains optical zoom.');
 // Existing interior and reset buttons still use their original poses/lens.
 await hidden.evaluate(el=>el.remove());
 await f.locator('#enter-cloud').click();
 await f.waitForFunction(()=>__cumulus.state.inside&&__cumulus.controls.enabled,null,{timeout:60000});
 const interior=await f.evaluate(()=>zoomRead());assert.equal(interior.active,false);assert.equal(interior.fov,39);
 assert.ok(Math.hypot(interior.camera[0]-.8,interior.camera[1]-2.05,interior.camera[2]-1.65)<1e-6);
 await f.locator('#reset-view').click();
 await f.waitForFunction(()=>!__cumulus.state.inside&&__cumulus.controls.enabled&&!__cumulus.zoom.active,null,{timeout:60000});
 assert.equal(await f.evaluate(()=>__cumulus.camera.fov),39);
 assert.equal(await f.evaluate(()=>__cumulus.checkGpuError()),0);
 assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
 const report={passed:true,viewport:[390,844],dpr:3,opaqueOrigin:true,extreme,pinch,orbit,photo,lensOnlyMotion:{before:beforeLens,after:afterLens},closeReopenPreservesZoom:true,interior,reset:true,errors,network};
 await mkdir('artifacts',{recursive:true});await writeFile('artifacts/zoom-browser-checks.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
} finally {await browser.close();}
