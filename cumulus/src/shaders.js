import {glslScene,wgslScene,glslBakeScene,wgslBakeScene,glslAtlasSample,wgslAtlasSample,glslVolumeMain,wgslVolumeMain,glslIntegrateCloud} from './scene-shaders.js';
// Both graphics APIs integrate the same actual 3-D participating medium.
// Cached atmospheric scattering and a directional optical-depth volume leave
// the ray marcher free to resolve small condensation structures.
export const glslVertex = `
in vec3 position;
out vec2 vUv;
void main() { vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }
`;
const glslDensity = `
float hash12(vec2 p) {
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
vec4 fineNoise(vec3 p) {
#if PACKED_NOISE
  vec2 v=texture(fineNoiseTex,p).rg;return vec4(0.,v.x,v.y,0.);
#else
  return texture(noiseTex,p);
#endif
}
vec4 microNoise(vec3 p) {
#if PACKED_NOISE
  return vec4(0.,0.,texture(microNoiseTex,p).r,0.);
#else
  return texture(noiseTex,p);
#endif
}
vec3 fieldPosition(vec3 p) {
  vec2 xz=vec2(u[11].x*p.x+u[11].y*p.z,-u[11].y*p.x+u[11].x*p.z);
  return vec3(xz.x,(p.y-.19)*u[11].z+.19,xz.y);
}
float densityFromField(vec3 p,vec3 q,float sdf,bool detail,float variant) {
  vec3 drift=vec3(u[6].z*.0022,-u[6].z*.0005,u[6].z*.0007);
  vec3 seedOffset=u[10].xyz+vec3(variant*.171,variant*.314,variant*.271);
  vec3 np=q*.18+seedOffset+drift;
  float gust=0.;
  if(variant<.5&&u[7].w>0.&&u[7].w<7.) {
    vec3 delta=p-u[7].xyz;float radius=.4+u[7].w*.42;
    gust=exp(-dot(delta,delta)/(radius*radius))*sin(u[7].w*2.3)*exp(-u[7].w*.6);
    np+=delta*gust*.3;
  }
  vec4 n=texture(noiseTex,np);
  // Macrostructure belongs to the connected 3-D updraft, not to oversized
  // noise. Compact, dense growing caps have a sharp but non-solid boundary.
  float cap=smoothstep(2.8,5.0,q.y);
  float d=sdf+(n.r-.5)*mix(.58,.38,cap)+(n.g-.5)*.10+(u[6].x-.5)*.16;
  if(d<=0.) return 0.;
  float edge=1.-smoothstep(.02,.34,d);
  if(detail && d<.42) {
    vec4 f=fineNoise(q*.68+seedOffset*1.71+drift*.7);
    d-=(1.-(f.g*.75+f.b*.25))*mix(.18,.18,cap)*edge;
    if(u[9].z>1.5) {
      vec4 micro=microNoise(q*1.83+seedOffset*2.11+drift*.48);
      d-=(1.-micro.b)*mix(.041,.027,cap)*(1.-smoothstep(0.,.23,d));
    }
  } else if(!detail) d-=.075*edge;
  d-=gust*.20;d=min(d,(p.y-.19)*1.65);
  float skin=1.-exp(-max(d,0.)*mix(5.,8.,cap));
  return skin*mix(.42,1.42,u[6].x)*mix(.86,1.03,n.r)*smoothstep(.19+.045*n.b,.37+.045*n.b,p.y);
}
float cloudDensity(vec3 p,bool detail) {
  if(p.y<=.19) return 0.;
  vec3 q=fieldPosition(p);
  vec3 st=(q-vec3(-5.6,-.8,-4.2))/vec3(11.2,6.8,8.4);
  if(any(lessThan(st,vec3(.001))) || any(greaterThan(st,vec3(.999)))) return 0.;
  float sdf=texture(shapeTex,st).r*5.-2.;
  if(sdf<-.70) return 0.;
  return densityFromField(p,q,sdf,detail,0.);
}
float viewDensity(vec3 p,out float sdf) {
  sdf=-.70;
  if(p.y<=.19) return 0.;
  vec3 q=fieldPosition(p);
  vec3 st=(q-vec3(-5.6,-.8,-4.2))/vec3(11.2,6.8,8.4);
  if(any(lessThan(st,vec3(.001))) || any(greaterThan(st,vec3(.999)))) return 0.;
  sdf=texture(shapeTex,st).r*5.-2.;
  if(sdf<-.70) return 0.;
  return densityFromField(p,q,sdf,true,0.);
}
vec3 fieldDirection(vec3 d) {
  return vec3(u[11].x*d.x+u[11].y*d.z,d.y*u[11].z,-u[11].y*d.x+u[11].x*d.z);
}
vec2 hitSupport(vec3 origin,vec3 direction) {
  if(u[14].w<.5) return vec2(1.,-1.);
  vec3 a=(u[13].xyz-origin)/direction,b=(u[14].xyz-origin)/direction;
  vec3 lo=min(a,b),hi=max(a,b);
  return vec2(max(max(lo.x,lo.y),lo.z),min(min(hi.x,hi.y),hi.z));
}
vec2 hitBox(vec3 ro,vec3 rd) {
  vec3 a=(vec3(-5.8,-.1,-4.6)-ro)/rd;
  vec3 b=(vec3(5.8,7.2,4.6)-ro)/rd;
  vec3 lo=min(a,b),hi=max(a,b);
  return vec2(max(max(lo.x,lo.y),lo.z),min(min(hi.x,hi.y),hi.z));
}
`;
const glslHeader = `
precision highp float;
precision highp sampler3D;
precision highp sampler2D;
in vec2 vUv;
out vec4 outColor;
uniform vec4 u[16];
// Algorithmic bound: the renderer always sets SIX. Not a quality control.
uniform int nearTapCount;
uniform sampler3D noiseTex;
uniform sampler3D shapeTex;
uniform sampler3D fineNoiseTex;
uniform sampler3D microNoiseTex;
#ifndef PACKED_NOISE
#define PACKED_NOISE 0
#endif
#ifndef COMPACT_NEAR_SHADOW
#define COMPACT_NEAR_SHADOW 0
#endif
`;
export const glslLightBake = `${glslHeader}
${glslDensity}
${glslScene}
${glslBakeScene}`;
export const glslCloud = `${glslHeader}
#ifndef MAX_VIEW_STEPS
#define MAX_VIEW_STEPS 768
#endif
#ifndef SKY_ONLY
#define SKY_ONLY 0
#endif
uniform sampler2D skyTex;
uniform sampler2D lightTex;
${glslDensity}
${glslScene}
const float PI=3.14159265359;
float hg(float c,float g) { return (1.-g*g)/pow(max(1.+g*g-2.*g*c,.01),1.5); }
vec3 atmosphericSky(vec3 rd) {
  vec2 uv=vec2(atan(rd.z,rd.x)/(2.*PI)+.5,asin(clamp(rd.y,-1.,1.))/PI+.5);
  vec3 c=texture(skyTex,uv).rgb;
  return c/max(vec3(1.)-c,vec3(.004));
}
vec3 skyColor(vec3 rd) {
  vec3 col=atmosphericSky(rd)*mix(vec3(.68,.85,1.05),vec3(1.),u[8].y);
  float golden=max(u[8].x,(1.-smoothstep(.12,.65,u[5].y))*.78),storm=u[8].y;
  float sun=dot(rd,u[5].xyz);
  float disc=smoothstep(.999987,.999991,sun);
  vec3 sunColor=mix(vec3(20.,18.,14.),vec3(22.,11.,3.8),golden);
  col+=sunColor*disc*(1.-storm*.94);
  return col;
}
${glslAtlasSample}
vec3 filmic(vec3 x) { return clamp(x*(1.+x/9.)/(1.+x),0.,1.); }
${glslIntegrateCloud}
${glslVolumeMain}`;

const wgslHeader = `
struct Uniforms { v:array<vec4f,16> }
@group(0) @binding(0) var<uniform> u:Uniforms;
@group(0) @binding(1) var noiseTex:texture_3d<f32>;
@group(0) @binding(2) var shapeTex:texture_3d<f32>;
@group(0) @binding(7) var fineNoiseTex:texture_3d<f32>;
@group(0) @binding(8) var microNoiseTex:texture_3d<f32>;
override PACKED_NOISE:bool=false;
@group(0) @binding(3) var noiseSampler:sampler;
@group(0) @binding(4) var linearSampler:sampler;
struct VertexOut { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
@vertex fn vs(@builtin(vertex_index) i:u32)->VertexOut {
  let p=array<vec2f,3>(vec2f(-1.,-1.),vec2f(3.,-1.),vec2f(-1.,3.));
  var out:VertexOut;out.pos=vec4f(p[i],0.,1.);
  out.uv=p[i]*.5+.5;return out;
}
`;
const wgslDensity = `
fn hash12(p:vec2f)->f32 {
  var p3=fract(vec3f(p.x,p.y,p.x)*.1031);
  p3+=dot(p3,p3.yzx+vec3f(33.33));return fract((p3.x+p3.y)*p3.z);
}
fn noise(p:vec3f)->vec4f { return textureSampleLevel(noiseTex,noiseSampler,p,0.); }
fn fineNoise(p:vec3f)->vec4f {
  if(PACKED_NOISE){let v=textureSampleLevel(fineNoiseTex,noiseSampler,p,0.).rg;return vec4f(0.,v.x,v.y,0.);}
  return noise(p);
}
fn microNoise(p:vec3f)->vec4f {
  if(PACKED_NOISE){return vec4f(0.,0.,textureSampleLevel(microNoiseTex,noiseSampler,p,0.).r,0.);}
  return noise(p);
}
fn fieldPosition(p:vec3f)->vec3f {
  let xz=vec2f(u.v[11].x*p.x+u.v[11].y*p.z,-u.v[11].y*p.x+u.v[11].x*p.z);
  return vec3f(xz.x,(p.y-.19)*u.v[11].z+.19,xz.y);
}
fn densityFromField(p:vec3f,q:vec3f,sdf:f32,detail:bool,variant:f32)->f32 {
  let drift=vec3f(u.v[6].z*.0022,-u.v[6].z*.0005,u.v[6].z*.0007);
  let seedOffset=u.v[10].xyz+vec3f(variant*.171,variant*.314,variant*.271);
  var np=q*.18+seedOffset+drift;var gust=0.;
  if(variant<.5&&u.v[7].w>0.&&u.v[7].w<7.) {
    let delta=p-u.v[7].xyz;let radius=.4+u.v[7].w*.42;
    gust=exp(-dot(delta,delta)/(radius*radius))*sin(u.v[7].w*2.3)*exp(-u.v[7].w*.6);
    np+=delta*gust*.3;
  }
  let n=noise(np);
  let cap=smoothstep(2.8,5.0,q.y);
  var d=sdf+(n.r-.5)*mix(.58,.38,cap)+(n.g-.5)*.10+(u.v[6].x-.5)*.16;
  if(d<=0.) {return 0.;}
  let edge=1.-smoothstep(.02,.34,d);
  if(detail && d<.42) {
    let f=fineNoise(q*.68+seedOffset*1.71+drift*.7);
    d-=(1.-(f.g*.75+f.b*.25))*mix(.18,.18,cap)*edge;
    if(u.v[9].z>1.5) {
      let micro=microNoise(q*1.83+seedOffset*2.11+drift*.48);
      d-=(1.-micro.b)*mix(.041,.027,cap)*(1.-smoothstep(0.,.23,d));
    }
  } else if(!detail) {d-=.075*edge;}
  d-=gust*.20;d=min(d,(p.y-.19)*1.65);
  let skin=1.-exp(-max(d,0.)*mix(5.,8.,cap));
  return skin*mix(.42,1.42,u.v[6].x)*mix(.86,1.03,n.r)*smoothstep(.19+.045*n.b,.37+.045*n.b,p.y);
}
fn cloudDensity(p:vec3f,detail:bool)->f32 {
  if(p.y<=.19) { return 0.; }
  let q=fieldPosition(p);
  let st=(q-vec3f(-5.6,-.8,-4.2))/vec3f(11.2,6.8,8.4);
  if(any(st<vec3f(.001)) || any(st>vec3f(.999))) { return 0.; }
  let sdf=textureSampleLevel(shapeTex,linearSampler,st,0.).r*5.-2.;
  if(sdf<-.70) { return 0.; }
  return densityFromField(p,q,sdf,detail,0.);
}
fn viewDensity(p:vec3f)->vec2f {
  if(p.y<=.19) { return vec2f(0.,-.70); }
  let q=fieldPosition(p);
  let st=(q-vec3f(-5.6,-.8,-4.2))/vec3f(11.2,6.8,8.4);
  if(any(st<vec3f(.001)) || any(st>vec3f(.999))) { return vec2f(0.,-.70); }
  let sdf=textureSampleLevel(shapeTex,linearSampler,st,0.).r*5.-2.;
  if(sdf<-.70) { return vec2f(0.,sdf); }
  return vec2f(densityFromField(p,q,sdf,true,0.),sdf);
}
fn fieldDirection(d:vec3f)->vec3f {
  return vec3f(u.v[11].x*d.x+u.v[11].y*d.z,d.y*u.v[11].z,-u.v[11].y*d.x+u.v[11].x*d.z);
}
fn hitSupport(origin:vec3f,direction:vec3f)->vec2f {
  if(u.v[14].w<.5) { return vec2f(1.,-1.); }
  let a=(u.v[13].xyz-origin)/direction;let b=(u.v[14].xyz-origin)/direction;
  let lo=min(a,b);let hi=max(a,b);
  return vec2f(max(max(lo.x,lo.y),lo.z),min(min(hi.x,hi.y),hi.z));
}
fn hitBox(ro:vec3f,rd:vec3f)->vec2f {
  let a=(vec3f(-5.8,-.1,-4.6)-ro)/rd;
  let b=(vec3f(5.8,7.2,4.6)-ro)/rd;
  let lo=min(a,b);let hi=max(a,b);
  return vec2f(max(max(lo.x,lo.y),lo.z),min(min(hi.x,hi.y),hi.z));
}
`;
export const wgslLightBake = `${wgslHeader}
${wgslDensity}
${wgslScene}
${wgslBakeScene}`;
export const wgslCloud = `${wgslHeader}
override SKY_ONLY:bool=false;
@group(0) @binding(5) var skyTex:texture_2d<f32>;
@group(0) @binding(6) var lightTex:texture_2d<f32>;
${wgslDensity}
${wgslScene}
const PI:f32=3.14159265359;
fn hg(c:f32,g:f32)->f32 { return (1.-g*g)/pow(max(1.+g*g-2.*g*c,.01),1.5); }
fn atmosphericSky(rd:vec3f)->vec3f {
  let uv=vec2f(atan2(rd.z,rd.x)/(2.*PI)+.5,asin(clamp(rd.y,-1.,1.))/PI+.5);
  let c=textureSampleLevel(skyTex,linearSampler,uv,0.).rgb;
  return c/max(vec3f(1.)-c,vec3f(.004));
}
fn skyColor(rd:vec3f)->vec3f {
  var col=atmosphericSky(rd)*mix(vec3f(.68,.85,1.05),vec3f(1.),u.v[8].y);
  let golden=max(u.v[8].x,(1.-smoothstep(.12,.65,u.v[5].y))*.78);let storm=u.v[8].y;
  let sun=dot(rd,u.v[5].xyz);let disc=smoothstep(.999987,.999991,sun);
  let sunColor=mix(vec3f(20.,18.,14.),vec3f(22.,11.,3.8),golden);
  col+=sunColor*disc*(1.-storm*.94);return col;
}
${wgslAtlasSample}
fn filmic(x:vec3f)->vec3f { return clamp(x*(vec3f(1.)+x/9.)/(vec3f(1.)+x),vec3f(0.),vec3f(1.)); }
${wgslVolumeMain}`;
export const glslTemporal = `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D currentTex;
uniform sampler2D historyTex;
uniform vec2 texel;
uniform float weight;
void main() {
  vec3 current=texture(currentTex,vUv).rgb;
  vec3 lo=current, hi=current;
  vec3 a=texture(currentTex,vUv+vec2(texel.x,0.)).rgb;
  vec3 b=texture(currentTex,vUv-vec2(texel.x,0.)).rgb;
  vec3 c=texture(currentTex,vUv+vec2(0.,texel.y)).rgb;
  vec3 d=texture(currentTex,vUv-vec2(0.,texel.y)).rgb;
  lo=min(lo,min(min(a,b),min(c,d)))-.025;
  hi=max(hi,max(max(a,b),max(c,d)))+.025;
  vec3 history=clamp(texture(historyTex,vUv).rgb,lo,hi);
  outColor=vec4(mix(current,history,weight),1.);
}`;


// Same two-sample resolve, directly presented. Explicit half rounding preserves
// the old rgba16float resolve target without allocating/writing that target.
export const glslLiveResolve = glslTemporal
 .replace('uniform float weight;', 'uniform float weight;\nuniform float halfTarget;')
 .replace('outColor=vec4(mix(current,history,weight),1.);', `vec3 col=mix(current,history,weight);
  if(halfTarget>.5){col.rg=unpackHalf2x16(packHalf2x16(col.rg));col.b=unpackHalf2x16(packHalf2x16(vec2(col.b,1.))).x;}
  outColor=vec4(col,1.);`);

export const glslCopy = `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D sourceTex;
void main() { outColor=texture(sourceTex,vUv); }
`;

export const wgslPost = `
struct Post { data: vec4f }
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var historyTex: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;
@group(0) @binding(3) var<uniform> post: Post;
struct VertexOut { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
@vertex fn vs(@builtin(vertex_index) i:u32)->VertexOut {
  let p=array<vec2f,3>(vec2f(-1.,-1.),vec2f(3.,-1.),vec2f(-1.,3.));
  var out:VertexOut; out.pos=vec4f(p[i],0.,1.);
  out.uv=vec2f(p[i].x*.5+.5,.5-p[i].y*.5); return out;
}
fn resolveColor(in:VertexOut)->vec4f {
  let current=textureSampleLevel(currentTex,linearSampler,in.uv,0.).rgb;
  let tx=vec2f(post.data.x,0.); let ty=vec2f(0.,post.data.y);
  let a=textureSampleLevel(currentTex,linearSampler,in.uv+tx,0.).rgb;
  let b=textureSampleLevel(currentTex,linearSampler,in.uv-tx,0.).rgb;
  let c=textureSampleLevel(currentTex,linearSampler,in.uv+ty,0.).rgb;
  let d=textureSampleLevel(currentTex,linearSampler,in.uv-ty,0.).rgb;
  let lo=min(current,min(min(a,b),min(c,d)))-.025;
  let hi=max(current,max(max(a,b),max(c,d)))+.025;
  let history=clamp(textureSampleLevel(historyTex,linearSampler,in.uv,0.).rgb,lo,hi);
  return vec4f(mix(current,history,post.data.z),1.);
}
@fragment fn temporal(in:VertexOut)->@location(0) vec4f { return resolveColor(in); }
@fragment fn resolveLive(in:VertexOut)->@location(0) vec4f {
  let c=resolveColor(in).rgb;let rg=unpack2x16float(pack2x16float(c.rg));let b=unpack2x16float(pack2x16float(vec2f(c.b,1.))).x;
  return vec4f(rg,b,1.);
}
@fragment fn copy(in:VertexOut)->@location(0) vec4f {
  return textureSampleLevel(currentTex,linearSampler,in.uv,0.);
}`;
