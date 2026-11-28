import * as THREE from 'three';
import {glslCloud,glslVertex} from './shaders.js';
import {glslVolumeMain,glslRayLighting} from './scene-shaders.js';
import {VolumeOrder} from './volume-order.js';
import {cameraInsideCloudBox} from './shadow-kernel.js';
const ray=`
  vec2 uv=vUv*2.-1.;
  vec2 jitter=vec2(hash12(vec2(u[0].w,4.73)),hash12(vec2(u[0].w,8.31)))-.5;
  uv+=jitter/u[0].xy;
  vec3 rd=normalize(u[4].xyz+(uv.x*u[9].x*u[4].w)*u[2].xyz+(uv.y*u[4].w)*u[3].xyz);
  vec3 ro=u[1].xyz,sky=skyColor(rd);
`;
const volumeMain=`
uniform highp sampler2D previousTex;
void main(){
 ${ray}
 vec4 previous=texelFetch(previousTex,ivec2(gl_FragCoord.xy),0);
 vec3 accumulated=previous.rgb;float transmittance=previous.a;
 if(transmittance>=u[9].w&&float(SINGLE_CLOUD)<=u[15].w+.01){
  int id=SINGLE_CLOUD;
  vec3 origin=cloudLocal(ro,id),direction=cloudVector(rd,id);
  vec2 box=hitBox(origin,direction),domain=u[13].w>.5?hitSupport(fieldPosition(origin),fieldDirection(direction)):box;
  float nearest=max(max(box.x,domain.x),0.),rayEnd=min(box.y,domain.y);
  if(rayEnd>nearest){
   ${glslRayLighting}
   integrateCloud(id,nearest,rayEnd,ro,rd,sky,phase,warmth,sunColor,skyTint,accumulated,transmittance);
  }
 }
 outColor=vec4(accumulated,transmittance);
}`;
const finishMain=`
uniform highp sampler2D previousTex;
void main(){
 ${ray}
 vec4 value=texelFetch(previousTex,ivec2(gl_FragCoord.xy),0);
 vec3 col=filmic((sky*value.a+value.rgb)*u[10].w);
 col=pow(max(col,vec3(0.)),vec3(1./2.2));
 col+=(hash12(gl_FragCoord.xy+u[0].w)-.5)/255.;
 outColor=vec4(col,1.);
}`;
const copyAccum=`
precision highp float;
precision highp sampler2D;
uniform sampler2D sourceTex;
out vec4 outColor;
void main(){outColor=texelFetch(sourceTex,ivec2(gl_FragCoord.xy),0);}
`;
export function createVolumePasses(b,width,height){
 const make=(fragmentShader,uniforms,defines={})=>new THREE.RawShaderMaterial({vertexShader:`precision highp float;\n${glslVertex}`,fragmentShader,uniforms,defines,glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false});
 const p=b.volumePasses||{order:new VolumeOrder(),frames:0,fallbacks:0,savedColor:new THREE.Color()};
 if(!p.materials){
  const code=glslCloud.replace(glslVolumeMain,()=>volumeMain);
  p.materials=Array.from({length:7},(_,id)=>make(code,{...b.cloudMaterial.uniforms,previousTex:{value:null}},{...b.cloudMaterial.defines,MAX_VIEW_STEPS:768,SINGLE_CLOUD:id}));
  p.compactMaterials=b.compactNear?Array.from({length:7},(_,id)=>make(code,{...b.cloudMaterial.uniforms,previousTex:{value:null}},{...b.cloudMaterial.defines,MAX_VIEW_STEPS:768,SINGLE_CLOUD:id,COMPACT_NEAR_SHADOW:1})):[];
  p.kernelFlags=new Int8Array(7);
  for(const material of [...p.materials,...p.compactMaterials])material.userData.sliceWork=true;
  p.finish=make(glslCloud.replace(glslVolumeMain,()=>finishMain),{...b.cloudMaterial.uniforms,previousTex:{value:null}},{MAX_VIEW_STEPS:768});
  p.copy=make(copyAccum,{sourceTex:{value:null}});
 }
 let allocated=false;
 if(p.width!==width||p.height!==height){
  p.targets?.forEach(t=>t.dispose());p.width=width;p.height=height;
  p.targets=Array.from({length:2},()=>new THREE.WebGLRenderTarget(width,height,{type:THREE.FloatType,format:THREE.RGBAFormat,minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter,depthBuffer:false,stencilBuffer:false,generateMipmaps:false}));
  b.targetAllocations+=2;allocated=true;
 }
 // EXT_color_buffer_float alone does not guarantee an allocation succeeds.
 // Check both F32 attachments once per resize; retain full-quality original
 // rendering if this particular device cannot provide the scratch storage.
 b.volumePasses=p;
 if(allocated){
  let complete=true;
  for(const target of p.targets){b.renderer.setRenderTarget(target);if(b.gl.checkFramebufferStatus(b.gl.FRAMEBUFFER)!==b.gl.FRAMEBUFFER_COMPLETE)complete=false;}
  b.renderer.setRenderTarget(null);
  if(!complete){disposeVolumePasses(b);b.volumePasses=null;b.specialized=false;b.specializationFallback='Float32 scratch framebuffer unavailable';return null;}
 }
 if(!p.warmed){
  const old=b.quad.material;b.renderer.setRenderTarget(p.targets[0]);
  for(const material of [...p.materials,...p.compactMaterials,p.finish,p.copy,b.cloudMaterial,b.compactCloudMaterial,b.liveResolveMaterial].filter(Boolean)){b.quad.material=material;b.renderer.compile(b.scene,b.camera);}
  b.quad.material=old;b.renderer.setRenderTarget(null);p.warmed=true;
 }
 b.volumePasses=p;return p;
}
export function traceVolumePasses(b,d,destination){
 const p=b.volumePasses,r=b.renderer;let previous=p.targets[0],current=p.targets[1],changed=null;
 const clearColor=r.getClearColor(p.savedColor),clearAlpha=r.getClearAlpha();
 r.setClearColor(0,1);r.setScissorTest(false);
 for(const target of p.targets){r.setRenderTarget(target);r.clear(true,false,false);}
 r.setClearColor(clearColor,clearAlpha);p.kernelFlags.fill(-1);
 for(let k=0;k<p.order.count;k++){
  const id=p.order.order[k],rect=p.order.rects[id];if(!rect[2]||!rect[3])continue;
  // Bring only the preceding pass's changed rectangle up to date. Every
  // accumulator remains float32: no lossy inter-volume half-float history.
  if(changed){p.copy.uniforms.sourceTex.value=previous.texture;b.draw(current,p.copy,changed);}
  const compact=b.compactNear&&!cameraInsideCloudBox(d,id),material=compact?p.compactMaterials[id]:p.materials[id];p.kernelFlags[id]=compact?1:0;material.uniforms.previousTex.value=previous.texture;
  b.draw(current,material,rect);const swap=previous;previous=current;current=swap;changed=rect;
 }
 p.finish.uniforms.previousTex.value=previous.texture;b.draw(destination,p.finish);p.frames++;
}
export function disposeVolumePasses(b){const p=b.volumePasses;if(!p)return;p.targets.forEach(t=>t.dispose());for(const m of [...p.materials,...p.compactMaterials,p.finish,p.copy])m.dispose();}
