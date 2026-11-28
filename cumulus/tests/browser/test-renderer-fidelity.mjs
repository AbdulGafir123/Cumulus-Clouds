// Exact-release comparison + GPU-completion benchmark, NOT phone FPS.
// Optional BASELINE_SRC points at an extracted previous release's src folder.
// Without it the reference uses the current renderer's disabled-optimization path.
import {chromium} from '@playwright/test';
import {build} from 'esbuild';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('../..',import.meta.url));
const baseline=process.env.BASELINE_SRC?resolve(process.env.BASELINE_SRC):resolve(root,'src');
const candidate=process.env.CANDIDATE_SRC?resolve(process.env.CANDIDATE_SRC):resolve(root,'src');
const run=async({engine,width:w,height:h,repeats,onlyBaseline,options,frozenReference,referenceOptions,steps,volumeSize,order})=>{
 const assets=await loadVolumes(()=>{},volumeSize),atlas=cloudAtlasLayout(48),reports=[];
 const make=async reference=>{
  const canvas=document.createElement('canvas');let gpu,format,output;
  if(engine==='webgpu')canvas.getContext=()=>({configure:o=>{gpu=o.device;format=o.format;},unconfigure:()=>{},getCurrentTexture:()=>{
   output||=gpu.createTexture({size:[w,h],format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});return output;
  }});
  const GL=reference?ReferenceGL:WebGLCloudRenderer,WG=reference?ReferenceWG:WebGPUCloudRenderer;
  const opts={...options,...(reference?referenceOptions:{}),optimized:!reference||frozenReference};
  const b=engine==='webgpu'?await WG.create(canvas,assets,m=>{throw Error(m);},true,opts):new GL(canvas,assets,opts);
  if(options.byteTargets&&engine==='webgl'){b.floatTargets=false;b.specialized=false;b.liveResolveMaterial&&(b.liveResolveMaterial.uniforms.halfTarget.value=0);}
  const status=engine==='webgl'&&b.gl.checkFramebufferStatus.bind(b.gl);if(engine==='webgl'&&(reference?referenceOptions.failScratch:options.failScratch))b.gl.checkFramebufferStatus=()=>b.gl.FRAMEBUFFER_UNSUPPORTED;
  const plan={...createLiveRenderPlan(w,h,'auto',{device:{mobile:true,dpr:1}}),width:w,height:h,displayWidth:w,displayHeight:h,steps};b.resize(w,h,plan);if(status)b.gl.checkFramebufferStatus=status;
  const read=async()=>{
   if(engine==='webgl'){const data=new Uint8Array(w*h*4);b.gl.readPixels(0,0,w,h,b.gl.RGBA,b.gl.UNSIGNED_BYTE,data);return data;}
   await gpu.queue.onSubmittedWorkDone();const row=Math.ceil(w*4/256)*256,buffer=gpu.createBuffer({size:row*h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}),e=gpu.createCommandEncoder();e.copyTextureToBuffer({texture:output},{buffer,bytesPerRow:row,rowsPerImage:h},[w,h]);gpu.queue.submit([e.finish()]);await buffer.mapAsync(GPUMapMode.READ);const raw=new Uint8Array(buffer.getMappedRange()),data=new Uint8Array(w*h*4);for(let y=0;y<h;y++)data.set(raw.subarray(y*row,y*row+w*4),y*w*4);buffer.unmap();buffer.destroy();if(format.startsWith('bgra'))for(let i=0;i<data.length;i+=4){const r=data[i];data[i]=data[i+2];data[i+2]=r;}return data;
  };
  const finish=async()=>{if(engine==='webgl'){const pixel=new Uint8Array(4);b.gl.readPixels(0,0,1,1,b.gl.RGBA,b.gl.UNSIGNED_BYTE,pixel);}await b.waitForIdle();};
  const frame=async(u,cold=false)=>{await b.waitForIdle();b.liveFrame.reset();if(cold)b.cache.invalidateLight();const start=performance.now();b.render(u,0);await finish();return performance.now()-start;};
  return{b,read,frame,destroy:()=>b.destroy()};
 };
 const original=await make(true),optimized=onlyBaseline?null:await make(false);let initialPrograms=null;
 const cases=[
  {name:'daylight-front',eye:[6.816,-.14,15.336],target:[0,3.7,0],density:.68,billow:.80,seed:-.1,sun:38,az:146,golden:0,storm:0,gust:20,fov:39},
  {name:'storm-side',eye:[12,2.5,3],target:[0,3.7,0],density:.91,billow:.94,seed:.43,sun:26,az:128,golden:.08,storm:1,gust:1.3,fov:39},
  {name:'golden-inside',eye:[.8,2.05,1.65],target:[-.6,2.35,-.9],density:.65,billow:.84,seed:-.575,sun:11,az:236,golden:1,storm:0,gust:20,fov:39},
  {name:'extreme-zoom',eye:[.9266207679646558,3.1779601307241365,2.084896727920476],target:[0,3.7,0],density:.68,billow:.80,seed:-.1,sun:38,az:146,golden:0,storm:0,gust:20,fov:6.581095725661386},
  {name:'negative-gust',eye:[5,1.8,9],target:[0,3.7,0],density:.45,billow:.55,seed:1.3,sun:12,az:315,golden:.8,storm:0,gust:2.2,fov:39},
  {name:'thin-backlit',eye:[0,3,11],target:[0,3.7,0],density:.15,billow:1,seed:2.7,sun:25,az:85,golden:.1,storm:.2,gust:20,fov:39},
  {name:'order-boundary',eye:[5.22,2,15],target:[0,3.7,0],density:.68,billow:.80,seed:-.1,sun:38,az:146,golden:0,storm:0,gust:20,fov:39},
  {name:'empty-sky',eye:[0,15,0],target:[-6.533,21.1566,4.407],density:.68,billow:.80,seed:-.1,sun:38,az:146,golden:0,storm:0,gust:20,fov:39},
 ];
 const chosen=globalThis.CASES?cases.filter(c=>globalThis.CASES.includes(c.name)):cases;
 const median=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
 for(const c of chosen){
  const camera=new THREE.PerspectiveCamera(c.fov,w/h,.015,300);camera.position.fromArray(c.eye);camera.lookAt(...c.target);camera.updateMatrixWorld();const m=camera.matrixWorld.elements,el=c.sun*Math.PI/180,az=c.az*Math.PI/180,u=new Float32Array(64);
  u.set([w,h,0,0]);u.set([...c.eye,Math.max(100,1800+c.eye[1]*180)],4);for(let k=0;k<3;k++){u[8+k]=m[k];u[12+k]=m[4+k];u[16+k]=-m[8+k];}u[19]=Math.tan(c.fov*Math.PI/360);u.set([Math.cos(az)*Math.cos(el),Math.sin(el),Math.sin(az)*Math.cos(el),0],20);u.set([c.density,c.billow,3.7,c.seed],24);u.set([0,0,0,c.gust],28);u.set([c.golden,c.storm,28+c.storm*6,steps],32);u.set([w/h,10,2,.004],36);u.set([.075,.153,.272,.99],40);u.set([Math.cos(c.seed),Math.sin(c.seed),1/(.76+.44*c.billow),1],44);u.set([48,1/atlas.width,1/atlas.height,.8+c.storm*2.7],48);fillBounds(u,assets.bounds);u[63]=6;
  original.b.cache.sky=null;await original.frame(u,true);if(optimized){optimized.b.cache.sky=null;await optimized.frame(u,true);}
  const programs=()=>optimized?.b.renderer?.info.programs.map(p=>p.id)||null;initialPrograms||=programs();
  const times={reference:[],optimized:[]},sampleOrder=[];for(let i=0;i<repeats;i++){
   const candidateFirst=optimized&&(order==='candidate-first'||(order==='alternating'&&i%2===1));
   sampleOrder.push(candidateFirst?'candidate,reference':'reference,candidate');
   if(candidateFirst)times.optimized.push(await optimized.frame(u));
   times.reference.push(await original.frame(u));
   if(optimized&&!candidateFirst)times.optimized.push(await optimized.frame(u));
  }
  const reference=await original.read(),current=optimized?await optimized.read():reference;
  let max=0,sum=0,sq=0,changed=0;for(let i=0;i<current.length;i+=4)for(let k=0;k<3;k++){const d=Math.abs(current[i+k]-reference[i+k]);max=Math.max(max,d);sum+=d;sq+=d*d;if(d)changed++;}
  const n=w*h*3,difference={max,mean:sum/n,changedRGBValues:changed,psnr:sq?10*Math.log10(65025/(sq/n)):120};
  const cold={reference:await original.frame(u,true),optimized:optimized?await optimized.frame(u,true):null};
  reports.push({scene:c.name,width:w,height:h,steps,detail:2,samples:2,difference,sampleOrder,timesMs:times,medianMs:{reference:median(times.reference),optimized:optimized?median(times.optimized):null},speedup:optimized?median(times.reference)/median(times.optimized):null,withLightingBakeMs:cold,targets:{reference:original.b.active.targets.length,optimized:optimized?.b.active.targets.length,referenceScratch:original.b.volumePasses?.targets.length||0,optimizedScratch:optimized?.b.volumePasses?.targets.length||0},volumePasses:optimized?.b.volumePasses?{samples:optimized.b.volumePasses.frames,fallbackSamples:optimized.b.volumePasses.fallbacks}:null,singlePassOrdered:optimized?{frames:optimized.b.orderedFrames,fallbacks:optimized.b.orderFallbacks}:null,specializationFallback:optimized?.b.specializationFallback||null,referenceSpecializationFallback:original.b.specializationFallback||null,nearShadowKernel:optimized?{policy:optimized.b.nearShadowPolicy||(engine==='webgpu'?'native-original':'legacy-original'),lastKernel:optimized.b.lastNearKernel||null,domainFlags:optimized.b.lastNearKernel==='per-domain'?Array.from(optimized.b.volumePasses.kernelFlags):null,configuredProbeLimit:optimized.b.cloudMaterial?.uniforms.nearTapCount?.value||null,compactLightingUniformShared:optimized.b.compactCloudMaterial?optimized.b.compactCloudMaterial.uniforms.lightTex===optimized.b.cloudMaterial.uniforms.lightTex:null}:null,programsStableFromFirstScene:initialPrograms?JSON.stringify(programs())===JSON.stringify(initialPrograms):null,sourceHashEqual:reference.every((v,i)=>v===current[i])});
 }
 const errorsGL=engine==='webgl'?[original.b.gl.getError(),optimized?.b.gl.getError()||0]:[];original.destroy();optimized?.destroy();return {engine,reports,errorsGL};
};
const source=`import * as THREE from 'three';import {WebGLCloudRenderer,WebGPUCloudRenderer,loadVolumes} from ${JSON.stringify(candidate+'/renderers.js')};import {WebGLCloudRenderer as ReferenceGL,WebGPUCloudRenderer as ReferenceWG} from ${JSON.stringify(baseline+'/renderers.js')};import {createLiveRenderPlan} from './src/performance.js';import {fillBounds} from './src/volume-bounds.js';import {cloudAtlasLayout} from './src/cloud-scene.js';globalThis.runOptimization=${run.toString()};`;
const js=(await build({stdin:{contents:source,resolveDir:root},bundle:true,format:'iife',target:'es2022',write:false})).outputFiles[0].text;
const volumeSize=Number(process.env.VOLUME_SIZE||96);const volumes={size:volumeSize,shapeChannels:2};for(const k of ['noise','shape'])volumes[k]=(await readFile(resolve(root,`public/volumes/${k}-${volumeSize}.bin`))).toString('base64');
const engine=process.env.ENGINE||'webgl';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--enable-unsafe-webgpu','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox']});
try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});await page.route('**/optimization-test',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Optimization test</title>'}));await page.goto('http://localhost:3000/optimization-test');await page.evaluate(({v,c})=>{globalThis.__CUMULUS_VOLUMES__=v;if(c)globalThis.CASES=c.split(',');},{v:volumes,c:process.env.CASES});await page.addScriptTag({content:js});
 const result=await page.evaluate(o=>runOptimization(o),{engine,width:Number(process.env.WIDTH||160),height:Number(process.env.HEIGHT||240),repeats:Number(process.env.REPEATS||3),steps:Number(process.env.STEPS||128),volumeSize,order:process.env.ORDER||'reference-first',onlyBaseline:process.env.BASELINE_ONLY==='1',options:JSON.parse(process.env.OPTIONS||'{}'),referenceOptions:JSON.parse(process.env.REFERENCE_OPTIONS||'{}'),frozenReference:!!process.env.BASELINE_SRC});
 const sourceFiles=['renderers.js','scene-shaders.js','shaders.js','volume-passes.js','shadow-kernel.js','renderer-inspection.js'];const hashFolder=async folder=>Object.fromEntries(await Promise.all(sourceFiles.map(async name=>{try{return[name,createHash('sha256').update(await readFile(resolve(folder,name))).digest('hex')];}catch{return[name,null];}})));
 const report={candidateSource:process.env.CANDIDATE_SRC?'explicit source control':'current source',sourceHashes:{reference:await hashFolder(baseline),candidate:await hashFolder(candidate)},fixture:{width:Number(process.env.WIDTH||160),height:Number(process.env.HEIGHT||240),steps:Number(process.env.STEPS||128),volumeSize,repeats:Number(process.env.REPEATS||3),options:JSON.parse(process.env.OPTIONS||'{}'),referenceOptions:JSON.parse(process.env.REFERENCE_OPTIONS||'{}')},environment:'Chromium SwiftShader. GPU-completion benchmark, not physical-device FPS.',baseline:process.env.BASELINE_SRC?'extracted prior release':'disabled-optimization reference path',measurementOrder:process.env.ORDER||'reference-first',...result,errors};await mkdir(resolve(root,'artifacts'),{recursive:true});const name=process.env.LABEL||'renderer-fidelity-'+engine;await writeFile(resolve(root,`artifacts/${name}.json`),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));assert.deepEqual(errors,[]);assert.ok(result.errorsGL.every(n=>n===0));for(const r of result.reports){if(r.programsStableFromFirstScene!==null)assert.equal(r.programsStableFromFirstScene,true,r.scene+' compiled a shader after the initial scene');if(r.nearShadowKernel.configuredProbeLimit!==null)assert.equal(r.nearShadowKernel.configuredProbeLimit,6);if(r.nearShadowKernel.compactLightingUniformShared!==null)assert.equal(r.nearShadowKernel.compactLightingUniformShared,true);assert.ok(r.difference.max<=2,r.scene);assert.ok(r.difference.mean<.02,r.scene);assert.ok(r.difference.psnr>60,r.scene);}
}finally{await browser.close();}
