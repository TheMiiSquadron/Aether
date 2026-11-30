import {Worker} from 'node:worker_threads';
import {randomUUID} from 'node:crypto';
import {plain} from './trust.js';
/** Fixed trusted worker entry point; renderer never supplies worker paths, commands or credentials. */
export class OperationsClient{
 private worker:Worker;
 private pending=new Map<string,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout;progress?:(n:number)=>void}>();
 readonly ready:Promise<void>;
 private closed=false;
 constructor(entry:string,root:string,helper:string,mode:'audit'|'audit-maintenance'|'safety'){
  this.worker=new Worker(entry,{workerData:{root,helper,mode},resourceLimits:{maxOldGenerationSizeMb:128}});
  this.ready=new Promise((yes,no)=>{const timer=setTimeout(()=>no(Error('OPERATIONS_WORKER_TIMEOUT')),5000);this.worker.once('error',error=>{clearTimeout(timer);no(error);});this.worker.on('message',v=>{if(plain(v)&&v.ready===true){clearTimeout(timer);yes();}});});
  this.worker.on('message',v=>{if(!plain(v)||typeof v.id!=='string')return;const p=this.pending.get(v.id);if(!p)return;if(typeof v.progress==='number'){p.progress?.(v.progress);return;}if(typeof v.ok!=='boolean')return;clearTimeout(p.timer);this.pending.delete(v.id);v.ok?p.resolve(v.result):p.reject(Error(typeof v.error==='string'?v.error:'INVALID_WORKER_RESPONSE'));});
  const lost=()=>{for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('CONTROL_OUTCOME_UNCERTAIN'));}this.pending.clear();};this.worker.on('exit',lost);this.worker.on('error',lost);
 }
 async call(operation:string,payload:Record<string,unknown>={},options:{ms?:number;signal?:AbortSignal;progress?:(n:number)=>void}={}){
  const now=()=>performance.timeOrigin+performance.now();const deadline=now()+(options.ms??5000);await this.ready;if(options.signal?.aborted||now()>=deadline)throw Error('COMMAND_DEADLINE_NOT_SUBMITTED');if(this.pending.size>=16)throw Error('OUTSTANDING_OPERATION_LIMIT');const id=randomUUID();
  return new Promise<unknown>((yes,no)=>{const cancel=()=>this.worker.postMessage({id,cancel:true});options.signal?.addEventListener('abort',cancel,{once:true});const cleanup=()=>options.signal?.removeEventListener('abort',cancel);
   const timer=setTimeout(()=>{cancel();cleanup();this.pending.delete(id);no(Error('CONTROL_DEADLINE_OUTCOME_UNCERTAIN'));},Math.max(1,deadline-now()));this.pending.set(id,{timer,resolve:v=>{cleanup();yes(v);},reject:e=>{cleanup();no(e);},progress:options.progress});this.worker.postMessage({id,operation,payload,deadline});
  });
 }
 async close(){if(this.closed)return;this.closed=true;await this.ready;const confirmed=await new Promise<boolean>(yes=>{const timer=setTimeout(()=>yes(false),1500);const listener=(v:unknown)=>{if(plain(v)&&v.closed===true){clearTimeout(timer);this.worker.off('message',listener);yes(v.confirmed===true);}};this.worker.on('message',listener);this.worker.postMessage({close:true});});await this.worker.terminate();if(!confirmed)throw Error('CONTROL_WORKER_TERMINATION_UNCONFIRMED');}
}
