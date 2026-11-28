// CPU-only RPC lifecycle test. Fake message transport; no fake GL context.
import {build} from 'esbuild';import assert from 'node:assert/strict';import {writeFile,mkdir} from 'node:fs/promises';
class FakeWorker{
 constructor(){this.sent=[];}
 postMessage(message,transfer=[]){this.sent.push(structuredClone(message,{transfer}));}
 reply(id,value={},type='result'){this.onmessage({data:{id,type,value,message:value.message}});}
 terminate(){this.terminated=true;}
}
globalThis.__FakeRenderWorker=FakeWorker;
const js=(await build({entryPoints:['src/worker-client.js'],bundle:true,format:'esm',write:false,target:'es2022',plugins:[{name:'test-rpc-only',setup(api){api.onResolve({filter:/\?worker&inline$/},()=>({path:'rpc-mock',namespace:'rpc-test'}));api.onLoad({filter:/.*/,namespace:'rpc-test'},()=>({contents:'export default globalThis.__FakeRenderWorker;',loader:'js'}));}}]})).outputFiles[0].text;
const {WorkerCloudRenderer:Client}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
const options={onComplete:()=>{},onLost:()=>{}},plan={width:64,height:96,displayWidth:64,displayHeight:96,steps:128,detail:2,lightGrid:48};
const a=new Client({},options);a.plan=a.size={...plan};a.busy=false;
const u=new Float32Array(64);u[0]=64;u[1]=96;u[35]=128;u[38]=2;
assert.equal(a.render(u),true);assert.equal(a.operationCount,1);assert.equal(u.byteLength,256,'Main uniform buffer must remain attached');
const first=a.worker.sent.at(-1);assert.equal(first.data.byteLength,256);
a.resize(80,120,{...plan,width:80,height:120,displayWidth:80,displayHeight:120});assert.equal(a.operationCount,1);assert.ok(a.pendingResize);assert.equal(a.hasPresented,false);
// Resize storms must retain only the latest size, not a resource-allocation backlog.
a.resize(81,121,{...plan,width:81,height:121,displayWidth:81,displayHeight:121});
a.resize(80,120,{...plan,width:80,height:120,displayWidth:80,displayHeight:120});
assert.equal(a.worker.sent.filter(m=>m.type==='resize').length,0);
a.worker.reply(first.id,{stats:{frame:1,lastFrameSamples:2}});await flush();
assert.equal(a.busy,true,'Older frame completion cannot clear busy while resize remains pending');assert.equal(a.operationCount,1);assert.equal(a.poll(),false);assert.equal(a.hasPresented,false,'Old-size first frame must not dismiss loading screen');
assert.equal(a.render(u),false,'No obsolete pose backlog while resize is pending');
const resize=a.worker.sent.find(m=>m.type==='resize');assert.equal(a.worker.sent.filter(m=>m.type==='resize').length,1);assert.equal(resize.plan.width,80);a.worker.reply(resize.id,{stats:{frame:1,lastFrameSamples:2,planChanges:2}});await a.waitForIdle();
assert.equal(a.busy,false);assert.equal(a.operationCount,0);assert.equal(a.hasPresented,false);
u[0]=80;u[1]=120;assert.equal(a.render(u),true);const fresh=a.worker.sent.at(-1);a.worker.reply(fresh.id,{stats:{frame:2,lastFrameSamples:2}});await a.waitForIdle();assert.equal(a.hasPresented,true);
assert.equal(a.render(u),'reused','Identical current-view snapshot must not retrace volume');
const capture=a.capture(u);await flush();const cap=a.worker.sent.at(-1);assert.equal(cap.type,'capture');assert.equal(a.busy,true);a.worker.reply(cap.id,{stats:{frame:3,lastFrameSamples:2},blob:new Blob(['png'],{type:'image/png'})});assert.equal((await capture).type,'image/png');assert.equal(a.busy,false);assert.equal(u.byteLength,256);
await assert.rejects(a.request('heartbeat',{},[],5),/timed out/);assert.equal(a.pending.size,0);
a.destroy();const end=a.worker.sent.at(-1);assert.equal(end.type,'destroy');a.worker.reply(end.id,{destroyed:true});await flush();assert.equal(a.worker.terminated,true);assert.equal(a.pending.size,0);a.destroy();
let losses=0;const b=new Client({},{onLost:()=>losses++});b.plan=b.size={...plan};b.busy=false;b.render(u);b.worker.reply(b.worker.sent.at(-1).id,{message:'Controlled test failure'},'error');await flush();await assert.rejects(b.waitForIdle(),/Controlled test failure/);assert.equal(b.lost,true);assert.equal(b.operationCount,0);assert.equal(b.busy,false);assert.equal(losses,1);b.fail(new Error('second'));assert.equal(losses,1);b.destroy();assert.equal(b.worker.terminated,true);
const report={passed:true,transport:'Mock messages only; no GPU/context simulation',overlappingFrameAndResize:true,oldEpochCannotPresentFirstFrame:true,onePoseInFlight:true,resizeStormCoalescedToLatest:true,currentViewNoOpReuse:true,captureSerialized:true,mainBuffersNeverDetached:true,timeoutCleanup:true,lostErrorNotifiedOnce:true,gracefulAndLostCleanup:true};
await mkdir('artifacts',{recursive:true});await writeFile('artifacts/worker-protocol.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
