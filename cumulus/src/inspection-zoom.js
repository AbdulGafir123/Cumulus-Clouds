import {CLOUDS} from './cloud-scene.js';
import {analyzeShape} from './volume-bounds.js';

const MIN=[-5.6,-.8,-4.2],SIZE=[11.2,6.8,8.4];
const smooth=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};

// Read the EXISTING distance field. Nothing here generates, edits or sharpens
// cloud density. Its conservative envelope includes every possible noise value
// in the unchanged density shader, so wind cannot move the eye into fog.
export class CloudZoomProbe {
  constructor(assets) {
    this.n=assets.size;this.bytes=assets.shape;
    this.channels=assets.shape.length/this.n**3;
    this.bounds=assets.bounds||analyzeShape(assets.shape,this.n);
    this.key=new Float64Array(13);this.cached=false;this.result=0;
  }
  sdf(x,y,z,channel=0) {
    const n=this.n,bytes=this.bytes,c=this.channels;
    let fx=(x-MIN[0])/SIZE[0]*n-.5,fy=(y-MIN[1])/SIZE[1]*n-.5,fz=(z-MIN[2])/SIZE[2]*n-.5;
    const ix=Math.floor(fx),iy=Math.floor(fy),iz=Math.floor(fz);fx-=ix;fy-=iy;fz-=iz;
    const x0=Math.max(0,Math.min(n-1,ix))*c,x1=Math.max(0,Math.min(n-1,ix+1))*c;
    const y0=Math.max(0,Math.min(n-1,iy)),y1=Math.max(0,Math.min(n-1,iy+1));
    const z0=Math.max(0,Math.min(n-1,iz)),z1=Math.max(0,Math.min(n-1,iz+1)),ch=Math.min(channel,c-1);
    const a=(z0*n+y0)*n*c+ch,b=(z0*n+y1)*n*c+ch,d=(z1*n+y0)*n*c+ch,e=(z1*n+y1)*n*c+ch;
    const wx=1-fx,wy=1-fy,wz=1-fz;
    // Same eight multiply/add terms and order as the original interpolation;
    // only repeated index clamping is removed.
    let sum=0;
    sum+=bytes[a+x0]*wx*wy*wz;sum+=bytes[a+x1]*fx*wy*wz;
    sum+=bytes[b+x0]*wx*fy*wz;sum+=bytes[b+x1]*fx*fy*wz;
    sum+=bytes[d+x0]*wx*wy*fz;sum+=bytes[d+x1]*fx*wy*fz;
    sum+=bytes[e+x0]*wx*fy*fz;sum+=bytes[e+x1]*fx*fy*fz;
    return sum*(5/255)-2;
  }
  distance(target,direction,limit,state,current,virtualDistance=-1) {
    const density=current.density/100,grow=1/(.76+.44*current.billowing/100),co=Math.cos(state.seed),si=Math.sin(state.seed);
    const count=1+Math.max(0,Math.min(CLOUDS.length-1,Math.round(state.clouds)));
    const values=[target.x,target.y,target.z,direction.x,direction.y,direction.z,limit,density,grow,co,si,count,virtualDistance];
    if(this.cached&&values.every((v,k)=>Math.abs(v-this.key[k])<1e-9))return this.result;
    this.key.set(values);this.cached=true;
    let result=0;
    for(let id=0;id<count;id++) {
      const c=CLOUDS[id],x=target.x-c.center[0],z=target.z-c.center[2];
      const lx=(c.cos*x+c.sin*z)/c.scale[0],ly=(target.y-c.center[1])/c.scale[1],lz=(-c.sin*x+c.cos*z)/c.scale[2];
      const dx=(c.cos*direction.x+c.sin*direction.z)/c.scale[0],dy=direction.y/c.scale[1],dz=(-c.sin*direction.x+c.cos*direction.z)/c.scale[2];
      const origin=[co*lx+si*lz,(ly-.19)*grow+.19,-si*lx+co*lz];
      const ray=[co*dx+si*dz,dy*grow,-si*dx+co*dz];
      let enter=-Infinity,exit=Infinity;
      for(let k=0;k<3;k++) {
        if(Math.abs(ray[k])<1e-12) {if(origin[k]<this.bounds.min[k]||origin[k]>this.bounds.max[k]){exit=-Infinity;break;}continue;}
        const a=(this.bounds.min[k]-origin[k])/ray[k],b=(this.bounds.max[k]-origin[k])/ray[k];
        enter=Math.max(enter,Math.min(a,b));exit=Math.min(exit,Math.max(a,b));
      }
      // Do not respond to clouds wholly behind the camera or to empty boxes.
      if(exit<=Math.max(0,enter)||enter>limit||exit+.18<=result)continue;
      // The eye is already beyond the entire conservative support. Any
      // clearance returned by the original scan is <= exit+.18, so it cannot
      // change max(virtualDistance,clearance). No SDF scan is needed.
      if(virtualDistance>=0&&exit+.18<=virtualDistance)continue;
      const potential=t=>{
        const py=ly+dy*t;if(py<=.19||py>7.2)return -2;
        const qx=origin[0]+ray[0]*t,qy=origin[1]+ray[1]*t,qz=origin[2]+ray[2]*t;
        if(qx<MIN[0]+SIZE[0]*.001||qx>MIN[0]+SIZE[0]*.999||qy<MIN[1]+SIZE[1]*.001||qy>MIN[1]+SIZE[1]*.999||qz<MIN[2]+SIZE[2]*.001||qz>MIN[2]+SIZE[2]*.999)return -2;
        // n.r,n.g are in [0,1]; all detail erosion is nonnegative. This is an
        // upper bound on the SAME pre-erosion field, not a replacement model.
        const cap=smooth(2.8,5.,qy),maxNoise=(.58-.20*cap)*.5+.05+(density-.5)*.16;
        return this.sdf(qx,qy,qz,c.shape)+maxNoise;
      };
      const start=Math.max(0,enter),step=.045;
      let outer=exit,surface=null;
      for(let t=exit;;t=Math.max(start,t-step)) {
        if(potential(t)>0) {
          if(surface===null) {
            let lo=t,hi=outer;
            for(let j=0;j<7;j++){const mid=(lo+hi)*.5;if(potential(mid)>0)lo=mid;else hi=mid;}
            surface=hi;
          }
          // An overhanging bounding box alone is not a collision. There must
          // actually be cloud between the target and this/previous eye.
          if(t<=limit){result=Math.max(result,surface+.18);break;}
        } else outer=t;
        if(t<=start)break;
      }
    }
    this.result=result;return result;
  }
}

// Ordinary orbit/dolly is unchanged. Only a dolly that would put the camera
// inside cloud switches smoothly to optical magnification. Both renderers
// already use camera.fov, so no rendering/material changes are needed.
export class InspectionZoom {
  constructor(camera,controls,{enabled,surfaceDistance}) {
    this.camera=camera;this.controls=controls;this.enabled=enabled;this.surfaceDistance=surfaceDistance;
    this.baseFov=camera.fov;this.active=false;this.applied=false;
    this.virtualDistance=camera.position.distanceTo(controls.target);this.distance=this.virtualDistance;
    this.virtualPosition=camera.position.clone();this.lastPosition=camera.position.clone();this.lastTarget=controls.target.clone();this.direction=camera.position.clone();
    this.originalUpdate=controls.update.bind(controls);
    controls.update=delta=>this.update(delta);
  }
  setFov(fov) {if(Math.abs(this.camera.fov-fov)>1e-10){this.camera.fov=fov;this.camera.updateProjectionMatrix();}}
  update(delta) {
    const camera=this.camera,controls=this.controls;
    if(!this.enabled()) {
      this.active=this.applied=false;this.setFov(this.baseFov);
      const changed=this.originalUpdate(delta);
      this.virtualDistance=this.distance=camera.position.distanceTo(controls.target);
      return changed;
    }
    // OrbitControls reads radius from its camera on every update, including
    // wheel/pinch callbacks. Restore its virtual radius before it processes
    // the next gesture, so optical zoom is cumulative and fully reversible.
    if(this.applied&&camera.position.distanceToSquared(this.lastPosition)<1e-16&&controls.target.distanceToSquared(this.lastTarget)<1e-16)
      camera.position.copy(this.virtualPosition);
    const previousFov=camera.fov;
    const changed=this.originalUpdate(delta);
    this.virtualPosition.copy(camera.position);
    this.direction.subVectors(camera.position,controls.target);
    this.virtualDistance=this.direction.length();
    if(this.virtualDistance>1e-10)this.direction.multiplyScalar(1/this.virtualDistance);
    const clearance=this.surfaceDistance(controls.target,this.direction,Math.max(this.distance,this.virtualDistance),this.virtualDistance);
    this.distance=Math.max(this.virtualDistance,clearance);
    this.active=this.distance>this.virtualDistance+1e-7;
    if(this.active) {
      camera.position.copy(controls.target).addScaledVector(this.direction,this.distance);
      this.setFov(2*Math.atan(Math.tan(this.baseFov*Math.PI/360)*this.virtualDistance/this.distance)*180/Math.PI);
      camera.updateMatrixWorld();
    } else this.setFov(this.baseFov);
    const projectionChanged=camera.position.distanceToSquared(this.lastPosition)>1e-16||Math.abs(previousFov-camera.fov)>1e-10;
    this.applied=this.active;
    this.lastPosition.copy(camera.position);this.lastTarget.copy(controls.target);
    return changed||projectionChanged;
  }
}
