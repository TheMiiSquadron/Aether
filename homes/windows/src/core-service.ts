import {createCore} from '../../../src/core/core.js';
import {LocalSession} from './session.js';
import tls from 'node:tls';
import { join,dirname,resolve } from 'node:path';
import { writeFileSync,mkdirSync,readFileSync,existsSync,statSync,appendFileSync,openSync,fsyncSync,closeSync } from 'node:fs';
import {createHash} from 'node:crypto';
import {OperationsClient} from './operations-client.js';
import {SafetyStore} from './safety-store.js';
import {OPERATIONS} from './operations-policy.js';
import {EnrollmentStore} from './enrollment-store.js';
import {serveRestrictions} from './priority-control.js';
import {ExecutionFence} from './execution-fence.js';
import {ConversationProcess} from './conversation-process.js';
import {isConversationOperation} from '../../../src/conversations/link.js';
import { VERSION,SESSION,loadCredentials,endpoint,helperChild,ready,pipeStream,receive,send,nonce,plain,keys,checkHelper,guardedRoot,credentialRevision,trustRevoked,type Frame } from './trust.js';
declare const __HELPER_SHA__:string;
declare const __OPERATIONS_ENABLED__:boolean;
declare const __OPERATIONS_WORKER_SHA__:string;
declare const __CONVERSATIONS_ENABLED__:boolean;
declare const __CONVERSATION_WORKER_SHA__:string;
const root=resolve(process.argv[2]??'');
const helper=join(__dirname,'aether-local.exe');checkHelper(helper,__HELPER_SHA__);
const foundation=createCore();
const credentials=loadCredentials(root,helper);if(credentials.revoked)process.exit(3);
const credentialHash=credentialRevision(root,helper);
const operations=typeof __OPERATIONS_ENABLED__!=='undefined'&&__OPERATIONS_ENABLED__;
if(operations&&!new EnrollmentStore(root,helper).operationsEnabled())throw Error('OPERATIONS_PROFILE_REQUIRED');
if(!operations&&new EnrollmentStore(root,helper).operationsEnabled())throw Error('UNSUPPORTED_SECURITY_PROFILE');
const safety=operations?new SafetyStore(root,helper,OPERATIONS.criticalBytes,false):null;
if(operations)checkHelper(join(__dirname,'operations-worker.cjs'),__OPERATIONS_WORKER_SHA__);
const auditWorker=operations?new OperationsClient(join(__dirname,'operations-worker.cjs'),root,helper,'audit'):null;
const conversationEntry=join(__dirname,'conversation-worker.cjs');
const conversationEnabled=operations&&typeof __CONVERSATIONS_ENABLED__!=='undefined'&&__CONVERSATIONS_ENABLED__;
const conversationWorker=conversationEnabled?new ConversationProcess(conversationEntry,root,__CONVERSATION_WORKER_SHA__):null;
let conversationPending=false;
const id=endpoint(root,credentials),boot=nonce();
const auditPath=guardedRoot(join(root,'logs','home-audit.jsonl'));
function audit(id:string,operation:string,outcome:boolean){const safe=['session.open','session.renew','home.status'].includes(operation)?operation:'unavailable';if(existsSync(auditPath)&&statSync(auditPath).size>=1048576)throw Error('AUDIT_UNAVAILABLE');appendFileSync(auditPath,JSON.stringify({at:Date.now(),id,operation:safe,allowed:outcome,profile:VERSION})+'\n');if(safe!=='home.status'){const fd=openSync(auditPath,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}}}
let lock:ReturnType<typeof helperChild>;
function life(event:string,code:unknown=null){try{const p=guardedRoot(join(root,'logs','core-lifecycle.jsonl'));if(!existsSync(p)||statSync(p).size<1048576)appendFileSync(p,JSON.stringify({at:Date.now(),event,code:typeof code==='string'||typeof code==='number'?code:null})+'\n');}catch{}}
process.on('uncaughtException',error=>{life('uncaught-exception',(error as NodeJS.ErrnoException).code);process.exit(5);});process.on('unhandledRejection',()=>{life('unhandled-rejection');process.exit(6);});process.on('exit',code=>life('exit',code));
let stopping=false;
const priorityAbort=new AbortController();let immediateRestriction:{action:string;sequence:number}|null=null;
let fence:ExecutionFence|null=null;let totalQueued=0;
async function main(){lock=helperChild(helper,'lock',id);await ready(lock,'stdout');lock.once('exit',code=>{life('lock-exit',code);process.exit(4);});life('lock-ready');
 if(auditWorker)void auditWorker.ready.catch(()=>life('audit-unavailable'));
 if(operations){fence=new ExecutionFence(root,helper,boot);void serveRestrictions(root,helper,action=>{let sequence=Number.MAX_SAFE_INTEGER;try{sequence=safety!.read().state.sequence;}catch{}immediateRestriction={action,sequence};if(action!=='pause')conversationWorker?.interrupt();},priorityAbort.signal,async()=>{stopping=true;const until=performance.now()+4000;while(totalQueued){if(performance.now()>until)throw Error('CORE_DRAIN_UNCONFIRMED');await new Promise(r=>setTimeout(r,5));}await conversationWorker?.close();await auditWorker?.close();if(immediateRestriction)fence!.requireReview();fence!.cleanShutdown();setTimeout(()=>process.exit(0),50);},(operation,expiresAt)=>{const current=safety!.read().state;if(current.kind!=='resume'||current.operation!==operation||current.paused||current.stopped||current.locked)throw Error('RESUME_NOT_AUTHORIZED');fence!.observeExplicitResume(current.sequence,current.kind,current.policyRevision,()=>{if(Date.now()>=expiresAt)throw Error('OWNER_PROOF_EXPIRED');});immediateRestriction=null;}).catch(()=>{immediateRestriction={action:'lockdown',sequence:Number.MAX_SAFE_INTEGER};life('priority-control-unavailable');});}
 mkdirSync(join(root,'run'),{recursive:true});writeFileSync(guardedRoot(join(root,'run','core.json')),JSON.stringify({version:VERSION,boot,pid:process.pid,installationId:credentials.installationId}));
 while(!stopping){const child=helperChild(helper,'server',id);await ready(child,'stderr');life('pipe-ready');const server=tls.createServer({cert:credentials.core.cert,key:credentials.core.key,ca:[credentials.home.cert],requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',sessionTimeout:1,handshakeTimeout:5000},socket=>{
  if(!socket.authorized||socket.getPeerCertificate().fingerprint256!==credentials.home.fingerprint){socket.destroy();return;}
  socket.disableRenegotiation();const session=new LocalSession();let opened=false;let count=0;const generation=nonce().slice(0,32);let queued=0;let queue=Promise.resolve();
  const handshake=setTimeout(()=>socket.destroy(),5000);
  receive(socket,value=>{const received=performance.now();if(stopping||queued>=16){socket.destroy();return;}queued++;totalQueued++;queue=queue.then(async()=>{const reply=async(requestId:string,ok:boolean,result:unknown)=>{try{const operation=plain(value)&&typeof value.operation==='string'?value.operation:'invalid';if(auditWorker){if(operation==='home.status'&&ok)await auditWorker.call('audit.status',{boot,connection:generation});else{await auditWorker.call('audit.flush');await auditWorker.call('audit.record',{kind:ok?'authentication':'security-denial',fields:{id:requestId,operation:['session.open','session.renew','home.status'].includes(operation)?operation:'unavailable',allowed:ok}});}}else audit(requestId,operation,ok);}catch{send(socket,{version:VERSION,id:requestId,ok:false,error:'AUDIT_UNAVAILABLE'});socket.end();return;}if(performance.now()-received>=OPERATIONS.commandMs){send(socket,{version:VERSION,id:requestId,ok:false,error:'COMMAND_DEADLINE_OUTCOME_UNCERTAIN'});return;}send(socket,{version:VERSION,id:requestId,ok,...(ok?{result:plain(result)&&operations?{...result,transport:{limit:OPERATIONS.connectionLimit,remaining:Math.max(0,OPERATIONS.connectionLimit-count),generation}}:result}:{error:result})});};
   if(!plain(value)||!keys(value,['version','id','operation','payload','session'])||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id)||typeof value.operation!=='string'||!plain(value.payload)){socket.destroy();return;}
   const v=value as unknown as Frame;if(performance.now()-received>=OPERATIONS.commandMs){await reply(v.id,false,'COMMAND_DEADLINE_NOT_SUBMITTED');return;}if(v.version!==VERSION){await reply(v.id,false,'INCOMPATIBLE_VERSION');return;}
   let currentHash;try{currentHash=credentialRevision(root,helper);}catch{await reply(v.id,false,'CREDENTIAL_VERIFICATION_FAILED');socket.end();return;}
   if(currentHash!==credentialHash){await reply(v.id,false,'CREDENTIAL_PROFILE_CHANGED');socket.end();return;}
   if(trustRevoked(root,helper)){await reply(v.id,false,'REVOKED');socket.end();return;}
   if(++count>10000){await reply(v.id,false,'SESSION_OPERATION_LIMIT');socket.end();return;}
   if(v.operation==='session.open'){if(opened||!keys(v.payload,['installationId'])||v.payload.installationId!==credentials.installationId){await reply(v.id,false,'AUTHORIZATION_DENIED');return;}clearTimeout(handshake);opened=true;await reply(v.id,true,{...session.open(),boot});return;}
   try{session.verify(v.session);}catch(error){await reply(v.id,false,error instanceof Error?error.message:'UNAUTHENTICATED');return;}
   if(Object.keys(v.payload).length&&!isConversationOperation(v.operation)){await reply(v.id,false,'INVALID_PAYLOAD');return;}
   let restrictions;try{if(safety){const current=safety.read();if(current.state.ownerId!==credentials.ownerId||current.state.installationId!==credentials.installationId)throw Error('CONTROL_OWNER_MISMATCH');restrictions=safety.view();if(fence?.reviewRequired(current.state.paused?undefined:current.state.policyRevision))restrictions={...restrictions,paused:true,message:'An interrupted Core run requires explicit owner recovery before execution.'};if(immediateRestriction)restrictions={...restrictions,paused:true,stopped:restrictions.stopped||immediateRestriction.action!=='pause',locked:restrictions.locked||immediateRestriction.action==='lockdown'};if(!restrictions.durable)throw Error('SAFETY_STATE_UNVERIFIABLE');}}catch{await reply(v.id,false,'SAFETY_STATE_UNVERIFIABLE');return;}
   if(v.operation==='session.renew'){await reply(v.id,true,{...session.renew(v.session),boot});return;}
   if(v.operation==='home.status'){const health=foundation.handle({contractVersion:VERSION,requestId:v.id,operation:'core.status',payload:{}});if(!health.ok){await reply(v.id,false,'FOUNDATION_UNAVAILABLE');return;}const auditCapacity=auditWorker?await auditWorker.call('audit.capacity'):undefined;await reply(v.id,true,{state:'connected',version:VERSION,boot,installationId:credentials.installationId,ownerId:credentials.ownerId,assistantId:credentials.assistantId,profile:'production-local',foundationContract:VERSION,inference:'unavailable',conversations:'unavailable',...(conversationEnabled?{conversationLink:true}:{}),memory:'unavailable',fixtureAdministration:'unavailable',...(operations?{securityProfile:3,restrictions,auditCapacity}:{})});return;}
   if(conversationWorker&&auditWorker&&isConversationOperation(v.operation)){
    const operation=v.operation;
    if(restrictions?.stopped||restrictions?.locked){await reply(v.id,false,'AUTHORIZATION_DENIED');return;}
    if(conversationPending){await reply(v.id,false,'CONVERSATION_STORAGE_BUSY');return;}
    conversationPending=true;totalQueued++;
    const remaining=()=>Math.ceil(OPERATIONS.commandMs-(performance.now()-received));
    const emit=(ok:boolean,result:unknown)=>{
     if(socket.destroyed)return;
     send(socket,{version:VERSION,id:v.id,ok,...(ok&&plain(result)?{result:{...result,transport:{limit:OPERATIONS.connectionLimit,remaining:Math.max(0,OPERATIONS.connectionLimit-count),generation}}}:{error:result})});
    };
    const guard=()=>{
     if(stopping||socket.destroyed||credentialRevision(root,helper)!==credentialHash||trustRevoked(root,helper))throw Error('AUTHORIZATION_DENIED');
     session.verify(v.session);
     const current=safety!.read().state;
     if(current.ownerId!==credentials.ownerId||current.installationId!==credentials.installationId||current.stopped||current.locked||immediateRestriction&&immediateRestriction.action!=='pause')throw Error('AUTHORIZATION_DENIED');
    };
    const record=(kind:string,allowed:boolean)=>auditWorker.call('audit.record',{kind,fields:{id:v.id,operation,allowed}},{ms:Math.max(1,remaining())});
    // Conversation SQLite and its queue are independent of status and priority control.
    void (async()=>{
     let result:unknown;let error='';let attempted=false;
     try{
      await record('conversation-request',true);
      guard();
      const ms=remaining();if(ms<=0)throw Error('COMMAND_DEADLINE_NOT_SUBMITTED');
      attempted=true;
      result=await conversationWorker.call(operation,v.payload,Date.now()+ms,credentialHash);
     }catch(e){const code=e instanceof Error?e.message:'';error=/^[A-Z_]{3,64}$/.test(code)?code:'CONVERSATION_STORAGE_UNAVAILABLE';}
     if(remaining()<=0){emit(false,attempted?'CONVERSATION_OUTCOME_UNCERTAIN':'COMMAND_DEADLINE_NOT_SUBMITTED');return;}
     try{await record('conversation-outcome',!error);}
     catch{emit(false,attempted?'CONVERSATION_OUTCOME_UNCERTAIN':'AUDIT_UNAVAILABLE');return;}
     if(remaining()<=0){emit(false,attempted?'CONVERSATION_OUTCOME_UNCERTAIN':'COMMAND_DEADLINE_NOT_SUBMITTED');return;}
     try{guard();}catch{emit(false,attempted?'CONVERSATION_OUTCOME_UNCERTAIN':'AUTHORIZATION_DENIED');return;}
     emit(!error,error||result);
    })().catch(()=>socket.destroy()).finally(()=>{conversationPending=false;totalQueued--;});
    return;
   }
   // Authentication is not a record/tool grant: every other operation defaults to Deny.
   await reply(v.id,false,'AUTHORIZATION_DENIED');
  }).catch(()=>{socket.destroy();}).finally(()=>{queued--;totalQueued--;});});socket.once('close',()=>{clearTimeout(handshake);session.clear();if(auditWorker&&!stopping)void auditWorker.call('audit.flush').catch(()=>{});});
 });server.on('tlsClientError',()=>{});server.emit('connection',pipeStream(child));await new Promise<void>(done=>child.once('exit',code=>{life('pipe-exit',code);done();}));server.close(()=>{});
 }
}
process.on('SIGTERM',()=>{stopping=true;priorityAbort.abort();lock?.stdin.end();process.exit(0);});
main().catch(error=>{life('main-failure',error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'INTERNAL_ERROR');process.exit(2);});
