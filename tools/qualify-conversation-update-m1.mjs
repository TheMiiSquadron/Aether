import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname,sep} from 'node:path';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import Database from 'better-sqlite3';
import {deploy,inventory} from './same-profile-update.mjs';
import {openBoundConversationDatabase} from '../dist/src/conversations/store.js';
import {inspectManagedConversation,inspectManagedConversationReview,restoreManagedConversationForReview} from '../dist/src/conversations/maintenance.js';

const read=p=>JSON.parse(fs.readFileSync(p));
const write=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2));
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
if(process.argv[2]==='interrupt'){
 const config=read(process.argv[3]);
 assert.ok(config.root.startsWith(resolve('.fixtures')+sep));
 await deploy(config,'update',phase=>{if(phase===process.argv[4])process.exit(77);});
 process.exit(1);
}

const earlier=read(process.argv[2]),meta=read(process.argv[3]);
assert.ok(meta.production&&meta.existingInstallationOnly&&!meta.qualificationRoot&&!meta.qualificationInspector&&meta.conversationsEnabled);
assert.ok(resolve(meta.coreDirectory).startsWith(resolve('.cache/m1')+sep));
const out=fs.mkdtempSync(resolve('.evidence/m1-c-foundation/core-update-'));
const base=fs.mkdtempSync(resolve('.fixtures/m1-c-upgrade-'));
const root=join(base,'Aether');
fs.mkdirSync(root);
const retention=fs.mkdtempSync(resolve('.cache/m1/m1-c-retained-'));
const previousDir=join(retention,'previous');
const priorInventory=Object.fromEntries(earlier.files.map(v=>[v.path,v.sha256]));
assert.deepEqual(inventory(earlier.root),priorInventory);
fs.cpSync(earlier.root,previousDir,{recursive:true});
function descriptor(directory,name,pins,conversationSchema){
 assert.deepEqual(inventory(directory),pins);
 const path=join(out,name+'-inventory.json');
 write(path,pins);
 return {directory,inventory:path,inventorySha256:sha(path),securityProfile:3,conversationSchema};
}
const previous=descriptor(previousDir,'previous',priorInventory,0);
const candidate=descriptor(dirname(meta.coreDirectory),'candidate',inventory(dirname(meta.coreDirectory)),5);
assert.notEqual(priorInventory['core/core.cjs'],meta.coreSha);
const require=createRequire(resolve('homes/windows/package.json'));
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
const library=join(out,'fixture.cjs');
await require('esbuild').build({stdin:{contents:['enrollment','enrollment-store','safety-store','trust']
 .map(name=>"export * from './homes/windows/src/"+name+".ts';").join('\n'),resolveDir:resolve('.')},bundle:true,platform:'node',format:'cjs',outfile:library});
const lib=require(library),helper=join(previousDir,'core/aether-local.exe');
const c=lib.bootstrap(root,helper);
const controller=new lib.EnrollmentController(root,helper,()=> 'S-1-5-21-100-200-300-1001',
 async b=>({binding:lib.bindingHash(b),verifiedAt:Date.now()}),async()=>{},async()=>({state:'disconnected',message:'Disposable seed'}));
controller.begin();assert.equal((await controller.settled()).state,'enrolled');
const safety=new lib.SafetyStore(root,helper);
safety.initialize(c.ownerId,c.installationId);
controller.store.enableOperationsProfile();
assert.ok(safety.request('pause').durable);
const {installationId,ownerId,assistantId}=c;
const identity={installationId,ownerId,assistantId},owner={installationId,id:ownerId,role:'user'};
const trustBefore=controller.store.read(),credentialFile=join(root,'security/credentials.dpapi'),cred=sha(credentialFile);
const data=join(root,'data'),native=join(meta.coreDirectory,'conversation-sqlite.node'),dbFile=join(data,'conversations.sqlite');
const seed=openBoundConversationDatabase(data,identity,native);
const conversation=seed.create(owner,'Existing migration conversation');
seed.acceptSend(owner,{conversationId:conversation.id,clientId:randomUUID(),idempotencyKey:randomUUID(),text:'Existing durable message'});
seed.saveDraft(owner,conversation.id,0,'Existing private draft');
seed.close();
const historical=new Database(dbFile);
historical.exec('DROP TABLE generation_checkpoints; DROP TABLE generation_responses; DROP TABLE generation_terminal; PRAGMA user_version=4;');
historical.close();
const prior=inspectManagedConversation(root,identity,native);
assert.equal(prior.version,4);
const pointer=join(out,'active.json'),config={root,pointer,retention,evidence:out,previous,candidate,allowCoreUpgrade:true};
const configFile=join(out,'config.json');
const executable=join(previousDir,'Aether-win32-x64/Aether.exe');
const {conversationSchema:_legacySchema,...legacyPackage}=previous;
write(pointer,{version:1,securityProfile:3,profile:'operations-production',executable,coreDirectory:join(previousDir,'core'),
 exeSha256:sha(executable),asarSha256:sha(join(dirname(executable),'resources/app.asar')),existingRoot:root,existingInstallationOnly:true,package:legacyPackage});
write(configFile,config);
const env={...process.env,LOCALAPPDATA:base};
for(const key of Object.keys(env))if(/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(key))delete env[key];
const checks=[];
function record(name,result={}){
 checks.push({name,...result});
 write(join(out,'results.json'),checks);
 console.log(name);
}
async function stopPackage(pkg){
 const installed=join(pkg.directory,'Aether-win32-x64/Aether.exe');
 const close=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',resolve('tools/same-profile-window.ps1'),'close'],
  {env:{...env,AETHER_UPDATE_EXE:installed},encoding:'utf8',timeout:15000,windowsHide:true});
 assert.equal(close.status,0,close.stderr);
 const core=join(pkg.directory,'core'),script=join(core,'stop-enrollment-core.ps1');
 await lib.quiesceCore(root,core,script,sha(script));
}
function interruptedAt(phase){
 const result=spawnSync(process.execPath,[import.meta.filename,'interrupt',configFile,phase],{env:{...env,LOCALAPPDATA:process.env.LOCALAPPDATA},windowsHide:true,timeout:55000,encoding:'utf8'});
 fs.writeFileSync(join(out,'interrupt-'+phase+'.log'),(result.stdout??'')+(result.stderr??''));
 assert.equal(result.status,77,result.stderr||String(result.error));
 assert.equal(Number(fs.readFileSync(pointer+'.update.lock')),result.pid);
 fs.unlinkSync(pointer+'.update.lock');
 return read(pointer+'.update.json');
}
function checkSecurity(expected){
 assert.deepEqual(controller.store.read(),trustBefore);
 assert.equal(sha(credentialFile),cred);
 assert.deepEqual(safety.read(),expected);
}
try{
 const earlierApp=spawn(executable,[],{env,detached:true,stdio:'ignore'});
 earlierApp.unref();
 const audit=join(root,'logs/operational-audit/00000001.jsonl'),until=Date.now()+12000;
 while((!fs.existsSync(audit)||!fs.readFileSync(audit,'utf8').includes('status-open'))&&Date.now()<until)await delay(100);
 assert.ok(fs.readFileSync(audit,'utf8').includes('status-open'));
 const paused=safety.read();
 await assert.rejects(deploy({...config,previous:{...previous,directory:candidate.directory}},'update'),/Legacy package review is required/);
 await assert.rejects(deploy({...config,candidate:{...candidate,conversationSchema:4}},'update'),/Unsupported conversation package profile/);
 const interrupted=interruptedAt('migrated');
 assert.equal(read(pointer).executable,executable);
 const migrated=inspectManagedConversation(root,identity,native);
 assert.equal(migrated.version,5);
 for(const [table,hash] of Object.entries(prior.tables)) assert.equal(migrated.tables[table],hash);
 const recovered=await deploy(config,'recover');
 assert.equal(read(pointer).executable,executable);
 assert.deepEqual(inspectManagedConversation(root,identity,native),migrated);
 checkSecurity(paused);
 const backupReview=restoreManagedConversationForReview(root,interrupted.snapshotId,identity,native);
 assert.deepEqual(inspectManagedConversationReview(root,backupReview,identity,native),prior);
 record('Interrupted Core/database migration recovered prior compatible Home without downgrading data',recovered);
 const update=await deploy(config,'update');
 assert.equal(read(pointer).package.conversationSchema,5);
 assert.ok(update.authenticated&&update.paused&&update.conversationRowsPreserved);
 checkSecurity(paused);
 record('Changed Core and schema 5 activated on the same authenticated profile',update);
 await stopPackage(read(pointer).package);
 const edited=openBoundConversationDatabase(data,identity,native);
 assert.equal(edited.readDraft(owner,conversation.id).text,'Existing private draft');
 edited.saveDraft(owner,conversation.id,1,'Newer private draft');
 edited.close();
 assert.ok(safety.request('stop').durable);
 const latestSafety=safety.read(),latest=inspectManagedConversation(root,identity,native);
 const rollback=await deploy(config,'rollback');
 assert.ok(rollback.authenticated&&rollback.conversationRowsPreserved);
 assert.equal(read(pointer).executable,executable);
 assert.deepEqual(inspectManagedConversation(root,identity,native),latest);
 checkSecurity(latestSafety);
 record('Compatible rollback retains newer draft, schema, trust and Stop state',rollback);
 interruptedAt('published');
 assert.equal(read(pointer).package.conversationSchema,5);
 const again=await deploy(config,'recover');
 assert.ok(again.authenticated&&again.conversationRowsPreserved);
 assert.equal(read(pointer).package.conversationSchema,5);
 checkSecurity(latestSafety);
 await stopPackage(read(pointer).package);
 assert.deepEqual(inspectManagedConversation(root,identity,native),latest);
 record('Interruption after activation recovered the committed package with restrictions intact',again);
} finally {
 const packages=[read(pointer).package];
 if(fs.existsSync(pointer+'.update.json')){
  const pending=read(pointer+'.update.json');
  for(const pkg of [pending.from,pending.target])if(!packages.some(p=>p.directory===pkg.directory))packages.push(pkg);
 }
 for(const pkg of packages)await stopPackage(pkg);
 console.log(JSON.stringify({evidence:out,checks}));
}
