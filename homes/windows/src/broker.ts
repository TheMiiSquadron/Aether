import { spawn } from 'node:child_process';
import { randomBytes,createHash } from 'node:crypto';
import { existsSync,readFileSync,openSync,fsyncSync,closeSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type tls from 'node:tls';
import {EnrollmentStore} from './enrollment-store.js';
import { VERSION,bootstrap,credentialPath,loadCredentials,endpoint,clientTLS,receive,send,plain,checkHelper,fault } from './trust.js';
declare const __HELPER_SHA__:string;
declare const __NODE_SHA__:string;
declare const __CORE_SHA__:string;
export type View={state:'disconnected'|'connecting'|'connected'|'revoked'|'error';message:string;capabilities:{conversations:false;inference:false;memory:false};coreVersion?:string};
export class Broker {
 private socket:tls.TLSSocket|null=null;
 private token:string|null=null;
 private expiry=0;
 private pending=new Map<string,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}>();
 private connecting:Promise<View>|null=null;
 private current:View={state:'disconnected',message:'Secure local connection has not been initialized.',capabilities:{conversations:false,inference:false,memory:false}};
 constructor(readonly root:string,readonly coreDirectory:string){}
 view():View{return structuredClone(this.current);}
 private integrity():void{checkHelper(join(this.coreDirectory,'aether-local.exe'),__HELPER_SHA__);for(const [f,expected]of [['node.exe',__NODE_SHA__],['core.cjs',__CORE_SHA__]])if(createHash('sha256').update(readFileSync(join(this.coreDirectory,f!))).digest('hex')!==expected)throw fault('CORE_INTEGRITY_FAILED');}
 async connect(allowBootstrap=false):Promise<View>{if(this.current.state==='connected')return this.view();if(this.connecting)return this.connecting;this.connecting=this.connectInner(allowBootstrap).finally(()=>{this.connecting=null;});return this.connecting;}
 private async connectInner(allowBootstrap:boolean):Promise<View>{this.current={...this.current,state:'connecting',message:'Verifying the local Core.'};try{this.integrity();const helper=join(this.coreDirectory,'aether-local.exe');if(!existsSync(credentialPath(this.root))&&!allowBootstrap)throw fault('EXPLICIT_INITIALIZATION_REQUIRED');const credentials=allowBootstrap?bootstrap(this.root,helper):loadCredentials(this.root,helper);if(credentials.revoked)throw fault('REVOKED');const id=endpoint(this.root,credentials);
  const attach=()=>clientTLS(helper,id,credentials);
  try{this.socket=await attach();}catch{
   // No PID-based killing or effect replay. The native mutex arbitrates launch races.
   const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('NODE_')||k.startsWith('ELECTRON_')||k.toLowerCase().startsWith('npm_config_'))delete env[k];
   env.TEMP=env.TMP=join(this.root,'cache','tmp');const launch=spawn(helper,['start-core'],{windowsHide:true,stdio:['pipe','pipe','pipe'],env});launch.on('error',()=>{});launch.stdout.resume();launch.stderr.resume();launch.stdin.on('error',()=>{});launch.stdin.end(this.root);
   const until=Date.now()+5000;let last:unknown;while(Date.now()<until){try{this.socket=await attach();break;}catch(e){last=e;await new Promise(r=>setTimeout(r,50));}}if(!this.socket)throw last??fault('CORE_START_FAILED');
  }
  const active=this.socket;receive(active,value=>{if(!plain(value)||!Object.keys(value).every(k=>['version','id','ok','result','error'].includes(k))||value.version!==VERSION||typeof value.id!=='string'||typeof value.ok!=='boolean'){active.destroy();return;}const p=this.pending.get(value.id);if(!p)return;clearTimeout(p.timer);this.pending.delete(value.id);value.ok?p.resolve(value.result):p.reject(fault(typeof value.error==='string'?value.error:'INVALID_CORE_RESPONSE'));});
  active.once('close',()=>{if(this.socket!==active)return;this.socket=null;this.token=null;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(fault('CONNECTION_LOST_OUTCOME_UNCERTAIN'));}this.pending.clear();if(this.current.state!=='revoked')this.current={...this.current,state:'disconnected',message:'Connection lost. Reconnect verifies current trust; operations are not replayed.'};});
  const opened=await this.request('session.open',{installationId:credentials.installationId});this.acceptSession(opened);const status=await this.request('home.status');if(!plain(status)||status.state!=='connected'||status.profile!=='production-local'||status.version!==VERSION)throw fault('INVALID_CORE_STATUS');this.current={state:'connected',message:'Authenticated local Core connected. Conversation and model services are not enabled in this stage.',capabilities:{conversations:false,inference:false,memory:false},coreVersion:VERSION};return this.view();
 }catch(e){this.socket?.destroy();this.socket=null;this.token=null;const code=e instanceof Error?e.message:'CONNECTION_FAILED';this.current={...this.current,state:code==='REVOKED'?'revoked':'error',message:code==='REVOKED'?'Local trust is revoked. Fresh enrollment approval is required.':`Secure connection unavailable (${/^[A-Z_]+$/.test(code)?code:'CONNECTION_FAILED'}).`};return this.view();}}
 private acceptSession(value:unknown):void{if(!plain(value)||typeof value.token!=='string'||!/^[a-f0-9]{64}$/.test(value.token)||typeof value.expiresAt!=='number')throw fault('INVALID_SESSION');this.token=value.token;this.expiry=value.expiresAt;}
 request(operation:string,payload:Record<string,unknown>={}):Promise<unknown>{if(!this.socket)return Promise.reject(fault('DISCONNECTED'));if(this.pending.size>=16)return Promise.reject(fault('OUTSTANDING_OPERATION_LIMIT'));const id=randomBytes(16).toString('hex');return new Promise((yes,no)=>{const timer=setTimeout(()=>{this.pending.delete(id);no(fault('COMMAND_DEADLINE_OUTCOME_UNCERTAIN'));},5000);this.pending.set(id,{resolve:yes,reject:no,timer});try{send(this.socket!,{version:VERSION,id,operation,payload,...(this.token?{session:this.token}:{})});}catch(e){clearTimeout(timer);this.pending.delete(id);no(e);}});}
 async status():Promise<View>{if(this.socket&&this.token){try{if(this.expiry-Date.now()<60000)this.acceptSession(await this.request('session.renew'));await this.request('home.status');}catch(e){const code=e instanceof Error?e.message:'';this.disposeTransport();if(this.current.state!=='revoked')this.current={...this.current,state:code==='REVOKED'?'revoked':'disconnected',message:code==='REVOKED'?'Local trust is revoked. Fresh enrollment approval is required.':code.includes('LIMIT')?'The session operation limit was reached. Wait for pending requests to finish, then reconnect. No content was truncated.':code==='AUDIT_UNAVAILABLE'?'Local audit capacity is unavailable. Operations remain denied; review is required. Reconnection does not clear the audit.':'Session no longer valid. Reconnect requires current credentials and permissions.'};if(code==='SESSION_EXPIRED'&&this.current.state!=='revoked')return this.connect(false);}}return this.view();}
 async renew():Promise<View>{const view=await this.status();if(view.state!=='connected')throw fault('SESSION_RENEWAL_DENIED');this.acceptSession(await this.request('session.renew'));return this.status();}
 revoke():View{const helper=join(this.coreDirectory,'aether-local.exe');loadCredentials(this.root,helper);const store=new EnrollmentStore(this.root,helper);if(store.managed())throw fault('MANAGED_REVOCATION_REQUIRES_CONTROL_BOUNDARY');else{const fd=openSync(join(this.root,'security','revoked'),'wx');try{writeFileSync(fd,'revoked-v1\n');fsyncSync(fd);}finally{closeSync(fd);}}this.current={...this.current,state:'revoked',message:'Local trust revoked. Renewal is unavailable; fresh enrollment approval is required.'};this.socket?.destroy();this.token=null;return this.view();}
 private disposeTransport():void{const old=this.socket;this.socket=null;this.token=null;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(fault('CONNECTION_LOST_OUTCOME_UNCERTAIN'));}this.pending.clear();old?.destroy();}
 close():void{this.disposeTransport();if(this.current.state!=='revoked')this.current={...this.current,state:'disconnected',message:'Home disconnected. Core remains independent; no interrupted operation is replayed.'};}
}
