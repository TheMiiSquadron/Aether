import {parentPort,workerData} from 'node:worker_threads';
import {join} from 'node:path';
import {helperChild,ready,plain} from './trust.js';
import {hash,EnrollmentStore} from './enrollment-store.js';
import {AuditStore,readMaintenanceReceipt} from './audit-store.js';
import {SafetyStore} from './safety-store.js';
import {writeAuditExport} from './audit-export.js';
import {restriction,code} from './operations-policy.js';
import {readExecutionFence} from './execution-fence.js';
async function main(){
if(!parentPort||!plain(workerData)||typeof workerData.root!=='string'||typeof workerData.helper!=='string'||!['audit','audit-maintenance','safety'].includes(String(workerData.mode)))throw Error('INVALID_WORKER_BOOTSTRAP');
const {root,helper,mode}=workerData as {root:string;helper:string;mode:string};
const lock=helperChild(helper,'lock',hash(root.toLowerCase()+'\0operations-'+(mode==='audit-maintenance'?'audit':mode)));lock.stdin.on('error',()=>{});await ready(lock,'stdout');
let closing=false;lock.once('exit',()=>{if(!closing)process.exit(2);});
const store=mode.startsWith('audit')?new AuditStore(root,helper):new SafetyStore(root,helper);
if(store instanceof AuditStore&&mode==='audit')store.recover();
const cancellations=new Map<string,AbortController>();let chain=Promise.resolve();let count=0;
const now=()=>performance.timeOrigin+performance.now();
const timer=store instanceof AuditStore&&mode==='audit'?setInterval(()=>{chain=chain.then(()=>store.flush()).catch(()=>{});},60000):null;timer?.unref();
parentPort.postMessage({ready:true});
parentPort.on('message',value=>{
 if(plain(value)&&value.close===true){if(closing)return;closing=true;if(timer)clearInterval(timer);for(const cancellation of cancellations.values())cancellation.abort();void chain.then(async()=>{if(store instanceof AuditStore&&mode==='audit')try{store.flush();}catch{/* The durable open marker remains explicitly unfinalized. */}lock.stdin.end();const exited=await new Promise<boolean>(yes=>{if(lock.exitCode!==null){yes(true);return;}const t=setTimeout(()=>yes(false),1000);lock.once('exit',()=>{clearTimeout(t);yes(true);});});parentPort!.postMessage({closed:true,confirmed:exited});parentPort!.close();});return;}
 if(!plain(value)||typeof value.id!=='string'||!/^[a-f0-9-]{36}$/.test(value.id))return;
 if(value.cancel===true){cancellations.get(value.id)?.abort();return;}
 const contracts:Record<string,string[]>={'audit.record':['kind','fields'],'audit.status':['boot','connection'],'audit.flush':[],'audit.capacity':[],'audit.select':[],'audit.export':['selection','destination','key'],'audit.remove':['selection','digest','operation','expiresAt'],'safety.view':[],'safety.request':['action'],'safety.resume':['expected','operation','expiresAt'],'safety.maintain':['summary','digest','operation','expiresAt']};
 if(closing||Object.keys(value).sort().join(',')!=='deadline,id,operation,payload'||typeof value.operation!=='string'||!plain(value.payload)||!contracts[value.operation]||Object.keys(value.payload).sort().join(',')!==[...contracts[value.operation]!].sort().join(',')||typeof value.deadline!=='number'||!Number.isFinite(value.deadline)||value.deadline>now()+(value.operation==='audit.export'?60000:5000)||count>=16){parentPort!.postMessage({id:value.id,ok:false,error:'INVALID_WORKER_REQUEST'});return;}
 const id=value.id,operation=value.operation,payload=value.payload,deadline=value.deadline,abort=new AbortController();cancellations.set(id,abort);count++;
 chain=chain.then(async()=>{try{
  if(abort.signal.aborted||now()>=deadline)throw Error('COMMAND_DEADLINE_NOT_SUBMITTED');let result:unknown;
  if(store instanceof AuditStore){
   if(operation==='audit.record'&&typeof payload.kind==='string'&&plain(payload.fields))result=store.record(payload.kind,payload.fields as Record<string,string|number|boolean|null>);
   else if(operation==='audit.status'&&typeof payload.boot==='string'&&typeof payload.connection==='string')result=store.status(payload.boot,payload.connection);
   else if(operation==='audit.flush')result=store.flush();
   else if(operation==='audit.capacity')result=store.capacity(new SafetyStore(root,helper).bytes(),new EnrollmentStore(root,helper).bytes());
   else if(operation==='audit.select')result=store.select();
   else if(operation==='audit.export'&&plain(payload.selection)&&typeof payload.destination==='string'&&payload.key instanceof Uint8Array){const key=Buffer.from(payload.key);try{result=await writeAuditExport(store,payload.selection as never,payload.destination,key,abort.signal,n=>parentPort!.postMessage({id,progress:n}));}finally{key.fill(0);payload.key.fill(0);}}
   else if(operation==='audit.remove'&&plain(payload.selection)&&typeof payload.digest==='string')result=store.remove(payload.selection as never,payload.digest,()=>{if(abort.signal.aborted||now()>=deadline||!Number.isFinite(payload.expiresAt)||Date.now()>=Number(payload.expiresAt))throw Error('MAINTENANCE_CANCELLED');},String(payload.operation));
   else throw Error('AUTHORIZATION_DENIED');
  }else{
   if(operation==='safety.view'){const view=store.view();const fence=readExecutionFence(root,helper);let review=false;if(fence){const current=store.read().state;if(fence.ownerId!==current.ownerId||fence.installationId!==current.installationId)throw Error('EXECUTION_FENCE_OWNER_MISMATCH');review=fence.review||!current.paused&&fence.acknowledgedPolicyRevision!==current.policyRevision;}let maintenance;try{maintenance=readMaintenanceReceipt(root,helper);}catch{result={...view,maintenanceReconciliationRequired:true,message:'Audit maintenance integrity needs review. The independent restriction state remains verified.'};parentPort!.postMessage({id,ok:true,result});return;}const incomplete=!!maintenance?.criticalIncluded&&maintenance.exportDigest!==store.read().state.exportDigest;result=incomplete?{...view,maintenanceReconciliationRequired:true,message:'Exported operational history removal is committed, but independent control-history cleanup needs review. Current restrictions remain in force.'}:review?{...view,paused:true,message:'An interrupted or unacknowledged owner action requires explicit recovery before execution.'}:view;}
   else if(operation==='safety.request'&&restriction(payload.action))result=store.request(payload.action);
   else if(operation==='safety.resume'&&typeof payload.expected==='string')result=store.resume(payload.expected,()=>{if(abort.signal.aborted||now()>=deadline||!Number.isFinite(payload.expiresAt)||Date.now()>=Number(payload.expiresAt))throw Error('OWNER_PROOF_EXPIRED');},String(payload.operation));
   else if(operation==='safety.maintain'&&plain(payload.summary)&&typeof payload.digest==='string')result=store.maintain(payload.summary as never,()=>{if(abort.signal.aborted||now()>=deadline||!Number.isFinite(payload.expiresAt)||Date.now()>=Number(payload.expiresAt))throw Error('OWNER_PROOF_EXPIRED');},payload.digest,String(payload.operation));
   else throw Error('AUTHORIZATION_DENIED');
  }
  parentPort!.postMessage({id,ok:true,result:result??null});
 }catch(error){parentPort!.postMessage({id,ok:false,error:code(error,'OPERATION_UNAVAILABLE')});}finally{count--;cancellations.delete(id);}});
});
}
main().catch(()=>{parentPort?.postMessage({failed:true});process.exit(2);});
