import {gpuIdentity,waitForRenderer} from './backend-selection.js';
// Reports actual renderer objects. A worker proxy never pretends to expose a
// synchronous GL context or fabricates target/program identities on the UI.
export class RendererInspection {
  constructor(backend){this.b=backend;this.ids=new WeakMap();this.nextId=1;this.mark=null;}
  objectId(o){if(!o)return null;if(!this.ids.has(o))this.ids.set(o,this.nextId++);return this.ids.get(o);}
  targets(){return [...(this.b.active?.targets||[]),...(this.b.volumePasses?.targets||[])];}
  snapshot(){
    const b=this.b;
    return {kind:b.kind,name:b.name,frame:b.frame,completedFrames:b.completedFrames,
      liveFrames:b.liveFrames,lastFrameSamples:b.lastFrameSamples,snapshotReuses:b.snapshotReuses,presentations:b.presentations,
      targetAllocations:b.targetAllocations,planChanges:b.planChanges,skyBakes:b.skyBakes,lightBakes:b.lightBakes,
      lastCpuMs:b.lastCpuMs,lastGpuMs:b.lastGpuMs,photoCycles:b.photoCycles,refined:b.refined,
      needsPresent:b.needsPresent,lost:!!b.lost,width:b.canvas.width,height:b.canvas.height,
      volumeSize:b.noise?.image?.width||b.noise?.width,shapeSize:b.shape?.image?.width||b.shape?.width,
      lightAtlas:b.lightTarget?[b.lightTarget.width,b.lightTarget.height]:null,rendererMemory:b.renderer?{...b.renderer.info.memory}:null,
      activeTargetIds:(b.active?.targets||[]).map(t=>this.objectId(t)),scratchTargetIds:(b.volumePasses?.targets||[]).map(t=>this.objectId(t)),
      programs:b.renderer?.info.programs?.map(p=>p.id)||[],batch:b.work.batch,tiles:b.refinement.count,fastBuffers:b.fastPool.size,
      specialized:!!b.specialized,workSlices:b.workSlices||1,nearShadowPolicy:b.nearShadowPolicy||'native-original',
      lastNearKernel:b.lastNearKernel||null,nearKernelFlags:b.lastNearKernel==='per-domain'&&b.volumePasses?.kernelFlags?Array.from(b.volumePasses.kernelFlags):null};
  }
  async inspect(options={}){
    const b=this.b;await waitForRenderer(b);
    const current=this.targets();if(options.markResources)this.mark=current.slice();
    const report={...this.snapshot(),gpu:gpuIdentity(b),selection:b.selection,
      resourceObjectsUnchanged:this.mark?current.length===this.mark.length&&current.every((t,i)=>t===this.mark[i]):null,
      contextAttributes:b.kind==='webgl'?b.gl.getContextAttributes():null,glError:b.kind==='webgl'?b.gl.getError():null};
    if(options.readPixels){
      if(b.kind!=='webgl')throw new Error('Raw worker readback uses WebGL; native has its separate offscreen texture fixture.');
      b.render(b.liveFrame.data,0,true);
      const pixels=new Uint8Array(b.canvas.width*b.canvas.height*4);
      b.gl.readPixels(0,0,b.canvas.width,b.canvas.height,b.gl.RGBA,b.gl.UNSIGNED_BYTE,pixels);
      await waitForRenderer(b);report.pixels=pixels;report.glError=b.gl.getError();
    }
    return report;
  }
}
