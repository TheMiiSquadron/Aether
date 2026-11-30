import {existsSync,readFileSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {native,guardedRoot,plain} from './trust.js';
import {SafetyStore} from './safety-store.js';
import {OPERATIONS} from './operations-policy.js';
import {hash} from './enrollment-store.js';
type Fence={version:3;boot:string;ownerId:string;installationId:string;clean:boolean;review:boolean;startSequence:number;acknowledgedPolicyRevision:number};
const cache=new Map<string,{digest:string;value:Fence}>();
export function readExecutionFence(root:string,helper:string):Fence|null{const p=guardedRoot(join(root,'security','controls','boot.dpapi'));if(!existsSync(p))return null;const b=readFileSync(p),digest=hash(b),old=cache.get(p);if(old?.digest===digest)return structuredClone(old.value);const clear=native(helper,'unprotect',b);try{const v:unknown=JSON.parse(clear.toString());if(!plain(v)||v.version!==3||typeof v.ownerId!=='string'||typeof v.installationId!=='string'||typeof v.clean!=='boolean'||typeof v.review!=='boolean'||!Number.isSafeInteger(v.startSequence)||!Number.isSafeInteger(v.acknowledgedPolicyRevision)||Number(v.acknowledgedPolicyRevision)<0||typeof v.boot!=='string')throw Error('EXECUTION_FENCE_INVALID');const value=v as Fence;if(cache.size>=32)cache.delete(cache.keys().next().value!);cache.set(p,{digest,value});return structuredClone(value);}finally{clear.fill(0);}}
/** Core owns this fixed register; it never edits Founder restrictions or their journal.
 * A running marker is durable before Core becomes available. Unexpected exit therefore cannot
 * erase the need for explicit recovery after a volatile-only safety request.
 */
export class ExecutionFence{
 private current:Fence;
 private path:string;
 private digest='';
 constructor(readonly root:string,readonly helper:string,boot:string){const s=new SafetyStore(root,helper,undefined,false).read().state;this.path=guardedRoot(join(root,'security','controls','boot.dpapi'));
  let previous:Fence|null=null;if(existsSync(this.path)){const clear=native(helper,'unprotect',readFileSync(this.path));try{const v:unknown=JSON.parse(clear.toString());if(!plain(v)||v.version!==3||v.ownerId!==s.ownerId||v.installationId!==s.installationId||typeof v.clean!=='boolean'||typeof v.review!=='boolean'||!Number.isSafeInteger(v.startSequence)||!Number.isSafeInteger(v.acknowledgedPolicyRevision)||Number(v.acknowledgedPolicyRevision)<0||typeof v.boot!=='string')throw Error('EXECUTION_FENCE_INVALID');previous=v as Fence;}finally{clear.fill(0);}}
  this.current={version:3,boot,ownerId:s.ownerId,installationId:s.installationId,clean:false,review:!!previous&&(!previous.clean||previous.review),startSequence:s.sequence,acknowledgedPolicyRevision:previous?.acknowledgedPolicyRevision??0};this.write();
 }
 private write(guard:()=>void=()=>{}){const bytes=native(this.helper,'protect',Buffer.from(JSON.stringify(this.current)));if(bytes.length>2048||new SafetyStore(this.root,this.helper,undefined,false).bytes()+bytes.length+4096>OPERATIONS.criticalBytes)throw Error('EXECUTION_FENCE_STORAGE_UNAVAILABLE');const pending=guardedRoot(join(this.root,'security','controls','boot-'+randomUUID()+'.pending')),fd=openSync(pending,'wx');try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}guard();renameSync(pending,this.path);this.digest=hash(bytes);if(hash(readFileSync(this.path))!==this.digest)throw Error('EXECUTION_FENCE_UNVERIFIABLE');}
 reviewRequired(policyRevision?:number){if(hash(readFileSync(this.path))!==this.digest)throw Error('EXECUTION_FENCE_UNVERIFIABLE');return this.current.review||policyRevision!==undefined&&this.current.acknowledgedPolicyRevision!==policyRevision;}
 observeExplicitResume(sequence:number,kind:string,policyRevision:number,guard:()=>void=()=>{}){if(kind!=='resume'||sequence<=this.current.startSequence)throw Error('FRESH_RESUME_REQUIRED');const old=this.current;this.current={...old,review:false,acknowledgedPolicyRevision:policyRevision};try{this.write(guard);}catch(error){this.current=old;throw error;}}
 cleanShutdown(){const old=this.current;this.current={...old,clean:true};try{this.write();}catch(error){this.current=old;throw error;}}
 requireReview(){const old=this.current;this.current={...old,review:true};try{this.write();}catch(error){this.current=old;throw error;}}
}
