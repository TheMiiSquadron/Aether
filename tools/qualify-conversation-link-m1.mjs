import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {join,resolve,sep} from 'node:path';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {PassThrough} from 'node:stream';
import Database from 'better-sqlite3';
import {openBoundConversationDatabase} from '../dist/src/conversations/store.js';

const buildRecord=JSON.parse(fs.readFileSync(process.argv[2]??'.cache/m1/stage2-build.json'));
assert.ok(buildRecord.production&&buildRecord.existingInstallationOnly&&buildRecord.conversationsEnabled&&!buildRecord.qualificationInspector);
assert.ok(resolve(buildRecord.coreDirectory).startsWith(resolve('.cache/m1')+sep));
assert.ok(!buildRecord.coreInputs.some(p=>p.includes('better-sqlite3')));
const evidence=fs.mkdtempSync(resolve('.evidence/m1-c-foundation/link-'));
const root=fs.mkdtempSync(resolve('.fixtures/m1-c-link-'));
const core=buildRecord.coreDirectory,helper=join(core,'aether-local.exe');
const require=createRequire(resolve('homes/windows/package.json'));
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
const library=join(evidence,'fixture.cjs');
const exports=['enrollment','enrollment-store','safety-store','trust','priority-control','broker']
  .map(name=>"export * from './homes/windows/src/"+name+".ts';").join('\n');
await require('esbuild').build({stdin:{contents:exports,resolveDir:resolve('.')},bundle:true,platform:'node',format:'cjs',outfile:library,
  define:{__HELPER_SHA__:JSON.stringify(buildRecord.helperSha),__NODE_SHA__:JSON.stringify(buildRecord.nodeSha),__CORE_SHA__:JSON.stringify(buildRecord.coreSha)}});
const lib=require(library);
const identity=lib.bootstrap(root,helper);
const initial=new lib.EnrollmentController(root,helper,()=> 'S-1-5-21-100-200-300-1001',
  async b=>({binding:lib.bindingHash(b),verifiedAt:Date.now()}),async()=>{},async()=>({state:'disconnected',message:'Synthetic fixture'}));
initial.begin();
assert.equal((await initial.settled()).state,'enrolled');
const safety=new lib.SafetyStore(root,helper);
safety.initialize(identity.ownerId,identity.installationId);
initial.store.enableOperationsProfile();
assert.equal(safety.request('pause').paused,true);
const {installationId,ownerId,assistantId}=identity;
const bound={installationId,ownerId,assistantId};
const principal={installationId,id:ownerId,role:'user'};
const data=join(root,'data'),file=join(data,'conversations.sqlite');
const raw='"\t\\'.repeat(10922)+'é';
assert.equal(Buffer.byteLength(raw),32768);
const messages=[raw,'🌙'.repeat(8192),'\uFEFF'+('a'.repeat(32765))];
assert.ok(messages.every(text=>Buffer.byteLength(text)===32768));
const encoded=Buffer.from(raw).toString('base64');
const fixture=openBoundConversationDatabase(data,bound);
const previous=fixture.create(principal,'Prior version title');
fixture.saveDraft(principal,previous.id,0,'do-not-log-draft');
for(const text of messages)fixture.acceptSend(principal,{conversationId:previous.id,clientId:randomUUID(),idempotencyKey:randomUUID(),text});
fixture.close();
const v2=new Database(file);
v2.exec('DROP TABLE generation_checkpoints; DROP TABLE generation_responses; DROP TABLE generation_terminal; DROP TABLE conversation_activity; DROP TABLE conversation_flags; PRAGMA user_version=2;');
const snapshot=join(evidence,'pre-migration.sqlite');
await v2.backup(snapshot);
v2.close();
const sha=path=>createHash('sha256').update(fs.readFileSync(path)).digest('hex');
const snapshotSha=sha(snapshot);
const broker=new lib.Broker(root,core);
const stop=()=>lib.quiesceCore(root,core,join(core,'stop-enrollment-core.ps1'),buildRecord.quiesceSha);
const checks=[];
async function check(label,body){
  const time=performance.now();
  try{await body();checks.push({label,passed:true,ms:performance.now()-time});}
  catch(error){checks.push({label,passed:false,error:String(error)});throw error;}
  finally{fs.writeFileSync(join(evidence,'checks.json'),JSON.stringify(checks,null,2));}
}
const list={after:null,includeArchived:false,limit:100};
const req=(operation,payload)=>broker.request('conversation.'+operation,payload);
const ref=c=>({conversationId:c.id,revision:c.revision});
let c;
try{
  await check('Frame limit is per UTF-8 line including newline, including coalesced frames',async()=>{
    const io=new PassThrough();
    const delivered=[];
    lib.receive(io,v=>delivered.push(v));
    const line=Buffer.from(JSON.stringify({x:'a'.repeat(65527)})+'\n');
    assert.equal(line.length,65536);
    io.write(line.subarray(0,15));
    io.write(Buffer.concat([line.subarray(15),line]));
    assert.equal(delivered.length,2);
    io.write(Buffer.from(' '.repeat(65536)));
    assert.equal(io.destroyed,true);
    const malformed=new PassThrough();lib.receive(malformed,()=>assert.fail('invalid UTF-8 delivered'));
    malformed.write(Buffer.from([34,0xc0,0x80,34,10]));
    assert.equal(malformed.destroyed,true);
  });
  await check('Production Link verifies session, denies injected scope, and leaves send and inference unavailable',async()=>{
    const view=await broker.connect(false);assert.equal(view.state,'connected',view.message);
    const token=broker.token;broker.token=null;
    await assert.rejects(req('list',list),/UNAUTHENTICATED/);
    broker.token=token;
    await assert.rejects(req('open',{conversationId:previous.id,ownerId:randomUUID()}),/INVALID_REQUEST/);
    await assert.rejects(req('open',{conversationId:randomUUID()}),/NOT_FOUND/);
    await assert.rejects(req('send',{}),/AUTHORIZATION_DENIED/);
    await assert.rejects(req('send.reconcile',{}),/AUTHORIZATION_DENIED/);
    await assert.rejects(req('run.start',{}),/AUTHORIZATION_DENIED/);
    await assert.rejects(req('run.checkpoint',{}),/AUTHORIZATION_DENIED/);
    await assert.rejects(broker.request('inference.start'),/AUTHORIZATION_DENIED/);
    await assert.rejects(broker.request('memory.save'),/AUTHORIZATION_DENIED/);
    await assert.rejects(req('title.generate',{}),/AUTHORIZATION_DENIED/);
    const status=await broker.request('home.status');assert.equal(status.conversations,'unavailable');
    assert.equal(status.inference,'unavailable');assert.equal(status.memory,'unavailable');
    assert.equal(status.restrictions.paused,true);
  });
  await check('Production worker migrates version 2 and preserves ordered exact 32 KiB history and drafts',async()=>{
    assert.equal((await req('open',{conversationId:previous.id})).conversation.title,previous.title);
    let after=0;const ids=[];
    while(true){
      const result=await req('history',{conversationId:previous.id,after,limit:100});
      assert.ok(Buffer.byteLength(JSON.stringify({id:'a'.repeat(32),version:'1.0.0',ok:true,result})+'\n')<=65536);
      assert.equal(result.items.length,1);
      const bytes=Buffer.from(result.items[0].textBase64,'base64');
      assert.deepEqual(bytes,Buffer.from(messages[ids.length]));
      assert.equal(bytes.length,32768);
      ids.push(result.items[0].sequence);
      if(result.next===null)break;after=result.next;
    }
    assert.deepEqual(ids,[1,2,3]);
    const saved=await req('draft.read',{conversationId:previous.id});
    assert.equal(Buffer.from(saved.textBase64,'base64').toString(),'do-not-log-draft');
    const latest=await req('draft.save',{conversationId:previous.id,revision:saved.revision,textBase64:encoded});
    assert.equal(latest.textBase64,encoded);
    await assert.rejects(req('draft.save',{conversationId:previous.id,revision:saved.revision,textBase64:encoded}),/CONFLICT/);
    await assert.rejects(req('draft.save',{conversationId:previous.id,revision:latest.revision,textBase64:'/w=='}),/INVALID_REQUEST/);
    await assert.rejects(req('draft.save',{conversationId:previous.id,revision:latest.revision,textBase64:Buffer.alloc(32769,32).toString('base64')}),/INVALID_REQUEST/);
  });
  await check('Create, rename, pin, unpin, archive, unarchive, title search and Trash preserve scope',async()=>{
    c=await req('create',{title:'Private-title-canary'});
    assert.ok(c.id&&c.ownerId===ownerId);
    c=await req('rename',{...ref(c),title:'Rename %_ title'});
    assert.equal((await req('search',{...list,query:'%_'})).items[0].id,c.id);
    c=await req('pin',ref(c));assert.equal(c.pinned,true);
    c=await req('unpin',ref(c));assert.equal(c.pinned,false);
    c=await req('archive',ref(c));assert.equal(c.lifecycle,'archived');
    assert.equal((await req('search',{...list,query:'Rename'})).items.length,0);
    assert.equal((await req('search',{...list,includeArchived:true,query:'rename'})).items[0].id,c.id);
    await assert.rejects(req('draft.save',{conversationId:c.id,revision:0,textBase64:'YQ=='}),/CONFLICT/);
    c=await req('unarchive',ref(c));assert.equal(c.lifecycle,'active');
    const trash=await req('create',{title:'Trash only'});
    const gone=await req('delete',ref(trash));assert.equal(gone.lifecycle,'trashed');
    await assert.rejects(req('open',{conversationId:trash.id}),/NOT_FOUND/);
    await assert.rejects(req('draft.read',{conversationId:trash.id}),/NOT_FOUND/);
    assert.equal((await req('search',{...list,includeArchived:true,query:'Trash only'})).items.length,0);
  });
  await check('Authenticated restart preserves migration, draft and lifecycle; prior snapshot verifies separately',async()=>{
    broker.close();await stop();
    const db=new Database(file,{readonly:true});
    assert.equal(db.pragma('user_version',{simple:true}),5);
    assert.equal(db.prepare("SELECT count(*) AS n FROM conversation_flags WHERE trashed=1").get().n,1);
    db.close();
    const copy=fs.mkdtempSync(resolve('.fixtures/m1-c-snapshot-review-'));
    fs.copyFileSync(snapshot,join(copy,'conversations.sqlite'),fs.constants.COPYFILE_EXCL);
    const reviewed=openBoundConversationDatabase(copy,bound);
    assert.equal(reviewed.open(principal,previous.id).conversation.id,previous.id);
    assert.equal(reviewed.readDraft(principal,previous.id).text,'do-not-log-draft');
    reviewed.close();
    assert.equal(sha(snapshot),snapshotSha);
    assert.deepEqual(fs.readdirSync(copy),['conversations.sqlite']);
    const view=await broker.connect(false);assert.equal(view.state,'connected',view.message);
    assert.equal((await req('draft.read',{conversationId:previous.id})).textBase64,encoded);
    assert.equal((await req('open',{conversationId:c.id})).conversation.contextEpoch,c.contextEpoch);
  });
  await check('Busy SQLite does not stall status or priority Pause; no timed-out request is replayed',async()=>{
    broker.close();await stop();
    const db=new Database(file);
    db.exec('BEGIN EXCLUSIVE');
    try{
      const view=await broker.connect(false);assert.equal(view.state,'connected',view.message);
      const pending=assert.rejects(req('create',{title:'Never replayed'}),/CONVERSATION_STORAGE_UNAVAILABLE/);
      await delay(100);
      const at=performance.now();
      const status=await broker.request('home.status');
      assert.equal(status.state,'connected');
      const statusMs=performance.now()-at;
      const pauseAt=performance.now();
      assert.equal(safety.request('pause').durable,true);
      await lib.deliverRestriction(root,helper,'pause');
      const pauseMs=performance.now()-pauseAt;
      fs.writeFileSync(join(evidence,'contention.json'),JSON.stringify({statusMs,pauseMs},null,2));
      assert.ok(statusMs<=250,'Status missed existing maximum: '+statusMs);
      assert.ok(pauseMs<=250,'Priority acknowledgement missed existing maximum: '+pauseMs);
      await pending;
    }finally{db.exec('ROLLBACK');db.close();}
    assert.equal((await req('search',{...list,query:'Never replayed'})).items.length,0);
  });
  await check('Unexpected loss of the owned persistence process leaves Core and stored data available',async()=>{
    const parent=JSON.parse(fs.readFileSync(join(root,'run/core.json'))).pid;
    const script="$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process -Filter ('ParentProcessId = '+$env:LINK_FIXTURE_PARENT) | Where-Object { $_.ExecutablePath -eq $env:LINK_FIXTURE_NODE -and $_.CommandLine.Contains($env:LINK_FIXTURE_WORKER) -and $_.CommandLine.Contains($env:LINK_FIXTURE_ROOT) }); if($p.Count -ne 1){throw 'Unverified fixture child'}; [int]$p[0].ProcessId";
    const owned=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      encoding:'utf8',windowsHide:true,timeout:5000,env:{...process.env,LINK_FIXTURE_PARENT:String(parent),
        LINK_FIXTURE_NODE:join(core,'node.exe'),LINK_FIXTURE_WORKER:join(core,'conversation-worker.cjs'),LINK_FIXTURE_ROOT:root},
    });
    assert.equal(owned.status,0,owned.stderr);
    const child=Number(owned.stdout.trim());
    assert.ok(Number.isSafeInteger(child)&&child>0);
    process.kill(child);
    const until=Date.now()+3000;
    for(;;){
      try{process.kill(child,0);}catch(error){assert.equal(error.code,'ESRCH');break;}
      assert.ok(Date.now()<until,'Owned worker did not exit');
      await delay(30);
    }
    assert.equal((await broker.request('home.status')).state,'connected');
    assert.equal((await req('draft.read',{conversationId:previous.id})).textBase64,encoded);
    assert.equal(JSON.parse(fs.readFileSync(join(root,'run/core.json'))).pid,parent);
  });
  await check('Ordinary audit exhaustion denies a new conversation mutation before persistence',async()=>{
    const filler=join(root,'logs','operational-audit','qualification-capacity-fill');
    const fd=fs.openSync(filler,'wx');
    try{fs.ftruncateSync(fd,64*1024*1024);}finally{fs.closeSync(fd);}
    try { await assert.rejects(req('create',{title:'Audit exhausted mutation'}),/AUDIT_UNAVAILABLE/); }
    finally { fs.unlinkSync(filler); }
    assert.equal((await req('search',{...list,query:'Audit exhausted mutation'})).items.length,0);
  });
  await check('Audit excludes payloads and Stop and revocation deny new conversation requests',async()=>{
    const audit=join(root,'logs','operational-audit');
    const text=fs.readdirSync(audit).filter(x=>x.endsWith('.jsonl')).map(x=>fs.readFileSync(join(audit,x),'utf8')).join('\n');
    for(const privateText of ['do-not-log-draft','Private-title-canary','Rename %_ title',encoded])assert.ok(!text.includes(privateText));
    assert.ok(text.includes('conversation.draft.save'));
    broker.close();await stop();
    const db=new Database(file);
    db.exec('BEGIN EXCLUSIVE');
    try{
      const view=await broker.connect(false);assert.equal(view.state,'connected',view.message);
      const pending=assert.rejects(req('create',{title:'Stopped while waiting'}),/CONVERSATION_OUTCOME_UNCERTAIN|AUTHORIZATION_DENIED/);
      await delay(160);
      assert.equal(safety.request('stop').durable,true);
      await lib.deliverRestriction(root,helper,'stop');
      await pending;
    }finally{db.exec('ROLLBACK');db.close();}
    await assert.rejects(req('list',list),/AUTHORIZATION_DENIED/);
    initial.store.revoke(randomUUID());
    await assert.rejects(req('list',list),/CREDENTIAL_PROFILE_CHANGED|REVOKED/);
    broker.close();await stop();
    const verified=new Database(file,{readonly:true});
    try{assert.equal(verified.prepare('SELECT count(*) AS n FROM conversations WHERE title=?').get('Stopped while waiting').n,0);}
    finally{verified.close();}
  });
}finally{
  broker.close();
  await stop();
  console.log(JSON.stringify({evidence,checks}));
}
