// Conservative acceleration metadata for the actual byte SDF. No cloud
// detail is removed: points excluded by these bounds already return zero in
// the original density shader (SDF < -0.70 or y below condensation level).
const FIELD_MIN = [-5.6,-.8,-4.2];
const FIELD_SIZE = [11.2,6.8,8.4];
export function analyzeShape(bytes,n) {
  const channels=bytes.length/(n*n*n);
  if(![1,2].includes(channels)) throw new Error('Invalid shape volume dimensions.');
  const lo=[n,n,n],hi=[-1,-1,-1],delta=[0,0,0],plane=n*n;
  const threshold=Math.floor((2-.70)/5*255);
  let i=0;
  for(let z=0;z<n;z++)for(let y=0;y<n;y++)for(let x=0;x<n;x++,i++) {
    for(let c=0;c<channels;c++) {
      const k=i*channels+c,v=bytes[k];
      if(v>=threshold) {
        if(x<lo[0])lo[0]=x;if(y<lo[1])lo[1]=y;if(z<lo[2])lo[2]=z;
        if(x>hi[0])hi[0]=x;if(y>hi[1])hi[1]=y;if(z>hi[2])hi[2]=z;
      }
      if(x+1<n)delta[0]=Math.max(delta[0],Math.abs(v-bytes[k+channels]));
      if(y+1<n)delta[1]=Math.max(delta[1],Math.abs(v-bytes[k+n*channels]));
      if(z+1<n)delta[2]=Math.max(delta[2],Math.abs(v-bytes[k+plane*channels]));
    }
  }
  const min=lo.map((v,k)=>FIELD_MIN[k]+Math.max(.001,(v-1.5)/n)*FIELD_SIZE[k]);
  const max=hi.map((v,k)=>FIELD_MIN[k]+Math.min(.999,(v+2.5)/n)*FIELD_SIZE[k]);min[1]=Math.max(.19,min[1]);
  const gradient=delta.map((v,k)=>v*(5/255)*n/FIELD_SIZE[k]*1.002+.0001);
  return {min,max,gradient,empty:hi[0]<0,channels};
}

export function fillBounds(data,bounds,enabled=true) {
  data.set(bounds.min,52);data[55]=enabled?1:0;
  data.set(bounds.max,56);data[59]=bounds.empty?0:1;
  data.set(bounds.gradient,60);data[63]=0;
}
