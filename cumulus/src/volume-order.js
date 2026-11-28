import {CLOUDS,cloudToWorld} from './cloud-scene.js';
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const boxes=CLOUDS.map((c,id)=>Array.from({length:8},(_,i)=>cloudToWorld([(i&1)?5.8:-5.8,(i&2)?7.2:-.1,(i&4)?4.6:-4.6],id)));
// Static separating planes of the already-disjoint 3-D domains. A forward ray
// meeting both boxes MUST cross the near halfspace first. Conflicting sides or
// an eye in the gap imply that no ray can meet both; no edge is needed.
const pairs=[];
for(let a=0;a<CLOUDS.length;a++)for(let b=a+1;b<CLOUDS.length;b++){
 const ca=CLOUDS[a],cb=CLOUDS[b],axes=[[ca.cos,0,ca.sin],[-ca.sin,0,ca.cos],[cb.cos,0,cb.sin],[-cb.sin,0,cb.cos],[0,1,0]],planes=[];
 for(const axis of axes){
  const aa=boxes[a].map(p=>dot(p,axis)),bb=boxes[b].map(p=>dot(p,axis)),al=Math.min(...aa),ah=Math.max(...aa),bl=Math.min(...bb),bh=Math.max(...bb);
  if(ah<bl-1e-4)planes.push({axis,lo:a,hi:b,near:ah,far:bl});
  else if(bh<al-1e-4)planes.push({axis,lo:b,hi:a,near:bh,far:al});
 }
 pairs.push({a,b,planes});
}
export class VolumeOrder {
 constructor(){this.edges=new Uint8Array(49);this.degree=new Uint8Array(7);this.used=new Uint8Array(7);this.order=new Int8Array(7);this.rects=Array.from({length:7},()=>new Int32Array(4));this.count=0;}
 prepare(d,width,height){
  const n=1+Math.max(0,Math.min(6,Math.round(d[63]||0))),e=this.edges;e.fill(0);this.degree.fill(0);this.used.fill(0);this.count=n;
  const eye=[d[4],d[5],d[6]];
  for(const {a,b,planes} of pairs){
   if(b>=n)continue;if(!planes.length)return false;
   let from=-1,to=-1,disjointProjection=false;
   for(const p of planes){
    const v=dot(eye,p.axis);let f,t;
    if(Math.abs(v-p.near)<1e-4||Math.abs(v-p.far)<1e-4)return false;
    if(v<=p.near-1e-5){f=p.lo;t=p.hi;}else if(v>=p.far+1e-5){f=p.hi;t=p.lo;}else {disjointProjection=true;break;}
    if(from>=0&&from!==f){disjointProjection=true;break;}from=f;to=t;
   }
   if(!disjointProjection&&from>=0&&!e[from*7+to]){e[from*7+to]=1;this.degree[to]++;}
  }
  for(let k=0;k<n;k++){
   let id=-1;for(let j=0;j<n;j++)if(!this.used[j]&&!this.degree[j]){id=j;break;}
   if(id<0)return false;this.used[id]=1;this.order[k]=id;for(let j=0;j<n;j++)if(e[id*7+j])this.degree[j]--;
  }
  for(let id=0;id<n;id++)this.project(d,width,height,id,this.rects[id]);
  return true;
 }
 project(d,width,height,id,out){
  const c=CLOUDS[id];let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity,minDepth=Infinity,maxDepth=-Infinity;
  if(!d[55]||!d[59]||!(d[19]>0)||!(d[36]>0)){out.set([0,0,width,height]);return;}
  for(let corner=0;corner<8;corner++){
   const qx=d[(corner&1)?56:52],qy=d[(corner&2)?57:53],qz=d[(corner&4)?58:54];
   const lx=(d[44]*qx-d[45]*qz)*c.scale[0],ly=((qy-.19)/d[46]+.19)*c.scale[1],lz=(d[45]*qx+d[44]*qz)*c.scale[2];
   const x=c.center[0]+c.cos*lx-c.sin*lz-d[4],y=c.center[1]+ly-d[5],z=c.center[2]+c.sin*lx+c.cos*lz-d[6],depth=x*d[16]+y*d[17]+z*d[18];minDepth=Math.min(minDepth,depth);maxDepth=Math.max(maxDepth,depth);
   if(depth<=.025)continue;const px=(.5+.5*(x*d[8]+y*d[9]+z*d[10])/(depth*d[19]*d[36]))*width,py=(.5+.5*(x*d[12]+y*d[13]+z*d[14])/(depth*d[19]))*height;
   x0=Math.min(x0,px);x1=Math.max(x1,px);y0=Math.min(y0,py);y1=Math.max(y1,py);
  }
  if(maxDepth<=.025){out.fill(0);return;}if(minDepth<=.025){out.set([0,0,width,height]);return;}
  const a=Math.max(0,Math.min(width,Math.floor(x0-3))),b=Math.max(0,Math.min(width,Math.ceil(x1+3))),c0=Math.max(0,Math.min(height,Math.floor(y0-3))),c1=Math.max(0,Math.min(height,Math.ceil(y1+3)));
  out.set([a,c0,Math.max(0,b-a),Math.max(0,c1-c0)]);
 }
}
