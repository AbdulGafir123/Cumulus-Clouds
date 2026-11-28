import {chromium} from '@playwright/test';import {createServer} from 'node:http';import {readFile,mkdir,writeFile} from 'node:fs/promises';import {resolve,extname} from 'node:path';import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const root=resolve('dist'),types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.bin':'application/octet-stream','.ttf':'font/ttf','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{try{const path=resolve(root,'.'+new URL(req.url,'http://local').pathname+(req.url.split('?')[0].endsWith('/')?'index.html':''));if(!path.startsWith(root+'/'))throw new Error('path');res.setHeader('Content-Type',types[extname(path)]||'application/octet-stream');res.end(await readFile(path));}catch{res.statusCode=404;res.end('Not found');}});await new Promise(r=>server.listen(0,'0.0.0.0',r));
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']});
try{
 const cases=[{name:'Vite production inline worker',url:`http://localhost:${server.address().port}/?renderer=webgl`,thread:'worker'},
  {name:'Offline main-thread compatibility override',query:'?renderer=webgl&thread=main',thread:'main'},
  {name:'Retry worker GL on fresh canvas after transferred initialization fails',reject:'once',thread:'worker'},
  {name:'Fresh main canvas after both transferred workers reject',reject:'always',thread:'main'}];
 const reports=[];
 for(const c of cases){
  const p=await browser.newPage({viewport:{width:220,height:400},deviceScaleFactor:1,isMobile:true,hasTouch:true}),errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  if(c.reject)await p.addInitScript(mode=>{
   const OriginalWorker=Worker,transfer=HTMLCanvasElement.prototype.transferControlToOffscreen;let count=0;
   HTMLCanvasElement.prototype.transferControlToOffscreen=function(){this.dataset.transferredForTest='yes';return transfer.call(this);};
   window.Worker=class extends OriginalWorker{constructor(url,options){const fail=mode==='always'||count++===0;if(fail){const code='self.onmessage=e=>self.postMessage({id:e.data.id,type:"error",message:"Controlled offscreen initialization rejection AFTER transfer"});';const test=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));super(test,options);this.addEventListener('message',()=>URL.revokeObjectURL(test),{once:true});}else super(url,options);}};
  },c.reject);
  const url=c.url||pathToFileURL(resolve(process.argv[2]||'standalone/Cumulus.html')).href+(c.query||'');await p.goto(url);await p.waitForFunction(()=>window.__cumulus?.frame>0,null,{timeout:120000});await p.evaluate(()=>{__cumulus.state.animate=false;__cumulus.invalidate();});await p.waitForFunction(()=>__cumulus.sleeping&&!__cumulus.backend.busy,null,{timeout:180000});
  const info=await p.evaluate(async()=>({version:__cumulus.version,thread:__cumulus.backend.thread,kind:__cumulus.backend.kind,plan:__cumulus.plan,info:await __cumulus.inspect(),transferred:document.querySelector('#sky-canvas').dataset.transferredForTest||null,fallbacks:__cumulus.selection.fallbacks||[],loadingComplete:document.querySelector('#loading-screen').classList.contains('done')}));
  assert.equal(info.thread,c.thread,c.name);assert.equal(info.kind,'webgl');assert.equal(info.info.glError,0);assert.equal(info.info.lastFrameSamples,2);assert.equal(info.plan.steps,128);assert.equal(info.plan.detail,2);assert.equal(info.plan.progressive,false);assert.equal(info.loadingComplete,true);assert.deepEqual(errors,[]);
  if(c.reject==='always'){assert.equal(info.transferred,null,'Direct renderer must NEVER reuse a transferred placeholder');assert.equal(info.fallbacks.length,2);}if(c.reject==='once'){assert.equal(info.transferred,'yes');assert.equal(info.fallbacks.length,1);}
  if(c.name==='Vite production inline worker'){
    await p.locator('#about').click();await p.locator('#render-diagnostics summary').click();
    const pending=p.waitForEvent('download');await p.locator('#save-diagnostics').click();const download=await pending;
    await download.saveAs('artifacts/local-performance-report.json');const report=JSON.parse(await readFile('artifacts/local-performance-report.json','utf8'));
    assert.equal(report.version,JSON.parse(await readFile('package.json','utf8')).version);assert.equal(report.thread,'worker');assert.equal(report.quality.hiddenDownshift,false);assert.equal(report.quality.fullSamples,2);
    assert.equal(report.renderer.lastFullFrame.samples,2);assert.ok(report.renderer.lastFullFrame.completedWallMs>0);assert.equal(report.renderer.lastFullFrame.width,220);
    info.localDiagnosticDownload=true;
  }
  reports.push({name:c.name,...info,errors});await p.close();console.log('Passed:',c.name);
 }
 await mkdir('artifacts',{recursive:true});await writeFile('artifacts/worker-bootstrap.json',JSON.stringify({passed:true,reports},null,2));console.log('Production / offline / compatible fresh-canvas fallback checks passed.');
}finally{await browser.close();await new Promise(r=>server.close(r));}
