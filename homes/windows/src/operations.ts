import {spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {OperationsClient} from './operations-client.js';
import {EnrollmentController} from './enrollment.js';
import {SafetyStore,type SafetyView} from './safety-store.js';
import {hash} from './enrollment-store.js';
import {guardedRoot,checkHelper,plain} from './trust.js';
import {code,type Restriction} from './operations-policy.js';
import type {AuditSelection} from './audit-store.js';
import {deliverRestriction} from './priority-control.js';

export type OperationsView={state:string;message:string;safety?:SafetyView;bytes?:number;exportReady?:boolean};
function operationMessage(error:unknown){const reason=code(error,'OPERATION_UNCONFIRMED');if(reason==='OWNER_VERIFICATION_TIMEOUT')return'Windows Hello verification timed out before an owner proof was accepted.';if(reason.includes('CANCEL'))return'Cancellation was requested. Review the recorded outcome before repeating an operation.';if(reason.includes('EXPIRED')||reason.includes('DEADLINE'))return'The verification or request expired; review its current outcome before trying again.';if(reason.includes('JOURNAL')||reason.includes('CAPACITY')||reason.includes('MAINTENANCE_REQUIRED'))return'Required security history cannot accept another record. Review journal maintenance.';if(reason.includes('CHANGED')||reason.includes('REVISION'))return'The selected history or security state changed. A new review and verification are required.';return'The operation could not be confirmed. Recovery review may be required.';}
/** Narrow trusted broker; no renderer-supplied paths, proofs, commands, keys or process identities. */
export class OperationsController{
 private safety:OperationsClient;
 private current:OperationsView={state:'ready',message:'Independent safety controls are available. No execution capability is enabled.'};
 private abort:AbortController|null=null;
 private audit:OperationsClient|null=null;
 private exported:{selection:AuditSelection;digest:string;destination:string}|null=null;
 private requested=new Set<Restriction>();
 private deliveries=new Set<Restriction>();
 private pendingSafety:SafetyView|null=null;
 constructor(readonly root:string,readonly core:string,readonly enrollment:EnrollmentController,readonly workerHash:string,readonly ownerHelperHash:string,readonly hwnd:()=>string,readonly quiesce:()=>Promise<void>,readonly reconnect:()=>Promise<unknown>,readonly validateExport:(path:string)=>void){
  checkHelper(join(core,'operations-worker.cjs'),workerHash);this.safety=new OperationsClient(join(core,'operations-worker.cjs'),root,join(core,'aether-local.exe'),'safety');
 }
 private revision(){return new SafetyStore(this.root,join(this.core,'aether-local.exe'),undefined,false).policyRevision();}
 async view():Promise<OperationsView>{if(this.requested.size&&this.pendingSafety)return{...this.current,safety:this.pendingSafety,exportReady:!!this.exported};try{const safety=await this.safety.call('safety.view') as SafetyView;return{...this.current,...(safety.maintenanceReconciliationRequired?{state:'maintenance-review-required',message:safety.message}:{}),safety,exportReady:!!this.exported};}catch{return{state:'blocked',message:'Safety storage is unavailable. Durable restriction success is unconfirmed; execution remains unavailable.'};}}
 async restrict(action:Restriction){this.abort?.abort();if(this.requested.has(action))return this.view();this.requested.add(action);this.deliveries.add(action);this.pendingSafety={requested:true,durable:false,restrictionRevision:null,paused:true,stopped:action!=='pause'||!!this.pendingSafety?.stopped,locked:action==='lockdown'||!!this.pendingSafety?.locked,cancellationDelivered:false,termination:'not-applicable',historyIncomplete:false,message:'Restriction requested. Durable recording and independent Core delivery are being checked.'};this.current={state:'restriction-requested',message:this.pendingSafety.message};
  // Delivery does not wait for a blocked persistence worker, ordinary audit or a normal TLS session.
  void deliverRestriction(this.root,join(this.core,'aether-local.exe'),action).then(()=>{this.current={...this.current,message:this.current.message+' Core acknowledged the independent restriction fence; provider termination is not implied.'};}).catch(()=>{this.current={...this.current,message:this.current.message+' Core delivery is unconfirmed; no termination is claimed.'};}).finally(()=>this.deliveries.delete(action));
  void this.safety.call('safety.request',{action}).then(value=>{const v=value as SafetyView;this.current={state:v.durable?'restricted':'reconciliation-required',message:v.message};this.pendingSafety={...v,durable:v.durable&&this.requested.size===1,stopped:v.stopped||this.requested.has('stop')||this.requested.has('lockdown'),locked:v.locked||this.requested.has('lockdown')};}).catch(()=>{this.current={state:'reconciliation-required',message:'Restriction requested, but durable recording is unconfirmed. No work may be resumed automatically.'};}).finally(()=>this.requested.delete(action));return this.view();
 }
 async resume(){if(this.abort)throw Error('OWNER_OPERATION_ALREADY_RUNNING');if(this.requested.size||this.deliveries.size)throw Error('SAFETY_RECONCILIATION_REQUIRED');this.abort=new AbortController();this.current={state:'verifying-resume',message:'Verify lifting these exact restrictions with Windows Hello. Aether never receives your PIN.'};try{await this.reconnect();const challenge=await deliverRestriction(this.root,join(this.core,'aether-local.exe'),'challenge');const expected=this.revision();await this.enrollment.authorizeControl('resume',hash('resume:'+expected+':'+challenge),()=>this.revision(),this.abort.signal,async(guard,fresh,operation,expiresAt)=>{guard();const c=this.enrollment.store.credentials();if(c.revoked)throw Error('REVOKED');await this.safety.call('safety.resume',{expected,operation,expiresAt});fresh();await deliverRestriction(this.root,join(this.core,'aether-local.exe'),'acknowledge-resume',{challenge,operation,expiresAt});});this.current={state:'ready',message:'Restrictions lifted by explicit verified owner action. No previous work was replayed.'};}catch(error){this.current={state:'failed',message:operationMessage(error)+'. Restrictions were not implicitly lifted; reconcile current state.'};throw error;}finally{this.abort=null;}return this.view();}
 async revoke(){if(this.abort)throw Error('OWNER_OPERATION_ALREADY_RUNNING');this.abort=new AbortController();try{await this.enrollment.authorizeControl('revoke',hash('revoke:'+this.enrollment.store.revision()),()=>this.revision(),this.abort.signal,async(guard,fresh,operation)=>{guard();const result=await this.safety.call('safety.request',{action:'lockdown'}) as SafetyView;if(!result.durable)throw Error('DURABLE_LOCKDOWN_UNCONFIRMED');
    // The verified proof is consumed once; creating the restriction cannot lift or grant Authority.
    fresh();this.enrollment.store.revoke(operation,fresh);});this.current={state:'revoked',message:'Local trust is durably revoked. Fresh enrollment does not lift safety restrictions.'};}finally{this.abort=null;}return this.view();}
 cancel(){this.abort?.abort();return this.view();}
 private async keyAcknowledgement(key:Buffer){const executable=join(this.core,'owner-verifier.exe');checkHelper(executable,this.ownerHelperHash);const hwnd=this.hwnd();await new Promise<void>((yes,no)=>{
  const child=spawn(executable,['show-recovery-key'],{windowsHide:true,stdio:['pipe','pipe','pipe']});const signal=this.abort?.signal,cancel=()=>child.kill();signal?.addEventListener('abort',cancel,{once:true});let text='';const timer=setTimeout(()=>{child.kill();no(Error('RECOVERY_KEY_ACKNOWLEDGEMENT_TIMEOUT'));},120000);child.stdout.on('data',b=>{text+=String(b);if(text.length>128)child.kill();});child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>{clearTimeout(timer);no(Error('RECOVERY_KEY_DISPLAY_UNAVAILABLE'));});child.on('exit',status=>{signal?.removeEventListener('abort',cancel);clearTimeout(timer);status===0&&text.trim()==='KEY_ACKNOWLEDGED'?yes():no(Error(status===0&&text.trim()==='CANCELLED'?'EXPORT_CANCELLED':'RECOVERY_KEY_DISPLAY_UNAVAILABLE'));});child.stdin.end(hwnd+'\n'+key.toString('hex')+'\n');
 });}
 async export(destination:string){if(this.abort)throw Error('OWNER_OPERATION_ALREADY_RUNNING');guardedRoot(destination);this.validateExport(destination);this.abort=new AbortController();this.exported=null;const key=randomBytes(32);
  try{this.current={state:'awaiting-recovery-key',message:'Keep the recovery key shown by the trusted native dialog. It is needed to read the archive on any computer.'};await this.keyAcknowledgement(key);if(this.abort.signal.aborted)throw Error('EXPORT_CANCELLED');
   this.current={state:'exporting',message:'Temporarily stopping the verified local Core to seal and export audit history. Safety controls remain independent.'};await this.quiesce();this.audit=new OperationsClient(join(this.core,'operations-worker.cjs'),this.root,join(this.core,'aether-local.exe'),'audit-maintenance');await this.audit.ready;
   const selection=await this.audit.call('audit.select') as AuditSelection;
   const result=await this.audit.call('audit.export',{selection,destination,key},{ms:60000,signal:this.abort.signal,progress:bytes=>{this.current={state:'exporting',message:'Encrypting and verifying selected audit history.',bytes};}});
   if(!plain(result)||typeof result.digest!=='string')throw Error('EXPORT_VERIFICATION_FAILED');this.exported={selection,digest:result.digest,destination};this.current={state:'exported',message:'Encrypted export verified for audit records '+selection.from+' through '+selection.through+' and selected control history (at most 16 oldest sealed segments and 16 abandoned audit staging files per export). Original history remains in Aether. Removal is a separate Windows Hello action.'};
  }catch(error){this.current={state:'failed',message:operationMessage(error)+'. Original history and any incomplete archive are preserved; nothing was removed.'};throw error;
  }finally{key.fill(0);this.abort=null;await this.audit?.close();this.audit=null;await this.reconnect();}return this.view();
 }
 async removeExported(){if(this.abort||!this.exported)throw Error('VERIFIED_EXPORT_REQUIRED');const exported=this.exported;this.abort=new AbortController();
  try{await this.quiesce();this.audit=new OperationsClient(join(this.core,'operations-worker.cjs'),this.root,join(this.core,'aether-local.exe'),'audit-maintenance');await this.audit.ready;
   if(hash(readFileSync(guardedRoot(exported.destination)))!==exported.digest)throw Error('EXPORT_CHANGED');
   const candidate=hash(JSON.stringify(exported));this.current={state:'verifying-removal',message:'Windows Hello approves removal of only the selected, verified exported history. Restrictions and credential retirements are preserved.'};
   await this.enrollment.authorizeControl('audit-removal',candidate,()=>this.revision(),this.abort.signal,async(guard,_fresh,operation,expiresAt)=>{guard();if(hash(readFileSync(exported.destination))!==exported.digest)throw Error('EXPORT_CHANGED');await this.audit!.call('audit.remove',{selection:exported.selection,digest:exported.digest,operation,expiresAt},{signal:this.abort!.signal});guard();if(exported.selection.critical)await this.safety.call('safety.maintain',{summary:exported.selection.critical,digest:exported.digest,operation,expiresAt},{signal:this.abort!.signal});});
   this.exported=null;this.current={state:'ready',message:'Selected exported history was removed. Current restrictions and credential retirements remain enforced.'};
  }catch(error){this.current={state:'reconciliation-required',message:operationMessage(error)+'. Removal may require reconciliation; no action will be automatically replayed.'};throw error;
  }finally{this.abort=null;await this.audit?.close();this.audit=null;await this.reconnect();}return this.view();
 }
 async close(){this.abort?.abort();await this.audit?.close();await this.safety.close();}
}
