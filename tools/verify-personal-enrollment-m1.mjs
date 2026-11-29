// Read-only post-migration checks. Retired keys are used only in private in-memory TLS fixtures.
// No listener, trust mutation, approval injection, data operation or credential output.
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {readFileSync,writeFileSync,existsSync,readdirSync,lstatSync} from 'node:fs';
import {createHash,createPrivateKey,X509Certificate} from 'node:crypto';
import {Duplex,PassThrough} from 'node:stream';
import tls from 'node:tls';
import assert from 'node:assert/strict';
const require=createRequire(resolve('homes/windows/package.json'));
const {EnrollmentStore,loadCredentials,native,guardedRoot}=require(resolve('.cache/m1/personal-migration-library.cjs'));
const evidence=JSON.parse(readFileSync('.evidence/m1-b-personal-migration/latest.json','utf8')).evidence;
const before=JSON.parse(readFileSync(join(evidence,'before.json'),'utf8'));
const manifest=JSON.parse(readFileSync(join(evidence,'production-deployment-manifest.json'),'utf8'));
const helper=join(manifest.coreDirectory,'aether-local.exe');
const sha=value=>createHash('sha256').update(value).digest('hex');
const result={at:new Date().toISOString(),status:'pending',networkListeners:false,retiredKeysNeverReactivated:true,checks:[]};
function record(name,passed,details={}){result.checks.push({name,passed,...details});assert.equal(passed,true,name);}
function oldProfile(path){const clear=native(helper,'unprotect',readFileSync(guardedRoot(path)));try{return JSON.parse(clear.toString());}finally{clear.fill(0);}}
function memoryHandshake(serverIdentity,clientIdentity,expectedRejection){
 return new Promise((yes,no)=>{
  const a=new PassThrough(),b=new PassThrough();
  const serverWire=Duplex.from({readable:a,writable:b}),clientWire=Duplex.from({readable:b,writable:a});
  serverWire.on('error',()=>{});clientWire.on('error',()=>{});
  let client,finished=false,clientSecure=false,serverSecure=false;
  const outcome={clientAuthorized:false,serverAuthorized:false,rejected:false,side:null,errorCode:null};
  const server=tls.createServer({cert:serverIdentity.cert,key:serverIdentity.key,ca:[current.home.cert],requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3'},socket=>{
   serverSecure=true;outcome.serverAuthorized=socket.authorized&&socket.getPeerCertificate().fingerprint256===current.home.fingerprint;
   socket.on('error',()=>{});if(!expectedRejection&&clientSecure)finish();
  });
  function finish(error){if(finished)return;finished=true;clearTimeout(timer);client?.destroy();clientWire.destroy();serverWire.destroy();a.destroy();b.destroy();server.close(()=>{});error?no(error):yes(outcome);}
  function reject(side,error){if(finished)return;outcome.rejected=true;outcome.side=side;outcome.errorCode=error?.code??'TLS_REJECTED';if(side!==expectedRejection)finish(Error('Unexpected TLS rejection side'));else finish();}
  const timer=setTimeout(()=>finish(Error('In-memory TLS deadline')),5000);
  server.on('error',error=>finish(error));server.on('tlsClientError',error=>reject('server',error));
  client=tls.connect({socket:clientWire,cert:clientIdentity.cert,key:clientIdentity.key,ca:[current.core.cert],servername:'Aether-Core',rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3'});
  client.on('error',error=>reject('client',error));client.once('secureConnect',()=>{clientSecure=true;outcome.clientAuthorized=client.authorized&&client.getPeerCertificate().fingerprint256===current.core.fingerprint;if(!expectedRejection&&serverSecure)finish();});
  assert.equal(server.listening,false);server.emit('connection',serverWire);
 });
}
let current;
try{
 for(const [file,hash]of [['aether-local.exe',manifest.helperSha],['node.exe',manifest.nodeSha],['core.cjs',manifest.coreSha],['owner-verifier.exe',manifest.ownerHelperSha],['stop-enrollment-core.ps1',manifest.quiesceSha]])record('Pinned artifact '+file,sha(readFileSync(join(manifest.coreDirectory,file)))===hash);
 const store=new EnrollmentStore(before.root,helper),state=store.read();current=loadCredentials(before.root,helper);
 record('Managed generation 1 is durable and active',state.state.version===2&&state.state.generation===1&&!state.state.revoked&&existsSync(store.witnessPath));
 for(const key of ['installationId','ownerId','assistantId'])record('Preserved '+key,current[key]===before[key]);
 record('Legacy revocation guard retained',readFileSync(join(before.root,'security','revoked'),'utf8')==='managed-trust-v2-required\n');
 const changed=before.files.filter(f=>!existsSync(f.path)||sha(readFileSync(f.path))!==f.sha256);
 record('Original data, preferences, encrypted legacy profile and recovery evidence preserved',changed.length===0,{filesChecked:before.files.length,changedCount:changed.length});
 const oldProfiles=[oldProfile(join(before.root,'security','credentials.dpapi'))];
 const history=join(before.root,'security','enrollment-history');for(const d of readdirSync(history)){const path=guardedRoot(join(history,d,'credentials.dpapi'));if(existsSync(path))oldProfiles.push(oldProfile(path));}
 record('Both historical profiles located',oldProfiles.length===2);
 const positive=await memoryHandshake(current.core,current.home,null);
 record('Current configured mutual TLS succeeds in memory',positive.clientAuthorized&&positive.serverAuthorized);
 for(let i=0;i<oldProfiles.length;i++){
  const old=oldProfiles[i];for(const key of ['installationId','ownerId','assistantId'])assert.equal(old[key],before[key]);
  for(const role of ['core','home']){const c=new X509Certificate(old[role].cert);assert.equal(c.fingerprint256,old[role].fingerprint);assert.ok(c.checkPrivateKey(createPrivateKey(old[role].key)));record('Historical '+i+' '+role+' fingerprint retired',state.state.retired.includes(old[role].fingerprint)&&current[role].fingerprint!==old[role].fingerprint);}
  const home=await memoryHandshake(current.core,old.home,'server');record('Historical '+i+' Home rejected by current Core TLS policy',home.rejected,{transport:'in-memory TLS; same current certificate, CA and pin profile',...home});
  const core=await memoryHandshake(old.core,current.home,'client');record('Historical '+i+' Core rejected by current Home TLS policy',core.rejected,{transport:'in-memory TLS; no active endpoint replacement',...core});
 }
 const audit=readFileSync(join(before.root,'logs','home-audit.jsonl'));
 record('Original ordinary audit retained as unchanged prefix',audit.length>=before.audit.bytes&&sha(audit.subarray(0,before.audit.bytes))===before.audit.sha256,{bytesBefore:before.audit.bytes,bytesAfter:audit.length});
 const metadata=JSON.parse(store.exportMetadata().toString());
 record('Fresh owner verification consumption matches committed operation',metadata.events.some(v=>v.operation===state.state.operation&&v.outcome==='verification-consumed'));
 record('Journal remains within approved budget',store.capacity().used<=262144,{used:store.capacity().used,limit:262144});
 const collect=p=>{guardedRoot(p);if(!existsSync(p))return[];const s=lstatSync(p);if(s.isDirectory())return readdirSync(p).flatMap(n=>collect(join(p,n)));assert.ok(s.isFile());return[p];};
 const dataFiles=collect(join(before.root,'data')),priorData=before.files.filter(f=>f.path.startsWith(join(before.root,'data')+'\\')).map(f=>f.path);
 record('Personal data file set unchanged',JSON.stringify(dataFiles.sort())===JSON.stringify(priorData.sort()));
 result.status='passed';result.managedRevision=state.revision;result.operation=state.state.operation;
}catch(error){result.status='failed';result.error=String(error);process.exitCode=1;}
writeFileSync(join(evidence,'post-migration-verification.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({status:result.status,checks:result.checks.length,failed:result.checks.filter(c=>!c.passed).map(c=>c.name),error:result.error??null,networkListeners:false}));
