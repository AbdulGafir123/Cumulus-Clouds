import {build} from 'esbuild';
import {resolve} from 'node:path';
// Vite handles ?worker&inline itself. This mirrors it for the no-network,
// single-file esbuild distribution: worker code is embedded, never fetched.
export const inlineWorkerPlugin={name:'offline-inline-worker',setup(api){
  api.onResolve({filter:/\?worker&inline$/},args=>({path:resolve(args.resolveDir,args.path.split('?')[0]),namespace:'inline-worker'}));
  api.onLoad({filter:/.*/,namespace:'inline-worker'},async args=>{
    const result=await build({entryPoints:[args.path],bundle:true,minify:true,format:'iife',target:'es2022',write:false,legalComments:'inline'});
    const source=result.outputFiles[0].text;
    return {loader:'js',contents:`const source=${JSON.stringify(source)};export default class RenderWorker{constructor(options){const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));let worker;try{worker=new Worker(url,options);}catch(error){URL.revokeObjectURL(url);throw error;}const revoke=()=>URL.revokeObjectURL(url);worker.addEventListener('message',revoke,{once:true});worker.addEventListener('error',revoke,{once:true});return worker;}}`};
  });
}};
