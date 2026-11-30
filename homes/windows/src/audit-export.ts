import {openSync,readSync,writeFileSync,readFileSync,fsyncSync,closeSync,statSync,fstatSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,randomUUID,createCipheriv,createDecipheriv,createHash} from 'node:crypto';
import {AuditStore,type AuditSelection} from './audit-store.js';
import {guardedRoot,plain} from './trust.js';
import {hash} from './enrollment-store.js';

const CHUNK=65536,MAX=64*1024*1024,MAX_LINE=100000,MAX_ARCHIVE=MAX*2;
type Header={format:'aether-audit';version:1;algorithm:'AES-256-GCM';archive:string;noncePrefix:string;chunkBytes:65536};
type Manifest={selection:AuditSelection;files:{name:string;bytes:number;sha256:string;chunks:number}[];chunks:number;ciphertextHash:string};
function nonce(prefix:string,index:number){const b=Buffer.alloc(12);Buffer.from(prefix,'hex').copy(b);b.writeUInt32BE(index,8);return b;}
function crypt(key:Buffer,header:Header,index:number,final:boolean,bytes:Buffer){const c=createCipheriv('aes-256-gcm',key,nonce(header.noncePrefix,index));c.setAAD(Buffer.from(JSON.stringify({header,index,final})));return{index,final,data:Buffer.concat([c.update(bytes),c.final()]).toString('base64'),tag:c.getAuthTag().toString('hex')};}
type ArchiveSource=number|Buffer;
/** Transfer ownership of the authenticated plaintext, not an unauthenticated update buffer. */
function decrypt(key:Buffer,header:Header,index:number,final:boolean,row:{tag:string;data:string}):Buffer{
 const d=createDecipheriv('aes-256-gcm',key,nonce(header.noncePrefix,index));
 d.setAAD(Buffer.from(JSON.stringify({header,index,final})));d.setAuthTag(Buffer.from(row.tag,'hex'));
 const bytes=d.update(Buffer.from(row.data,'base64'));
 let tail:Buffer|undefined, transferred=false;
 try{
  tail=d.final();
  if(tail.length)return Buffer.concat([bytes,tail]);
  transferred=true;return bytes;
 }finally{if(!transferred)bytes.fill(0);tail?.fill(0);}
}
function *lines(source:ArchiveSource){const b=Buffer.alloc(8192);let offset=0,text='';for(;;){const n=typeof source==='number'?readSync(source,b,0,b.length,offset):source.copy(b,0,offset,Math.min(offset+b.length,source.length));offset+=n;if(!n)break;text+=b.subarray(0,n).toString('utf8');let p;while((p=text.indexOf('\n'))>=0){if(p>MAX_LINE)throw Error('INVALID_EXPORT');yield text.slice(0,p);text=text.slice(p+1);}if(text.length>MAX_LINE||offset>MAX_ARCHIVE)throw Error('INVALID_EXPORT');}if(text)throw Error('TRUNCATED_EXPORT');}
/** The key belongs only to trusted worker/native UI memory. No automatic key storage. */
export async function writeAuditExport(store:AuditStore,selection:AuditSelection,destination:string,key:Buffer,signal:AbortSignal,progress:(n:number)=>void=()=>{}){
 if(key.length!==32)throw Error('INVALID_RECOVERY_KEY');store.verifySelection(selection);guardedRoot(destination);
 if(signal.aborted)throw Error('EXPORT_CANCELLED');
 const header:Header={format:'aether-audit',version:1,algorithm:'AES-256-GCM',archive:randomUUID(),noncePrefix:randomBytes(8).toString('hex'),chunkBytes:CHUNK};
 const fd=openSync(destination,'wx');let index=0,total=0;const encrypted=createHash('sha256');const manifest:Manifest={selection,files:[],chunks:0,ciphertextHash:''};
 try{writeFileSync(fd,JSON.stringify(header)+'\n');for(const f of selection.files){const virtual=f.name==='critical-controls.json'?store.selectedBytes(selection,f.name):null,input=virtual?-1:openSync(store.selectedPath(f.name),'r'),digest=createHash('sha256'),b=Buffer.alloc(CHUNK);let size=0,chunks=0;
   try{for(;;){await new Promise<void>(yes=>setImmediate(yes));if(signal.aborted)throw Error('EXPORT_CANCELLED');const n=virtual?virtual.copy(b,0,size,Math.min(virtual.length,size+CHUNK)):readSync(input,b,0,b.length,null);if(!n)break;size+=n;total+=n;if(total>MAX)throw Error('EXPORT_LIMIT');digest.update(b.subarray(0,n));const row=JSON.stringify(crypt(key,header,index++,false,b.subarray(0,n)))+'\n';encrypted.update(row);writeFileSync(fd,row);chunks++;progress(total);}}finally{b.fill(0);if(input>=0)closeSync(input);virtual?.fill(0);}
   if(size!==f.bytes||digest.digest('hex')!==f.sha256)throw Error('EXPORT_SELECTION_CHANGED');manifest.files.push({...f,chunks});}
  if(signal.aborted)throw Error('EXPORT_CANCELLED');store.verifySelection(selection);manifest.chunks=index;manifest.ciphertextHash=encrypted.digest('hex');writeFileSync(fd,JSON.stringify(crypt(key,header,index,true,Buffer.from(JSON.stringify(manifest))))+'\n');fsyncSync(fd);
 }finally{closeSync(fd);}
 const verified=verifyAuditExport(destination,key);if(verified.selection.digest!==selection.digest)throw Error('EXPORT_VERIFICATION_FAILED');return{selection,digest:hash(readFileSync(destination)),bytes:statSync(destination).size};
}
/** Verify every tag, ordering, complete final manifest and plaintext hashes before returning metadata. */
export function verifyAuditExport(path:string,key:Buffer):Manifest{
 if(key.length!==32)throw Error('INVALID_RECOVERY_KEY');const fd=openSync(guardedRoot(path),'r');
 try{return verifyArchive(fd,key);}finally{closeSync(fd);}
}
function verifyArchive(source:ArchiveSource,key:Buffer):Manifest{
 const iterator=lines(source),first=iterator.next();if(first.done)throw Error('INVALID_EXPORT');const h:unknown=JSON.parse(first.value);
  if(!plain(h)||Object.keys(h).sort().join(',')!=='algorithm,archive,chunkBytes,format,noncePrefix,version'||h.format!=='aether-audit'||h.version!==1||h.algorithm!=='AES-256-GCM'||h.chunkBytes!==CHUNK||typeof h.archive!=='string'||!/^[a-f0-9-]{36}$/.test(h.archive)||typeof h.noncePrefix!=='string'||!/^[a-f0-9]{16}$/.test(h.noncePrefix))throw Error('INVALID_EXPORT');const header=h as Header;
  let index=0,total=0,finished=false;const digests:{bytes:number;sha256:string}[]=[];const encrypted=createHash('sha256');let manifest:Manifest|undefined;
  for(const line of iterator){if(finished)throw Error('INVALID_EXPORT_TRAILING_DATA');const row:unknown=JSON.parse(line);if(!plain(row)||Object.keys(row).sort().join(',')!=='data,final,index,tag'||row.index!==index||typeof row.final!=='boolean'||typeof row.data!=='string'||typeof row.tag!=='string'||!/^[a-f0-9]{32}$/.test(row.tag)||row.data.length>90000||index>2048)throw Error('INVALID_EXPORT');
   let bytes:Buffer;try{bytes=decrypt(key,header,index,row.final,{data:row.data,tag:row.tag});}catch{throw Error('EXPORT_AUTHENTICATION_FAILED');}
   try{if(row.final){manifest=JSON.parse(bytes.toString()) as Manifest;if(!manifest||!Array.isArray(manifest.files)||manifest.chunks!==index||manifest.ciphertextHash!==encrypted.digest('hex'))throw Error('INVALID_EXPORT_MANIFEST');finished=true;}
    else{if(bytes.length>CHUNK||!bytes.length)throw Error('INVALID_EXPORT_CHUNK');total+=bytes.length;if(total>MAX)throw Error('EXPORT_LIMIT');digests.push({bytes:bytes.length,sha256:hash(bytes)});encrypted.update(line+'\n');}}finally{bytes.fill(0);}index++;
  }
  if(!finished||!manifest)throw Error('TRUNCATED_EXPORT');const s=manifest.selection;if(!s)throw Error('INVALID_EXPORT_MANIFEST');const{digest,...selectionBody}=s;if(s.version!==3||digest!==hash(JSON.stringify(selectionBody))||!Array.isArray(s.files)||s.files.length!==manifest.files.length)throw Error('INVALID_EXPORT_MANIFEST');
  // Re-read authenticated chunks to check file hashes with bounded memory, including multi-chunk files.
  const again=lines(source);again.next();let consumed=0;for(let i=0;i<manifest.files.length;i++){const f=manifest.files[i]!,selected=s.files[i]!;if(f.name!==selected.name||f.sha256!==selected.sha256||f.bytes!==selected.bytes||!Number.isSafeInteger(f.chunks)||f.chunks<0)throw Error('INVALID_EXPORT_MANIFEST');const digest=createHash('sha256');let size=0;
   for(let j=0;j<f.chunks;j++){const r=again.next();if(r.done)throw Error('TRUNCATED_EXPORT');const b=decrypt(key,header,consumed,false,JSON.parse(r.value));try{digest.update(b);size+=b.length;}finally{b.fill(0);}consumed++;}
   if(size!==f.bytes||digest.digest('hex')!==f.sha256)throw Error('EXPORT_CONTENT_INTEGRITY_FAILED');}
  if(consumed!==manifest.chunks)throw Error('INVALID_EXPORT_MANIFEST');return manifest;
}
function snapshotArchive(path:string):Buffer{
 const fd=openSync(guardedRoot(path),'r');
 try{
  const stat=fstatSync(fd);
  if(!stat.isFile()||stat.size<1||stat.size>MAX_ARCHIVE)throw Error('INVALID_EXPORT');
  const snapshot=Buffer.allocUnsafe(stat.size);
  for(let offset=0;offset<snapshot.length;){
   const n=readSync(fd,snapshot,offset,Math.min(CHUNK,snapshot.length-offset),offset);
   if(!n)throw Error('TRUNCATED_EXPORT');
   offset+=n;
  }
  if(readSync(fd,Buffer.alloc(1),0,1,snapshot.length)!==0)throw Error('INVALID_EXPORT_TRAILING_DATA');
  return snapshot;
 }finally{closeSync(fd);}
}
function *displayArchive(snapshot:Buffer,manifest:Manifest,key:Buffer){
 const input=lines(snapshot),header=JSON.parse(input.next().value!) as Header;let index=0;
 for(const file of manifest.files)for(let i=0;i<file.chunks;i++){
  const item=input.next();if(item.done)throw Error('TRUNCATED_EXPORT');const row=JSON.parse(item.value);
  if(row.index!==index||row.final!==false)throw Error('INVALID_EXPORT');
  const chunk=decrypt(key,header,index,false,row);
  try{yield{file:file.name,chunk};}finally{chunk.fill(0);}index++;
 }
}
function ownRecoveryKey(key:Buffer){
 if(key.length!==32)throw Error('INVALID_RECOVERY_KEY');
 return Buffer.from(key);
}
/** Scoped synchronous display for trusted consumers. Authentication and display
 * share one private key copy. Returning false stops early; exceptions propagate.
 * The chunk is borrowed only for the callback; copy it if retention is intended. */
export function readAuditExport(path:string,key:Buffer,consume:(file:string,chunk:Buffer)=>void|false){
 const ownedKey=ownRecoveryKey(key);
 try{
  const snapshot=snapshotArchive(path),manifest=verifyArchive(snapshot,ownedKey);
  for(const {file,chunk} of displayArchive(snapshot,manifest,ownedKey))if(consume(file,chunk)===false)break;
 }finally{ownedKey.fill(0);}
}
/** Scoped asynchronous sink. Await each write before clearing the borrowed chunk.
 * The trusted sink must settle; a false result stops early or rejection fails.
 * No key-bearing iterator is available to callers, started or abandoned. */
export async function drainAuditExport(path:string,key:Buffer,consume:(file:string,chunk:Buffer)=>Promise<void|false>){
 const ownedKey=ownRecoveryKey(key);
 try{
  const snapshot=snapshotArchive(path),manifest=verifyArchive(snapshot,ownedKey);
  for(const {file,chunk} of displayArchive(snapshot,manifest,ownedKey))if(await consume(file,chunk)===false)break;
 }finally{ownedKey.fill(0);}
}
