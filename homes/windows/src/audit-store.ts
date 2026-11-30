import {existsSync,mkdirSync,readdirSync,readFileSync,statSync,openSync,writeFileSync,appendFileSync,fsyncSync,closeSync,linkSync,unlinkSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,randomUUID,createHmac,timingSafeEqual} from 'node:crypto';
import {native,guardedRoot,plain} from './trust.js';
import {hash} from './enrollment-store.js';
import {OPERATIONS} from './operations-policy.js';
import {SafetyStore} from './safety-store.js';

type Row={version:3;sequence:number;previous:string;at:number;kind:string;fields:Record<string,string|number|boolean|null>;mac:string};
export type AuditSelection={version:3;files:{name:string;sha256:string;bytes:number}[];from:number;through:number;last:string;digest:string;unfinalizedWindows:number;critical?:ReturnType<SafetyStore['historySummary']>};
const ZERO='0'.repeat(64),HEADER=8192;
const receiptCache=new Map<string,{stamp:string;value:{exportDigest:string;criticalIncluded:boolean}}>();
export function readMaintenanceReceipt(root:string,helper:string){const directory=guardedRoot(join(root,'logs','operational-audit')),file=guardedRoot(join(directory,'continuity.json'));if(!existsSync(file))return null;const bytes=readFileSync(file),cipher=readFileSync(guardedRoot(join(directory,'integrity.dpapi')));if(bytes.length>65536)throw Error('AUDIT_CONTINUITY_INVALID');const stamp=hash(Buffer.concat([bytes,cipher])),cached=receiptCache.get(file);if(cached?.stamp===stamp)return cached.value;const key=native(helper,'unprotect',cipher);try{const v:unknown=JSON.parse(bytes.toString());if(!plain(v)||typeof v.mac!=='string'||!/^[a-f0-9]{64}$/.test(v.mac))throw Error('AUDIT_CONTINUITY_INVALID');const{mac,...body}=v;const expected=createHmac('sha256',key).update(JSON.stringify(body)).digest('hex');if(mac!==expected||body.version!==3||typeof body.exportDigest!=='string'||typeof body.criticalIncluded!=='boolean')throw Error('AUDIT_CONTINUITY_INVALID');const value={exportDigest:body.exportDigest,criticalIncluded:body.criticalIncluded};if(receiptCache.size>=32)receiptCache.delete(receiptCache.keys().next().value!);receiptCache.set(file,{stamp,value});return value;}finally{key.fill(0);}}
function durable(path:string,b:Buffer){const fd=openSync(guardedRoot(path),'wx');try{writeFileSync(fd,b);fsyncSync(fd);}finally{closeSync(fd);}}
/** Single writer, protected by the existing per-installation native mutex.
 * All methods run outside Home/Core control loops. Sealed files are immutable.
 */
export class AuditStore{
 readonly directory:string;
 private key:Buffer;
 private sequence=0;private previous=ZERO;private segment=0;private active='';
 private window:{id:string;start:number;last:number;count:number;boot:string;connection:string}|null=null;
 private recovered:string[]=[];
 private checkpoint:{through:number;last:string}={through:0,last:ZERO};
 constructor(readonly root:string,readonly helper:string,readonly limit:number=OPERATIONS.ordinaryBytes,readonly target:number=OPERATIONS.segmentBytes,readonly clock:()=>number=Date.now){
  if(limit>OPERATIONS.ordinaryBytes||limit<32768||target>OPERATIONS.segmentBytes||target<8192)throw Error('INVALID_AUDIT_LIMIT');
  this.directory=guardedRoot(join(root,'logs','operational-audit'));mkdirSync(this.directory,{recursive:true});
  const keyPath=this.path('integrity.dpapi');if(!existsSync(keyPath)){if(readdirSync(this.directory).length)throw Error('AUDIT_KEY_MISSING');const k=randomBytes(32);try{durable(keyPath,native(helper,'protect',k));}finally{k.fill(0);}}
  this.key=native(helper,'unprotect',readFileSync(keyPath));if(this.key.length!==32)throw Error('AUDIT_KEY_INVALID');this.scan();
 }
 private path(name:string){if(!/^[a-zA-Z0-9.-]+$/.test(name))throw Error('INVALID_AUDIT_PATH');return guardedRoot(join(this.directory,name));}
 selectedPath(name:string){if(name==='legacy-home-audit.jsonl')return guardedRoot(join(this.root,'logs','home-audit.jsonl'));if(name==='audit-continuity.json')return this.path('continuity.json');if(!/^\d{8}\.jsonl(?:\.seal)?$/.test(name)&&!/^[a-f0-9-]{36}\.pending$/.test(name))throw Error('INVALID_AUDIT_PATH');return this.path(name);}
 selectedBytes(s:AuditSelection,name:string){if(name==='critical-controls.json'&&s.critical)return new SafetyStore(this.root,this.helper,undefined,false).historyBytes(s.critical);return readFileSync(this.selectedPath(name));}
 private mac(value:unknown){return createHmac('sha256',this.key).update(JSON.stringify(value)).digest('hex');}
 private verify(value:unknown):Record<string,unknown>{if(!plain(value)||typeof value.mac!=='string'||!/^[a-f0-9]{64}$/.test(value.mac))throw Error('AUDIT_INTEGRITY_FAILED');const {mac,...body}=value;if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(this.mac(body),'hex')))throw Error('AUDIT_INTEGRITY_FAILED');return body;}
 private signed(value:Record<string,unknown>){return Buffer.from(JSON.stringify({...value,mac:this.mac(value)})+'\n');}
 bytes(){let n=0;for(const f of readdirSync(this.directory)){const p=this.path(f);if(!statSync(p).isFile())throw Error('INVALID_AUDIT_PATH');n+=statSync(p).size;}const legacy=guardedRoot(join(this.root,'logs','home-audit.jsonl'));if(existsSync(legacy))n+=statSync(legacy).size;return n;}
 capacity(critical=0,enrollment=0){const ordinary=this.bytes(),total=ordinary+critical+enrollment;return{ordinary,ordinaryLimit:this.limit,total,totalLimit:64*1024*1024,warning:total>=OPERATIONS.urgentBytes?'urgent':total>=OPERATIONS.warningBytes?'maintenance':'none'};}
 private budget(extra:number,maintenance=false){const reserve=maintenance?0:Math.min(65536,Math.floor(this.limit/4));if(this.bytes()+extra+HEADER>this.limit-reserve)throw Error('AUDIT_UNAVAILABLE');}
 private scan(){
  if(existsSync(this.path('continuity.json'))){const c=this.verify(JSON.parse(readFileSync(this.path('continuity.json'),'utf8')));if(c.version!==3||!Number.isSafeInteger(c.through)||!Number.isSafeInteger(c.segment)||!Array.isArray(c.files)||typeof c.last!=='string'||!/^[a-f0-9]{64}$/.test(c.last))throw Error('AUDIT_CONTINUITY_INVALID');this.checkpoint={through:Number(c.through),last:c.last};this.segment=Number(c.segment);
   // The signed removal commit authorizes only these exact immutable files. A crash resumes cleanup,
   // never export, approval, credential changes or application work. Segment numbers never repeat.
   for(const f of c.files){if(!plain(f)||typeof f.name!=='string'||typeof f.sha256!=='string')throw Error('AUDIT_CONTINUITY_INVALID');const p=this.selectedPath(f.name);if(existsSync(p)){const b=readFileSync(p);if(hash(b)!==f.sha256||b.length!==f.bytes)throw Error('AUDIT_REMOVAL_RECONCILIATION_REQUIRED');unlinkSync(p);}}
  }
  this.sequence=this.checkpoint.through;this.previous=this.checkpoint.last;
  const witnesses=new Map<number,string>();
  const tailNames=readdirSync(this.directory).filter(name=>name==='tail.json'||/^tail-[1-9][0-9]*\.commit$/.test(name));
  for(const name of tailNames){
   const tail=this.verify(JSON.parse(readFileSync(this.path(name),'utf8')));
   if(tail.version!==3||!Number.isSafeInteger(tail.through)||Number(tail.through)<0||
      typeof tail.last!=='string'||!/^[0-9a-f]{64}$/.test(tail.last)||
      name!=='tail.json'&&name!==`tail-${tail.through}.commit`)throw Error('AUDIT_TAIL_INVALID');
   const through=Number(tail.through);
   if(through===this.checkpoint.through&&tail.last!==this.checkpoint.last)throw Error('AUDIT_TAIL_INVALID');
   if(through>this.checkpoint.through){
    if(witnesses.has(through)&&witnesses.get(through)!==tail.last)throw Error('AUDIT_TAIL_INVALID');
    witnesses.set(through,tail.last);
   }
  }
  const names=readdirSync(this.directory).filter(n=>/^\d{8}\.jsonl$/.test(n)).sort();const open=new Set<string>();
  for(const name of names){const bytes=readFileSync(this.path(name));if(bytes.length>this.target+OPERATIONS.recordBytes||bytes.length&&!bytes.toString().endsWith('\n'))throw Error('AUDIT_RECONCILIATION_REQUIRED');
   let first=0,last=0;for(const line of bytes.toString().split('\n').filter(Boolean)){if(Buffer.byteLength(line)>OPERATIONS.recordBytes)throw Error('AUDIT_RECORD_TOO_LARGE');const row=this.verify(JSON.parse(line));
    if(row.version!==3||!Number.isSafeInteger(row.sequence)||!plain(row.fields)||typeof row.kind!=='string')throw Error('AUDIT_RECORD_INVALID');
    const seq=Number(row.sequence);if(seq<=this.checkpoint.through)continue;
    if(seq!==this.sequence+1||row.previous!==this.previous)throw Error('AUDIT_CHAIN_INVALID');this.sequence=seq;this.previous=hash(line+'\n');first||=seq;last=seq;
    if(witnesses.has(seq)){if(this.previous!==witnesses.get(seq))throw Error('AUDIT_TAIL_INVALID');witnesses.delete(seq);}
    if(row.kind==='status-open'&&typeof row.fields.window==='string')open.add(row.fields.window);
    if(['status-summary','status-incomplete'].includes(row.kind)&&typeof row.fields.window==='string')open.delete(row.fields.window);
   }
   const seal=name+'.seal';if(existsSync(this.path(seal))){const s=this.verify(JSON.parse(readFileSync(this.path(seal),'utf8')));if(s.version!==3||s.sha256!==hash(bytes)||s.bytes!==bytes.length)throw Error('AUDIT_SEAL_INVALID');}
   else {if(name!==names.at(-1))throw Error('AUDIT_UNSEALED_PREFIX');this.active=name;}
   this.segment=Math.max(this.segment,Number(name.slice(0,8)));
  }
  if(witnesses.size)throw Error('AUDIT_TAIL_MISSING');this.recovered=[...open];
 }
 recover(){for(const window of this.recovered)this.record('status-incomplete',{window,exactCountKnown:false,reason:'process-interruption'},true);this.recovered=[];}
 record(kind:string,fields:Record<string,string|number|boolean|null>,maintenance=false){
  const names=['id','operation','allowed','window','boot','connection','count','first','last','complete','exactCountKnown','reason'];
  if(!/^[a-z-]{1,40}$/.test(kind)||Object.keys(fields).length>12||Object.entries(fields).some(([k,v])=>!names.includes(k)||v!==null&&!['string','number','boolean'].includes(typeof v)||typeof v==='string'&&(v.length>128||!/^[a-zA-Z0-9_.:-]*$/.test(v))||typeof v==='number'&&!Number.isFinite(v)))throw Error('INVALID_AUDIT_EVENT');
  const row=this.signed({version:3,sequence:this.sequence+1,previous:this.previous,at:this.clock(),kind,fields});if(row.length>OPERATIONS.recordBytes)throw Error('AUDIT_RECORD_TOO_LARGE');
  this.budget(row.length+2048,maintenance);if(this.active&&statSync(this.path(this.active)).size+row.length>this.target)this.seal();
  if(!this.active){this.segment++;if(this.segment>99999999)throw Error('AUDIT_SEGMENT_LIMIT');this.active=String(this.segment).padStart(8,'0')+'.jsonl';durable(this.path(this.active),Buffer.alloc(0));}
  const fd=openSync(this.path(this.active),'a');try{writeFileSync(fd,row);fsyncSync(fd);}finally{closeSync(fd);}this.sequence++;this.previous=hash(row);
  const witness=this.signed({version:3,through:this.sequence,last:this.previous});
  const pending=this.path(randomUUID()+'.pending'),name=`tail-${this.sequence}.commit`;
  durable(pending,witness);
  try{linkSync(pending,this.path(name));}
  catch{throw Error('AUDIT_WITNESS_PUBLICATION_FAILED');}
  // A published witness is durable evidence. Best-effort retirement cannot undo it.
  try{unlinkSync(pending);}catch{/* Retained bytes count toward the existing audit limit. */}
  try{
   for(const prior of readdirSync(this.directory)){
    if(prior!==name&&/^tail-[1-9][0-9]*\.commit$/.test(prior)){
     try{unlinkSync(this.path(prior));}catch{/* A shared handle may retain a superseded witness. */}
    }
   }
  }catch{/* Witness is already committed. */}
  return this.sequence;
 }
 status(boot:string,connection:string){const now=this.clock();if(this.window&&(now<this.window.start||now-this.window.start>=OPERATIONS.statusWindowMs||this.window.boot!==boot||this.window.connection!==connection))this.flush();
  if(!this.window){const id=randomUUID();this.record('status-open',{window:id,boot,connection});this.window={id,start:now,last:now,count:0,boot,connection};}
  this.window.count++;this.window.last=now;
 }
 flush(){if(!this.window)return;const w=this.window;this.record('status-summary',{window:w.id,count:w.count,first:w.start,last:w.last,boot:w.boot,connection:w.connection,complete:true});this.window=null;}
 seal(){if(!this.active)return;const name=this.active,bytes=readFileSync(this.path(name)),seal=this.signed({version:3,file:name,sha256:hash(bytes),bytes:bytes.length,through:this.sequence,last:this.previous});this.budget(seal.length*2,true);const p=this.path(randomUUID()+'.pending');durable(p,seal);linkSync(p,this.path(name+'.seal'));unlinkSync(p);this.active='';}
 select():AuditSelection{this.flush();this.seal();const names=readdirSync(this.directory);const selected=names.filter(n=>/^\d{8}\.jsonl(?:\.seal)?$/.test(n)).sort().slice(0,32);selected.push(...names.filter(n=>/^[a-f0-9-]{36}\.pending$/.test(n)).sort().slice(0,16));const legacy='legacy-home-audit.jsonl';if(existsSync(this.selectedPath(legacy)))selected.unshift(legacy);if(existsSync(this.path('continuity.json')))selected.unshift('audit-continuity.json');const files=selected.map(name=>{const b=readFileSync(this.selectedPath(name));return{name,sha256:hash(b),bytes:b.length};});const tail=selected.filter(n=>n.endsWith('.seal')).at(-1);const last=tail?this.verify(JSON.parse(readFileSync(this.path(tail),'utf8'))):{through:this.checkpoint.through,last:this.checkpoint.last};let critical:ReturnType<SafetyStore['historySummary']>|undefined;
  if(existsSync(guardedRoot(join(this.root,'security','controls','current.dpapi')))){const store=new SafetyStore(this.root,this.helper,undefined,false);critical=store.historySummary();const bytes=store.historyBytes(critical);files.push({name:'critical-controls.json',sha256:hash(bytes),bytes:bytes.length});}
  const body={version:3 as const,files,from:this.checkpoint.through+1,through:Number(last.through),last:String(last.last),unfinalizedWindows:this.recovered.length,...(critical?{critical}:{})};return{...body,digest:hash(JSON.stringify(body))};}
 verifySelection(s:AuditSelection){const {digest,...body}=s;if(digest!==hash(JSON.stringify(body))||s.version!==3||!Array.isArray(s.files)||s.files.length>130||!Number.isSafeInteger(s.through))throw Error('EXPORT_SELECTION_INVALID');for(const f of s.files){const b=this.selectedBytes(s,f.name);if(b.length!==f.bytes||hash(b)!==f.sha256)throw Error('EXPORT_SELECTION_CHANGED');}return true;}
 /** Must be called only after exact export verification and consumed owner approval under the audit mutex. */
 remove(s:AuditSelection,exportDigest:string,authorize:()=>void,operation:string=randomUUID()){this.verifySelection(s);if(!/^[a-f0-9-]{36}$/.test(operation)||s.through<this.checkpoint.through||s.through===this.checkpoint.through&&!s.files.some(f=>f.name==='legacy-home-audit.jsonl')||s.through>this.sequence||!/^[a-f0-9]{64}$/.test(exportDigest))throw Error('EXPORT_REMOVAL_INVALID');authorize();
  const physical=s.files.filter(f=>!['critical-controls.json','audit-continuity.json'].includes(f.name));const prior=existsSync(this.path('continuity.json'))?hash(readFileSync(this.path('continuity.json'))):null;const receipt=this.signed({version:3,through:s.through,last:s.last,segment:this.segment,files:physical,criticalIncluded:!!s.critical,previousMaintenance:prior,approvalOperation:operation,exportDigest,selection:s.digest,at:this.clock()});this.budget(receipt.length*2,true);
  const pending=this.path(randomUUID()+'.pending');durable(pending,receipt);authorize();renameSync(pending,this.path('continuity.json'));this.checkpoint={through:s.through,last:s.last};
  // Exact exported files only. An interrupted deletion is idempotently finishable from the verified selection.
  for(const f of physical)unlinkSync(this.selectedPath(f.name));
 }
}
