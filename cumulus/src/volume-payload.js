// The density and lighting shaders read only noise R/G/B. Keep every one of
// those bytes; omit the unused A channel in the offline HTML payload only.
// Public source volumes are not rewritten. This is not lossy quantization.
export function packNoiseRGB(rgba) {
  if(rgba.length%4)throw new Error('Incomplete RGBA noise volume.');
  const rgb=new Uint8Array(rgba.length/4*3);
  for(let i=0,j=0;i<rgba.length;i+=4,j+=3){rgb[j]=rgba[i];rgb[j+1]=rgba[i+1];rgb[j+2]=rgba[i+2];}
  return rgb;
}
export function expandNoiseRGB(rgb) {
  if(rgb.length%3)throw new Error('Incomplete RGB noise payload.');
  const rgba=new Uint8Array(rgb.length/3*4);
  for(let i=0,j=0;i<rgb.length;i+=3,j+=4){rgba[j]=rgb[i];rgba[j+1]=rgb[i+1];rgba[j+2]=rgb[i+2];}
  return rgba;
}
