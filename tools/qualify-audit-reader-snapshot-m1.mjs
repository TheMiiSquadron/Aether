import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import * as fs from 'node:fs';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';

const require=createRequire(resolve('homes/windows/package.json'));
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
const evidence=fs.mkdtempSync(resolve('.evidence/m1-b-audit-reader-snapshot-'));
const root=fs.mkdtempSync(resolve('.fixtures/m1-b-audit-reader-snapshot-'));
const report=join(evidence,'result.json'), checks=[];
const emit=(status)=>fs.writeFileSync(report,JSON.stringify({status,node:process.version,platform:process.platform,checks},null,2)+'\n');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const overall=setTimeout(()=>{emit('deadline-exceeded');process.exit(2);},180000);
async function check(name,run,deadlineMs=10000){
 const start=performance.now();
 try{
  const details=await run(),ms=performance.now()-start;
  assert.ok(ms<=deadlineMs,'check exceeded its declared deadline');
  checks.push({name,status:'passed',ms,...details});
 }catch(e){checks.push({name,status:'failed',ms:performance.now()-start,error:String(e)});}
 emit('in-progress');
}
const key=randomBytes(32), wrongKey=randomBytes(32);
const chunk=Buffer.alloc(1024*1024,'x');
const expected=Buffer.concat([Buffer.alloc(65536,'A'),Buffer.alloc(65536,'B'),Buffer.alloc(45019,'C')]);
const alternate=Buffer.alloc(expected.length,'D');
const filename='legacy-home-audit.jsonl';
const base=join(root,'original.aether-audit'), second=join(root,'alternate.aether-audit');
const fixture=join(root,filename), cases=join(root,'cases');
fs.mkdirSync(cases);
const signal=new AbortController().signal;

try{
 const {build}=require('esbuild');
 const bundle=join(evidence,'codec.cjs'), cli=join(evidence,'audit-reader.cjs');
 const options={bundle:true,platform:'node',format:'cjs',target:'node24',logLevel:'silent'};
 await build({...options,entryPoints:['homes/windows/src/audit-export.ts'],outfile:bundle});
 await build({...options,entryPoints:['homes/windows/src/audit-reader.ts'],outfile:cli});
 const codec=require(bundle);
 const {drainAuditExport,readAuditExport,writeAuditExport,verifyAuditExport}=codec;
 const adapter={selectedPath:()=>fixture,verifySelection:()=>true};
 function selection(sha256,bytes){
  const body={version:3,files:[{name:filename,bytes,sha256}],from:0,through:0,last:'0'.repeat(64),unfinalizedWindows:0};
  return {...body,digest:hash(JSON.stringify(body))};
 }
 async function writeFixture(data,archive){
  fs.writeFileSync(fixture,data);
  return writeAuditExport(adapter,selection(hash(data),data.length),archive,key,signal);
 }
 await writeFixture(expected,base);
 await writeFixture(alternate,second);
 const original=fs.readFileSync(base);
 const casesPath=name=>join(cases,name+'.aether-audit');
 function restored(name){const path=casesPath(name);fs.copyFileSync(base,path,fs.constants.COPYFILE_EXCL);return path;}
 function change(path,offset){
  const fd=fs.openSync(path,'r+');
  try{
   const byte=Buffer.alloc(1);
   assert.equal(fs.readSync(fd,byte,0,1,offset),1);
   byte[0]=byte[0]===97?98:97;
   assert.equal(fs.writeSync(fd,byte,0,1,offset),1);
  }finally{fs.closeSync(fd);}
 }
 const firstTag=original.indexOf('"tag":"')+7;
 const lastTag=original.lastIndexOf('"tag":"')+7;
 assert.ok(firstTag>7&&lastTag>firstTag);

 await check('Valid legacy-format archive verifies and emits its exact multiple chunks',()=>{
  const actual=[];
  readAuditExport(base,key,(name,bytes)=>{assert.equal(name,filename);actual.push(Buffer.from(bytes));});
  assert.equal(actual.length,3);assert.deepEqual(Buffer.concat(actual),expected);
  assert.equal(verifyAuditExport(base,key).files[0].sha256,hash(expected));
 });
 const mutations=[
  ['in-place modification',(path)=>change(path,firstTag)],
  ['valid archive replacement',(path)=>{fs.renameSync(path,path+'.original');fs.copyFileSync(second,path,fs.constants.COPYFILE_EXCL);assert.equal(verifyAuditExport(path,key).files[0].sha256,hash(alternate));}],
  ['file truncation',(path)=>fs.truncateSync(path,original.length-120)],
  ['final manifest corruption',(path)=>change(path,lastTag)]
 ];
 for(const [name,mutate] of mutations){
  await check('After authentication and before display: '+name+' cannot alter verified output',()=>{
   const path=restored('late-'+name.replaceAll(' ','-'));
   const output=[];
   readAuditExport(path,key,(file,data)=>{
    // The first borrowed chunk is ready only after full authentication.
    // Alter the path before handing that chunk to the display sink.
    if(output.length===0){mutate(path);assert.notEqual(hash(fs.readFileSync(path)),hash(original));}
    assert.equal(file,filename);output.push(Buffer.from(data));
   });
   assert.deepEqual(Buffer.concat(output),expected);
  });
 }
 const preflightCases=[
  ['in-place-change',(path)=>change(path,firstTag),key],
  ['truncation',(path)=>fs.truncateSync(path,original.length-120),key],
  ['manifest-corruption',(path)=>change(path,lastTag),key],
  ['unauthenticated-trailing-data',(path)=>fs.appendFileSync(path,'{}\n'),key],
  ['wrong-key',()=>{},wrongKey],
 ];
 for(const [name,mutate,suppliedKey] of preflightCases)await check('Invalid '+name+' before verification emits zero plaintext',()=>{
  const path=restored('early-'+name);mutate(path);let outputs=0;
  assert.throws(()=>readAuditExport(path,suppliedKey,()=>outputs++));assert.equal(outputs,0);
  return {plaintextCallbacks:outputs};
 });
 await check('Yielded plaintext is scrubbed after advancing and after iterator close',()=>{
  let first,second;
  readAuditExport(base,key,(_file,data)=>{
   if(!first){first=data;assert.equal(first[0],65);return;}
   second=data;assert.ok(first.every(x=>x===0));assert.equal(second[0],66);return false;
  });
  assert.ok(second.every(x=>x===0));
 });
 await check('Reject a file above the 128 MiB ciphertext intake bound before any display',()=>{
  const path=join(root,'oversized.aether-audit');
  const fd=fs.openSync(path,'wx');
  try{fs.ftruncateSync(fd,128*1024*1024+1);}finally{fs.closeSync(fd);}
  try{let outputs=0;assert.throws(()=>readAuditExport(path,key,()=>outputs++),/INVALID_EXPORT/);assert.equal(outputs,0);}
  finally{fs.unlinkSync(path);}
 });

 // Simulate only stdin's TTY marker/raw flag in automation; stdout stays a real,
 // initially unread OS pipe. The synthetic key is sent on stdin, never argv.
 const terminalShim=join(evidence,'stdin-tty-shim.cjs');
 fs.writeFileSync(terminalShim,"Object.defineProperties(process.stdin,{isTTY:{value:true},setRawMode:{value:()=>process.stdin}});\n");
 const replacementLocation=join(root,'portable-copy');fs.mkdirSync(replacementLocation);
 fs.copyFileSync(cli,join(replacementLocation,'audit-reader.cjs'),fs.constants.COPYFILE_EXCL);
 // Observe only synthetic buffer cleanup in a real child process whose parent
 // closes stdout. Emit booleans on stderr, never any key or data.
 const outputFailureObserver=join(evidence,'stdout-failure-observer.cjs');
 fs.writeFileSync(outputFailureObserver,`
  const originalFrom=Buffer.from;
  let input,owned,borrowed;
  Buffer.from=function(value,...args){
   const result=originalFrom.call(Buffer,value,...args);
   if(typeof value==='string'&&value.length===64&&args[0]==='hex'&&!input)input=result;
   if(input&&value===input)owned=result;
   return result;
  };
  const write=process.stdout.write;
  process.stdout.write=function(value,...args){
   if(Buffer.isBuffer(value))borrowed=value;
   return write.call(this,value,...args);
  };
  process.once('exit',()=>{
   const clean=b=>!!b&&b.every(x=>x===0);
   require('node:fs').writeSync(2,'CLEANUP '+JSON.stringify({input:clean(input),owned:clean(owned),lastChunk:clean(borrowed)})+'\\n');
  });
 `);
 function launchCLI(path,useKey,breakOutput=false){return new Promise((yes,no)=>{
  const env={...process.env};
  for(const n of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'])delete env[n];
  const child=spawn(process.execPath,['--require',terminalShim,...(breakOutput?['--require',outputFailureObserver]:[]),join(replacementLocation,'audit-reader.cjs'),path],{
   cwd:replacementLocation,env,stdio:['pipe','pipe','pipe'],windowsHide:true
  });
  let stderr='',timer,delay;const stdout=[];
  child.on('error',no);child.stdin.on('error',no);
  child.stderr.setEncoding('utf8');child.stderr.on('data',s=>stderr+=s);
  if(breakOutput)child.stdout.once('data',b=>{stdout.push(b);child.stdout.destroy();});
  else delay=setTimeout(()=>child.stdout.on('data',b=>stdout.push(b)),100);
  timer=setTimeout(()=>{child.kill();no(new Error('portable reader deadline'));},5000);
  child.once('close',(code)=>{clearTimeout(delay);clearTimeout(timer);yes({code,stderr,stdout:Buffer.concat(stdout)});});
  child.stdin.end(useKey.toString('hex')+'\n');
 });}
 await check('Standalone CLI in a different working directory preserves exact bytes through redirected stdout',async()=>{
  const result=await launchCLI(base,key);
  assert.equal(result.code,0);assert.match(result.stderr,/Recovery key \(hidden/);
  assert.ok(!result.stderr.includes(key.toString('hex')));
  assert.deepEqual(result.stdout,Buffer.concat([Buffer.from('\n--- '+filename+' ---\n'),expected]));
  return {exitCode:result.code,stdoutBytes:result.stdout.length,automatedStdinTtyShim:true};
 });
 for(const [name,mutate,suppliedKey] of preflightCases)await check('Standalone CLI rejects '+name+' without any stdout',async()=>{
  const path=restored('cli-'+name);mutate(path);
  const result=await launchCLI(path,suppliedKey);
  assert.equal(result.code,1);assert.equal(result.stdout.length,0);
  assert.match(result.stderr,/Archive could not be read or authenticated/);
  assert.ok(!result.stderr.includes(suppliedKey.toString('hex')));
  return {exitCode:result.code,stdoutBytes:result.stdout.length,automatedStdinTtyShim:true};
 });
 await check('Actual broken stdout unwinds CLI key ownership and reports a controlled output failure',async()=>{
  const result=await launchCLI(base,key,true);
  assert.equal(result.code,1);
  assert.match(result.stderr,/Authenticated archive output could not be completed/);
  assert.doesNotMatch(result.stderr,/Unhandled 'error' event/);
  assert.ok(!result.stderr.includes(key.toString('hex')));
  const cleanup=JSON.parse(result.stderr.split('CLEANUP ')[1].trim());
  assert.deepEqual(cleanup,{input:true,owned:true,lastChunk:true});
  return {exitCode:result.code,controlledBrokenPipe:true,buffersCleared:cleanup,automatedStdinTtyShim:true};
 });
 const multiInputs=[
  {name:'legacy-home-audit.jsonl',content:expected},
  {name:'00000001.jsonl',content:Buffer.from('one distinct file\n')},
  {name:'00000002.jsonl',content:Buffer.concat([Buffer.alloc(65536,'P'),Buffer.alloc(819,'Q')])}
 ];
 const multiArchive=join(root,'multi.aether-audit'), multiDir=join(root,'multi-input');
 fs.mkdirSync(multiDir);
 const selectionBody={version:3,files:multiInputs.map(({name,content})=>({name,bytes:content.length,sha256:hash(content)})),
  from:1,through:2,last:'0'.repeat(64),unfinalizedWindows:0};
 for(const {name,content} of multiInputs)fs.writeFileSync(join(multiDir,name),content,{flag:'wx'});
 const multiAdapter={selectedPath:name=>join(multiDir,name),verifySelection:()=>true};
 await writeAuditExport(multiAdapter,{...selectionBody,digest:hash(JSON.stringify(selectionBody))},multiArchive,key,signal);
 const multiCiphertext=fs.readFileSync(multiArchive);
 const multiRowTags=[...multiCiphertext.toString('utf8').matchAll(/"tag":"/g)].map(m=>m.index+7);
 assert.equal(multiRowTags.length,7); // 3 + 1 + 2 chunks, plus final manifest.
 await check('Multi-file codec preserves ordered attribution and exact 3/1/2 chunk bytes',()=>{
  const emitted=[];
  readAuditExport(multiArchive,key,(file,data)=>{emitted.push({file,data:Buffer.from(data)});});
  const want=multiInputs.flatMap(({name,content})=>{
   const rows=[];
   for(let i=0;i<content.length;i+=65536)rows.push({file:name,data:content.subarray(i,i+65536)});
   return rows;
  });
  assert.deepEqual(emitted,want);
  assert.deepEqual(verifyAuditExport(multiArchive,key).files.map(({name,chunks})=>({name,chunks})),
   multiInputs.map(({name,content})=>({name,chunks:Math.ceil(content.length/65536)})));
  return {chunkCounts:[3,1,2],files:3};
 });
 await check('Multi-file CLI preserves exact file headers, order, boundaries and bytes',async()=>{
  const result=await launchCLI(multiArchive,key);
  const want=Buffer.concat(multiInputs.flatMap(({name,content})=>[Buffer.from('\n--- '+name+' ---\n'),content]));
  assert.equal(result.code,0);assert.deepEqual(result.stdout,want);
  assert.ok(!result.stderr.includes(key.toString('hex')));
  return {exitCode:result.code,stdoutBytes:result.stdout.length,files:3,automatedStdinTtyShim:true};
 });
 for(const [name,offset] of [['third file',multiRowTags[4]],['final manifest',multiRowTags.at(-1)]])
  await check('Multi-file '+name+' authentication failure emits no earlier file plaintext',async()=>{
   const path=casesPath('multi-'+name.replaceAll(' ','-'));
   fs.copyFileSync(multiArchive,path,fs.constants.COPYFILE_EXCL);change(path,offset);
   let outputs=0;
   assert.throws(()=>readAuditExport(path,key,()=>{outputs++;}),/EXPORT_AUTHENTICATION_FAILED/);assert.equal(outputs,0);
   await assert.rejects(drainAuditExport(path,key,async()=>{outputs++;}),/EXPORT_AUTHENTICATION_FAILED/);assert.equal(outputs,0);
   const result=await launchCLI(path,key);
   assert.equal(result.code,1);assert.equal(result.stdout.length,0);
   return {exitCode:result.code,stdoutBytes:result.stdout.length,plaintextCallbacks:outputs,automatedStdinTtyShim:true};
  });

 // Test-only capture of the actual Buffer copy, while it is still in scope.
 // There are no production hooks, key dumps, or nondeterministic GC assertions.
 async function observeCopy(input,exercise){
  const before=Buffer.from(input), originalFrom=Buffer.from, copies=[];
  Buffer.from=function(value,...args){
   const result=originalFrom.call(Buffer,value,...args);
   if(value===input)copies.push(result);
   return result;
  };
  try{await exercise(copies,before);}
  finally{Buffer.from=originalFrom;}
  assert.equal(copies.length,1);
  assert.notEqual(copies[0],input);
  assert.ok(copies[0].every(byte=>byte===0),'reader-owned key is not zero after scope exit');
  assert.deepEqual(input,before,'reader unexpectedly changed the caller-owned key');
  before.fill(0);
 }
 await check('Private key survives caller overwrite during async display and is wiped on success',()=>observeCopy(key,async(copies,before)=>{
  const payload=[],borrowed=[];
  await drainAuditExport(base,key,async(_file,data)=>{
   assert.equal(copies.length,1);assert.notEqual(copies[0],key);assert.deepEqual(copies[0],before);
   if(borrowed.length)assert.ok(borrowed.at(-1).every(byte=>byte===0));
   borrowed.push(data);
   if(payload.length===0)key.fill(0);
   await new Promise(yes=>setImmediate(yes));
   payload.push(Buffer.from(data));
  }).finally(()=>before.copy(key));
  assert.deepEqual(Buffer.concat(payload),expected);
  assert.ok(borrowed.every(row=>row.every(byte=>byte===0)));
 }));
 await check('Private key is wiped after failed authentication without output',()=>observeCopy(wrongKey,async()=>{
  let outputs=0;
  await assert.rejects(drainAuditExport(base,wrongKey,async()=>{outputs++;}),/EXPORT_AUTHENTICATION_FAILED/);
  assert.equal(outputs,0);
 }));
 await check('Private key and borrowed chunk are wiped on explicit early stop',()=>observeCopy(key,()=>{
  let count=0,borrowed;
  readAuditExport(base,key,(_file,data)=>{count++;borrowed=data;return false;});
  assert.equal(count,1);assert.ok(borrowed.every(byte=>byte===0));
 }));
 await check('Private key and borrowed chunk are wiped on synchronous output throw',()=>observeCopy(key,()=>{
  let borrowed;
  assert.throws(()=>readAuditExport(base,key,(_file,data)=>{borrowed=data;throw Error('SYNTHETIC_SINK_FAILURE');}),/SYNTHETIC_SINK_FAILURE/);
  assert.ok(borrowed.every(byte=>byte===0));
 }));
 await check('Private key and borrowed chunk are wiped on asynchronous output rejection',()=>observeCopy(key,async()=>{
  let borrowed;
  await assert.rejects(drainAuditExport(base,key,async(_file,data)=>{
   borrowed=data;await new Promise(yes=>setImmediate(yes));throw Error('SYNTHETIC_SINK_FAILURE');
  }),/SYNTHETIC_SINK_FAILURE/);
  assert.ok(borrowed.every(byte=>byte===0));
 }));
 await check('There is no public prepared iterator or key lease to start or abandon',()=>{
  assert.equal('prepareAuditExport' in codec,false);
 });

 await check('Reader capacity: authenticate and stream exactly 63 MiB of synthetic data',async()=>{
  const count=63, bytes=count*chunk.length, inputHash=createHash('sha256'), fd=fs.openSync(fixture,'w');
  try{for(let i=0;i<count;i++){fs.writeFileSync(fd,chunk);inputHash.update(chunk);}}finally{fs.closeSync(fd);}
  const digest=inputHash.digest('hex'), path=join(root,'capacity.aether-audit');
  const {bytes:archiveBytes}=await writeAuditExport(adapter,selection(digest,bytes),path,key,signal);
  const start=performance.now(), resultHash=createHash('sha256');let read=0;
  readAuditExport(path,key,(name,data)=>{assert.equal(name,filename);resultHash.update(data);read+=data.length;});
  const readerMs=performance.now()-start, overallProcessPeakRssBytes=process.resourceUsage().maxRSS*1024;
  assert.equal(read,bytes);assert.equal(resultHash.digest('hex'),digest);
  assert.ok(readerMs<=60000);assert.ok(overallProcessPeakRssBytes<=2147483648);
  return {fixtureBytes:bytes,archiveBytes,readerMs,overallProcessPeakRssBytes,readerDeadlineMs:60000,scope:'Synthetic archive; process-lifetime RSS includes archive generation and the earlier cases.'};
 },120000);
}catch(e){checks.push({name:'qualification harness setup/execution',status:'failed',error:String(e)});}
finally{key.fill(0);wrongKey.fill(0);chunk.fill(0);clearTimeout(overall);}
const failed=checks.filter(c=>c.status!=='passed').length;
emit(failed?'failed':'passed');
console.log(JSON.stringify({evidence,passed:checks.length-failed,failed}));
process.exitCode=failed?1:0;
