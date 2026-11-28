// A cached, curved-Earth single-scattering atmosphere, evaluated only when
// the sun / haze / observing altitude changes. Distances here are kilometres.
export const glslSkyBake = `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform vec4 u[16];
const float PI=3.14159265359;
const float R=6360.;
vec2 sphere(vec3 o,vec3 d,float radius) {
  float b=dot(o,d),h=b*b-dot(o,o)+radius*radius;
  if(h<0.) return vec2(-1.);
  float s=sqrt(h); return vec2(-b-s,-b+s);
}
vec3 air(vec3 p) {
  float h=max(length(p)-R,0.);
  return vec3(exp(-h/8.),exp(-h/1.2),max(0.,1.-abs(h-25.)/15.));
}
vec3 atmosphere(vec3 rd) {
  vec3 ro=vec3(0.,R+clamp(u[1].w*.001,.1,10.),0.);
  vec3 sun=u[5].xyz;
  vec3 betaR=vec3(.0058,.0135,.0331);
  vec3 betaM=vec3(.014)*(.35+u[12].w*.12);
  vec3 betaO=vec3(.00065,.001881,.000085);
  float end=sphere(ro,rd,R+100.).y;
  float ground=sphere(ro,rd,R+.001).x;
  bool hitsGround=ground>0. && ground<end;
  if(hitsGround) end=ground;
  vec3 depth=vec3(0.),color=vec3(0.);
  float mu=dot(rd,sun),g=.78;
  float phaseR=3./(16.*PI)*(1.+mu*mu);
  float phaseM=3./(8.*PI)*((1.-g*g)*(1.+mu*mu))/((2.+g*g)*pow(max(1.+g*g-2.*g*mu,.001),1.5));
  float previous=0.;
  for(int i=0;i<14;i++) {
    float f=float(i+1)/14.;
    float next=end*f*f;
    float ds=next-previous;
    vec3 p=ro+rd*(previous+ds*.5);
    vec3 density=air(p);
    vec3 local=density*ds;
    float sunEnd=sphere(p,sun,R+100.).y;
    vec3 sunDepth=vec3(0.);
    float sp=0.;
    for(int j=0;j<6;j++) {
      float sf=float(j+1)/6.;
      float sn=sunEnd*sf*sf;
      sunDepth+=air(p+sun*(sp+(sn-sp)*.5))*(sn-sp);
      sp=sn;
    }
    vec3 optical=depth+local*.5+sunDepth;
    vec3 transmission=exp(-betaR*optical.x-betaM*1.11*optical.y-betaO*optical.z);
    color+=transmission*(betaR*density.x*phaseR+betaM*density.y*phaseM)*ds;
    depth+=local; previous=next;
  }
  color*=22.;
  color*=vec3(.82,1.,1.20);
  if(hitsGround) {
    vec3 t=exp(-betaR*depth.x-betaM*1.11*depth.y-betaO*depth.z);
    vec3 deck=mix(vec3(.62,.70,.82),vec3(.73,.55,.37),u[8].x*.65);
    color+=t*deck*(.45+.55*max(sun.y,0.));
  }
  color=mix(color,color*.56+vec3(.14,.17,.20),u[8].y*.70);
  return color;
}
void main() {
  float az=(vUv.x-.5)*2.*PI,el=(vUv.y-.5)*PI;
  vec3 rd=vec3(cos(el)*cos(az),sin(el),cos(el)*sin(az));
  vec3 c=atmosphere(rd);
  outColor=vec4(c/(vec3(1.)+c),1.);
}`;

export const wgslBakeVertex = `
struct VertexOut { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
@vertex fn vs(@builtin(vertex_index) i:u32)->VertexOut {
  let p=array<vec2f,3>(vec2f(-1.,-1.),vec2f(3.,-1.),vec2f(-1.,3.));
  var out:VertexOut;out.pos=vec4f(p[i],0.,1.);
  out.uv=vec2f(p[i].x*.5+.5,.5-p[i].y*.5);return out;
}`;
export const wgslSkyBake = `
struct Uniforms { v:array<vec4f,16> }
@group(0) @binding(0) var<uniform> u:Uniforms;
${wgslBakeVertex}
const PI:f32=3.14159265359;
const R:f32=6360.;
fn sphere(o:vec3f,d:vec3f,radius:f32)->vec2f {
  let b=dot(o,d);let h=b*b-dot(o,o)+radius*radius;
  if(h<0.) { return vec2f(-1.); }
  let s=sqrt(h);return vec2f(-b-s,-b+s);
}
fn air(p:vec3f)->vec3f {
  let h=max(length(p)-R,0.);
  return vec3f(exp(-h/8.),exp(-h/1.2),max(0.,1.-abs(h-25.)/15.));
}
fn atmosphere(rd:vec3f)->vec3f {
  let ro=vec3f(0.,R+clamp(u.v[1].w*.001,.1,10.),0.);
  let sun=u.v[5].xyz;
  let betaR=vec3f(.0058,.0135,.0331);
  let betaM=vec3f(.014)*(.35+u.v[12].w*.12);
  let betaO=vec3f(.00065,.001881,.000085);
  var end=sphere(ro,rd,R+100.).y;
  let ground=sphere(ro,rd,R+.001).x;
  let hitsGround=ground>0. && ground<end;
  if(hitsGround) { end=ground; }
  var depth=vec3f(0.);var color=vec3f(0.);
  let mu=dot(rd,sun);let g=.78;
  let phaseR=3./(16.*PI)*(1.+mu*mu);
  let phaseM=3./(8.*PI)*((1.-g*g)*(1.+mu*mu))/((2.+g*g)*pow(max(1.+g*g-2.*g*mu,.001),1.5));
  var previous=0.;
  for(var i=0;i<14;i++) {
    let f=f32(i+1)/14.;let next=end*f*f;let ds=next-previous;
    let p=ro+rd*(previous+ds*.5);let density=air(p);let local=density*ds;
    let sunEnd=sphere(p,sun,R+100.).y;
    var sunDepth=vec3f(0.);var sp=0.;
    for(var j=0;j<6;j++) {
      let sf=f32(j+1)/6.;let sn=sunEnd*sf*sf;
      sunDepth+=air(p+sun*(sp+(sn-sp)*.5))*(sn-sp);sp=sn;
    }
    let optical=depth+local*.5+sunDepth;
    let transmission=exp(-betaR*optical.x-betaM*1.11*optical.y-betaO*optical.z);
    color+=transmission*(betaR*density.x*phaseR+betaM*density.y*phaseM)*ds;
    depth+=local;previous=next;
  }
  color*=22.;
  color*=vec3f(.82,1.,1.20);
  if(hitsGround) {
    let t=exp(-betaR*depth.x-betaM*1.11*depth.y-betaO*depth.z);
    let deck=mix(vec3f(.62,.70,.82),vec3f(.73,.55,.37),u.v[8].x*.65);
    color+=t*deck*(.45+.55*max(sun.y,0.));
  }
  return mix(color,color*.56+vec3f(.14,.17,.20),u.v[8].y*.70);
}
@fragment fn fs(in:VertexOut)->@location(0) vec4f {
  let az=(in.uv.x-.5)*2.*PI;let el=(in.uv.y-.5)*PI;
  let rd=vec3f(cos(el)*cos(az),sin(el),cos(el)*sin(az));
  let c=atmosphere(rd);return vec4f(c/(vec3f(1.)+c),1.);
}`;
