import {selectFullQualityBackend,waitForRenderer,gpuIdentity} from './backend-selection.js';

import {RendererInspection} from './renderer-inspection.js';
let backend,lastData,closing=false,inspection,lastFullFrame;
let chain=Promise.resolve();
const stats=()=>({...inspection.snapshot(),thread:'worker',lastFullFrame});
async function handle(message){
  const {id,type}=message;
  if(type==='init'){
    const {canvas,assets,preference,path,plan,data,mobile}=message;
    canvas.addEventListener('webglcontextlost',()=>{if(!closing)postMessage({type:'lost',message:'WebGL context lost'});});
    backend=await selectFullQualityBackend({canvas,assets,preference,path,plan,data,mobile,
      createProbeCanvas:(w,h)=>new OffscreenCanvas(w,h),
      onLost:message=>{if(!closing)postMessage({type:'lost',message});},
      onProgress:text=>postMessage({type:'progress',text})});
    inspection=new RendererInspection(backend);lastData=new Float32Array(data);
    return {stats:stats(),selection:backend.selection,gpu:gpuIdentity(backend)};
  }
  if(!backend)throw new Error('Renderer is not initialized.');
  if(type==='frame'){
    await waitForRenderer(backend);lastData=new Float32Array(message.data);
    if(message.needsPresent)backend.needsPresent=true;
    const began=performance.now(),result=backend.render(lastData,0);await waitForRenderer(backend);
    if(result!=='reused'&&result!==false)lastFullFrame={completedWallMs:performance.now()-began,cpuSubmissionMs:backend.lastCpuMs,reportedGpuMs:backend.lastGpuMs,width:backend.canvas.width,height:backend.canvas.height,steps:backend.plan.steps,detail:backend.plan.detail,samples:backend.lastFrameSamples,workSlices:backend.workSlices||1};
    return {result,stats:stats()};
  }
  if(type==='resize'){
    await waitForRenderer(backend);backend.resize(message.width,message.height,message.plan);return {stats:stats()};
  }
  if(type==='inspect')return {...await inspection.inspect(message.options),lastFullFrame};
  if(type==='capture'){
    await waitForRenderer(backend);if(message.data)lastData=new Float32Array(message.data);backend.render(lastData,0,true);
    const blob=await backend.canvas.convertToBlob({type:'image/png'});await waitForRenderer(backend);
    return {blob,stats:stats()};
  }
  if(type==='destroy'){closing=true;await waitForRenderer(backend);backend.destroy();backend=null;return {destroyed:true};}
  if(type==='heartbeat')return {time:performance.now()};
  throw new Error('Unknown renderer request: '+type);
}
onmessage=event=>{
  const message=event.data;
  // One serialized GPU job. No frames or resize/capture operations race with
  // the two samples of an immutable snapshot. The UI sends no old-pose queue.
  chain=chain.then(async()=>{
    try{
      const value=await handle(message),transfer=value?.pixels?[value.pixels.buffer]:[];
      postMessage({id:message.id,type:'result',value},transfer);
    }catch(error){postMessage({id:message.id,type:'error',message:error?.message||String(error),stack:error?.stack});}
  });
};
