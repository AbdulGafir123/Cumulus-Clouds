import RenderWorker from './render-worker.js?worker&inline';
import {LiveFrameState} from './live-frame.js';
import {sameRenderPlan} from './performance.js';

/** One GPU operation stream; UI input is coalesced into the next fresh pose. */
export class WorkerCloudRenderer {
  static supported(){return typeof Worker!=='undefined'&&typeof OffscreenCanvas!=='undefined'&&typeof HTMLCanvasElement!=='undefined'&&typeof HTMLCanvasElement.prototype.transferControlToOffscreen==='function';}
  static async create(canvas,assets,options){
    if(!this.supported())throw new Error('Offscreen rendering is unavailable.');
    const self=new WorkerCloudRenderer(canvas,options);
    try{
      canvas.width=options.plan.displayWidth;canvas.height=options.plan.displayHeight;
      const offscreen=canvas.transferControlToOffscreen();
      const {preference,path,plan,data,mobile}=options;
      const value=await self.request('init',{preference,path,plan,data,mobile,canvas:offscreen,assets},[offscreen],120000);
      if(self.lost||value.stats.lost)throw new Error('The offscreen graphics context was lost during initialization.');
      self.apply(value.stats);self.selection=value.selection;self.gpu=value.gpu;
      self.plan=self.size={...options.plan};self.busy=false;return self;
    }catch(error){self.closeImmediately();throw error;}
  }
  constructor(canvas,{onComplete,onLost,onProgress}){
    this.canvas=canvas;this.thread='worker';this.isWorker=true;this.busy=true;this.needsPresent=true;this.lost=false;this.hasPresented=false;
    this.onComplete=onComplete;this.snapshot=new LiveFrameState();this.clientReuses=0;this.pending=new Map();this.nextId=1;this.stats={};
    this.operationCount=0;this.planEpoch=0;
    this.worker=new RenderWorker({name:'Cumulus full-quality renderer'});
    this.fail=error=>{
      this.lost=true;this.failure ||=error;
      if(!this.closed&&!this.lossNotified){this.lossNotified=true;onLost?.(error.message);}
    };
    this.worker.onmessage=event=>{
      const m=event.data;
      if(m.type==='progress'){if(!this.closed)onProgress?.(m.text);return;}
      if(m.type==='lost'){this.fail(new Error(m.message));return;}
      const call=this.pending.get(m.id);if(!call)return;
      this.pending.delete(m.id);clearTimeout(call.timer);
      if(m.type==='error')call.reject(new Error(m.message));else call.resolve(m.value);
    };
    this.worker.onerror=event=>{
      event.preventDefault();const error=new Error(event.message||'Render worker failed.');
      for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.fail(error);
    };
  }
  request(type,fields={},transfer=[],timeout=120000){
    if(this.closed&&type!=='destroy')return Promise.reject(new Error('Renderer closed.'));
    const id=this.nextId++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Render worker request timed out: '+type));},timeout);
      this.pending.set(id,{resolve,reject,timer});
      try{this.worker.postMessage({id,type,...fields},transfer);}catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
    });
  }
  apply(stats){
    if(!stats)return;this.stats=stats;
    for(const key of ['kind','name','frame','completedFrames','liveFrames','lastFrameSamples','presentations','targetAllocations','planChanges','skyBakes','lightBakes','lastCpuMs','lastGpuMs','photoCycles','refined'])this[key]=stats[key];
  }
  track(type,fields={},transfer=[],after){
    this.operationCount++;this.busy=true;
    const operation=this.request(type,fields,transfer).then(value=>{
      this.apply(value.stats);after?.(value);return value;
    }).catch(error=>{this.fail(error);throw error;}).finally(()=>{
      this.operationCount--;
      if(this.operationCount===0&&this.pendingResize&&!this.closed&&!this.lost){
        const fields=this.pendingResize;this.pendingResize=null;this.track('resize',fields);
      }
      this.busy=this.operationCount>0;
      if(!this.closed)this.onComplete?.();
    });
    // render/resize intentionally have synchronous submission APIs. Errors are
    // still available to waitForIdle, and notified once through onLost.
    operation.catch(()=>{});this.operation=operation;return operation;
  }
  get snapshotReuses(){return (this.stats.snapshotReuses||0)+this.clientReuses;}
  poll(){return !this.closed&&!this.busy&&!this.lost;}
  async waitForIdle(){while(this.operationCount>0){const operation=this.operation;await operation;}if(this.failure)throw this.failure;}
  resize(width,height,plan){
    if(this.plan&&sameRenderPlan(this.plan,plan)&&this.plan.displayWidth===plan.displayWidth&&this.plan.displayHeight===plan.displayHeight)return;
    this.plan=this.size={...plan};this.planEpoch++;this.hasPresented=false;this.snapshot.reset();this.needsPresent=true;
    const fields={width,height,plan};
    if(this.operationCount>0)this.pendingResize=fields;else this.track('resize',fields);
  }
  render(data,historyWeight,capture=false){
    if(this.failure)throw this.failure;
    if(!this.poll())return false;
    if(!capture&&this.snapshot.same(data)&&!this.needsPresent){this.clientReuses++;return 'reused';}
    const snapshot=new Float32Array(data),epoch=this.planEpoch;
    this.snapshot.data.set(data);this.snapshot.valid=true;
    const needsPresent=this.needsPresent;this.needsPresent=false;
    this.track('frame',{data:snapshot,needsPresent},[snapshot.buffer],()=>{if(epoch===this.planEpoch)this.hasPresented=true;});
    return true;
  }
  async inspect(options={}){await this.waitForIdle();return this.request('inspect',{options});}
  async capture(data){
    await this.waitForIdle();const snapshot=data?new Float32Array(data):undefined;
    return (await this.track('capture',{data:snapshot},snapshot?[snapshot.buffer]:[])).blob;
  }
  closeImmediately(){
    this.closed=true;this.pendingResize=null;this.worker.terminate();
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('Renderer closed.'));}this.pending.clear();
  }
  destroy(){
    if(this.closed)return;
    if(this.lost){this.closeImmediately();return;}
    this.closed=true;this.request('destroy',{},[],30000).catch(()=>{}).finally(()=>this.closeImmediately());
  }
}
