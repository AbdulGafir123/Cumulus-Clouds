import {cloudShaderConstants} from './cloud-scene.js';

// Affine instances of the two photo-guided 3-D fields. Each has its own
// noise seed and irradiance volume. The ray parameter remains WORLD distance,
// including under nonuniform scaling, so extinction and shadows stay coherent.
export const glslScene = `
${cloudShaderConstants()}
vec3 cloudLocal(vec3 p,int id) {
  vec3 d=p-CLOUD_CENTERS[id];vec2 r=CLOUD_ROTATIONS[id];
  return vec3(r.x*d.x+r.y*d.z,d.y,-r.y*d.x+r.x*d.z)/CLOUD_SCALES[id];
}
vec3 cloudVector(vec3 d,int id) {
  vec2 r=CLOUD_ROTATIONS[id];
  return vec3(r.x*d.x+r.y*d.z,d.y,-r.y*d.x+r.x*d.z)/CLOUD_SCALES[id];
}
vec3 cloudWorld(vec3 p,int id) {
  vec3 d=p*CLOUD_SCALES[id];vec2 r=CLOUD_ROTATIONS[id];
  return CLOUD_CENTERS[id]+vec3(r.x*d.x-r.y*d.z,d.y,r.y*d.x+r.x*d.z);
}
float sampleCloud(vec3 local,int id,bool detail,out float sdf) {
  sdf=-.70;
  if(local.y<=.19) return 0.;
  vec3 q=fieldPosition(local);
  vec3 st=(q-vec3(-5.6,-.8,-4.2))/vec3(11.2,6.8,8.4);
  if(any(lessThan(st,vec3(.001)))||any(greaterThan(st,vec3(.999)))) return 0.;
  sdf=texture(shapeTex,st)[CLOUD_SHAPES[id]]*5.-2.;
  if(sdf<-.70) return 0.;
  return densityFromField(local,q,sdf,detail,float(id));
}
float shadowCloud(vec3 world,int id) {
  float sdf;return sampleCloud(cloudLocal(world,id),id,false,sdf);
}

float macroSdf(vec3 q,int id) {
  vec3 st=(q-vec3(-5.6,-.8,-4.2))/vec3(11.2,6.8,8.4);
  float sdf=texture(shapeTex,clamp(st,vec3(.001),vec3(.999)))[CLOUD_SHAPES[id]]*5.-2.;
  vec3 seed=u[10].xyz+vec3(float(id)*.171,float(id)*.314,float(id)*.271);
  vec3 drift=vec3(u[6].z*.0022,-u[6].z*.0005,u[6].z*.0007);
  vec4 n=texture(noiseTex,q*.18+seed+drift);
  float cap=smoothstep(2.8,5.,q.y);
  float d=sdf+(n.r-.5)*mix(.58,.38,cap)+(n.g-.5)*.10+(u[6].x-.5)*.16;
  vec4 f=fineNoise(q*.68+seed*1.71+drift*.7);
  return d-(1.-(f.g*.75+f.b*.25))*.18*(1.-smoothstep(.02,.34,d));
}
vec2 escapeRelief(vec3 local,int id) {
  vec3 q=fieldPosition(local);float e=.07;
  float center=macroSdf(q,id);
  float xp=macroSdf(q+vec3(e,0.,0.),id),xm=macroSdf(q-vec3(e,0.,0.),id);
  float yp=macroSdf(q+vec3(0.,e,0.),id),ym=macroSdf(q-vec3(0.,e,0.),id);
  float zp=macroSdf(q+vec3(0.,0.,e),id),zm=macroSdf(q-vec3(0.,0.,e),id);
  vec3 g=vec3(xp-xm,yp-ym,zp-zm);
  vec3 gLocal=vec3(u[11].x*g.x-u[11].y*g.z,g.y*u[11].z,u[11].y*g.x+u[11].x*g.z)/CLOUD_SCALES[id];
  vec2 r=CLOUD_ROTATIONS[id];
  vec3 normal=-normalize(vec3(r.x*gLocal.x-r.y*gLocal.z,gLocal.y,r.y*gLocal.x+r.x*gLocal.z)+vec3(.000001));
  float surface=exp(-abs(center)*6.);
  float facing=.58+.42*sqrt(max(dot(normal,u[5].xyz),0.));
  float cavity=clamp(((xp+xm+yp+ym+zp+zm)/6.-center)*18.,0.,1.);
  return vec2(mix(1.,facing,surface),1.-cavity*surface*.24);
}

vec4 irradianceAt(vec3 local,int id) {
  vec3 world=cloudWorld(local,id);
  float depth=0.;int count=1+int(clamp(u[15].w,0.,float(CLOUD_COUNT-1)));
  for(int other=0;other<CLOUD_COUNT;other++) {
    if(other>=count) break;
    vec3 ro=cloudLocal(world,other),rd=cloudVector(u[5].xyz,other);
    vec2 range=hitBox(ro,rd);
    float start=max(range.x,other==id?.52:.015),end=range.y;
    if(end<=start) continue;
    vec2 support=hitSupport(fieldPosition(ro),fieldDirection(rd));
    if(u[13].w>.5 && support.y<=max(start,support.x)) continue;
    // Twelve quadratic intervals resolve nearby folds and distant blockers.
    // Changing visibility bounds never changes these quadrature positions.
    for(int j=0;j<12;j++) {
      float a=float(j)/12.,b=float(j+1)/12.;
      float ds=(end-start)*(b*b-a*a);
      float t=start+(end-start)*(a*a+b*b)*.5;
      if(u[13].w>.5 && (t<support.x||t>support.y)) continue;
      float sdf;depth+=sampleCloud(ro+rd*t,other,false,sdf)*ds;
    }
  }
  float tau=depth*u[8].z;
  float up=shadowCloud(world+vec3(0.,.20,0.),id)*.25
          +shadowCloud(world+vec3(0.,.65,0.),id)*.70
          +shadowCloud(world+vec3(0.,1.55,0.),id)*1.35;
  float sides=shadowCloud(world+vec3(.55,.65,.20),id)*.65
             +shadowCloud(world+vec3(-.55,.65,-.20),id)*.65;
  float skyDepth=up*.76+sides*.24;
  return vec4(exp(-min(tau,30.)),exp(-tau*.28),exp(-tau*.018),exp(-skyDepth*1.05));
}
float atlasHeight(float n) {
  float s=n<40.?16.:24.,cols=floor(n/s);
  return n*ceil(n/8.)+ceil(float(CLOUD_COUNT-1)/cols)*s*ceil(s/8.);
}
`;

export const glslBakeScene = `
void main() {
  float n=u[12].x,heroHeight=n*ceil(n/8.);
  vec2 px=floor(gl_FragCoord.xy);int id=0;
  if(px.y>=heroHeight) {
    float s=n<40.?16.:24.,cols=floor(n/s),rowHeight=s*ceil(s/8.);
    float col=floor(px.x/(s*8.)),row=floor((px.y-heroHeight)/rowHeight);
    id=1+int(row*cols+col);
    if(col>=cols||id>=CLOUD_COUNT||float(id)>u[15].w+.01) {outColor=vec4(1.);return;}
    px-=vec2(col*s*8.,heroHeight+row*rowHeight);n=s;
  }
  float z=floor(px.x/n)+floor(px.y/n)*8.;
  if(z>=n) {outColor=vec4(1.);return;}
  vec3 cell=vec3(mod(px.x,n),mod(px.y,n),z);
  vec3 p=vec3(-5.8,-.1,-4.6)+(cell+.5)/n*vec3(11.6,7.3,9.2);
  if(u[13].w>.5) {
    vec3 size=vec3(11.6,7.3,9.2)/n;
    vec3 padding=vec3(abs(u[11].x)*size.x+abs(u[11].y)*size.z,size.y*u[11].z,abs(u[11].y)*size.x+abs(u[11].x)*size.z)+.002;
    vec3 q=fieldPosition(p);
    if(u[14].w<.5||any(lessThan(q,u[13].xyz-padding))||any(greaterThan(q,u[14].xyz+padding))) {outColor=vec4(1.);return;}
    float sdf=texture(shapeTex,(q-vec3(-5.6,-.8,-4.2))/vec3(11.2,6.8,8.4))[CLOUD_SHAPES[id]]*5.-2.;
    if(sdf+dot(padding,u[15].xyz)<-.7002) {outColor=vec4(1.);return;}
  }
  outColor=irradianceAt(p,id);
}`;

export const glslAtlasSample = `
vec2 atlasUV(vec2 xy,float z,int id) {
  float n=u[12].x;vec2 origin=vec2(0.);float grid=n;
  if(id>0) {
    grid=n<40.?16.:24.;float cols=floor(n/grid),i=float(id-1);
    origin=vec2(mod(i,cols)*grid*8.,n*ceil(n/8.)+floor(i/cols)*grid*ceil(grid/8.));
  }
  return (origin+vec2(mod(z,8.),floor(z/8.))*grid+xy+.5)/vec2(n*8.,atlasHeight(n));
}
vec4 cloudLight(vec3 p,int id) {
  float n=id==0?u[12].x:(u[12].x<40.?16.:24.);
  vec3 q=clamp((p-vec3(-5.8,-.1,-4.6))/vec3(11.6,7.3,9.2)*n-.5,vec3(0.),vec3(n-1.));
  float z=floor(q.z);
  return mix(texture(lightTex,atlasUV(q.xy,z,id)),texture(lightTex,atlasUV(q.xy,min(z+1.,n-1.),id)),fract(q.z));
}
`;

export const glslRayLighting = `
    float c=dot(rd,u[5].xyz);
    float phase=min(.34+.66*(.82*hg(c,.72)+.18*hg(c,-.25)),5.5);
    float warmth=max(u[8].x,(1.-smoothstep(.12,.65,u[5].y))*.78);
    vec3 sunColor=mix(vec3(4.80,4.65,4.35),vec3(5.20,2.45,.90),warmth);
    sunColor=mix(sunColor,vec3(.73,.84,1.00),u[8].y*.88);
    vec3 skyTint=atmosphericSky(vec3(.002,.999998,0.));
    skyTint=clamp(skyTint/max(dot(skyTint,vec3(.2126,.7152,.0722)),.04),vec3(.3),vec3(1.8));
    skyTint=mix(vec3(1.),skyTint,.42);
`;

export const glslIntegrateCloud = `
#if COMPACT_NEAR_SHADOW
const vec2 nearTaps[6]=vec2[6](vec2(.008,.016),vec2(.028,.024),vec2(.060,.040),vec2(.115,.070),vec2(.210,.120),vec2(.395,.250));
#endif
void integrateCloud(int id,float nearest,float rayEnd,vec3 ro,vec3 rd,vec3 sky,float phase,float warmth,vec3 sunColor,vec3 skyTint,inout vec3 accumulated,inout float transmittance) {
      vec3 origin=cloudLocal(ro,id),direction=cloudVector(rd,id);
      vec2 box=hitBox(origin,direction);
      float start=max(box.x,0.),steps=id==0?u[8].w:min(u[8].w,80.);
      float ds=(box.y-start)/steps;
      float baseT=start+ds*hash12(gl_FragCoord.xy+u[0].w*vec2(17.31,9.17)+float(id)*31.7);
      float sampleIndex=max(0.,ceil((nearest-baseT)/ds));
      vec3 qdir=fieldDirection(direction);
      float slope=max(dot(abs(qdir),u[15].xyz),.0001);
      // Reuse one sub-voxel skin normal ONLY along this individual 3D ray.
      // No screen image/depth data is reused between camera views.
      vec2 skinRelief=vec2(1.);bool skinReady=false;
      for(int i=0;i<MAX_VIEW_STEPS;i++) {
        float t=baseT+ds*sampleIndex;
        if(sampleIndex>=steps||t>rayEnd||transmittance<u[9].w) break;
        vec3 p=origin+direction*t;
        float sdf,density=sampleCloud(p,id,true,sdf);
        float stride=abs(sdf)<.38?.25:1.;
        if(u[13].w>.5&&sdf<-.7002) stride=max(1.,floor((-.7002-sdf)/(slope*ds)));
        if(density>.003) {
          vec4 light=cloudLight(p,id);
          vec3 sunLocal=cloudVector(u[5].xyz,id);
          float unused;
          float nearDepth;
          if(u[9].z>1.5) {
#if COMPACT_NEAR_SHADOW
            // Same six detailed probes and left-to-right accumulation. Keep
            // the first explicit, sharing the remaining five's shader body.
            nearDepth=sampleCloud(p+sunLocal*.008,id,true,unused)*.016;
            int count=clamp(nearTapCount,1,6);
            for(int tap=1;tap<count;tap++)nearDepth+=sampleCloud(p+sunLocal*nearTaps[tap].x,id,true,unused)*nearTaps[tap].y;
#else
            nearDepth=sampleCloud(p+sunLocal*.008,id,true,unused)*.016
              +sampleCloud(p+sunLocal*.028,id,true,unused)*.024
              +sampleCloud(p+sunLocal*.060,id,true,unused)*.040
              +sampleCloud(p+sunLocal*.115,id,true,unused)*.070
              +sampleCloud(p+sunLocal*.210,id,true,unused)*.120
              +sampleCloud(p+sunLocal*.395,id,true,unused)*.250;
#endif
          }else nearDepth=sampleCloud(p+sunLocal*.10,id,false,unused)*.20+sampleCloud(p+sunLocal*.36,id,false,unused)*.32;
          float nearTau=nearDepth*u[8].z;
          if(!skinReady&&density>.07&&u[9].z>1.5) {skinRelief=escapeRelief(p,id);skinReady=true;}
          vec2 relief=skinRelief;
          float direct=light.r*exp(-nearTau)*relief.x;
          float multiple=(.13*light.g*exp(-nearTau*.28)+.06*pow(light.b,4.1666667)*exp(-nearTau*.075)+.055*light.b*exp(-nearTau*.018))*relief.y;
          float height=clamp((p.y-.2)/4.8,0.,1.);
          vec3 ambient=(.14+.17*height)*skyTint*(.22+.78*light.a)*relief.y;
          ambient*=mix(vec3(1.),vec3(1.08,.81,.69),warmth*.52);
          ambient*=1.-u[8].y*.35;
          ambient+=vec3(.027,.025,.021)*(1.-height)*(1.-u[8].y*.6);
          float powder=.61+.39*(1.-exp(-density*2.5));
          vec3 luminance=ambient+sunColor*(direct*phase*powder+multiple);
          float haze=1.-exp(-max(t-6.,0.)*(.0035+u[8].y*.003));
          luminance=mix(luminance,sky,haze);
          float alpha=1.-exp(-density*u[8].z*ds*stride);
          accumulated+=transmittance*alpha*luminance;transmittance*=1.-alpha;
        }
        sampleIndex+=stride;
      }
}`;

export const glslVolumeMain = `
void main() {
  vec2 uv=vUv*2.-1.;
  vec2 jitter=vec2(hash12(vec2(u[0].w,4.73)),hash12(vec2(u[0].w,8.31)))-.5;
  uv+=jitter/u[0].xy;
  vec3 rd=normalize(u[4].xyz+(uv.x*u[9].x*u[4].w)*u[2].xyz+(uv.y*u[4].w)*u[3].xyz);
  vec3 ro=u[1].xyz,sky=skyColor(rd),accumulated=vec3(0.);
  float transmittance=1.;
  if(SKY_ONLY==0) {
    vec2 ranges[CLOUD_COUNT];
    int count=1+int(clamp(u[15].w,0.,float(CLOUD_COUNT-1)));
    for(int id=0;id<CLOUD_COUNT;id++) {
      ranges[id]=vec2(1.e8,-1.);
      if(id>=count) continue;
      vec3 origin=cloudLocal(ro,id),direction=cloudVector(rd,id);
      vec2 box=hitBox(origin,direction);
      vec2 domain=u[13].w>.5?hitSupport(fieldPosition(origin),fieldDirection(direction)):box;
      float start=max(max(box.x,domain.x),0.),end=min(box.y,domain.y);
      if(end>start) ranges[id]=vec2(start,end);
    }
${glslRayLighting}
    // Spatially disjoint volume boxes are visited near-to-far. This is true
    // absorption/scattering through each medium, not stacked alpha images.
    for(int visit=0;visit<CLOUD_COUNT;visit++) {
      if(transmittance<u[9].w) break;
      int id=-1;float nearest=1.e7;
      for(int j=0;j<CLOUD_COUNT;j++) if(ranges[j].y>ranges[j].x && ranges[j].x<nearest) {nearest=ranges[j].x;id=j;}
      if(id<0) break;
      float rayEnd=ranges[id].y;ranges[id]=vec2(1.e8,-1.);
      integrateCloud(id,nearest,rayEnd,ro,rd,sky,phase,warmth,sunColor,skyTint,accumulated,transmittance);
    }
  }
  vec3 col=filmic((sky*transmittance+accumulated)*u[10].w);
  col=pow(max(col,vec3(0.)),vec3(1./2.2));
  col+=(hash12(gl_FragCoord.xy+u[0].w)-.5)/255.;
  outColor=vec4(col,1.);
}`;

export const wgslScene = `
${cloudShaderConstants(true)}
fn cloudLocal(p:vec3f,id:i32)->vec3f {
  let d=p-CLOUD_CENTERS[id];let r=CLOUD_ROTATIONS[id];
  return vec3f(r.x*d.x+r.y*d.z,d.y,-r.y*d.x+r.x*d.z)/CLOUD_SCALES[id];
}
fn cloudVector(d:vec3f,id:i32)->vec3f {
  let r=CLOUD_ROTATIONS[id];
  return vec3f(r.x*d.x+r.y*d.z,d.y,-r.y*d.x+r.x*d.z)/CLOUD_SCALES[id];
}
fn cloudWorld(p:vec3f,id:i32)->vec3f {
  let d=p*CLOUD_SCALES[id];let r=CLOUD_ROTATIONS[id];
  return CLOUD_CENTERS[id]+vec3f(r.x*d.x-r.y*d.z,d.y,r.y*d.x+r.x*d.z);
}
fn sampleCloud(local:vec3f,id:i32,detail:bool)->vec2f {
  if(local.y<=.19) {return vec2f(0.,-.70);}
  let q=fieldPosition(local);let st=(q-vec3f(-5.6,-.8,-4.2))/vec3f(11.2,6.8,8.4);
  if(any(st<vec3f(.001))||any(st>vec3f(.999))) {return vec2f(0.,-.70);}
  let sdf=textureSampleLevel(shapeTex,linearSampler,st,0.)[CLOUD_SHAPES[id]]*5.-2.;
  if(sdf<-.70) {return vec2f(0.,sdf);}
  return vec2f(densityFromField(local,q,sdf,detail,f32(id)),sdf);
}
fn shadowCloud(world:vec3f,id:i32)->f32 {return sampleCloud(cloudLocal(world,id),id,false).x;}

fn macroSdf(q:vec3f,id:i32)->f32 {
  let st=(q-vec3f(-5.6,-.8,-4.2))/vec3f(11.2,6.8,8.4);
  let sdf=textureSampleLevel(shapeTex,linearSampler,clamp(st,vec3f(.001),vec3f(.999)),0.)[CLOUD_SHAPES[id]]*5.-2.;
  let seed=u.v[10].xyz+vec3f(f32(id)*.171,f32(id)*.314,f32(id)*.271);
  let drift=vec3f(u.v[6].z*.0022,-u.v[6].z*.0005,u.v[6].z*.0007);
  let n=noise(q*.18+seed+drift);let cap=smoothstep(2.8,5.,q.y);
  let d=sdf+(n.r-.5)*mix(.58,.38,cap)+(n.g-.5)*.10+(u.v[6].x-.5)*.16;
  let f=fineNoise(q*.68+seed*1.71+drift*.7);
  return d-(1.-(f.g*.75+f.b*.25))*.18*(1.-smoothstep(.02,.34,d));
}
fn escapeRelief(local:vec3f,id:i32)->vec2f {
  let q=fieldPosition(local);let e=.07;let center=macroSdf(q,id);
  let xp=macroSdf(q+vec3f(e,0.,0.),id);let xm=macroSdf(q-vec3f(e,0.,0.),id);
  let yp=macroSdf(q+vec3f(0.,e,0.),id);let ym=macroSdf(q-vec3f(0.,e,0.),id);
  let zp=macroSdf(q+vec3f(0.,0.,e),id);let zm=macroSdf(q-vec3f(0.,0.,e),id);
  let g=vec3f(xp-xm,yp-ym,zp-zm);
  let gLocal=vec3f(u.v[11].x*g.x-u.v[11].y*g.z,g.y*u.v[11].z,u.v[11].y*g.x+u.v[11].x*g.z)/CLOUD_SCALES[id];
  let r=CLOUD_ROTATIONS[id];
  let normal=-normalize(vec3f(r.x*gLocal.x-r.y*gLocal.z,gLocal.y,r.y*gLocal.x+r.x*gLocal.z)+vec3f(.000001));
  let surface=exp(-abs(center)*6.);
  let facing=.58+.42*sqrt(max(dot(normal,u.v[5].xyz),0.));
  let cavity=clamp(((xp+xm+yp+ym+zp+zm)/6.-center)*18.,0.,1.);
  return vec2f(mix(1.,facing,surface),1.-cavity*surface*.24);
}

fn irradianceAt(local:vec3f,id:i32)->vec4f {
  let world=cloudWorld(local,id);var depth=0.;
  let count=1+i32(clamp(u.v[15].w,0.,f32(CLOUD_COUNT-1)));
  for(var other=0;other<CLOUD_COUNT;other++) {
    if(other>=count) {break;}
    let ro=cloudLocal(world,other);let rd=cloudVector(u.v[5].xyz,other);
    let range=hitBox(ro,rd);
    let start=max(range.x,select(.015,.52,other==id));let end=range.y;
    if(end<=start) {continue;}
    let support=hitSupport(fieldPosition(ro),fieldDirection(rd));
    if(u.v[13].w>.5&&support.y<=max(start,support.x)) {continue;}
    for(var j=0;j<12;j++) {
      let a=f32(j)/12.;let b=f32(j+1)/12.;
      let ds=(end-start)*(b*b-a*a);let t=start+(end-start)*(a*a+b*b)*.5;
      if(u.v[13].w>.5&&(t<support.x||t>support.y)) {continue;}
      depth+=sampleCloud(ro+rd*t,other,false).x*ds;
    }
  }
  let tau=depth*u.v[8].z;
  let up=shadowCloud(world+vec3f(0.,.20,0.),id)*.25
        +shadowCloud(world+vec3f(0.,.65,0.),id)*.70
        +shadowCloud(world+vec3f(0.,1.55,0.),id)*1.35;
  let sides=shadowCloud(world+vec3f(.55,.65,.20),id)*.65
           +shadowCloud(world+vec3f(-.55,.65,-.20),id)*.65;
  let skyDepth=up*.76+sides*.24;
  return vec4f(exp(-min(tau,30.)),exp(-tau*.28),exp(-tau*.018),exp(-skyDepth*1.05));
}
fn atlasHeight(n:f32)->f32 {
  let s=select(24.,16.,n<40.);let cols=floor(n/s);
  return n*ceil(n/8.)+ceil(f32(CLOUD_COUNT-1)/cols)*s*ceil(s/8.);
}
`;

export const wgslBakeScene = `
@fragment fn fs(in:VertexOut)->@location(0) vec4f {
  var n=u.v[12].x;let heroHeight=n*ceil(n/8.);
  var px=floor(in.pos.xy);var id=0;
  if(px.y>=heroHeight) {
    let s=select(24.,16.,n<40.);let cols=floor(n/s);let rowHeight=s*ceil(s/8.);
    let col=floor(px.x/(s*8.));let row=floor((px.y-heroHeight)/rowHeight);
    id=1+i32(row*cols+col);
    if(col>=cols||id>=CLOUD_COUNT||f32(id)>u.v[15].w+.01) {return vec4f(1.);}
    px-=vec2f(col*s*8.,heroHeight+row*rowHeight);n=s;
  }
  let z=floor(px.x/n)+floor(px.y/n)*8.;
  if(z>=n) {return vec4f(1.);}
  let cell=vec3f(px.x%n,px.y%n,z);
  let p=vec3f(-5.8,-.1,-4.6)+(cell+.5)/n*vec3f(11.6,7.3,9.2);
  if(u.v[13].w>.5) {
    let size=vec3f(11.6,7.3,9.2)/n;
    let padding=vec3f(abs(u.v[11].x)*size.x+abs(u.v[11].y)*size.z,size.y*u.v[11].z,abs(u.v[11].y)*size.x+abs(u.v[11].x)*size.z)+.002;
    let q=fieldPosition(p);
    if(u.v[14].w<.5||any(q<u.v[13].xyz-padding)||any(q>u.v[14].xyz+padding)) {return vec4f(1.);}
    let sdf=textureSampleLevel(shapeTex,linearSampler,(q-vec3f(-5.6,-.8,-4.2))/vec3f(11.2,6.8,8.4),0.)[CLOUD_SHAPES[id]]*5.-2.;
    if(sdf+dot(padding,u.v[15].xyz)<-.7002) {return vec4f(1.);}
  }
  return irradianceAt(p,id);
}`;

export const wgslAtlasSample = `
fn atlasUV(xy:vec2f,z:f32,id:i32)->vec2f {
  let n=u.v[12].x;var origin=vec2f(0.);var grid=n;
  if(id>0) {
    grid=select(24.,16.,n<40.);let cols=floor(n/grid);let i=f32(id-1);
    origin=vec2f((i%cols)*grid*8.,n*ceil(n/8.)+floor(i/cols)*grid*ceil(grid/8.));
  }
  return (origin+vec2f(z%8.,floor(z/8.))*grid+xy+.5)/vec2f(n*8.,atlasHeight(n));
}
fn cloudLight(p:vec3f,id:i32)->vec4f {
  let n=select(select(24.,16.,u.v[12].x<40.),u.v[12].x,id==0);
  let q=clamp((p-vec3f(-5.8,-.1,-4.6))/vec3f(11.6,7.3,9.2)*n-.5,vec3f(0.),vec3f(n-1.));
  let z=floor(q.z);
  return mix(textureSampleLevel(lightTex,linearSampler,atlasUV(q.xy,z,id),0.),textureSampleLevel(lightTex,linearSampler,atlasUV(q.xy,min(z+1.,n-1.),id),0.),fract(q.z));
}
`;

export const wgslVolumeMain = `
@fragment fn fs(in:VertexOut)->@location(0) vec4f {
  var uv=in.uv*2.-1.;
  let jitter=vec2f(hash12(vec2f(u.v[0].w,4.73)),hash12(vec2f(u.v[0].w,8.31)))-.5;
  uv+=jitter/u.v[0].xy;
  let rd=normalize(u.v[4].xyz+(uv.x*u.v[9].x*u.v[4].w)*u.v[2].xyz+(uv.y*u.v[4].w)*u.v[3].xyz);
  let ro=u.v[1].xyz;let sky=skyColor(rd);
  var accumulated=vec3f(0.);var transmittance=1.;
  if(!SKY_ONLY) {
    var ranges:array<vec2f,7>;
    let count=1+i32(clamp(u.v[15].w,0.,f32(CLOUD_COUNT-1)));
    for(var id=0;id<CLOUD_COUNT;id++) {
      ranges[id]=vec2f(1.e8,-1.);
      if(id>=count) {continue;}
      let origin=cloudLocal(ro,id);let direction=cloudVector(rd,id);
      let box=hitBox(origin,direction);var domain=box;
      if(u.v[13].w>.5) {domain=hitSupport(fieldPosition(origin),fieldDirection(direction));}
      let start=max(max(box.x,domain.x),0.);let end=min(box.y,domain.y);
      if(end>start) {ranges[id]=vec2f(start,end);}
    }
    let c=dot(rd,u.v[5].xyz);
    let phase=min(.34+.66*(.82*hg(c,.72)+.18*hg(c,-.25)),5.5);
    let warmth=max(u.v[8].x,(1.-smoothstep(.12,.65,u.v[5].y))*.78);
    var sunColor=mix(vec3f(4.80,4.65,4.35),vec3f(5.20,2.45,.90),warmth);
    sunColor=mix(sunColor,vec3f(.73,.84,1.00),u.v[8].y*.88);
    var skyTint=atmosphericSky(vec3f(.002,.999998,0.));
    skyTint=clamp(skyTint/max(dot(skyTint,vec3f(.2126,.7152,.0722)),.04),vec3f(.3),vec3f(1.8));
    skyTint=mix(vec3f(1.),skyTint,.42);
    for(var visit=0;visit<CLOUD_COUNT;visit++) {
      if(transmittance<u.v[9].w) {break;}
      var id=-1;var nearest=1.e7;
      for(var j=0;j<CLOUD_COUNT;j++) {
        if(ranges[j].y>ranges[j].x&&ranges[j].x<nearest) {nearest=ranges[j].x;id=j;}
      }
      if(id<0) {break;}
      let rayEnd=ranges[id].y;ranges[id]=vec2f(1.e8,-1.);
      let origin=cloudLocal(ro,id);let direction=cloudVector(rd,id);
      let box=hitBox(origin,direction);let start=max(box.x,0.);
      let steps=select(min(u.v[8].w,80.),u.v[8].w,id==0);let ds=(box.y-start)/steps;
      let baseT=start+ds*hash12(in.pos.xy+u.v[0].w*vec2f(17.31,9.17)+f32(id)*31.7);
      var sampleIndex=max(0.,ceil((nearest-baseT)/ds));
      let qdir=fieldDirection(direction);let slope=max(dot(abs(qdir),u.v[15].xyz),.0001);
      var skinRelief=vec2f(1.);var skinReady=false;
      for(var i=0;i<768;i++) {
        let t=baseT+ds*sampleIndex;
        if(sampleIndex>=steps||t>rayEnd||transmittance<u.v[9].w) {break;}
        let p=origin+direction*t;let sampled=sampleCloud(p,id,true);let density=sampled.x;
        var stride=select(1.,.25,abs(sampled.y)<.38);
        if(u.v[13].w>.5&&sampled.y<-.7002) {stride=max(1.,floor((-.7002-sampled.y)/(slope*ds)));}
        if(density>.003) {
          let light=cloudLight(p,id);let sunLocal=cloudVector(u.v[5].xyz,id);
          var nearDepth:f32;
          if(u.v[9].z>1.5) {nearDepth=sampleCloud(p+sunLocal*.008,id,true).x*.016
            +sampleCloud(p+sunLocal*.028,id,true).x*.024
            +sampleCloud(p+sunLocal*.060,id,true).x*.040
            +sampleCloud(p+sunLocal*.115,id,true).x*.070
            +sampleCloud(p+sunLocal*.210,id,true).x*.120
            +sampleCloud(p+sunLocal*.395,id,true).x*.250;}
          else {nearDepth=sampleCloud(p+sunLocal*.10,id,false).x*.20+sampleCloud(p+sunLocal*.36,id,false).x*.32;}
          let nearTau=nearDepth*u.v[8].z;
          if(!skinReady&&density>.07&&u.v[9].z>1.5) {skinRelief=escapeRelief(p,id);skinReady=true;}
          let relief=skinRelief;
          let direct=light.r*exp(-nearTau)*relief.x;
          let multiple=(.13*light.g*exp(-nearTau*.28)+.06*pow(light.b,4.1666667)*exp(-nearTau*.075)+.055*light.b*exp(-nearTau*.018))*relief.y;
          let height=clamp((p.y-.2)/4.8,0.,1.);
          var ambient=(.14+.17*height)*skyTint*(.22+.78*light.a)*relief.y;
          ambient*=mix(vec3f(1.),vec3f(1.08,.81,.69),warmth*.52);
          ambient*=1.-u.v[8].y*.35;
          ambient+=vec3f(.027,.025,.021)*(1.-height)*(1.-u.v[8].y*.6);
          let powder=.61+.39*(1.-exp(-density*2.5));
          var luminance=ambient+sunColor*(direct*phase*powder+multiple);
          let haze=1.-exp(-max(t-6.,0.)*(.0035+u.v[8].y*.003));
          luminance=mix(luminance,sky,haze);
          let alpha=1.-exp(-density*u.v[8].z*ds*stride);
          accumulated+=transmittance*alpha*luminance;transmittance*=1.-alpha;
        }
        sampleIndex+=stride;
      }
    }
  }
  var col=filmic((sky*transmittance+accumulated)*u.v[10].w);
  col=pow(max(col,vec3f(0.)),vec3f(1./2.2));
  col+=(hash12(in.pos.xy+u.v[0].w)-.5)/255.;
  return vec4f(col,1.);
}`;
