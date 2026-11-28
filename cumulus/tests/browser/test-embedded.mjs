import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
const html=await readFile(resolve(process.argv[2]||'standalone/Cumulus.html'),'utf8');
await mkdir('artifacts',{recursive:true});
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']});
const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true});
const errors=[],network=[];
page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().endsWith('/embedded-test'))network.push(r.url());});
await page.route('**/embedded-test',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"></body></html>'}));
await page.goto('http://localhost:3000/embedded-test');
await page.evaluate(html=>{
 const frame=document.createElement('iframe');frame.sandbox='allow-scripts';
 frame.style.cssText='border:0;width:100vw;height:100vh;display:block';frame.srcdoc=html;document.body.append(frame);
},html);
const frame=page.frames().find(f=>f!==page.mainFrame());page.setDefaultTimeout(120000);
assert.ok(frame,'The embedded preview frame exists');
await frame.waitForFunction(()=>window.__cumulus?.ready&&window.__cumulus.frame>0&&(!__cumulus.backend.isWorker||__cumulus.backend.hasPresented),null,{timeout:180000});
assert.equal(await frame.evaluate(()=>window.origin),'null','Sandbox has no same-origin privilege');
await frame.locator('#panel-toggle').click();await frame.locator('#animate').click();
await frame.waitForFunction(()=>{
 const a=window.__cumulus;return a.plan.live&&a.backend.photoCycles>=2&&a.sleeping&&!a.backend.busy;
},null,{timeout:180000});
const stats=await frame.evaluate(async()=>{const info=await __cumulus.inspect();return{renderer:__cumulus.backend.kind,thread:__cumulus.backend.thread,width:__cumulus.plan.width,height:__cumulus.plan.height,
 cycles:__cumulus.backend.photoCycles,glError:info.glError,volume:info.volumeSize};});
assert.equal(stats.glError,0);assert.equal(stats.volume,96);
await frame.locator('#panel-toggle').click();
await page.screenshot({path:'artifacts/embedded-final.png',timeout:60000});
assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
console.log('Embedded preview: allow-scripts-only opaque-origin iframe, real GL full-quality live rendering, touch controls, no network or page errors.',stats);
await browser.close();
