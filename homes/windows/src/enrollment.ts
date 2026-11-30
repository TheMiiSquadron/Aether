import {spawn,spawnSync} from 'node:child_process';
import {readFileSync,existsSync,readdirSync,openSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {EnrollmentStore,hash} from './enrollment-store.js';
import {loadCredentials,loadLegacyCredentials,identityAsync,helperChild,ready,guardedRoot,type Credentials,native,plain} from './trust.js';
import {deliverRestriction} from './priority-control.js';

export type EnrollmentView={state:string;message:string;managed?:boolean;capacity?:{used:number;limit:number;warning:string};operation?:string};
export type Binding={operation:string;nonce:string;purpose:'enroll'|'maintenance'|'revoke'|'resume'|'audit-removal'|'profile-activation';candidate:string;revision:string;ownerId:string;installationId:string;founderSid:string};
export type Verification={binding:string;verifiedAt:number};
export type Verifier=(binding:Binding,signal:AbortSignal)=>Promise<Verification>;
export function bindingHash(binding:Binding){return hash(JSON.stringify(binding));}
export function nativeProofResult(code:number|null,output:string,expected:string):Verification{
 if(code!==0)throw Error('OWNER_VERIFICATION_UNAVAILABLE');
 let v:unknown;try{v=JSON.parse(output);}catch{throw Error('INVALID_OWNER_PROOF');}
 if(!plain(v)||Object.keys(v).some(k=>!['result','binding','status'].includes(k)))throw Error('INVALID_OWNER_PROOF');
 if(v.result==='unauthorized-owner')throw Error('OWNER_VERIFICATION_WRONG_OWNER');
 if(v.result==='unavailable')throw Error('OWNER_VERIFICATION_UNAVAILABLE');
 if(v.result==='cancelled-or-timeout'||v.result==='rejected'&&v.status===6)throw Error('OWNER_VERIFICATION_CANCELLED');
 if(v.result==='rejected'&&[1,2,3].includes(Number(v.status)))throw Error('OWNER_VERIFICATION_UNAVAILABLE');
 if(v.result==='rejected'&&v.status===4)throw Error('OWNER_VERIFICATION_BUSY');
 if(v.result!=='verified')throw Error('OWNER_VERIFICATION_REJECTED');
 if(v.binding!==expected||v.status!==undefined||Object.keys(v).length!==2)throw Error('INVALID_OWNER_PROOF');
 return{binding:expected,verifiedAt:Date.now()};
}
export function nativeVerifier(executable:string,expectedHash:string,hwnd:()=>string):Verifier{
 return (binding,signal)=>new Promise((yes,no)=>{
  if(signal.aborted){no(Error('ENROLLMENT_CANCELLED'));return;}if(hash(readFileSync(executable))!==expectedHash){no(Error('OWNER_HELPER_INTEGRITY_FAILED'));return;}
  const child=spawn(executable,['verify'],{windowsHide:true,stdio:['pipe','pipe','pipe']});let bytes='',settled=false;
  const finish=(error?:Error,proof?:Verification)=>{if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);child.stdin.end();error?no(error):yes(proof!);};
  const cancel=()=>{child.stdin.write('cancel\n');finish(Error('ENROLLMENT_CANCELLED'));setTimeout(()=>child.kill(),1000).unref();};
  const timer=setTimeout(()=>{finish(Error('OWNER_VERIFICATION_TIMEOUT'));child.kill();},120000);signal.addEventListener('abort',cancel,{once:true});
  child.stdout.on('data',(b:Buffer)=>{bytes+=b.toString();if(bytes.length>2048){finish(Error('INVALID_OWNER_PROOF'));child.kill();}});child.stderr.resume();child.stdin.on('error',()=>{});
  child.on('error',()=>finish(Error('OWNER_VERIFICATION_UNAVAILABLE')));child.on('exit',code=>{try{finish(undefined,nativeProofResult(code,bytes,bindingHash(binding)));}catch(e){finish(e instanceof Error?e:Error('OWNER_VERIFICATION_UNAVAILABLE'));}});
  child.stdin.write([hwnd(),binding.founderSid,bindingHash(binding),binding.purpose,''].join('\n'));
 });
}
export function ownerSid(verifier:string){const r=spawnSync(verifier,['owner'],{windowsHide:true,encoding:'utf8',timeout:5000});const sid=r.stdout.trim();if(r.status!==0||!/^S-1-5-[0-9-]+$/.test(sid))throw Error('FOUNDER_ACCOUNT_UNAVAILABLE');return sid;}
export async function quiesceCore(root:string,core:string,script:string,expected:string){
 if(hash(readFileSync(script))!==expected)throw Error('QUIESCE_HELPER_INTEGRITY_FAILED');
 const helper=join(core,'aether-local.exe');if(new EnrollmentStore(root,helper).operationsEnabled())try{await deliverRestriction(root,helper,'quiesce');}catch{/* Exact process-identity verification below remains mandatory; an unclean exit retains the fence. */}
 const executable=join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 await new Promise<void>((yes,no)=>{const c=spawn(executable,['-NoProfile','-NonInteractive','-Command',readFileSync(script,'utf8')],{windowsHide:true,env:{...process.env,AETHER_ENROLLMENT_ROOT:root,AETHER_ENROLLMENT_CORE:core},stdio:['ignore','pipe','pipe']});let output='';const timer=setTimeout(()=>{c.kill();no(Error('CORE_QUIESCE_TIMEOUT'));},10000);c.stdout.on('data',(b:Buffer)=>output+=b.toString());c.stderr.resume();c.on('error',()=>{clearTimeout(timer);no(Error('CORE_QUIESCE_FAILED'));});c.on('exit',code=>{clearTimeout(timer);code===0&&output.trim()==='CONFIRMED'?yes():no(Error('CORE_TERMINATION_UNCONFIRMED'));});});
}
/** Controller is trusted main-process code. No proof, path, SID or candidate comes from renderer. */
export class EnrollmentController{
 private current:EnrollmentView={state:'ready',message:'Fresh enrollment preserves identities, preferences and data. It does not restore permissions, clear Pause/Stop or replay work.'};
 private abort:AbortController|null=null;
 private running:Promise<void>|null=null;
 readonly store:EnrollmentStore;
 constructor(readonly root:string,readonly helper:string,readonly founderSid:()=>string,readonly verifier:Verifier,readonly quiesce:()=>Promise<void>,readonly reconnect:()=>Promise<{state:string;message:string}>,readonly validateExport:(path:string)=>void=()=>{throw Error('LOCAL_EXPORT_VERIFICATION_REQUIRED');}){this.store=new EnrollmentStore(root,helper);}
 view():EnrollmentView{try{if(this.current.state==='reconciliation-required'&&this.current.operation&&this.store.committed()){const s=this.store.read();if(s.state.operation===this.current.operation)this.current={state:'enrolled',operation:this.current.operation,message:'The durable enrollment commit was reconciled. Verify normal service availability separately; no work or approval was replayed.'};}if(this.current.state==='ready'&&this.store.committed()){const state=this.store.read().state;return{state:state.revoked?'ready':'enrolled',message:state.revoked?'Managed local trust is revoked. Fresh Windows Hello enrollment is required.':'The durable trust generation was reconciled after restart. Normal service availability is shown separately; no previous work was replayed.',managed:this.store.committed(),capacity:this.store.capacity()};}if(this.current.state==='ready'&&this.store.managed())return{state:'reconciliation-required',message:'An incomplete enrollment was preserved. Pending credentials are not active; start a fresh Windows Hello verification to continue.',capacity:this.store.capacity()};return{...this.current,managed:this.store.committed(),capacity:this.store.capacity()};}catch{return{state:'blocked',message:'Control-journal storage cannot be verified. Enrollment is unavailable.'};}}
 cancel(){if(this.current.state==='committing'||this.current.state==='enrolled')return this.view();this.abort?.abort();return this.view();}
 begin(){if(this.running)throw Error('ENROLLMENT_ALREADY_RUNNING');this.abort=new AbortController();this.current={state:'preparing',message:'Preparing new local credentials. No existing data will be imported or replaced.'};this.running=this.run(this.abort.signal).finally(()=>{this.abort=null;this.running=null;});return this.view();}
 async settled(){await this.running;return this.view();}
 async revoke(){this.cancel();await this.running;return this.locked(async()=>this.store.revoke(randomUUID()));}
 /** Independent of ordinary Core sessions. Only trusted broker code can supply the bound action. */
 async authorizeControl<T>(purpose:'revoke'|'resume'|'audit-removal'|'profile-activation',candidate:string,restrictionRevision:()=>string,signal:AbortSignal,action:(guard:()=>void,fresh:()=>void,operation:string,expiresAt:number)=>Promise<T>):Promise<T>{
  return this.locked(async()=>{const {state,revision}=this.store.read();if(this.founderSid()!==state.founderSid)throw Error('OWNER_VERIFICATION_WRONG_OWNER');const restriction=restrictionRevision();
   const b:Binding=Object.freeze({operation:randomUUID(),nonce:randomBytes(32).toString('hex'),purpose,candidate,revision:hash(revision+':'+restriction),ownerId:state.ownerId,installationId:state.installationId,founderSid:state.founderSid});
   this.store.event(b.operation,'verification-requested',bindingHash(b));try{const proof=await this.verifier(b,signal),started=performance.now();let used=false;
   const fresh=()=>{if(signal.aborted)throw Error('OWNER_VERIFICATION_CANCELLED');if(proof.binding!==bindingHash(b)||performance.now()-started>60000||Date.now()<proof.verifiedAt||Date.now()-proof.verifiedAt>60000)throw Error('INVALID_OR_EXPIRED_OWNER_PROOF');if(this.store.revision()!==revision)throw Error('CONTROL_REVISION_CHANGED');};const guard=()=>{fresh();if(restrictionRevision()!==restriction)throw Error('CONTROL_REVISION_CHANGED');};
   guard();this.store.event(b.operation,'verification-consumed',bindingHash(b));if(used)throw Error('OWNER_PROOF_ALREADY_USED');used=true;return await action(guard,fresh,b.operation,proof.verifiedAt+60000);
   }catch(error){try{this.store.event(b.operation,signal.aborted||error instanceof Error&&error.message.includes('CANCEL')?'verification-cancelled':'control-action-unconfirmed',bindingHash(b));}catch{throw Error('CONTROL_OUTCOME_AND_AUDIT_UNCONFIRMED');}throw error;}
  });
 }
 private async locked<T>(action:()=>Promise<T>):Promise<T>{
  const lock=helperChild(this.helper,'lock',hash(this.root.toLowerCase()+'\0enrollment-control'));lock.stdin.on('error',()=>{});
  const exited=(ms:number)=>new Promise<boolean>(done=>{if(lock.exitCode!==null||lock.signalCode!==null){done(true);return;}const end=()=>{clearTimeout(timer);done(true);};const timer=setTimeout(()=>{lock.off('exit',end);done(false);},ms);lock.once('exit',end);});
  try{await ready(lock,'stdout');return await action();}finally{
   lock.stdin.end();if(!await exited(1000)){lock.kill();if(!await exited(1000))throw Error('CONTROL_LOCK_TERMINATION_UNCONFIRMED');}
  }
 }
 private check(signal:AbortSignal,revision:string){if(signal.aborted)throw Error('ENROLLMENT_CANCELLED');if(this.revision()!==revision)throw Error('TRUST_REVISION_CHANGED');}
 private revision(){return this.store.committed()?this.store.revision():hash(readFileSync(guardedRoot(join(this.root,'security','credentials.dpapi'))))+':'+(existsSync(join(this.root,'security','revoked'))?'revoked':'active');}
 private history(current:Credentials){const retired=[current.core.fingerprint,current.home.fingerprint];const base=guardedRoot(join(this.root,'security','enrollment-history'));if(existsSync(base)&&readdirSync(base).length>64)throw Error('LEGACY_HISTORY_REVIEW_REQUIRED');if(existsSync(base))for(const d of readdirSync(base)){const p=guardedRoot(join(base,d,'credentials.dpapi'));if(!existsSync(p))continue;const clear=native(this.helper,'unprotect',readFileSync(p));try{const c=JSON.parse(clear.toString()) as Credentials;if(c.installationId!==current.installationId||c.ownerId!==current.ownerId||c.assistantId!==current.assistantId)throw Error('LEGACY_HISTORY_IDENTITY_MISMATCH');retired.push(c.core.fingerprint,c.home.fingerprint);}finally{clear.fill(0);}}return [...new Set(retired)];}
 private async run(signal:AbortSignal){try{await this.locked(async()=>{
  const operation=randomUUID(),revision=this.revision();const managed=this.store.committed();const old=managed?loadCredentials(this.root,this.helper):loadLegacyCredentials(this.root,this.helper);
  const sid=managed?this.store.read().state.founderSid:this.founderSid();if(sid!==this.founderSid())throw Error('OWNER_VERIFICATION_WRONG_OWNER');
  if(this.store.capacity().used>256*1024-32768)throw Error('CONTROL_JOURNAL_MAINTENANCE_REQUIRED');
  const candidate:Credentials={...old,revoked:false,core:await identityAsync(this.helper,'Core',signal),home:await identityAsync(this.helper,'Home',signal)};
  const retired=this.history(old);const candidateHash=hash(JSON.stringify(candidate));
  const binding:Binding=Object.freeze({operation,nonce:randomBytes(32).toString('hex'),purpose:'enroll',candidate:candidateHash,revision,ownerId:old.ownerId,installationId:old.installationId,founderSid:sid});
  this.store.event(operation,'verification-requested',bindingHash(binding));
  this.current={state:'verifying',operation,message:'Verify this fresh enrollment with Windows Hello. Aether never receives your PIN.'};
  const proof=await this.verifier(binding,signal),verifiedMonotonic=performance.now();const fresh=()=>{if(signal.aborted)throw Error('ENROLLMENT_CANCELLED');if(performance.now()-verifiedMonotonic>60000||Date.now()<proof.verifiedAt||Date.now()-proof.verifiedAt>60000)throw Error('OWNER_PROOF_EXPIRED');};
  this.check(signal,revision);if(proof.binding!==bindingHash(binding)||Date.now()<proof.verifiedAt||Date.now()-proof.verifiedAt>60000||hash(JSON.stringify(candidate))!==candidateHash)throw Error('INVALID_OR_EXPIRED_OWNER_PROOF');
  this.store.event(operation,'verification-consumed',bindingHash(binding));
  this.current={state:'quiescing',operation,message:'Stopping the verified local Core before rotating trust.'};await this.quiesce();
  this.check(signal,revision);if(Date.now()<proof.verifiedAt||Date.now()-proof.verifiedAt>60000)throw Error('OWNER_PROOF_EXPIRED');
  this.current={state:'committing',operation,message:'Persisting the trust generation. Cancellation now requires reconciliation.'};
  this.store.commit(candidate,sid,retired,managed?revision:'legacy',operation,'enroll',undefined,fresh);
  this.current={state:'enrolled',operation,message:'Fresh enrollment is durable. Checking ordinary service availability.'};
  let connection;try{connection=await this.reconnect();}catch{connection={state:'error',message:'The service availability check failed. The durable enrollment remains committed; reconnect to verify service state.'};}this.current={state:'enrolled',operation,message:connection.state==='connected'?'Fresh enrollment complete. Identities and data were preserved; permissions and paused work were not restored.':'Enrollment succeeded, but normal service remains unavailable. '+connection.message};
 });}catch(e){const code=signal.aborted?'ENROLLMENT_CANCELLED':e instanceof Error&&/^[A-Z_]+$/.test(e.message)?e.message:'ENROLLMENT_FAILED';try{if(this.current.operation)this.store.event(this.current.operation,code.includes('CANCEL')?'verification-cancelled':'enrollment-failed');}catch{}this.current={...(this.current.operation?{operation:this.current.operation}:{}),state:code.includes('CANCEL')?'cancelled':this.current.state==='committing'?'reconciliation-required':'failed',message:code+'. Existing data and recovery evidence are preserved. No interrupted work is replayed.'};}}
 async maintain(exportPath:string){
  if(this.running)throw Error('ENROLLMENT_ALREADY_RUNNING');
  if(!/^[A-Za-z]:\\/.test(exportPath))throw Error('LOCAL_EXPORT_REQUIRED');guardedRoot(exportPath);this.validateExport(exportPath);
  this.abort=new AbortController();const signal=this.abort.signal;
  this.running=this.locked(async()=>{
   const revision=this.store.revision(),state=this.store.read().state,operation=randomUUID(),bytes=this.store.exportMetadata();
   const b:Binding=Object.freeze({operation,nonce:randomBytes(32).toString('hex'),purpose:'maintenance',candidate:hash(bytes),revision,ownerId:state.ownerId,installationId:state.installationId,founderSid:state.founderSid});
   this.current={state:'verifying',operation,message:'Verify the exact local enrollment-history export and maintenance with Windows Hello.'};
   const proof=await this.verifier(b,signal),verifiedMonotonic=performance.now();const fresh=()=>{if(signal.aborted)throw Error('ENROLLMENT_CANCELLED');if(performance.now()-verifiedMonotonic>60000||Date.now()<proof.verifiedAt||Date.now()-proof.verifiedAt>60000)throw Error('OWNER_PROOF_EXPIRED');};this.check(signal,revision);
   if(proof.binding!==bindingHash(b)||Date.now()-proof.verifiedAt>60000||Date.now()<proof.verifiedAt)throw Error('INVALID_OR_EXPIRED_OWNER_PROOF');
   const fd=openSync(exportPath,'wx');try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
   if(!bytes.equals(readFileSync(exportPath)))throw Error('EXPORT_VERIFICATION_FAILED');this.check(signal,revision);
   this.current={state:'committing',operation,message:'Persisting the cumulative retirement checkpoint before removing exported history.'};
   this.store.maintain(revision,operation,bytes,fresh);
   this.current={state:'enrolled',operation,message:'Journal maintenance completed. All credential retirements remain enforced; the verified local export contains no private keys.'};
  }).catch(e=>{this.current={state:signal.aborted?'cancelled':'failed',message:'Journal maintenance did not complete. Existing retirements remain enforced; any exported evidence is preserved.'};throw e;}).finally(()=>{this.abort=null;this.running=null;});
  await this.running;
 }
}
