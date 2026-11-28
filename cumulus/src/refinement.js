import {CLOUDS} from './cloud-scene.js';
// One immutable camera / weather snapshot per complete photographic image.
// Scissored GPU submissions limit latency; incomplete images are never shown.
// Project a conservative support box, not a guessed cloud silhouette. If
// the eye is inside/near the box, use the full view to avoid disocclusion gaps.
export function projectedSupportRect(d,width,height,flipY=false,out=new Int32Array(4)) {
  let minX=width,minY=height,maxX=0,maxY=0,full=!d[55]||!d[59]||!(d[19]>0)||!(d[36]>0);
  const count=1+Math.max(0,Math.min(CLOUDS.length-1,Math.round(d[63]||0)));
  if(!full) for(let id=0;id<count;id++) {
    const c=CLOUDS[id];let cx0=Infinity,cy0=Infinity,cx1=-Infinity,cy1=-Infinity,minDepth=Infinity,maxDepth=-Infinity;
    for(let corner=0;corner<8;corner++) {
      const qx=d[(corner&1)?56:52],qy=d[(corner&2)?57:53],qz=d[(corner&4)?58:54];
      const lx=(d[44]*qx-d[45]*qz)*c.scale[0],ly=((qy-.19)/d[46]+.19)*c.scale[1],lz=(d[45]*qx+d[44]*qz)*c.scale[2];
      const x=c.center[0]+c.cos*lx-c.sin*lz-d[4],y=c.center[1]+ly-d[5],z=c.center[2]+c.sin*lx+c.cos*lz-d[6];
      const depth=x*d[16]+y*d[17]+z*d[18];minDepth=Math.min(minDepth,depth);maxDepth=Math.max(maxDepth,depth);
      if(depth<=.025) continue;
      const px=(.5+.5*(x*d[8]+y*d[9]+z*d[10])/(depth*d[19]*d[36]))*width;
      const py=(.5+.5*(x*d[12]+y*d[13]+z*d[14])/(depth*d[19]))*height;
      cx0=Math.min(cx0,px);cx1=Math.max(cx1,px);cy0=Math.min(cy0,py);cy1=Math.max(cy1,py);
    }
    if(maxDepth<=.025) continue;
    if(minDepth<=.025) {full=true;break;}
    minX=Math.min(minX,cx0);maxX=Math.max(maxX,cx1);minY=Math.min(minY,cy0);maxY=Math.max(maxY,cy1);
  }
  if(full) {out.set([0,0,width,height]);return out;}
  const x0=Math.max(0,Math.min(width,Math.floor(minX-3))),x1=Math.max(0,Math.min(width,Math.ceil(maxX+3)));
  const y0=Math.max(0,Math.min(height,Math.floor(minY-3))),y1=Math.max(0,Math.min(height,Math.ceil(maxY+3)));
  out[0]=x0;out[1]=flipY?height-y1:y0;out[2]=Math.max(0,x1-x0);out[3]=Math.max(0,y1-y0);return out;
}
export class Refinement {
  constructor() { this.data=new Float32Array(64);this.rect=new Int32Array(4);this.crop=new Int32Array(4);this.reset(); }
  reset(plan={},flipY=false) {
    this.plan=plan;this.tile=0;this.cycles=0;this.visible=false;this.flipY=flipY;
    this.columns=plan.tileColumns||1;this.rows=plan.tileRows||1;
    this.tiles=new Uint32Array(this.columns*this.rows);this.count=this.tiles.length;this.background=false;
  }
  prepare() {
    const p=this.plan;
    projectedSupportRect(this.data,p.width,p.height,this.flipY,this.crop);
    const [x,y,w,h]=this.crop;
    const c0=Math.max(0,Math.floor(x/p.width*this.columns)),r0=Math.max(0,Math.floor(y/p.height*this.rows));
    const c1=Math.min(this.columns-1,Math.floor((x+w-.0001)/p.width*this.columns));
    const r1=Math.min(this.rows-1,Math.floor((y+h-.0001)/p.height*this.rows));
    let n=0;
    if(w>0&&h>0) for(let r=r0;r<=r1;r++)for(let c=c0;c<=c1;c++)this.tiles[n++]=r*this.columns+c;
    // One cheap empty ray tile is simpler than a special zero-work lifecycle.
    if(!n){this.tiles[0]=0;n=1;}
    this.count=n;this.background=n<this.tiles.length;
  }
  begin(data) {
    if(!this.tile) {this.data.set(data);this.data[3]=this.cycles;this.prepare();}
    const p=this.plan,id=this.tiles[this.tile],x=id%this.columns,y=Math.floor(id/this.columns);
    this.rect[0]=Math.floor(x*p.width/this.columns);this.rect[1]=Math.floor(y*p.height/this.rows);
    this.rect[2]=Math.floor((x+1)*p.width/this.columns)-this.rect[0];
    this.rect[3]=Math.floor((y+1)*p.height/this.rows)-this.rect[1];return this.data;
  }
  advance() {
    if(++this.tile<this.count) return false;
    this.tile=0;this.cycles++;this.visible=true;return true;
  }
  get refined() {return this.cycles>=2&&this.tile===0;}
}

const LIGHT_INPUTS = [20,21,22,24,25,27,28,29,30,32,33,34,40,41,42,44,45,46,48,63];

// Movement doesn't rebuild expensive caches; only their actual inputs do.
export class LightingCacheState {
  constructor() { this.light = null; this.sky = null; this.lastLight = -Infinity; this.lastSky = -Infinity; }
  invalidateLight() { this.light = null; }
  lightChanged(data, now) {
    const old = this.light;
    let changed = !old;
    if (old) {
      for (const i of LIGHT_INPUTS) {
        if (Math.abs(data[i] - old[i]) > .0015) { changed = true; break; }
      }
      changed ||= Math.abs(data[26] - old[26]) > .60;
      if (data[31] < 7 || old[31] < 7) changed ||= Math.abs(data[31] - old[31]) > .12;
    }
    if (!changed || (old && now - this.lastLight < 100)) return false;
    if (!this.light) this.light = new Float32Array(64);
    this.light.set(data); this.lastLight = now; return true;
  }
  skyChanged(data, now) {
    const old = this.sky;
    const changed = !old || Math.abs(data[7]-old[7]) > 30 || Math.abs(data[51]-old[51]) > .03 ||
      Math.abs(data[20]-old[20]) > .008 || Math.abs(data[21]-old[21]) > .008 ||
      Math.abs(data[22]-old[22]) > .008 || Math.abs(data[32]-old[32]) > .02 || Math.abs(data[33]-old[33]) > .02;
    if (!changed || (old && now - this.lastSky < 150)) return false;
    if (!this.sky) this.sky = new Float32Array(64);
    this.sky.set(data); this.lastSky = now; return true;
  }
}
