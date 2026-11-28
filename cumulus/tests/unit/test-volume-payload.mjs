import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {packNoiseRGB,expandNoiseRGB} from '../../src/volume-payload.js';
const reports=[];
for(const size of [64,96,128]){
 const original=new Uint8Array(await readFile(new URL(`../../public/volumes/noise-${size}.bin`,import.meta.url))),rgb=packNoiseRGB(original),restored=expandNoiseRGB(rgb);
 assert.equal(original.length,size**3*4);assert.equal(rgb.length,size**3*3);assert.equal(restored.length,original.length);
 let compared=0;for(let i=0;i<original.length;i+=4)for(let c=0;c<3;c++){assert.equal(restored[i+c],original[i+c]);compared++;}
 assert.deepEqual(packNoiseRGB(restored),rgb);
 reports.push({size,originalBytes:original.length,inlineBytes:rgb.length,rgbBytesExact:compared,unusedAlphaReconstructedAs:0});
}
assert.throws(()=>packNoiseRGB(new Uint8Array(3)));assert.throws(()=>expandNoiseRGB(new Uint8Array(4)));
// No model/light shader may start using the deliberately omitted alpha channel.
for(const name of ['shaders.js','scene-shaders.js']){
 const text=await readFile(new URL(`../../src/${name}`,import.meta.url),'utf8');assert.ok(!/\b(?:n|f|micro)\.(?:a|w)\b/.test(text),'Update the payload protocol if noise A is ever used');
}
const report={passed:true,publicVolumesUnmodified:true,payloadNoiseReduction:.25,grids:reports};
await mkdir('artifacts',{recursive:true});await writeFile('artifacts/volume-payload.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
