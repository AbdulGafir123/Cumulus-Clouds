// Real, spatially separated participating media, never camera-facing images.
// Shared by CPU visibility bounds and both shader languages.
export const CLOUDS = Object.freeze([
  {center:[0,-.038,0],       scale:[.90,1.20,1.0],  yaw:0,     shape:0},
  {center:[-10.8,.55,-9.5],    scale:[.64,1.0,.70],   yaw:.75,   shape:1},
  {center:[8.5,.80,-13.5],  scale:[.82,.70,.75],   yaw:-1.10, shape:0},
  {center:[-9,.95,-27],    scale:[1.15,1.10,.92], yaw:1.65,  shape:1},
  {center:[20.5,.85,-28.5],    scale:[1.05,1.0,.85],  yaw:-.45,  shape:1},
  {center:[-24,.95,-20],    scale:[.90,.90,.94],   yaw:2.30,  shape:1},
  {center:[16,.35,7],      scale:[.58,.58,.70],   yaw:-1.0,  shape:0},
].map(c=>Object.freeze({...c,cos:Math.cos(c.yaw),sin:Math.sin(c.yaw)})));
export const MAX_SURROUNDING = CLOUDS.length-1;

// Keep the hero's original high-resolution world-space shadow cache. Nearby
// smaller clouds get their own 3-D irradiance volumes, packed BELOW it. This
// saves only lighting calculations; every new camera view still ray marches.
export function cloudAtlasLayout(n) {
  const secondary=n<40?16:24;
  const columns=Math.floor(n/secondary);
  const primaryHeight=n*Math.ceil(n/8);
  const rowHeight=secondary*Math.ceil(secondary/8);
  return {width:n*8,height:primaryHeight+Math.ceil(MAX_SURROUNDING/columns)*rowHeight,
    primaryHeight,secondary,columns,rowHeight};
}

export function cloudToWorld(p,id,out=[0,0,0]) {
  const c=CLOUDS[id],x=p[0]*c.scale[0],z=p[2]*c.scale[2];
  out[0]=c.center[0]+c.cos*x-c.sin*z;
  out[1]=c.center[1]+p[1]*c.scale[1];
  out[2]=c.center[2]+c.sin*x+c.cos*z;
  return out;
}
export function worldToCloud(p,id,out=[0,0,0]) {
  const c=CLOUDS[id],x=p[0]-c.center[0],z=p[2]-c.center[2];
  out[0]=(c.cos*x+c.sin*z)/c.scale[0];
  out[1]=(p[1]-c.center[1])/c.scale[1];
  out[2]=(-c.sin*x+c.cos*z)/c.scale[2];
  return out;
}

const f=n=>Number(n).toFixed(8);
const array=(type,items,wgsl)=>wgsl?`array<${type},${items.length}>(${items.join(',')})`:`${type}[${items.length}](${items.join(',')})`;
export function cloudShaderConstants(wgsl=false) {
  const v=wgsl?'vec3f':'vec3',v2=wgsl?'vec2f':'vec2';
  const positions=array(v,CLOUDS.map(c=>`${v}(${c.center.map(f).join(',')})`),wgsl);
  const scales=array(v,CLOUDS.map(c=>`${v}(${c.scale.map(f).join(',')})`),wgsl);
  const rotations=array(v2,CLOUDS.map(c=>`${v2}(${f(c.cos)},${f(c.sin)})`),wgsl);
  const shapes=array(wgsl?'i32':'int',CLOUDS.map(c=>String(c.shape)),wgsl);
  return wgsl?`const CLOUD_COUNT:i32=${CLOUDS.length};\nconst CLOUD_CENTERS=${positions};\nconst CLOUD_SCALES=${scales};\nconst CLOUD_ROTATIONS=${rotations};\nconst CLOUD_SHAPES=${shapes};\n`:
    `const int CLOUD_COUNT=${CLOUDS.length};\nconst vec3 CLOUD_CENTERS[CLOUD_COUNT]=${positions};\nconst vec3 CLOUD_SCALES[CLOUD_COUNT]=${scales};\nconst vec2 CLOUD_ROTATIONS[CLOUD_COUNT]=${rotations};\nconst int CLOUD_SHAPES[CLOUD_COUNT]=${shapes};\n`;
}
