import {WebGLCloudRenderer,WebGPUCloudRenderer} from './renderers.js';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function waitForRenderer(renderer,timeout=120000){
  const start=performance.now();
  while(!renderer.poll()){
    if(renderer.lost)throw new Error('The graphics device was lost.');
    if(performance.now()-start>timeout)throw new Error('Graphics work did not complete in time.');
    await sleep(1);
  }
}
export function gpuIdentity(renderer){
  if(renderer.kind==='webgpu')return renderer.gpuIdentity||{api:'WebGPU',renderer:'Adapter information unavailable',software:false};
  const gl=renderer.gl,ext=gl.getExtension('WEBGL_debug_renderer_info');
  const name=String(gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:gl.RENDERER)||'');
  return {api:'WebGL 2',renderer:name,vendor:String(gl.getParameter(ext?ext.UNMASKED_VENDOR_WEBGL:gl.VENDOR)||''),software:/swiftshader|llvmpipe|softpipe|software raster|basic render driver/i.test(name)};
}
export function calibrationPlan(full,maxPixels=Infinity){
  const scale=Math.min(1,Math.sqrt(maxPixels/(full.width*full.height)));
  const width=Math.max(2,Math.floor(full.width*scale)),height=Math.max(2,Math.floor(full.height*scale));
  // Invisible diagnostic only. Never mutate the displayed render plan.
  // By default use the FULL displayed raster too, so shared-memory/cache
  // pressure is representative. An explicit diagnostic cap is test-only.
  // Original steps, detail, fields, lighting and BOTH samples remain intact.
  return {...full,width,height,displayWidth:width,displayHeight:height};
}
export function chooseMeasurement(measurements){
  const good=measurements.filter(m=>Number.isFinite(m.medianMs)&&m.medianMs>0);
  if(!good.length)return null;
  const gl=good.filter(m=>m.engine==='webgl').sort((a,b)=>a.medianMs-b.medianMs);
  let winner=gl[0]||good[0];
  // Within 3%, prefer no F32 scratch traffic/storage on a shared-memory GPU.
  const single=gl.find(m=>m.path==='single');
  if(single&&single.medianMs<=winner.medianMs*1.03)winner=single;
  // Prefer short GPU draws only when they have no meaningful throughput cost.
  // Never assume extra submissions are free on an integrated-GPU driver.
  const sliced=gl.find(m=>m.path===winner.path&&m.workSlices===4);
  if(sliced&&sliced.medianMs<=winner.medianMs*1.03)winner=sliced;
  const native=good.find(m=>m.engine==='webgpu');
  if(native&&(!gl.length||native.medianMs<winner.medianMs*.90))winner=native;
  return winner;
}
async function make(engine,path,canvas,assets,onLost,workSlices=1){
  if(engine==='webgpu')return WebGPUCloudRenderer.create(canvas,assets,onLost,false);
  return new WebGLCloudRenderer(canvas,assets,{specialized:path!=='single',workSlices});
}
export async function selectFullQualityBackend({canvas,assets,preference='auto',path='auto',plan,data,mobile=false,createProbeCanvas,onLost,onProgress=()=>{}}){
  const selection={requestedEngine:preference,requestedPath:path,measurements:[],probe:null,reason:'',selected:null};
  const finish=async(engine,chosenPath,workSlices=1)=>{
    const backend=engine==='webgpu'?await WebGPUCloudRenderer.create(canvas,assets,onLost,preference==='webgpu'):await make(engine,chosenPath,canvas,assets,onLost,workSlices);
    backend.resize(plan.displayWidth,plan.displayHeight,plan);backend.selection=selection;
    selection.selected={engine,path:engine==='webgpu'?'native':backend.specialized?'specialized':'single',workSlices:backend.workSlices||1};
    selection.gpu=gpuIdentity(backend);return backend;
  };
  if(preference==='webgpu'){
    try{selection.reason='Explicit WebGPU selection';return await finish('webgpu','native');}
    catch(error){selection.unavailableWebGPU=error.message;selection.reason='WebGPU unavailable; full-quality WebGL fallback';return finish('webgl',path==='single'?'single':'specialized');}
  }
  if(path==='single'||path==='specialized'){
    selection.reason='Explicit execution-path selection; quality unchanged';return finish('webgl',path);
  }
  if(mobile){selection.reason='Compatible phone WebGL path; no startup calibration';return finish('webgl','specialized');}
  let identity,check;
  try{check=new WebGLCloudRenderer(createProbeCanvas(2,2),assets,{specialized:false});identity=gpuIdentity(check);}
  catch(error){selection.webglUnavailable=error.message;}
  finally{check?.destroy();}
  if(identity?.software){selection.reason='Software rasterizer detected; expensive startup probe skipped';return finish('webgl','specialized',4);}
  const probe=calibrationPlan(plan),u=new Float32Array(data);u[0]=probe.width;u[1]=probe.height;
  selection.probe={width:probe.width,height:probe.height,steps:probe.steps,detail:probe.detail,samples:2,volumeSize:assets.size,fullResolution:probe.width===plan.width&&probe.height===plan.height,visible:false};
  const variants=[['webgl','single'],['webgl','specialized'],...(preference==='auto'?[['webgpu','native']]:[])];
  const began=performance.now(),budget=20000;
  for(const [engine,variant] of variants){
    let b;
    try{
      if(performance.now()-began>budget){selection.measurements.push({engine,path:variant,skipped:'Startup calibration time limit'});continue;}
      onProgress(`CHECKING ${engine==='webgpu'?'WEBGPU':variant==='single'?'LOW-MEMORY WEBGL':'SPECIALIZED WEBGL'}`);
      b=await make(engine,variant,createProbeCanvas(probe.width,probe.height),assets,()=>{});
      b.resize(probe.width,probe.height,probe);const gpu=gpuIdentity(b);
      if(gpu.software){selection.measurements.push({engine,path:variant,gpu,skipped:'Software adapter'});continue;}
      b.liveFrame.reset();b.render(u,0);await waitForRenderer(b,10000);
      // Reuse the SAME programs, textures and context for scissor A/B. This
      // changes only draw boundaries, not one shader operation or pixel.
      for(const workSlices of engine==='webgl'?[1,4]:[1]){
        const record={engine,path:variant,workSlices,gpu};selection.measurements.push(record);
        if(performance.now()-began>budget){record.skipped='Startup calibration time limit';continue;}
        if(engine==='webgl')b.workSlices=workSlices;
        const times=[];
        try{
          for(let i=0;i<3;i++){
            if(performance.now()-began>budget)throw new Error('Startup calibration time limit');
            b.liveFrame.reset();const start=performance.now();b.render(u,0);await waitForRenderer(b,10000);times.push(performance.now()-start);
          }
          if(b.lastFrameSamples!==2)throw new Error('Calibration did not complete both full samples.');
          if(engine==='webgl'&&b.gl.getError()!==b.gl.NO_ERROR)throw new Error('WebGL calibration error');
          record.timesMs=times;record.medianMs=[...times].sort((a,b)=>a-b)[1];record.fullFrameBytesPerPixel=engine==='webgpu'||!b.specialized?16:48;
        }catch(error){record.error=error.message;}
      }
    }catch(error){selection.measurements.push({engine,path:variant,error:error.message});}
    finally{b?.destroy();}
  }
  const winner=chooseMeasurement(selection.measurements);
  selection.elapsedMs=performance.now()-began;
  selection.reason=winner?'Measured full-quality execution paths; no automatic quality change':'No reliable probe result; compatible full-quality fallback';
  return finish(winner?.engine||'webgl',winner?.path||'specialized',winner?.workSlices||1);
}
