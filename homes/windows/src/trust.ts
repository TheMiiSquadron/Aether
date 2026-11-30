import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { createHash, createPrivateKey, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync, openSync, fsyncSync, closeSync, mkdirSync, lstatSync, existsSync } from 'node:fs';
import { dirname, resolve, join, parse } from 'node:path';
import {EnrollmentStore} from './enrollment-store.js';

export const VERSION='1.0.0';
export const FRAME_LIMIT=65536;
export const SESSION={absoluteMs:1800000,idleMs:600000};
export type Credentials={version:1;installationId:string;ownerId:string;assistantId:string;revoked:boolean;core:Identity;home:Identity};
export type Identity={cert:string;key:string;fingerprint:string};
export type Frame={version:string;id:string;operation:string;payload:Record<string,unknown>;session?:string};
export function fault(code:string):Error {return new Error(code);}
export function plain(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}
export function keys(v:Record<string,unknown>,allowed:string[]):boolean{return Object.keys(v).every(k=>allowed.includes(k));}
export function guardedRoot(root:string):string{const value=resolve(root);let p=value;while(p!==parse(p).root){if(lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink())throw fault('REDIRECTED_DATA_ROOT');p=dirname(p);}return value;}
export function native(helper:string,mode:string,input?:Buffer):Buffer{const r=spawnSync(helper,[mode],{input,windowsHide:true,timeout:10000,maxBuffer:131072});if(r.error||r.status!==0)throw fault('CREDENTIAL_HELPER_FAILED');return r.stdout;}
export function checkHelper(helper:string,expected:string):void{if(createHash('sha256').update(readFileSync(helper)).digest('hex')!==expected)throw fault('HELPER_INTEGRITY_FAILED');}
function identityBytes(bytes:Buffer):Identity{const n=bytes.readUInt32LE(0);const cert=new X509Certificate(bytes.subarray(4,4+n));const key=createPrivateKey({key:bytes.subarray(4+n),format:'der',type:'pkcs8'});if(!cert.checkPrivateKey(key))throw fault('KEY_MISMATCH');return{cert:cert.toString(),key:key.export({format:'pem',type:'pkcs8'}).toString(),fingerprint:cert.fingerprint256};}
export function identity(helper:string,role:'Core'|'Home'):Identity{const r=spawnSync(helper,['identity',role],{windowsHide:true,timeout:10000,maxBuffer:65536});if(r.status!==0)throw fault('IDENTITY_CREATION_FAILED');return identityBytes(r.stdout);}
export function identityAsync(helper:string,role:'Core'|'Home',signal:AbortSignal):Promise<Identity>{return new Promise((yes,no)=>{const c=spawn(helper,['identity',role],{windowsHide:true,timeout:10000,signal,stdio:['ignore','pipe','pipe']});const chunks:Buffer[]=[];let count=0;c.stdout.on('data',(b:Buffer)=>{count+=b.length;if(count>65536)c.kill();else chunks.push(b);});c.stderr.resume();c.on('error',()=>no(fault(signal.aborted?'ENROLLMENT_CANCELLED':'IDENTITY_CREATION_FAILED')));c.on('exit',code=>{const bytes=Buffer.concat(chunks);try{if(code!==0||count>65536)throw fault('IDENTITY_CREATION_FAILED');yes(identityBytes(bytes));}catch{no(fault(signal.aborted?'ENROLLMENT_CANCELLED':'IDENTITY_CREATION_FAILED'));}finally{bytes.fill(0);for(const b of chunks)b.fill(0);}});});}
export function credentialPath(root:string):string{return guardedRoot(join(root,'security','credentials.dpapi'));}
export function loadLegacyCredentials(root:string,helper:string):Credentials{const bytes=native(helper,'unprotect',readFileSync(credentialPath(root)));try{const value:unknown=JSON.parse(bytes.toString());if(!plain(value)||value.version!==1||typeof value.revoked!=='boolean'||!['installationId','ownerId','assistantId'].every(k=>typeof value[k]==='string'&&/^[0-9a-f-]{36}$/.test(value[k] as string)))throw fault('INVALID_CREDENTIAL_PROFILE');for(const role of ['core','home']){const v=value[role];if(!plain(v)||typeof v.cert!=='string'||typeof v.key!=='string'||typeof v.fingerprint!=='string')throw fault('INVALID_CREDENTIAL_PROFILE');const cert=new X509Certificate(v.cert);if(cert.fingerprint256!==v.fingerprint||!cert.checkPrivateKey(createPrivateKey(v.key))||Date.parse(cert.validTo)<=Date.now())throw fault('INVALID_CREDENTIAL_PROFILE');}if(existsSync(join(root,'security','revoked')))value.revoked=true;return value as unknown as Credentials;}finally{bytes.fill(0);}}
export function loadCredentials(root:string,helper:string):Credentials{const store=new EnrollmentStore(root,helper);if(!store.managed())return loadLegacyCredentials(root,helper);const c=store.credentials();for(const role of [c.core,c.home]){const cert=new X509Certificate(role.cert);if(cert.fingerprint256!==role.fingerprint||!cert.checkPrivateKey(createPrivateKey(role.key))||Date.parse(cert.validTo)<=Date.now())throw fault('INVALID_CREDENTIAL_PROFILE');}return c;}
export function credentialRevision(root:string,helper:string):string{const store=new EnrollmentStore(root,helper);if(!store.managed())return createHash('sha256').update(readFileSync(credentialPath(root))).digest('hex');if(!store.operationsEnabled())return store.revision();const {state}=store.read(),c=store.credentials();return createHash('sha256').update(JSON.stringify({generation:state.generation,core:c.core.fingerprint,home:c.home.fingerprint,revoked:state.revoked})).digest('hex');}
export function saveCredentials(root:string,helper:string,value:Credentials,initial=false):void{const file=credentialPath(root);const bytes=Buffer.from(JSON.stringify(value));try{const encrypted=native(helper,'protect',bytes);if(!initial)throw fault('CREDENTIAL_REPLACEMENT_REQUIRES_ENROLLMENT');const fd=openSync(file,'wx');try{writeFileSync(fd,encrypted);fsyncSync(fd);}finally{closeSync(fd);}}finally{bytes.fill(0);}}
export function bootstrap(root:string,helper:string):Credentials{guardedRoot(root);if(existsSync(credentialPath(root)))return loadCredentials(root,helper);if(existsSync(join(root,'security')))throw fault('INCOMPLETE_BOOTSTRAP_REQUIRES_REVIEW');for(const d of ['data','security','home','run','snapshots','logs','cache'])mkdirSync(guardedRoot(join(root,d)),{recursive:true});const c:Credentials={version:1,installationId:randomUUID(),ownerId:randomUUID(),assistantId:randomUUID(),revoked:false,core:identity(helper,'Core'),home:identity(helper,'Home')};saveCredentials(root,helper,c,true);return c;}
export function endpoint(root:string,c:Credentials):string{return createHash('sha256').update(resolve(root).toLowerCase()+'\0'+c.installationId).digest('hex');}
export function helperChild(helper:string,mode:'server'|'client'|'lock',id:string):ChildProcessWithoutNullStreams{return spawn(helper,[mode,id],{windowsHide:true,stdio:['pipe','pipe','pipe']});}
export function ready(c:ChildProcessWithoutNullStreams,stream:'stdout'|'stderr'):Promise<void>{return new Promise((yes,no)=>{let text='';const timer=setTimeout(()=>{c.kill();no(fault('HELPER_START_DEADLINE'));},5000);const done=(error?:Error)=>{clearTimeout(timer);c[stream].off('data',data);c.off('exit',exited);error?no(error):yes();};const data=(b:Buffer)=>{text+=b.toString();if(/^READY\r?\n/.test(text))done();else if(text.length>256)done(fault('INVALID_HELPER_RESPONSE'));};const exited=()=>done(fault('HELPER_START_FAILED'));c[stream].on('data',data);c.once('exit',exited);c.once('error',()=>done(fault('HELPER_START_FAILED')));});}
export function pipeStream(c:ChildProcessWithoutNullStreams):Duplex {const stream=Duplex.from({readable:c.stdout,writable:c.stdin});stream.on('error',()=>{});c.once('exit',()=>stream.destroy());c.stderr.on('data',()=>{});stream.once('close',()=>c.kill());return stream;}
export function clientTLS(helper:string,id:string,c:Credentials):Promise<tls.TLSSocket>{const child=helperChild(helper,'client',id);const socket=tls.connect({socket:pipeStream(child),cert:c.home.cert,key:c.home.key,ca:[c.core.cert],servername:'Aether-Core',minVersion:'TLSv1.3',maxVersion:'TLSv1.3',rejectUnauthorized:true});return new Promise((yes,no)=>{const timer=setTimeout(()=>{socket.destroy();no(fault('HANDSHAKE_DEADLINE'));},5000);socket.on('error',()=>{clearTimeout(timer);no(fault('AUTHENTICATION_FAILED'));});socket.once('secureConnect',()=>{clearTimeout(timer);if(!socket.authorized||socket.getPeerCertificate().fingerprint256!==c.core.fingerprint){socket.destroy();no(fault('AUTHENTICATION_FAILED'));}else yes(socket);});});}
export function receive(socket:tls.TLSSocket,callback:(value:unknown)=>void):void{
 let buffer=Buffer.alloc(0);
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 socket.on('data',(bytes:Buffer)=>{
  let offset=0;
  while(offset<bytes.length){
   const newline=bytes.indexOf(10,offset),end=newline<0?bytes.length:newline;
   if(buffer.length+end-offset>=FRAME_LIMIT){socket.destroy(fault('OPERATION_LIMIT_EXCEEDED'));return;}
   const part=bytes.subarray(offset,end);
   if(newline<0){buffer=Buffer.concat([buffer,part]);return;}
   try{callback(JSON.parse(decoder.decode(buffer.length?Buffer.concat([buffer,part]):part)));}
   catch{socket.destroy(fault('INVALID_FRAME'));return;}
   buffer=Buffer.alloc(0);offset=end+1;
  }
 });
 socket.on('error',()=>{});
}
export function send(socket:tls.TLSSocket,value:unknown):void{const line=Buffer.from(JSON.stringify(value)+'\n');if(line.length>FRAME_LIMIT)throw fault('OPERATION_LIMIT_EXCEEDED');if(socket.writableLength>FRAME_LIMIT*2)throw fault('BACKPRESSURE_LIMIT');socket.write(line);}
export function nonce():string{return randomBytes(32).toString('hex');}

export function trustRevoked(root:string,helper:string):boolean{return new EnrollmentStore(root,helper).managed()?loadCredentials(root,helper).revoked:existsSync(guardedRoot(join(root,'security','revoked')));}
