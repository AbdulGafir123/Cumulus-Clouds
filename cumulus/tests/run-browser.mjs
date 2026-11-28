// Sequential real-browser regression runner. Never use parallel runs as a GPU
// throughput benchmark. Receipts bind each result to the tested source/HTML.
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,readdirSync,mkdirSync,openSync,closeSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
const version=JSON.parse(readFileSync('package.json','utf8')).version;
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const files=[...readdirSync('src').map(n=>'src/'+n), 'package.json','index.html','vite.config.js','scripts/build-standalone.mjs','scripts/build-preview.mjs','scripts/inline-worker-plugin.mjs','standalone/Cumulus.html','standalone/Cumulus-preview.html'].sort();
const sourceHashes=Object.fromEntries(files.map(p=>[p,hash(p)]));
const fingerprint=createHash('sha256').update(JSON.stringify(sourceHashes)).digest('hex');
const checks={
 fidelity:['tests/browser/test-renderer-fidelity.mjs'],
 worker:['tests/browser/test-worker-browser.mjs','standalone/Cumulus-preview.html'],
 bootstrap:['tests/browser/test-worker-bootstrap.mjs','standalone/Cumulus.html'],
 calibration:['tests/browser/test-calibration-browser.mjs'],
 live:['tests/browser/test-live-browser.mjs','standalone/Cumulus-preview.html'],
 zoom:['tests/browser/test-zoom-browser.mjs','standalone/Cumulus-preview.html'],
 phone:['tests/browser/test-phone.mjs','standalone/Cumulus.html'],
 preview:['tests/browser/test-preview-window.mjs','standalone/Cumulus-preview.html'],
 embedded:['tests/browser/test-embedded.mjs','standalone/Cumulus.html'],
 standalone:['tests/browser/test-standalone.mjs','standalone/Cumulus.html'],
};
mkdirSync('artifacts',{recursive:true});
const destination='artifacts/browser-checks.json';
let report=existsSync(destination)?JSON.parse(readFileSync(destination,'utf8')):null;
if(report?.fingerprint!==fingerprint)report={version,environment:'Headless Chromium/SwiftShader; correctness only, NOT physical-device FPS',fingerprint,sourceHashes,checks:{}};
const requested=process.argv.slice(2);if(!requested.length)requested.push(...Object.keys(checks));
for(const name of requested){
 if(!checks[name])throw Error('Unknown check '+name);
 const log=`artifacts/app-${version}-${name}.log`,fd=openSync(log,'w'),started=Date.now();
 console.log('Checking:',name);
 const result=spawnSync(process.execPath,checks[name],{stdio:['ignore',fd,fd],env:process.env,timeout:900000});closeSync(fd);
 report.checks[name]={command:[process.execPath,...checks[name]],testScriptSha256:hash(checks[name][0]),started:new Date(started).toISOString(),elapsedMs:Date.now()-started,exitCode:result.status,signal:result.signal,error:result.error?.message||null,log,logSha256:hash(log)};
 report.allRequiredChecksPassed=Object.keys(checks).every(k=>report.checks[k]?.exitCode===0);
 writeFileSync(destination,JSON.stringify(report,null,2)+'\n');
 console.log(result.status===0?'Passed:':'FAILED:',name,'in',report.checks[name].elapsedMs+'ms');
 if(result.status!==0){console.error(readFileSync(log,'utf8').slice(-10000));process.exit(1);}
}
console.log('Receipt:',resolve(destination));
