import {cloudAtlasLayout} from './cloud-scene.js';
import {GPUWorkBudget} from './work-scheduler.js';
import {analyzeShape} from './volume-bounds.js';
import * as THREE from 'three';
import { glslVertex, glslCloud, glslLightBake, glslTemporal, glslLiveResolve, glslCopy, wgslCloud, wgslLightBake, wgslPost } from './shaders.js';
import { glslSkyBake, wgslSkyBake } from './atmosphere-shaders.js';
import { createRenderPlan, qualities } from './performance.js';
import { Refinement, LightingCacheState } from './refinement.js';
import { LiveFrameState } from './live-frame.js';
import {createVolumePasses,traceVolumePasses,disposeVolumePasses} from './volume-passes.js';
import {expandNoiseRGB} from './volume-payload.js';
import {cameraInsideAnyCloudBox} from './shadow-kernel.js';
export { qualities };
const UNIFORM_COUNT = 16;
const SKY_WIDTH = 256, SKY_HEIGHT = 128;

function resolution(width, height, quality) {
  return typeof quality === 'object' ? quality : createRenderPlan(width, height, quality);
}
function baseSize(plan) {
  const scale = Math.min(.58, Math.sqrt(110000 / (plan.width * plan.height)));
  return [Math.max(2, Math.round(plan.width * scale)), Math.max(2, Math.round(plan.height * scale))];
}
function baseData(data, set, out) {
  out.set(data);out[0]=set.width;out[1]=set.height;
  out[35]=36;out[38]=1;out[39]=.018;return out;
}

function noisePlanes(assets){
  if(assets.noisePlanes)return assets.noisePlanes;
  const n=(assets.size||128)**3,gb=new Uint8Array(n*2),b=new Uint8Array(n);
  for(let i=0;i<n;i++){gb[i*2]=assets.noise[i*4+1];gb[i*2+1]=b[i]=assets.noise[i*4+2];}
  return assets.noisePlanes={gb,b};
}

export class WebGLCloudRenderer {
  constructor(canvas, assets, options={}) {
    this.bounds=assets.bounds||analyzeShape(assets.shape,assets.size||128);
    this.canvas=canvas;this.kind='webgl';this.name='WebGL 2';this.frame=0;
    this.renderer=new THREE.WebGLRenderer({ canvas, antialias:false, alpha:false, depth:false,
      stencil:false, powerPreference:'default', preserveDrawingBuffer:false });
    this.renderer.outputColorSpace=THREE.LinearSRGBColorSpace;
    this.renderer.toneMapping=THREE.NoToneMapping;this.renderer.autoClear=false;
    const gl=this.renderer.getContext();
    if(!gl || typeof gl.texImage3D!=='function') throw new Error('WebGL 2 is required for 3-D volumes.');
    this.gl=gl;this.timerExtension=gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.floatTargets=!!gl.getExtension('EXT_color_buffer_float');
    this.specialized=options.optimized!==false&&options.specialized!==false&&this.floatTargets;
    this.compactNear=options.optimized!==false&&options.compactNear!==false;
    this.nearShadowPolicy=this.compactNear?'compact-exterior-original-interior':'original';
    this.packedNoise=options.optimized!==false&&options.packedNoise!==false;
    this.fused=options.optimized!==false&&options.fused!==false;
    this.busy=false;this.completedFrames=0;this.lastGpuMs=0;this.lastCpuMs=0;
    this.uniforms=Array.from({length:UNIFORM_COUNT},()=>new THREE.Vector4());
    this.work=new GPUWorkBudget();this.fastPool=new Map();this.needsPresent=true;this.presentations=0;this.skyBakes=0;this.lightBakes=0;this.lastTileCount=0;this.photoUpdatedAt=0;this.photoDrift=0;
    this.refinement=new Refinement();this.cache=new LightingCacheState();this.fallbackData=new Float32Array(64);
    this.liveFrame=new LiveFrameState();this.liveFrames=0;this.lastFrameSamples=0;this.snapshotReuses=0;this.targetAllocations=0;this.planChanges=0;
    const volume=(data,format,repeat)=>{
      const n=assets.size||128,t=new THREE.Data3DTexture(data,n,n,n);
      t.format=format;t.type=THREE.UnsignedByteType;t.minFilter=t.magFilter=THREE.LinearFilter;
      t.wrapS=t.wrapT=t.wrapR=repeat?THREE.RepeatWrapping:THREE.ClampToEdgeWrapping;
      t.unpackAlignment=1;t.generateMipmaps=false;t.needsUpdate=true;return t;
    };
    this.noise=volume(assets.noise,THREE.RGBAFormat,true);
    this.shape=volume(assets.shape,assets.shape.length/(assets.size||128)**3===2?THREE.RGFormat:THREE.RedFormat,false);
    if(this.packedNoise){const planes=noisePlanes(assets);this.fineNoise=volume(planes.gb,THREE.RGFormat,true);this.microNoise=volume(planes.b,THREE.RedFormat,true);}
    const material=(fragmentShader,uniforms)=>new THREE.RawShaderMaterial({
      vertexShader:`precision highp float;\n${glslVertex}`,fragmentShader,uniforms,
      glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
    });
    this.skyTarget=this.makeTarget(SKY_WIDTH,SKY_HEIGHT,false);
    // Fixed six-probe lighting in both kernels. This bound is never adapted.
    const common={u:{value:this.uniforms},nearTapCount:{value:6},noiseTex:{value:this.noise},shapeTex:{value:this.shape},fineNoiseTex:{value:this.fineNoise||this.noise},microNoiseTex:{value:this.microNoise||this.noise}};
    this.cloudMaterial=material(glslCloud,{...common,skyTex:{value:this.skyTarget.texture},lightTex:{value:null}});
    this.compactCloudMaterial=this.compactNear?material(glslCloud,this.cloudMaterial.uniforms):null;
    this.backgroundMaterial=material(glslCloud,{...common,skyTex:{value:this.skyTarget.texture},lightTex:{value:null}});
    this.cloudMaterial.defines={PACKED_NOISE:this.packedNoise?1:0,COMPACT_NEAR_SHADOW:0};
    if(this.compactCloudMaterial)this.compactCloudMaterial.defines={...this.cloudMaterial.defines,MAX_VIEW_STEPS:768,COMPACT_NEAR_SHADOW:1};
    this.backgroundMaterial.defines={MAX_VIEW_STEPS:768,SKY_ONLY:1,PACKED_NOISE:this.packedNoise?1:0};
    this.lightMaterial=material(glslLightBake,common);this.lightMaterial.defines={PACKED_NOISE:this.packedNoise?1:0};
    this.skyMaterial=material(glslSkyBake,{u:{value:this.uniforms}});
    this.temporalMaterial=material(glslTemporal,{currentTex:{value:null},historyTex:{value:null},
      texel:{value:new THREE.Vector2()},weight:{value:0}});
    this.copyMaterial=material(glslCopy,{sourceTex:{value:null}});
    this.liveResolveMaterial=material(glslLiveResolve,{currentTex:{value:null},historyTex:{value:null},texel:{value:new THREE.Vector2()},weight:{value:.5},halfTarget:{value:this.floatTargets?1:0}});
    this.workSlices=Math.max(1,Math.min(8,Math.floor(options.workSlices||1)));
    this.cloudMaterial.userData.sliceWork=true;this.lightMaterial.userData.sliceWork=true;
    if(this.compactCloudMaterial)this.compactCloudMaterial.userData.sliceWork=true;
    this.scene=new THREE.Scene();this.quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.cloudMaterial);
    this.quad.frustumCulled=false;this.scene.add(this.quad);this.camera=new THREE.Camera();
    this.targets=[];this.historyIndex=0;
  }
  makeTarget(width,height,byte=true) {
    return new THREE.WebGLRenderTarget(width,height,{
      type:this.floatTargets&&!byte?THREE.HalfFloatType:THREE.UnsignedByteType,
      format:THREE.RGBAFormat,minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,
      depthBuffer:false,stencilBuffer:false,generateMipmaps:false,
    });
  }
  ensureSet(key,width,height,byte) {
    const id=width+'x'+height+':'+byte,livePair=key==='liveTargetSet'&&this.fused,count=livePair?2:3;
    let set=key==='fast'?this.fastPool.get(id):this[key];
    if(!set||set.width!==width||set.height!==height||set.byte!==byte) {
      if(key!=='fast')set?.targets.forEach(t=>t.dispose());
      set={width,height,byte,isLivePair:livePair,targets:Array.from({length:count},()=>this.makeTarget(width,height,byte)),historyIndex:0,frames:0,source:null};
      this.targetAllocations+=count;
    }
    if(key==='fast') {
      this.fastPool.delete(id);this.fastPool.set(id,set);
      if(this.fastPool.size>3) {const oldest=this.fastPool.keys().next().value;this.fastPool.get(oldest).targets.forEach(t=>t.dispose());this.fastPool.delete(oldest);}
    }
    this[key]=set;return set;
  }
  resize(width,height,quality) {
    const wasPhoto=this.plan?.progressive,oldPhoto=this.photo;
    this.planChanges++;
    this.size=this.plan=resolution(width,height,quality);
    const p=this.plan,maxSteps=768; // Covers 4x skin sampling at every quality, without relinking on each gesture.
    if(this.cloudMaterial.defines?.MAX_VIEW_STEPS!==maxSteps) {
      this.cloudMaterial.defines={...this.cloudMaterial.defines,MAX_VIEW_STEPS:maxSteps};this.cloudMaterial.needsUpdate=true;
    }
    if(this.canvas.width!==p.displayWidth||this.canvas.height!==p.displayHeight) {
      this.renderer.setSize(p.displayWidth,p.displayHeight,false);this.needsPresent=true;
    }
    if(!p.progressive)this.work.interrupt();
    if(p.live) {
      this.active=this.ensureSet('liveTargetSet',p.width,p.height,false);
      this.active.frames=0;this.liveFrame.reset();this.refinement.reset();
    } else if(p.progressive) {
      if(!wasPhoto){this.work.batch=Math.min(2,this.work.batch);this.work.spare=0;}
      this.active=this.ensureSet('photo',p.width,p.height,false);
      const retain=wasPhoto&&oldPhoto===this.photo&&!!this.photo.source;
      this.active.historyIndex=0;this.active.frames=0;
      if(!retain) this.active.source=null;
      this.refinement.reset(p);this.refinement.visible=retain;
    } else {
      this.active=this.ensureSet('fast',p.width,p.height,!!p.lowBandwidth);
      this.active.frames=0;this.refinement.reset();
    }
    this.targets=this.active.targets;this.historyIndex=0;this.frame=0;
    if(p.live&&this.specialized)createVolumePasses(this,p.width,p.height);
    if(p.live&&!this.specialized&&!this.nearKernelsPrepared){
      // Compile both layouts before any gesture can enter/leave a cloud box.
      const old=this.quad.material;
      for(const m of [this.cloudMaterial,this.compactCloudMaterial].filter(Boolean)){this.quad.material=m;this.renderer.compile(this.scene,this.camera);}
      this.quad.material=old;this.nearKernelsPrepared=true;
    }
  }
  get refined() { return this.plan?.live?!!this.active?.source:!this.plan?.progressive||this.refinement.refined; }
  get photoCycles() { return this.plan?.live?this.lastFrameSamples:this.refinement.cycles; }
  poll() {
    if(!this.fence) return true;
    const gl=this.gl,status=gl.clientWaitSync(this.fence,0,0);
    if(status===gl.TIMEOUT_EXPIRED) return false;
    gl.deleteSync(this.fence);this.fence=null;this.busy=false;
    this.lastGpuMs=performance.now()-this.submittedAt;
    if(this.timerQuery) {
      const ext=this.timerExtension;
      if(gl.getQueryParameter(this.timerQuery,gl.QUERY_RESULT_AVAILABLE)&&!gl.getParameter(ext.GPU_DISJOINT_EXT))
        this.lastGpuMs=gl.getQueryParameter(this.timerQuery,gl.QUERY_RESULT)/1e6;
      gl.deleteQuery(this.timerQuery);this.timerQuery=null;
    }
    this.completedFrames++;
    this.work.completed(this.lastGpuMs,this.submission);
    if(this.submission?.published) {this.photoUpdatedAt=performance.now();this.photoDrift=this.submission.drift;}
    return true;
  }
  async waitForIdle() {
    if(this.poll()) return;
    await new Promise(resolve=>{
      const check=()=>this.poll()?resolve():requestAnimationFrame(check);requestAnimationFrame(check);
    });
  }
  draw(target,material,rect=null) {
    const r=this.renderer;this.quad.material=material;r.setRenderTarget(target);
    if(material.userData.sliceWork&&this.workSlices>1){
      // Exact scissor subdivisions of the ORIGINAL full-screen geometry.
      // Small draws provide D3D11 primitive-preemption opportunities. All
      // pixels, intervals and both samples finish before one presentation.
      const width=target?target.width:this.canvas.width,height=target?target.height:this.canvas.height;
      const x=rect?rect[0]:0,y=rect?rect[1]:0,w=rect?rect[2]:width,h=rect?rect[3]:height,n=this.workSlices;
      r.setScissorTest(true);
      for(let row=0;row<n;row++)for(let col=0;col<n;col++){
        const x0=x+Math.floor(w*col/n),x1=x+Math.floor(w*(col+1)/n),y0=y+Math.floor(h*row/n),y1=y+Math.floor(h*(row+1)/n);
        if(x1>x0&&y1>y0){r.setScissor(x0,y0,x1-x0,y1-y0);r.render(this.scene,this.camera);}
      }
    }else{
      r.setScissorTest(!!rect);if(rect)r.setScissor(rect[0],rect[1],rect[2],rect[3]);r.render(this.scene,this.camera);
    }
    r.setScissorTest(false);
  }
  bake(data,now) {
    for(let i=0;i<UNIFORM_COUNT;i++) this.uniforms[i].fromArray(data,i*4);
    const n=Math.round(data[48]);
    if(n!==this.lightGrid) {
      this.lightTarget?.dispose();this.lightGrid=n;
      const atlas=cloudAtlasLayout(n);
      this.lightTarget=this.makeTarget(atlas.width,atlas.height,true);
      this.cloudMaterial.uniforms.lightTex.value=this.lightTarget.texture;
      this.backgroundMaterial.uniforms.lightTex.value=this.lightTarget.texture;
      this.cache.invalidateLight();
    }
    // A short camera gesture does not need repeated atmospheric integration.
    // Refresh at rest, or immediately if there is no valid cached sky yet.
    if((this.plan.live||!this.plan.moving||!this.cache.sky)&&this.cache.skyChanged(data,now)) {this.draw(this.skyTarget,this.skyMaterial);this.skyBakes++;}
    if(this.cache.lightChanged(data,now)) {this.draw(this.lightTarget,this.lightMaterial);this.lightBakes++;}
  }
  temporal(set,weight) {
    const [current,h0,h1]=set.targets;
    const history=set.historyIndex?h1:h0,destination=set.historyIndex?h0:h1;
    const u=this.temporalMaterial.uniforms;
    u.currentTex.value=current.texture;u.historyTex.value=history.texture;
    u.texel.value.set(1/set.width,1/set.height);u.weight.value=set.frames?weight:0;
    this.draw(destination,this.temporalMaterial);
    set.source=destination.texture;set.historyIndex=1-set.historyIndex;set.frames++;
    this.historyIndex=set.historyIndex;
  }
  copy(texture) {
    if(texture.isLivePair){const u=this.liveResolveMaterial.uniforms;u.currentTex.value=texture.targets[1].texture;u.historyTex.value=texture.targets[0].texture;u.texel.value.set(1/texture.width,1/texture.height);this.draw(null,this.liveResolveMaterial);}
    else {this.copyMaterial.uniforms.sourceTex.value=texture;this.draw(null,this.copyMaterial);}
    this.needsPresent=false;this.presentations++;
  }
  renderLive(data,capture=false) {
    const started=performance.now(),gl=this.gl,p=this.plan,set=this.active;
    const unchanged=set.source&&(capture||this.liveFrame.same(data));
    if(unchanged&&!this.needsPresent&&!capture){this.snapshotReuses++;return 'reused';}
    if(this.timerExtension){this.timerQuery=gl.createQuery();gl.beginQuery(this.timerExtension.TIME_ELAPSED_EXT,this.timerQuery);}
    if(unchanged) {this.snapshotReuses++;this.copy(set.source);}
    else {
      const work=this.liveFrame.begin(data,p.width,p.height);
      this.bake(work,started);set.frames=0;set.historyIndex=0;
      const split=this.specialized&&this.liveFrame.hasClouds&&this.volumePasses.order.prepare(work,p.width,p.height);
      if(this.specialized&&!split)this.volumePasses.fallbacks++;
      const cloudMaterial=this.compactNear&&!cameraInsideAnyCloudBox(work)?this.compactCloudMaterial:this.cloudMaterial;
      this.lastNearKernel=split?'per-domain':cloudMaterial===this.compactCloudMaterial?'compact':'original';
      // Compile the cheap sky-only program during initial loading as well,
      // not on the first later gesture that turns away from the cloud.
      if(!this.livePrepared){this.draw(set.targets[0],this.backgroundMaterial);this.livePrepared=true;}
      for(let sample=0;sample<2;sample++) {
        work[3]=sample;for(let i=0;i<UNIFORM_COUNT;i++)this.uniforms[i].fromArray(work,i*4);
        const target=set.targets[this.fused?sample:0];
        if(split)traceVolumePasses(this,work,target);
        else {
          if(!this.liveFrame.fullView)this.draw(target,this.backgroundMaterial);
          if(this.liveFrame.hasClouds)this.draw(target,cloudMaterial,this.liveFrame.fullView?null:this.liveFrame.rect);
        }
        if(!this.fused)this.temporal(set,sample?.5:0);
      }
      // Present only a complete two-sample frame, never a draft/tile/old view.
      if(this.fused){set.source=set;set.frames=2;}
      this.copy(set.source);this.liveFrames++;this.lastFrameSamples=2;
      this.photoUpdatedAt=started;this.photoDrift=data[26];
    }
    this.lastTileCount=0;this.submission={started,tiles:0,photo:false,mobile:p.mobile,published:false};this.frame++;
    if(this.timerQuery)gl.endQuery(this.timerExtension.TIME_ELAPSED_EXT);
    this.lastCpuMs=performance.now()-started;this.submittedAt=performance.now();
    this.fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);this.busy=!!this.fence;gl.flush();return true;
  }
  render(data,historyWeight,capture=false) {
    if(!this.poll()) return false;
    if(data.length!==64) throw new Error('Cloud uniforms must contain 16 vec4s.');
    if(this.plan.live)return this.renderLive(data,capture);
    const started=performance.now(),gl=this.gl,p=this.plan;
    const beforeBakes=this.skyBakes+this.lightBakes,firstImage=this.refinement.cycles<1;
    let tiles=0,published=false;
    if(this.timerExtension) {this.timerQuery=gl.createQuery();gl.beginQuery(this.timerExtension.TIME_ELAPSED_EXT,this.timerQuery);}
    const captured=capture&&p.progressive?(this.refinement.visible?this.photo.source:this.fast?.source):null;
    if(captured) this.copy(captured);
    else {
      let work=data,base=false,newCycle=false;
      if(p.progressive) {
        if(!this.fast?.source) {const [w,h]=baseSize(p);work=baseData(data,this.ensureSet('fast',w,h,true),this.fallbackData);base=true;}
        else {newCycle=!this.refinement.tile;work=this.refinement.begin(data);}
      }
      this.bake(work,started);
      if(!p.progressive||base) {
        const set=base?this.fast:this.active;
        this.draw(set.targets[0],this.cloudMaterial);this.temporal(set,historyWeight);this.copy(set.source);
      } else {
        // The background is cheap and exact. Only projected support tiles need
        // the volume integrator; a conservative box includes every cloud ray.
        if(newCycle&&this.refinement.background) this.draw(this.photo.targets[0],this.backgroundMaterial);
        const count=Math.min(this.work.batch,16);
        for(let i=0;i<count;i++) {
          if(i)this.refinement.begin(data);
          this.draw(this.photo.targets[0],this.cloudMaterial,this.refinement.rect);tiles++;
          if(this.refinement.advance()) {
            this.temporal(this.photo,Math.min(.72,(this.refinement.cycles-1)/this.refinement.cycles));
            this.copy(this.photo.source);published=true;break;
          }
        }
        // FBO-only work leaves the browser's last presented canvas intact.
        // No full-frame copy or compositor invalidation for unfinished tiles.
        if(!published&&this.needsPresent) this.copy(this.refinement.visible?this.photo.source:this.fast.source);
      }
    }
    this.lastTileCount=tiles;
    this.submission={started,tiles,photo:p.progressive,mobile:p.mobile,firstImage,published,
      drift:this.refinement.data[26],cacheHeavy:this.skyBakes+this.lightBakes!==beforeBakes};
    this.frame++;
    if(this.timerQuery)gl.endQuery(this.timerExtension.TIME_ELAPSED_EXT);
    this.lastCpuMs=performance.now()-started;this.submittedAt=performance.now();
    this.fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);this.busy=!!this.fence;gl.flush();return true;
  }
  destroy() {
    disposeVolumePasses(this);
    if(this.fence) this.gl.deleteSync(this.fence);
    if(this.timerQuery) this.gl.deleteQuery(this.timerQuery);
    for(const set of this.fastPool.values())set.targets.forEach(t=>t.dispose());this.fastPool.clear();
    this.photo?.targets.forEach(t=>t.dispose());this.liveTargetSet?.targets.forEach(t=>t.dispose());
    this.skyTarget.dispose();this.lightTarget?.dispose();this.noise.dispose();this.shape.dispose();this.fineNoise?.dispose();this.microNoise?.dispose();
    for(const m of [this.cloudMaterial,this.compactCloudMaterial,this.backgroundMaterial,this.lightMaterial,this.skyMaterial,this.temporalMaterial,this.liveResolveMaterial,this.copyMaterial]) m?.dispose();
    this.quad.geometry.dispose();this.renderer.dispose();this.renderer.forceContextLoss();
  }
}

export class WebGPUCloudRenderer {
  static async create(canvas,assets,onLost,allowSoftware=true,options={}) {
    if(!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
    const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
    if(!adapter) throw new Error('No WebGPU adapter was found.');
    if(!allowSoftware&&(adapter.info?.isFallbackAdapter||/swiftshader|llvmpipe|software/i.test(adapter.info?.architecture||'')))
      throw new Error('Automatic mode prefers WebGL 2 over a software-only WebGPU adapter.');
    const device=await adapter.requestDevice(),self=new WebGPUCloudRenderer();
    self.packedNoise=options.optimized!==false&&options.packedNoise!==false;
    self.fused=options.optimized!==false&&options.fused!==false;
    self.bounds=assets.bounds||analyzeShape(assets.shape,assets.size||128);
    self.gpuIdentity={api:'WebGPU',renderer:adapter.info?.description||adapter.info?.architecture||'Adapter information unavailable',vendor:adapter.info?.vendor||'',software:!!adapter.info?.isFallbackAdapter||/swiftshader|llvmpipe|software/i.test([adapter.info?.architecture,adapter.info?.description].join(' '))};
    self.canvas=canvas;self.device=device;self.kind='webgpu';self.name='WebGPU';self.frame=0;self.historyIndex=0;self.targets=[];
    self.completedFrames=0;self.lastGpuMs=0;self.lastCpuMs=0;self.busy=false;
    self.postData=new Float32Array(4);self.fallbackData=new Float32Array(64);
    self.work=new GPUWorkBudget();self.fastPool=new Map();self.needsPresent=true;self.presentations=0;self.skyBakes=0;self.lightBakes=0;self.lastTileCount=0;self.photoUpdatedAt=0;self.photoDrift=0;
    self.refinement=new Refinement();self.cache=new LightingCacheState();
    self.liveFrame=new LiveFrameState();self.liveFrames=0;self.lastFrameSamples=0;self.snapshotReuses=0;self.targetAllocations=0;self.planChanges=0;
    self.context=canvas.getContext('webgpu');
    if(!self.context) {device.destroy();throw new Error('Could not create a WebGPU canvas.');}
    self.format=navigator.gpu.getPreferredCanvasFormat();
    self.context.configure({device,format:self.format,alphaMode:'opaque',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
    self.intentionalDestroy=false;
    device.lost.then(info=>{if(!self.intentionalDestroy){console.error('WebGPU device lost:',info.reason,info.message);self.lost=true;onLost?.(info.message);}});
    device.addEventListener('uncapturederror',e=>console.error('WebGPU:',e.error));
    device.pushErrorScope('validation');let scopeOpen=true;
    try {
      const n=assets.size||128;
      const volume=(bytes,format,channels)=>{
        const tex=device.createTexture({label:`${format} cloud volume`,dimension:'3d',size:[n,n,n],format,
          usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
        device.queue.writeTexture({texture:tex},bytes,{bytesPerRow:n*channels,rowsPerImage:n},[n,n,n]);return tex;
      };
      self.noise=volume(assets.noise,'rgba8unorm',4);self.shape=volume(assets.shape,assets.shape.length/n**3===2?'rg8unorm':'r8unorm',assets.shape.length/n**3);
      if(self.packedNoise){const planes=noisePlanes(assets);self.fineNoise=volume(planes.gb,'rg8unorm',2);self.microNoise=volume(planes.b,'r8unorm',1);}
      self.noiseSampler=device.createSampler({minFilter:'linear',magFilter:'linear',addressModeU:'repeat',addressModeV:'repeat',addressModeW:'repeat'});
      self.linearSampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
      self.uniformBuffer=device.createBuffer({size:UNIFORM_COUNT*16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      self.postBuffer=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      self.liveUniformBuffers=Array.from({length:2},()=>device.createBuffer({size:UNIFORM_COUNT*16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}));
      self.livePostBuffers=Array.from({length:2},()=>device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}));
      const module=async(label,code)=>{
        const m=device.createShaderModule({label,code});const info=await m.getCompilationInfo();
        const errors=info.messages.filter(m=>m.type==='error');
        if(errors.length) throw new Error(errors.map(m=>`${label} ${m.lineNum}: ${m.message}`).join('\n'));return m;
      };
      const pipeline=async(label,m,format,layout='auto',constants={})=>device.createRenderPipelineAsync({label,layout,
        vertex:{module:m,entryPoint:'vs'},fragment:{module:m,entryPoint:'fs',constants,targets:[{format}]},primitive:{topology:'triangle-list'}});
      const cloudModule=await module('Volumetric cumulus / WGSL',wgslCloud);
      const cloudEntries=[
        {binding:0,visibility:GPUShaderStage.FRAGMENT,buffer:{type:'uniform',minBindingSize:256}},
        {binding:1,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float',viewDimension:'3d'}},
        {binding:2,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float',viewDimension:'3d'}},
        {binding:3,visibility:GPUShaderStage.FRAGMENT,sampler:{type:'filtering'}},
        {binding:4,visibility:GPUShaderStage.FRAGMENT,sampler:{type:'filtering'}},
        {binding:5,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float'}},
        {binding:6,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float'}},
        {binding:7,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float',viewDimension:'3d'}},
        {binding:8,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float',viewDimension:'3d'}},
      ];
      self.cloudLayout=device.createBindGroupLayout({entries:cloudEntries});
      self.lightLayout=device.createBindGroupLayout({entries:cloudEntries.filter(e=>e.binding<5||e.binding>6)});
      const cloudLayout=device.createPipelineLayout({bindGroupLayouts:[self.cloudLayout]});
      const cloudPipeline=sky=>device.createRenderPipelineAsync({label:sky?'Exact background':'Cloud radiative transfer',layout:cloudLayout,
        vertex:{module:cloudModule,entryPoint:'vs'},fragment:{module:cloudModule,entryPoint:'fs',constants:{SKY_ONLY:sky,PACKED_NOISE:self.packedNoise},targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}});
      [self.cloudPipeline,self.backgroundPipeline]=await Promise.all([cloudPipeline(false),cloudPipeline(true)]);
      self.skyPipeline=await pipeline('Curved-Earth atmospheric scattering',await module('Atmosphere / WGSL',wgslSkyBake),'rgba16float');
      self.lightPipeline=await pipeline('Directional optical-depth cache',await module('Cloud lighting / WGSL',wgslLightBake),'rgba8unorm',device.createPipelineLayout({bindGroupLayouts:[self.lightLayout]}),{PACKED_NOISE:self.packedNoise});
      self.volumeEntries=[{binding:0,resource:{buffer:self.uniformBuffer}},
        {binding:1,resource:self.noise.createView()},{binding:2,resource:self.shape.createView()},
        {binding:3,resource:self.noiseSampler},{binding:4,resource:self.linearSampler},
        {binding:7,resource:(self.fineNoise||self.noise).createView()},{binding:8,resource:(self.microNoise||self.noise).createView()}];
      self.lightBindGroup=device.createBindGroup({layout:self.lightPipeline.getBindGroupLayout(0),entries:self.volumeEntries});
      self.skyBindGroup=device.createBindGroup({layout:self.skyPipeline.getBindGroupLayout(0),entries:[self.volumeEntries[0]]});
      self.skyTarget=self.makeTarget(SKY_WIDTH,SKY_HEIGHT,'rgba16float');self.skyView=self.skyTarget.createView();
      const postModule=await module('Temporal reconstruction / WGSL',wgslPost);
      self.postLayout=device.createBindGroupLayout({entries:[
        {binding:0,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float'}},
        {binding:1,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float'}},
        {binding:2,visibility:GPUShaderStage.FRAGMENT,sampler:{type:'filtering'}},
        {binding:3,visibility:GPUShaderStage.FRAGMENT,buffer:{type:'uniform'}},
      ]});
      const postLayout=device.createPipelineLayout({bindGroupLayouts:[self.postLayout]});
      self.temporalPipeline=await device.createRenderPipelineAsync({layout:postLayout,vertex:{module:postModule,entryPoint:'vs'},
        fragment:{module:postModule,entryPoint:'temporal',targets:[{format:'rgba16float'}]},primitive:{topology:'triangle-list'}});
      self.liveResolvePipeline=await device.createRenderPipelineAsync({layout:postLayout,vertex:{module:postModule,entryPoint:'vs'},fragment:{module:postModule,entryPoint:'resolveLive',targets:[{format:self.format}]},primitive:{topology:'triangle-list'}});
      self.copyPipeline=await device.createRenderPipelineAsync({layout:postLayout,vertex:{module:postModule,entryPoint:'vs'},
        fragment:{module:postModule,entryPoint:'copy',targets:[{format:self.format}]},primitive:{topology:'triangle-list'}});
      const validation=await device.popErrorScope();scopeOpen=false;if(validation) throw new Error(validation.message);
      return self;
    } catch(error) {
      if(scopeOpen) await device.popErrorScope().catch(()=>{});
      self.intentionalDestroy=true;device.destroy();throw error;
    }
  }
  makeTarget(width,height,format='rgba16float') {
    return this.device.createTexture({size:[width,height],format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  }
  postGroup(current,history,buffer=this.postBuffer) {
    return this.device.createBindGroup({layout:this.postLayout,entries:[
      {binding:0,resource:current.createView()},{binding:1,resource:history.createView()},
      {binding:2,resource:this.linearSampler},{binding:3,resource:{buffer}},
    ]});
  }
  ensureSet(key,width,height) {
    const id=width+'x'+height,livePair=key==='liveTargetSet'&&this.fused;
    let set=key==='fast'?this.fastPool.get(id):this[key];
    if(!set||set.width!==width||set.height!==height) {
      if(key!=='fast')set?.targets.forEach(t=>t.destroy());
      const targets=Array.from({length:livePair?2:3},()=>this.makeTarget(width,height));
      this.targetAllocations+=targets.length;
      if(livePair){
        set={width,height,targets,views:targets.map(t=>t.createView()),historyIndex:0,frames:0,source:null};
        set.liveSource={isLivePair:true,group:this.postGroup(targets[1],targets[0],this.livePostBuffers[1])};
        this[key]=set;return set;
      }
      const [current,h0,h1]=targets;
      set={width,height,targets,views:targets.map(t=>t.createView()),historyIndex:0,frames:0,source:null,
        temporalGroups:[this.postGroup(current,h0),this.postGroup(current,h1)],
        copyGroups:[this.postGroup(h1,current),this.postGroup(h0,current)],
        liveTemporalGroups:[this.postGroup(current,h0,this.livePostBuffers[0]),this.postGroup(current,h1,this.livePostBuffers[1])]};
    }
    if(key==='fast') {
      this.fastPool.delete(id);this.fastPool.set(id,set);
      if(this.fastPool.size>3) {const oldest=this.fastPool.keys().next().value;this.fastPool.get(oldest).targets.forEach(t=>t.destroy());this.fastPool.delete(oldest);}
    }
    this[key]=set;return set;
  }
  resize(width,height,quality) {
    const wasPhoto=this.plan?.progressive,oldPhoto=this.photo;
    this.planChanges++;
    this.size=this.plan=resolution(width,height,quality);const p=this.plan;
    if(this.canvas.width!==p.displayWidth) {this.canvas.width=p.displayWidth;this.needsPresent=true;}
    if(this.canvas.height!==p.displayHeight) {this.canvas.height=p.displayHeight;this.needsPresent=true;}
    if(!p.progressive)this.work.interrupt();
    this.active=p.live?this.ensureSet('liveTargetSet',p.width,p.height):p.progressive?this.ensureSet('photo',p.width,p.height):this.ensureSet('fast',p.width,p.height);
    if(p.live)this.liveFrame.reset();
    this.active.frames=0;
    if(p.progressive) {
      if(!wasPhoto){this.work.batch=Math.min(2,this.work.batch);this.work.spare=0;}
      const retain=wasPhoto&&oldPhoto===this.photo&&!!this.photo.source;
      if(!retain) this.active.source=null;
      this.active.historyIndex=0;this.refinement.reset(p,true);this.refinement.visible=retain;
    }
    else this.refinement.reset();
    this.targets=this.active.targets;this.views=this.active.views;this.historyIndex=0;this.frame=0;
  }
  get refined() { return this.plan?.live?!!this.active?.source:!this.plan?.progressive||this.refinement.refined; }
  get photoCycles() { return this.plan?.live?this.lastFrameSamples:this.refinement.cycles; }
  poll() { return !this.busy&&!this.lost; }
  async waitForIdle() { await this.device.queue.onSubmittedWorkDone(); }
  pass(encoder,view,pipeline,bindGroup,rect=null) {
    const p=encoder.beginRenderPass({colorAttachments:[{view,loadOp:rect?'load':'clear',clearValue:{r:0,g:0,b:0,a:1},storeOp:'store'}]});
    p.setPipeline(pipeline);p.setBindGroup(0,bindGroup);
    if(rect) p.setScissorRect(rect[0],rect[1],rect[2],rect[3]);
    p.draw(3);p.end();
  }
  bake(encoder,data,now) {
    const n=Math.round(data[48]);
    if(n!==this.lightGrid) {
      this.lightTarget?.destroy();this.lightGrid=n;
      const atlas=cloudAtlasLayout(n);
      this.lightTarget=this.makeTarget(atlas.width,atlas.height,'rgba8unorm');this.lightView=this.lightTarget.createView();
      this.cloudBindGroup=this.device.createBindGroup({layout:this.cloudLayout,entries:[
        ...this.volumeEntries,{binding:5,resource:this.skyView},{binding:6,resource:this.lightView}]});
      this.liveCloudGroups=this.liveUniformBuffers.map(buffer=>this.device.createBindGroup({layout:this.cloudLayout,entries:[
        {binding:0,resource:{buffer}},...this.volumeEntries.slice(1),{binding:5,resource:this.skyView},{binding:6,resource:this.lightView}]}));
      this.cache.invalidateLight();
    }
    if((this.plan.live||!this.plan.moving||!this.cache.sky)&&this.cache.skyChanged(data,now)) {this.pass(encoder,this.skyView,this.skyPipeline,this.skyBindGroup);this.skyBakes++;}
    if(this.cache.lightChanged(data,now)) {this.pass(encoder,this.lightView,this.lightPipeline,this.lightBindGroup);this.lightBakes++;}
  }
  temporal(encoder,set,weight) {
    this.postData[0]=1/set.width;this.postData[1]=1/set.height;this.postData[2]=set.frames?weight:0;
    this.device.queue.writeBuffer(this.postBuffer,0,this.postData);
    this.pass(encoder,set.views[set.historyIndex?1:2],this.temporalPipeline,set.temporalGroups[set.historyIndex]);
    set.source=set.copyGroups[set.historyIndex];set.historyIndex=1-set.historyIndex;set.frames++;
    this.historyIndex=set.historyIndex;
  }
  copy(encoder,source) {
    this.pass(encoder,this.context.getCurrentTexture().createView(),source.isLivePair?this.liveResolvePipeline:this.copyPipeline,source.isLivePair?source.group:source);
    this.needsPresent=false;this.presentations++;
  }
  renderLive(data,capture=false) {
    const started=performance.now(),d=this.device,p=this.plan,set=this.active;
    const unchanged=set.source&&(capture||this.liveFrame.same(data));
    if(unchanged&&!this.needsPresent&&!capture){this.snapshotReuses++;return 'reused';}
    const encoder=d.createCommandEncoder({label:'Complete full-quality live 3-D frame'});
    if(unchanged){this.snapshotReuses++;this.copy(encoder,set.source);}
    else {
      const work=this.liveFrame.begin(data,p.width,p.height,true);
      d.queue.writeBuffer(this.uniformBuffer,0,work);this.bake(encoder,work,started);
      for(let sample=0;sample<2;sample++) {
        work[3]=sample;d.queue.writeBuffer(this.liveUniformBuffers[sample],0,work);
        const group=this.liveCloudGroups[sample];
        const view=set.views[this.fused?sample:0];
        if(!this.liveFrame.fullView)this.pass(encoder,view,this.backgroundPipeline,group);
        if(this.liveFrame.hasClouds)this.pass(encoder,view,this.cloudPipeline,group,this.liveFrame.fullView?null:this.liveFrame.rect);
        this.postData[0]=1/set.width;this.postData[1]=1/set.height;this.postData[2]=sample?.5:0;
        d.queue.writeBuffer(this.livePostBuffers[sample],0,this.postData);
        if(!this.fused)this.pass(encoder,set.views[sample?1:2],this.temporalPipeline,set.liveTemporalGroups[sample]);
      }
      set.frames=2;set.historyIndex=0;set.source=this.fused?set.liveSource:set.copyGroups[1];
      this.copy(encoder,set.source);this.liveFrames++;this.lastFrameSamples=2;
      this.photoUpdatedAt=started;this.photoDrift=data[26];
    }
    this.lastTileCount=0;this.submission={started,tiles:0,photo:false,mobile:p.mobile,published:false};
    d.queue.submit([encoder.finish()]);this.frame++;this.busy=true;this.lastCpuMs=performance.now()-started;this.submittedAt=started;
    d.queue.onSubmittedWorkDone().then(()=>{this.lastGpuMs=performance.now()-started;this.completedFrames++;this.busy=false;}).catch(()=>{this.busy=false;this.lost=true;});
    return true;
  }
  render(data,historyWeight,capture=false) {
    if(this.busy||this.lost) return false;
    if(data.length!==64) throw new Error('Cloud uniforms must contain 16 vec4s.');
    if(this.plan.live)return this.renderLive(data,capture);
    const started=performance.now(),d=this.device,p=this.plan;
    const beforeBakes=this.skyBakes+this.lightBakes,firstImage=this.refinement.cycles<1;
    let tiles=0,published=false;
    const encoder=d.createCommandEncoder({label:p.progressive?'Cumulus photographic work batch':'Cumulus interactive frame'});
    const captured=capture&&p.progressive?(this.refinement.visible?this.photo.source:this.fast?.source):null;
    if(captured)this.copy(encoder,captured);
    else {
      let work=data,base=false,newCycle=false;
      if(p.progressive) {
        if(!this.fast?.source) {const [w,h]=baseSize(p);work=baseData(data,this.ensureSet('fast',w,h),this.fallbackData);base=true;}
        else {newCycle=!this.refinement.tile;work=this.refinement.begin(data);}
      }
      d.queue.writeBuffer(this.uniformBuffer,0,work);
      this.bake(encoder,work,started);
      if(!p.progressive||base) {
        const set=base?this.fast:this.active;
        this.pass(encoder,set.views[0],this.cloudPipeline,this.cloudBindGroup);this.temporal(encoder,set,historyWeight);this.copy(encoder,set.source);
      } else {
        if(newCycle&&this.refinement.background)this.pass(encoder,this.photo.views[0],this.backgroundPipeline,this.cloudBindGroup);
        const count=Math.min(this.work.batch,16);
        for(let i=0;i<count;i++) {
          if(i)this.refinement.begin(data);
          this.pass(encoder,this.photo.views[0],this.cloudPipeline,this.cloudBindGroup,this.refinement.rect);tiles++;
          if(this.refinement.advance()) {
            this.temporal(encoder,this.photo,Math.min(.72,(this.refinement.cycles-1)/this.refinement.cycles));
            this.copy(encoder,this.photo.source);published=true;break;
          }
        }
        // No swapchain texture is acquired until there is an image to show.
        if(!published&&this.needsPresent)this.copy(encoder,this.refinement.visible?this.photo.source:this.fast.source);
      }
    }
    this.lastTileCount=tiles;
    const submission={started,tiles,photo:p.progressive,mobile:p.mobile,firstImage,published,
      drift:this.refinement.data[26],cacheHeavy:this.skyBakes+this.lightBakes!==beforeBakes};
    this.submission=submission;d.queue.submit([encoder.finish()]);this.frame++;this.busy=true;
    this.lastCpuMs=performance.now()-started;this.submittedAt=started;
    d.queue.onSubmittedWorkDone().then(()=>{
      this.lastGpuMs=performance.now()-started;this.completedFrames++;this.busy=false;this.work.completed(this.lastGpuMs,submission);
      if(submission.published){this.photoUpdatedAt=performance.now();this.photoDrift=submission.drift;}
    }).catch(()=>{this.busy=false;this.lost=true;});return true;
  }
  destroy() {
    this.intentionalDestroy=true;
    for(const set of this.fastPool.values())set.targets.forEach(t=>t.destroy());this.fastPool.clear();
    this.photo?.targets.forEach(t=>t.destroy());this.liveTargetSet?.targets.forEach(t=>t.destroy());
    this.skyTarget?.destroy();this.lightTarget?.destroy();this.noise?.destroy();this.shape?.destroy();this.fineNoise?.destroy();this.microNoise?.destroy();
    this.uniformBuffer?.destroy();this.postBuffer?.destroy();
    this.liveUniformBuffers?.forEach(b=>b.destroy());this.livePostBuffers?.forEach(b=>b.destroy());this.context?.unconfigure();this.device?.destroy();
  }
}
export async function loadVolumes(onProgress = () => {}, requestedSize = 128) {
  const SIZE = [64,96,128].includes(requestedSize) ? requestedSize : 128;
  if (globalThis.__CUMULUS_VOLUMES__) {
    const decode = encoded => {
      const text = atob(encoded);
      const result = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) result[i] = text.charCodeAt(i);
      return result;
    };
    const size = globalThis.__CUMULUS_VOLUMES__.size || 128;
    let noise = decode(globalThis.__CUMULUS_VOLUMES__.noise);
    if(globalThis.__CUMULUS_VOLUMES__.noiseChannels===3){
      if(noise.length!==size**3*3)throw new Error('Incomplete RGB noise payload.');
      noise=expandNoiseRGB(noise);
    }
    onProgress(.8);
    const shape = decode(globalThis.__CUMULUS_VOLUMES__.shape);
    delete globalThis.__CUMULUS_VOLUMES__;
    onProgress(1);
    return { noise, shape, size, bounds:analyzeShape(shape,size) };
  }
  let loaded = 0;
  const load = async (name, expected) => {
    const response = await fetch(`/volumes/${name}-${SIZE}.bin`);
    if (!response.ok) throw new Error(`Could not load the ${name} volume.`);
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); length += value.length; loaded += value.length;
      onProgress(Math.min(loaded / (SIZE ** 3 * 5), 1));
    }
    const data = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    if (data.byteLength !== expected) throw new Error(`Incomplete ${name} volume. Please reload.`);
    return data;
  };
  const [noise, shape] = await Promise.all([
    load('noise', SIZE ** 3 * 4), load('shape', SIZE ** 3 * 2),
  ]);
  return { noise, shape, size: SIZE, bounds:analyzeShape(shape,SIZE) };
}

