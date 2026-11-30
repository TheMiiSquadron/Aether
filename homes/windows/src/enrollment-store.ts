import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,statSync,openSync,writeFileSync,fsyncSync,closeSync,linkSync,unlinkSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {native,guardedRoot,plain,loadLegacyCredentials,type Credentials} from './trust.js';

export const JOURNAL_LIMIT=256*1024;
const RECORD_LIMIT=4096;
export type TrustState={version:2|3;sequence:number;previous:string|null;installationId:string;ownerId:string;assistantId:string;founderSid:string;generation:number;active:string;retired:string[];revoked:boolean;operation:string;kind:'enroll'|'revoke'|'checkpoint';at:number;exportHash?:string};
type Witness={version:2|3;sequence:number;head:string;controlProfile?:1};
const readCache=new Map<string,{stamp:string;value:{state:TrustState;revision:string}}>();
const credentialCache=new Map<string,Credentials>();
const witnessCache=new Map<string,{digest:string;witness:Witness}>();
export const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
function fail(code:string):never{throw Error(code);}
function durable(path:string,bytes:Buffer){const fd=openSync(guardedRoot(path),'wx');try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}}
/** Security state is independent of data snapshots. No path accepts imported trust state. */
export class EnrollmentStore{
 readonly directory:string;
 constructor(readonly root:string,readonly helper:string){this.directory=guardedRoot(join(root,'security','enrollment'));}
 get witnessPath(){return guardedRoot(join(this.root,'security','managed-required'));}
 managed(){return existsSync(this.witnessPath)||existsSync(join(this.directory,'records'));}
 committed(){return existsSync(this.witnessPath)||(existsSync(join(this.directory,'records'))&&readdirSync(join(this.directory,'records')).some(n=>/^[a-f0-9]{64}\.record$/.test(n)));}
 private folder(name:string){return guardedRoot(join(this.directory,name));}
 bytes(){let sum=0;const walk=(p:string)=>{if(!existsSync(p))return;guardedRoot(p);const s=statSync(p);if(s.isFile())sum+=s.size;else for(const n of readdirSync(p))walk(join(p,n));};walk(this.directory);if(existsSync(this.witnessPath))sum+=statSync(this.witnessPath).size;return sum;}
 capacity(){const used=this.bytes();return{used,limit:JOURNAL_LIMIT,warning:used>=JOURNAL_LIMIT*.9?'urgent':used>=JOURNAL_LIMIT*.75?'maintenance':'none'};}
 event(operation:string,outcome:string,binding?:string){if(!uuid(operation)||! /^[a-z-]{1,48}$/.test(outcome)||(binding!==undefined&&!hex(binding)))fail('INVALID_CONTROL_EVENT');const bytes=this.protect({version:2,operation,outcome,binding,at:Date.now()});if(bytes.length>1024||this.bytes()+bytes.length>JOURNAL_LIMIT-16384)fail('CONTROL_JOURNAL_FULL');mkdirSync(this.folder('events'),{recursive:true});durable(join(this.folder('events'),randomUUID()+'.event'),bytes);}
 private protect(value:unknown){const b=Buffer.from(JSON.stringify(value));try{return native(this.helper,'protect',b);}finally{b.fill(0);}}
 private decode(file:string):unknown{const bytes=readFileSync(guardedRoot(file));if(bytes.length>65536)fail('INVALID_CONTROL_RECORD');const clear=native(this.helper,'unprotect',bytes);try{return JSON.parse(clear.toString());}finally{clear.fill(0);}}
 private record(file:string):TrustState{const v=this.decode(file);if(!plain(v)||![2,3].includes(Number(v.version))||!Number.isSafeInteger(v.sequence)||Number(v.sequence)<1||!Number.isSafeInteger(v.generation)||Number(v.generation)<1||!(v.previous===null||hex(v.previous))||!hex(v.active)||!uuid(v.installationId)||!uuid(v.ownerId)||!uuid(v.assistantId)||typeof v.founderSid!=='string'||!/^S-1-5-[0-9-]+$/.test(v.founderSid)||typeof v.revoked!=='boolean'||!uuid(v.operation)||!['enroll','revoke','checkpoint'].includes(String(v.kind))||!Array.isArray(v.retired)||!v.retired.every(f=>typeof f==='string'&&/^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(f))||!Number.isSafeInteger(v.at))fail('INVALID_CONTROL_RECORD');return v as unknown as TrustState;}
 private witness():Witness{const digest=hash(readFileSync(this.witnessPath)),cached=witnessCache.get(this.witnessPath);let value:Witness;if(cached?.digest===digest)value=cached.witness;else{const v=this.decode(this.witnessPath);if(!plain(v)||![2,3].includes(Number(v.version))||v.version===3&&v.controlProfile!==1||!hex(v.head)||!Number.isSafeInteger(v.sequence)||Number(v.sequence)<1)fail('INVALID_TRUST_WITNESS');value=v as unknown as Witness;if(witnessCache.size>=32)witnessCache.delete(witnessCache.keys().next().value!);witnessCache.set(this.witnessPath,{digest,witness:value});}if(value.version===3&&!existsSync(guardedRoot(join(this.root,'security','controls','current.dpapi'))))fail('REQUIRED_SAFETY_STATE_MISSING');return structuredClone(value);}
 operationsEnabled(){if(!this.managed())return false;if(existsSync(this.witnessPath)&&this.witness().version===3)return true;this.read();return this.witness().version===3;}
 /** Explicit deployment activation only; never invoked by ordinary connection or enrollment. */
 enableOperationsProfile(expected=this.revision(),operation:string=randomUUID(),guard:()=>void=()=>{},boundary:(name:string)=>void=()=>{}){const current=this.read();const control=this.decode(guardedRoot(join(this.root,'security','controls','current.dpapi')));if(!plain(control)||control.version!==3||control.ownerId!==current.state.ownerId||control.installationId!==current.state.installationId)fail('CONTROL_PROFILE_IDENTITY_MISMATCH');if(current.state.version===3&&this.witness().version===3)return current;if(current.revision!==expected||!uuid(operation))fail('TRUST_REVISION_CHANGED');
  // Profile activation preserves even the encrypted active credential object.
  this.credentials();const state:TrustState={...current.state,version:3,sequence:current.state.sequence+1,previous:current.revision,kind:'checkpoint',operation,at:Date.now()};const bytes=this.protect(state);if(bytes.length>RECORD_LIMIT||this.bytes()+2*bytes.length+1024>JOURNAL_LIMIT)fail('CONTROL_JOURNAL_FULL');const revision=hash(bytes),pending=join(this.folder('records'),revision+'.pending');durable(pending,bytes);boundary('trust-pending');guard();linkSync(pending,join(this.folder('records'),revision+'.record'));boundary('trust-record');this.updateWitness(state,revision);boundary('trust-witness');unlinkSync(pending);return{state,revision};}
 private stamp(){return hash(Buffer.concat([readFileSync(this.witnessPath),...readdirSync(this.folder('records')).filter(n=>/^[a-f0-9]{64}\.record$/.test(n)).sort().map(n=>Buffer.from(n+hash(readFileSync(guardedRoot(join(this.folder('records'),n))))))]));}
 private updateWitness(state:TrustState,head:string){const profile=existsSync(this.witnessPath)?this.witness():null;const version=state.version===3||profile?.version===3?3:2;const b=this.protect({version,...(version===3?{controlProfile:1}:{}),sequence:state.sequence,head});const p=guardedRoot(join(this.directory,'witness-'+randomUUID()+'.pending'));if(this.bytes()+b.length>JOURNAL_LIMIT)fail('CONTROL_JOURNAL_FULL');durable(p,b);renameSync(p,this.witnessPath);}
 read():{state:TrustState;revision:string}{
  if(existsSync(this.witnessPath)){this.witness();const cached=readCache.get(this.directory);if(cached&&cached.stamp===this.stamp())return structuredClone(cached.value);}
  if(!existsSync(this.witnessPath)){
   const files=readdirSync(this.folder('records')).filter(n=>/^[a-f0-9]{64}\.record$/.test(n));
   if(files.length!==1)fail('MANAGED_TRUST_RECONCILIATION_REQUIRED');const file=files[0]!,s=this.record(join(this.folder('records'),file)),h=file.slice(0,64);
   if(s.sequence!==1||s.previous!==null||hash(readFileSync(join(this.folder('records'),file)))!==h)fail('TRUST_ROLLBACK_REJECTED');this.updateWitness(s,h);
  }
  let w=this.witness();let s=this.record(join(this.folder('records'),w.head+'.record'));
  if(hash(readFileSync(join(this.folder('records'),w.head+'.record')))!==w.head||s.sequence!==w.sequence)fail('TRUST_ROLLBACK_REJECTED');
  // A commit durable before its witness/acknowledgement is reconciled, never re-enrolled.
  for(;;){const children=readdirSync(this.folder('records')).filter(n=>/^[a-f0-9]{64}\.record$/.test(n)).map(n=>({name:n,state:this.record(join(this.folder('records'),n))})).filter(v=>v.state.previous===w.head);
   if(children.length>1)fail('TRUST_FORK_REJECTED');if(!children.length)break;
   const c=children[0]!;if(c.state.sequence!==w.sequence+1||c.state.installationId!==s.installationId||c.state.ownerId!==s.ownerId||c.state.assistantId!==s.assistantId||c.state.founderSid!==s.founderSid||s.retired.some(f=>!c.state.retired.includes(f)))fail('TRUST_CHAIN_INVALID');
   const h=c.name.slice(0,64);if(hash(readFileSync(join(this.folder('records'),c.name)))!==h)fail('INVALID_CONTROL_RECORD');s=c.state;this.updateWitness(s,h);w={...w,sequence:s.sequence,head:h};
  }
  const value={state:s,revision:w.head};if(readCache.size>=32)readCache.delete(readCache.keys().next().value!);readCache.set(this.directory,{stamp:this.stamp(),value:structuredClone(value)});return value;
 }
 credentials():Credentials{const{state}=this.read();const p=join(this.folder('objects'),state.active+'.dpapi');if(hash(readFileSync(guardedRoot(p)))!==state.active)fail('ACTIVE_CREDENTIAL_INTEGRITY_FAILED');let c=credentialCache.get(state.active);if(!c){c=this.decode(p) as Credentials;if(credentialCache.size>=32)credentialCache.delete(credentialCache.keys().next().value!);credentialCache.set(state.active,structuredClone(c));}if(!plain(c)||c.version!==1||c.installationId!==state.installationId||c.ownerId!==state.ownerId||c.assistantId!==state.assistantId||!plain(c.core)||!plain(c.home)||state.retired.includes(c.core.fingerprint)||state.retired.includes(c.home.fingerprint))fail('RETIRED_OR_INVALID_CREDENTIALS');return{...structuredClone(c),revoked:state.revoked};}
 revision(){return this.read().revision;}
 /** Caller holds the per-installation native mutex and a consumed, exact Hello proof. */
 commit(candidate:Credentials,founderSid:string,retired:string[],expected:string,operation:string,kind:TrustState['kind']='enroll',exportHash?:string,guard:()=>void=()=>{},minimumProfile:2|3=2){
  const current=this.committed()?this.read():null;
  if((current?.revision??'legacy')!==expected)fail('TRUST_REVISION_CHANGED');
  if(current&&(candidate.installationId!==current.state.installationId||candidate.ownerId!==current.state.ownerId||candidate.assistantId!==current.state.assistantId||founderSid!==current.state.founderSid))fail('OWNER_OR_INSTALLATION_CHANGED');
  const previous=current?this.credentials():loadLegacyCredentials(this.root,this.helper);
  if(candidate.installationId!==previous.installationId||candidate.ownerId!==previous.ownerId||candidate.assistantId!==previous.assistantId)fail('OWNER_OR_INSTALLATION_CHANGED');
  if(!current&&kind!=='enroll')fail('INITIAL_ENROLLMENT_REQUIRED');
  const all=[...new Set([...(current?.state.retired??[]),...retired])].sort();
  if(!all.every(f=>/^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(f)))fail('INVALID_RETIREMENT_FINGERPRINT');
  if(all.includes(candidate.core.fingerprint)||all.includes(candidate.home.fingerprint))fail('RETIRED_CANDIDATE');
  if(kind==='enroll'){
   if(candidate.revoked||candidate.core.fingerprint===previous.core.fingerprint||candidate.home.fingerprint===previous.home.fingerprint)fail('TRANSPORT_ROTATION_REQUIRED');
   if(!all.includes(previous.core.fingerprint)||!all.includes(previous.home.fingerprint))fail('PREVIOUS_CREDENTIAL_RETIREMENT_REQUIRED');
  }else{
   if(candidate.core.fingerprint!==previous.core.fingerprint||candidate.home.fingerprint!==previous.home.fingerprint)fail('UNEXPECTED_TRANSPORT_ROTATION');
   if(kind==='revoke'?!candidate.revoked:candidate.revoked!==previous.revoked)fail('REVOCATION_STATE_CHANGE_DENIED');
  }
  const cipher=this.protect(candidate),active=hash(cipher);
  const state:TrustState={version:current?.state.version===3||minimumProfile===3?3:2,sequence:(current?.state.sequence??0)+1,previous:current?.revision??null,installationId:candidate.installationId,ownerId:candidate.ownerId,assistantId:candidate.assistantId,founderSid,generation:(current?.state.generation??0)+(kind==='enroll'?1:0),active,retired:all,revoked:candidate.revoked,operation,kind,at:Date.now(),...(exportHash?{exportHash}:{})};
  const record=this.protect(state);if(record.length>RECORD_LIMIT)fail('RETIREMENT_LEDGER_CAPACITY');
  if(this.bytes()+cipher.length+2*record.length+1024>JOURNAL_LIMIT-(kind==='enroll'?16384:0))fail('CONTROL_JOURNAL_FULL');
  for(const d of ['records','objects'])mkdirSync(this.folder(d),{recursive:true});
  const object=join(this.folder('objects'),active+'.dpapi');if(!existsSync(object))durable(object,cipher);
  const revision=hash(record),pending=join(this.folder('records'),revision+'.pending'),destination=join(this.folder('records'),revision+'.record');
  durable(pending,record);
  guard();
  // A permanent sentinel makes old service versions fail closed, even after v1-file restore.
  const legacy=guardedRoot(join(this.root,'security','revoked'));if(!existsSync(legacy))durable(legacy,Buffer.from('managed-trust-v2-required\n'));
  guard();linkSync(pending,destination); // Atomic no-replace record visibility; no directory rename/copy fallback.
  this.updateWitness(state,revision);
  unlinkSync(pending);
  return{state,revision};
 }
 revoke(operation:string,guard:()=>void=()=>{}){const c=this.credentials(),s=this.read();if(s.state.revoked)return s;c.revoked=true;return this.commit(c,s.state.founderSid,[],s.revision,operation,'revoke',undefined,guard);}
 exportMetadata(){const current=this.read();return Buffer.from(JSON.stringify({version:2,current,records:readdirSync(this.folder('records')).filter(n=>n.endsWith('.record')).sort().map(n=>({hash:n.slice(0,64),state:this.record(join(this.folder('records'),n))})),pendingRecords:readdirSync(this.folder('records')).filter(n=>n.endsWith('.pending')).sort().map(n=>this.record(join(this.folder('records'),n))),pendingWitnesses:readdirSync(this.directory).filter(n=>/^witness-[a-f0-9-]+\.pending$/.test(n)).sort().map(n=>this.decode(join(this.directory,n))),objects:readdirSync(this.folder('objects')).sort().map(n=>({file:n,sha256:hash(readFileSync(guardedRoot(join(this.folder('objects'),n))))})),events:existsSync(this.folder('events'))?readdirSync(this.folder('events')).sort().map(n=>this.decode(join(this.folder('events'),n))):[]},null,2));}
 maintain(expected:string,operation:string,exported:Buffer,guard:()=>void=()=>{}){
  if(this.revision()!==expected||!exported.equals(this.exportMetadata()))fail('MAINTENANCE_EXPORT_CHANGED');
  const c=this.credentials(),s=this.read();
  const result=this.commit(c,s.state.founderSid,[],expected,operation,'checkpoint',hash(exported),guard);
  // Explicit maintenance only: complete cumulative retirements are in the new durable checkpoint.
  // Published retirement history was exported and verified by the trusted broker first.
  for(const n of readdirSync(this.folder('records')))if(n!==result.revision+'.record')unlinkSync(guardedRoot(join(this.folder('records'),n)));
  for(const n of readdirSync(this.folder('objects')))if(n!==result.state.active+'.dpapi')unlinkSync(guardedRoot(join(this.folder('objects'),n)));
  if(existsSync(this.folder('events')))for(const n of readdirSync(this.folder('events')))unlinkSync(guardedRoot(join(this.folder('events'),n)));
  for(const n of readdirSync(this.directory))if(/^witness-[a-f0-9-]+\.pending$/.test(n))unlinkSync(guardedRoot(join(this.directory,n)));
  return result;
 }
}
