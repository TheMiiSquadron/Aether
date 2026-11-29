import {createCore} from '../../../src/core/core.js';
import {LocalSession} from './session.js';
import tls from 'node:tls';
import { join,dirname,resolve } from 'node:path';
import { writeFileSync,mkdirSync,readFileSync,existsSync,statSync,appendFileSync,openSync,fsyncSync,closeSync } from 'node:fs';
import {createHash} from 'node:crypto';
import { VERSION,SESSION,loadCredentials,endpoint,helperChild,ready,pipeStream,receive,send,nonce,plain,keys,checkHelper,guardedRoot,credentialPath,type Frame } from './trust.js';
declare const __HELPER_SHA__:string;
const root=resolve(process.argv[2]??'');
const helper=join(__dirname,'aether-local.exe');checkHelper(helper,__HELPER_SHA__);
const foundation=createCore();
const credentials=loadCredentials(root,helper);if(credentials.revoked)process.exit(3);
const credentialHash=createHash('sha256').update(readFileSync(credentialPath(root))).digest('hex');
const id=endpoint(root,credentials),boot=nonce();
const auditPath=guardedRoot(join(root,'logs','home-audit.jsonl'));
function audit(id:string,operation:string,outcome:boolean){const safe=['session.open','session.renew','home.status'].includes(operation)?operation:'unavailable';if(existsSync(auditPath)&&statSync(auditPath).size>=1048576)throw Error('AUDIT_UNAVAILABLE');appendFileSync(auditPath,JSON.stringify({at:Date.now(),id,operation:safe,allowed:outcome,profile:VERSION})+'\n');if(safe!=='home.status'){const fd=openSync(auditPath,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}}}
let lock:ReturnType<typeof helperChild>;
function life(event:string,code:unknown=null){try{const p=guardedRoot(join(root,'logs','core-lifecycle.jsonl'));if(!existsSync(p)||statSync(p).size<1048576)appendFileSync(p,JSON.stringify({at:Date.now(),event,code:typeof code==='string'||typeof code==='number'?code:null})+'\n');}catch{}}
process.on('uncaughtException',error=>{life('uncaught-exception',(error as NodeJS.ErrnoException).code);process.exit(5);});process.on('unhandledRejection',()=>{life('unhandled-rejection');process.exit(6);});process.on('exit',code=>life('exit',code));
let stopping=false;
async function main(){lock=helperChild(helper,'lock',id);await ready(lock,'stdout');lock.once('exit',code=>{life('lock-exit',code);process.exit(4);});life('lock-ready');
 mkdirSync(join(root,'run'),{recursive:true});writeFileSync(guardedRoot(join(root,'run','core.json')),JSON.stringify({version:VERSION,boot,pid:process.pid,installationId:credentials.installationId}));
 while(!stopping){const child=helperChild(helper,'server',id);await ready(child,'stderr');life('pipe-ready');const server=tls.createServer({cert:credentials.core.cert,key:credentials.core.key,ca:[credentials.home.cert],requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',sessionTimeout:1,handshakeTimeout:5000},socket=>{
  if(!socket.authorized||socket.getPeerCertificate().fingerprint256!==credentials.home.fingerprint){socket.destroy();return;}
  socket.disableRenegotiation();const session=new LocalSession();let opened=false;let count=0;
  const handshake=setTimeout(()=>socket.destroy(),5000);
  receive(socket,value=>{const now=Date.now();const reply=(requestId:string,ok:boolean,result:unknown)=>{try{audit(requestId,plain(value)&&typeof value.operation==='string'?value.operation:'invalid',ok);}catch{send(socket,{version:VERSION,id:requestId,ok:false,error:'AUDIT_UNAVAILABLE'});socket.end();return;}send(socket,{version:VERSION,id:requestId,ok,...(ok?{result}:{error:result})});};
   if(!plain(value)||!keys(value,['version','id','operation','payload','session'])||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id)||typeof value.operation!=='string'||!plain(value.payload)){socket.destroy();return;}
   const v=value as unknown as Frame;if(v.version!==VERSION){reply(v.id,false,'INCOMPATIBLE_VERSION');return;}
   let currentHash;try{currentHash=createHash('sha256').update(readFileSync(credentialPath(root))).digest('hex');}catch{reply(v.id,false,'CREDENTIAL_VERIFICATION_FAILED');socket.end();return;}
   if(currentHash!==credentialHash){reply(v.id,false,'CREDENTIAL_PROFILE_CHANGED');socket.end();return;}
   if(existsSync(guardedRoot(join(root,'security','revoked')))){reply(v.id,false,'REVOKED');socket.end();return;}
   if(++count>10000){reply(v.id,false,'SESSION_OPERATION_LIMIT');socket.end();return;}
   if(v.operation==='session.open'){if(opened||!keys(v.payload,['installationId'])||v.payload.installationId!==credentials.installationId){reply(v.id,false,'AUTHORIZATION_DENIED');return;}clearTimeout(handshake);opened=true;reply(v.id,true,{...session.open(),boot});return;}
   try{session.verify(v.session);}catch(error){reply(v.id,false,error instanceof Error?error.message:'UNAUTHENTICATED');return;}
   if(Object.keys(v.payload).length){reply(v.id,false,'INVALID_PAYLOAD');return;}
   if(v.operation==='session.renew'){reply(v.id,true,{...session.renew(v.session),boot});return;}
   if(v.operation==='home.status'){const health=foundation.handle({contractVersion:VERSION,requestId:v.id,operation:'core.status',payload:{}});if(!health.ok){reply(v.id,false,'FOUNDATION_UNAVAILABLE');return;}reply(v.id,true,{state:'connected',version:VERSION,boot,installationId:credentials.installationId,ownerId:credentials.ownerId,assistantId:credentials.assistantId,profile:'production-local',foundationContract:VERSION,inference:'unavailable',conversations:'unavailable',memory:'unavailable',fixtureAdministration:'unavailable'});return;}
   // Authentication is not a record/tool grant: every other operation defaults to Deny.
   reply(v.id,false,'AUTHORIZATION_DENIED');
  });socket.once('close',()=>{clearTimeout(handshake);session.clear();});
 });server.on('tlsClientError',()=>{});server.emit('connection',pipeStream(child));await new Promise<void>(done=>child.once('exit',code=>{life('pipe-exit',code);done();}));server.close(()=>{});
 }
}
process.on('SIGTERM',()=>{stopping=true;lock?.stdin.end();process.exit(0);});
main().catch(error=>{life('main-failure',error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'INTERNAL_ERROR');process.exit(2);});
