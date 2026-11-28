import {CLOUDS} from './cloud-scene.js';

// Execution-layout guard only. This NEVER culls a ray, changes density, or
// removes a lighting probe. Both kernels evaluate the same six detailed probes.
// Keep the original unrolled kernel for an eye within a domain's ray box;
// compact code helps exterior work, but dense/interior tests can favor unrolling.
export function cameraInsideCloudBox(data,id){
  const c=CLOUDS[id],x=data[4]-c.center[0],z=data[6]-c.center[2];
  const lx=(c.cos*x+c.sin*z)/c.scale[0],ly=(data[5]-c.center[1])/c.scale[1],lz=(-c.sin*x+c.cos*z)/c.scale[2];
  return lx>=-5.8&&lx<=5.8&&ly>=-.1&&ly<=7.2&&lz>=-4.6&&lz<=4.6;
}
export function cameraInsideAnyCloudBox(data){
  const count=1+Math.max(0,Math.min(CLOUDS.length-1,Math.round(data[63]||0)));
  for(let id=0;id<count;id++)if(cameraInsideCloudBox(data,id))return true;
  return false;
}
