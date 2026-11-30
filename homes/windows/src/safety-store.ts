import {existsSync,mkdirSync,readdirSync,readFileSync,statSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync,linkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {native,guardedRoot,plain} from './trust.js';
import {hash} from './enrollment-store.js';
import {OPERATIONS,restriction,type Restriction} from './operations-policy.js';

export type SafetyState={version:3;sequence:number;policyRevision:number;kind:'initialize'|'restrict'|'resume'|'checkpoint';previous:string|null;ownerId:string;installationId:string;
 paused:boolean;stopped:boolean;locked:boolean;operation:string;at:number;historyIncomplete:boolean;exportedThrough:number;exportDigest:string|null;maintenancePlan:string|null};
export type SafetyView={requested:boolean;durable:boolean;restrictionRevision:string|null;paused:boolean;stopped:boolean;locked:boolean;
 cancellationDelivered:boolean;termination:'not-applicable'|'unconfirmed';historyIncomplete:boolean;message:string;maintenanceReconciliationRequired?:boolean};
function durable(path:string,bytes:Buffer){const fd=openSync(guardedRoot(path),'wx');try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}}
const decodedStates=new Map<string,SafetyState>();
/** One trusted writer must hold the installation's independent control mutex.
 * Immutable receipts plus an atomically replaced DPAPI witness; pending files never become actions.
 * The reserved current-state slots permit restrictions even when receipt capacity is exhausted.
 */
export class SafetyStore{
 readonly directory:string;
 private cached:{digest:string;revision:string;state:SafetyState}|null=null;
 private volatile:Restriction|null=null;
 constructor(readonly root:string,readonly helper:string,readonly limit:number=OPERATIONS.criticalBytes,readonly reconcile=true){
  if(limit<16384||limit>OPERATIONS.criticalBytes)throw Error('INVALID_CONTROL_LIMIT');
  this.directory=guardedRoot(join(root,'security','controls'));
 }
 private path(name:string){return guardedRoot(join(this.directory,name));}
 private get reserve(){return Math.min(131072,Math.floor(this.limit*.6));}
 private protect(value:unknown){const b=Buffer.from(JSON.stringify(value));try{return native(this.helper,'protect',b);}finally{b.fill(0);}}
 private decode(bytes:Buffer):unknown{if(bytes.length>OPERATIONS.recordBytes)throw Error('INVALID_SAFETY_STATE');const digest=hash(bytes),cached=decodedStates.get(digest);if(cached)return structuredClone(cached);const b=native(this.helper,'unprotect',bytes);try{const value=this.validate(JSON.parse(b.toString()));if(decodedStates.size>=512)decodedStates.delete(decodedStates.keys().next().value!);decodedStates.set(digest,structuredClone(value));return value;}finally{b.fill(0);}}
 bytes(){if(!existsSync(this.directory))return 0;return readdirSync(this.directory).reduce((n,f)=>{const p=this.path(f);if(!statSync(p).isFile())throw Error('INVALID_CONTROL_PATH');return n+statSync(p).size;},0);}
 private validate(v:unknown):SafetyState{if(!plain(v)||Object.keys(v).sort().join(',')!=='at,exportDigest,exportedThrough,historyIncomplete,installationId,kind,locked,maintenancePlan,operation,ownerId,paused,policyRevision,previous,sequence,stopped,version'||v.version!==3||!['initialize','restrict','resume','checkpoint'].includes(String(v.kind))||!Number.isSafeInteger(v.sequence)||Number(v.sequence)<1||!Number.isSafeInteger(v.policyRevision)||Number(v.policyRevision)<1||!Number.isSafeInteger(v.exportedThrough)||Number(v.exportedThrough)<0||Number(v.exportedThrough)>=Number(v.sequence)||![v.exportDigest,v.maintenancePlan].every(x=>x===null||typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))||!Number.isSafeInteger(v.at)||![v.ownerId,v.installationId,v.operation].every(x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x))||!(v.previous===null||typeof v.previous==='string'&&/^[a-f0-9]{64}$/.test(v.previous))||![v.paused,v.stopped,v.locked,v.historyIncomplete].every(x=>typeof x==='boolean'))throw Error('INVALID_SAFETY_STATE');return v as SafetyState;}
 policyRevision(){const {state:s}=this.read();return hash(JSON.stringify({owner:s.ownerId,installation:s.installationId,revision:s.policyRevision,paused:s.paused,stopped:s.stopped,locked:s.locked}));}
 read():{state:SafetyState;revision:string}{
  let bytes=readFileSync(this.path('current.dpapi')),revision=hash(bytes);
  const receipts=readdirSync(this.directory).filter(n=>/^[a-f0-9]{64}\.receipt$/.test(n)).sort();
  const material=receipts.map(n=>{const b=readFileSync(this.path(n));if(hash(b)!==n.slice(0,64))throw Error('CONTROL_RECEIPT_INTEGRITY_FAILED');return {name:n,bytes:b};});
  const initial=this.cached?.revision===revision?this.cached.state:this.validate(this.decode(bytes));const planBytes=initial.maintenancePlan?readFileSync(this.path(initial.maintenancePlan+'.plan')):Buffer.alloc(0);if(initial.maintenancePlan&&hash(planBytes)!==initial.maintenancePlan)throw Error('CONTROL_MAINTENANCE_INTEGRITY_FAILED');
  const digest=hash(Buffer.concat([bytes,...material.map(r=>r.bytes),planBytes]));
  if(this.cached?.digest===digest)return{state:structuredClone(this.cached.state),revision:this.cached.revision};
  let state=initial;const states=material.map(r=>({revision:r.name.slice(0,64),state:this.validate(this.decode(r.bytes)),bytes:r.bytes}));
  for(;;){const children=states.filter(r=>r.state.previous===revision);if(children.length>1)throw Error('CONTROL_FORK_REJECTED');if(!children.length)break;const next=children[0]!;
   if(next.state.sequence!==state.sequence+1||next.state.ownerId!==state.ownerId||next.state.installationId!==state.installationId)throw Error('CONTROL_CHAIN_INVALID');
   state=next.state;revision=next.revision;bytes=next.bytes;
   // A published receipt is committed; reconciliation updates only its witness, never repeats an effect.
   if(this.reconcile){const pending=this.path(randomUUID()+'.pending');if(this.bytes()+bytes.length>this.limit)throw Error('CONTROL_RECONCILIATION_REQUIRED');durable(pending,bytes);renameSync(pending,this.path('current.dpapi'));}
  }
  if(state.maintenancePlan){const b=readFileSync(this.path(state.maintenancePlan+'.plan'));if(hash(b)!==state.maintenancePlan||b.length>65536)throw Error('CONTROL_MAINTENANCE_INTEGRITY_FAILED');const clear=native(this.helper,'unprotect',b);let plan:unknown;try{plan=JSON.parse(clear.toString());}finally{clear.fill(0);}if(!plain(plan)||plan.version!==3||plan.ownerId!==state.ownerId||plan.installationId!==state.installationId||plan.exportDigest!==state.exportDigest||!Array.isArray(plan.files))throw Error('CONTROL_MAINTENANCE_INTEGRITY_FAILED');
   for(const f of plan.files){if(!plain(f)||typeof f.name!=='string'||!(/^[a-f0-9]{64}\.(receipt|plan)$/.test(f.name)||/^(?:boot-)?[a-f0-9-]{36}\.pending$/.test(f.name))||typeof f.sha256!=='string')throw Error('CONTROL_MAINTENANCE_INTEGRITY_FAILED');if(existsSync(this.path(f.name))){if(hash(readFileSync(this.path(f.name)))!==f.sha256)throw Error('CONTROL_MAINTENANCE_RECONCILIATION_REQUIRED');if(this.reconcile)unlinkSync(this.path(f.name));}}
  }
  this.cached={digest,revision,state:structuredClone(state)};return{state,revision};
 }
 initialize(ownerId:string,installationId:string,operation:string=randomUUID()){if(existsSync(this.path('current.dpapi')))return this.read();if(existsSync(this.directory)&&readdirSync(this.directory).some(n=>!n.endsWith('.pending')))throw Error('CONTROL_RECONCILIATION_REQUIRED');if(!/^[a-f0-9-]{36}$/.test(operation))throw Error('INVALID_CONTROL_OPERATION');mkdirSync(this.directory,{recursive:true});
  // Initial activation is fenced until an explicit current owner action permits service.
  const state:SafetyState={version:3,sequence:1,policyRevision:1,kind:'initialize',previous:null,ownerId,installationId,paused:true,stopped:false,locked:false,operation,at:Date.now(),historyIncomplete:false,exportedThrough:0,exportDigest:null,maintenancePlan:null};
  const bytes=this.protect(state),pending=this.path(randomUUID()+'.pending');if(this.bytes()+2*bytes.length>this.limit)throw Error('CRITICAL_STORAGE_UNAVAILABLE');durable(pending,bytes);linkSync(pending,this.path('current.dpapi'));unlinkSync(pending);return this.read();
 }
 private publish(state:SafetyState,receipt:boolean,guard:()=>void=()=>{}){this.validate(state);const bytes=this.protect(state);if(bytes.length>OPERATIONS.recordBytes)throw Error('CONTROL_RECORD_TOO_LARGE');
  const pending=this.path(randomUUID()+'.pending');
  // Reserve current + replacement + emergency overhead independently of receipt allocation.
  if(this.bytes()+bytes.length*(receipt?3:1)+4096>this.limit)throw Error('CRITICAL_STORAGE_UNAVAILABLE');
  durable(pending,bytes);
  guard();
  if(receipt){const target=this.path(hash(bytes)+'.receipt');linkSync(pending,target);}
  renameSync(pending,this.path('current.dpapi'));this.cached=null;
  const result=this.read();if(result.state.sequence!==state.sequence||result.state.operation!==state.operation)throw Error('CONTROL_COMMIT_UNCERTAIN');return result;
 }
 request(action:Restriction):SafetyView{
  if(!restriction(action))throw Error('INVALID_SAFETY_ACTION');this.volatile=action;
  try{const old=this.read();const s=old.state;if((action==='pause'&&s.paused)||(action==='stop'&&s.stopped)||(action==='lockdown'&&s.locked))return this.view(true,true);
   const receipt=this.bytes()+OPERATIONS.recordBytes*3<=this.limit-this.reserve;
   const next:SafetyState={...s,kind:'restrict',sequence:s.sequence+1,policyRevision:s.policyRevision+1,previous:old.revision,paused:true,stopped:s.stopped||action==='stop'||action==='lockdown',locked:s.locked||action==='lockdown',operation:randomUUID(),at:Date.now(),historyIncomplete:s.historyIncomplete||!receipt};
   this.publish(next,receipt);return this.view(true,true);
  }catch{return this.view(true,false);}
 }
 /** The caller supplies a consumed exact owner proof and current Authority, never renderer booleans. */
 resume(expected:string,authorize:()=>void,operation:string=randomUUID()):SafetyView{const old=this.read();if(!/^[a-f0-9-]{36}$/.test(operation))throw Error('INVALID_CONTROL_OPERATION');if(old.revision!==expected&&this.policyRevision()!==expected)throw Error('RESTRICTION_REVISION_CHANGED');authorize();if(this.bytes()+OPERATIONS.recordBytes*3>this.limit-this.reserve)throw Error('CRITICAL_MAINTENANCE_REQUIRED');
  this.publish({...old.state,kind:'resume',sequence:old.state.sequence+1,policyRevision:old.state.policyRevision+1,previous:old.revision,paused:false,stopped:false,locked:false,operation,at:Date.now()},true,authorize);this.volatile=null;return this.view(false,true);
 }
 exportHistory(){const current=this.read();const receipts=readdirSync(this.directory).filter(n=>/^[a-f0-9]{64}\.receipt$/.test(n)).sort().map(name=>{const bytes=readFileSync(this.path(name));if(hash(bytes)!==name.slice(0,64))throw Error('CONTROL_RECEIPT_INTEGRITY_FAILED');return{name,sha256:hash(bytes),state:this.validate(this.decode(bytes))};});if(this.read().revision!==current.revision)throw Error('CONTROL_EXPORT_CHANGED');return{version:3 as const,current,receipts};}
 historySummary(){const exported=this.exportHistory();const pending=readdirSync(this.directory).filter(n=>/^(?:boot-)?[a-f0-9-]{36}\.pending$/.test(n)||/^[a-f0-9]{64}\.plan$/.test(n)).sort().map(name=>({name,sha256:hash(readFileSync(this.path(name)))}));return{version:3 as const,current:exported.current,receipts:exported.receipts.map(({name,sha256})=>({name,sha256})),pending};}
 historyBytes(summary:ReturnType<SafetyStore['historySummary']>){const owner=this.read().state;if(summary.version!==3||summary.current.state.ownerId!==owner.ownerId||summary.current.state.installationId!==owner.installationId||summary.receipts.length>512||summary.pending.length>512)throw Error('CONTROL_EXPORT_INVALID');return Buffer.from(JSON.stringify({...summary,receipts:summary.receipts.map(item=>{if(!/^[a-f0-9]{64}\.receipt$/.test(item.name))throw Error('CONTROL_EXPORT_INVALID');const bytes=readFileSync(this.path(item.name));if(hash(bytes)!==item.sha256)throw Error('CONTROL_EXPORT_CHANGED');return{...item,state:this.validate(this.decode(bytes))};}),pending:summary.pending.map(item=>{if(!(/^(?:boot-)?[a-f0-9-]{36}\.pending$/.test(item.name)||/^[a-f0-9]{64}\.plan$/.test(item.name)))throw Error('CONTROL_EXPORT_INVALID');const bytes=readFileSync(this.path(item.name));if(hash(bytes)!==item.sha256)throw Error('CONTROL_EXPORT_CHANGED');return{...item,status:'not-an-action',preservedCiphertext:bytes.toString('base64')};})}));}
 maintain(exported:ReturnType<SafetyStore['historySummary']>,authorize:()=>void,exportDigest=hash(JSON.stringify(exported)),operation:string=randomUUID()){const current=this.read();if(!/^[a-f0-9-]{36}$/.test(operation)||exported.version!==3||exported.current.state.ownerId!==current.state.ownerId||exported.current.state.installationId!==current.state.installationId||!Number.isSafeInteger(exported.current.state.sequence)||exported.current.state.sequence>current.state.sequence||exported.current.state.sequence<1||exported.receipts.length>512||!/^[a-f0-9]{64}$/.test(exportDigest))throw Error('CONTROL_EXPORT_INVALID');
  const files=[...exported.receipts,...exported.pending];for(const item of files){if(!(/^[a-f0-9]{64}\.(receipt|plan)$/.test(item.name)||/^(?:boot-)?[a-f0-9-]{36}\.pending$/.test(item.name))||hash(readFileSync(this.path(item.name)))!==item.sha256)throw Error('CONTROL_EXPORT_CHANGED');}authorize();
  const plan=this.protect({version:3,ownerId:current.state.ownerId,installationId:current.state.installationId,exportDigest,files});if(plan.length>60000||this.bytes()+plan.length*2+OPERATIONS.recordBytes*2>this.limit)throw Error('CRITICAL_MAINTENANCE_CAPACITY');const pending=this.path(randomUUID()+'.pending'),planHash=hash(plan);durable(pending,plan);linkSync(pending,this.path(planHash+'.plan'));unlinkSync(pending);authorize();
  // A reserved checkpoint preserves current restrictions; it never substitutes an old exported state.
  const next:SafetyState={...current.state,kind:'checkpoint',sequence:current.state.sequence+1,previous:current.revision,operation,at:Date.now(),exportedThrough:Math.max(current.state.exportedThrough,exported.current.state.sequence),exportDigest,maintenancePlan:planHash};this.publish(next,false,authorize);
  // read() reconciles only the already-authorized deletion range from the durable checkpoint.
  return this.view();
 }
 view(requested=false,durable=true):SafetyView{try{const {state:s,revision}=this.read();return{requested,durable,restrictionRevision:revision,paused:s.paused||!!this.volatile,stopped:s.stopped||this.volatile==='stop'||this.volatile==='lockdown',locked:s.locked||this.volatile==='lockdown',cancellationDelivered:false,termination:'not-applicable',historyIncomplete:s.historyIncomplete,message:durable?'Restriction state verified. No model or executable worker is enabled in this stage.':'Restriction requested in this process; durable recording failed. Restart safety requires reconciliation.'};}catch{return{requested,durable:false,restrictionRevision:null,paused:true,stopped:true,locked:true,cancellationDelivered:false,termination:'unconfirmed',historyIncomplete:true,message:'Safety storage cannot be verified. Effects remain denied; durable success and termination are unconfirmed.'};}}
}
