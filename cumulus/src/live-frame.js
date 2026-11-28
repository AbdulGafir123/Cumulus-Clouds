import {projectedSupportRect} from './refinement.js';

// One complete, fixed-quality camera/world snapshot per presented frame.
// No pixels from a different view are warped, reprojected or blended in.
export class LiveFrameState {
  constructor() {
    this.data=new Float32Array(64);this.rect=new Int32Array(4);this.reset();
  }
  reset() {this.valid=false;}
  same(input) {
    if(!this.valid)return false;
    for(let i=0;i<64;i++) {
      // Time and submission number do not affect this renderer's material.
      // Both original photographic sample seeds are evaluated in each frame.
      if(i===2||i===3)continue;
      // The gust shader is identically inactive after seven seconds.
      if(i===31&&input[i]>=7&&this.data[i]>=7)continue;
      if(input[i]!==this.data[i])return false;
    }
    return true;
  }
  begin(input,width,height,flipY=false) {
    this.data.set(input);this.data[3]=0;this.valid=true;
    projectedSupportRect(this.data,width,height,flipY,this.rect);
    return this.data;
  }
  get fullView() {return this.rect[0]===0&&this.rect[1]===0&&this.rect[2]===this.data[0]&&this.rect[3]===this.data[1];}
  get hasClouds() {return this.rect[2]>0&&this.rect[3]>0;}
}
