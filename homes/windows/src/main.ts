import {app,BrowserWindow,ipcMain,protocol,session,dialog,type IpcMainInvokeEvent} from 'electron';
import {readFileSync,writeFileSync,mkdirSync,existsSync,openSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {Broker} from './broker.js';
import {EnrollmentController,nativeVerifier,ownerSid,quiesceCore} from './enrollment.js';
import {plain,keys,guardedRoot,checkHelper} from './trust.js';
declare const __QUALIFICATION_ROOT__:string;
declare const __ENROLLMENT_ENABLED__:boolean;
declare const __EXISTING_INSTALLATION_ONLY__:boolean;
declare const __OWNER_HELPER_SHA__:string;
declare const __QUIESCE_SHA__:string;
process.on('uncaughtException',error=>{process.stderr.write('HOME_FATAL:'+((error as NodeJS.ErrnoException).code??'INTERNAL_ERROR')+'\n');app.exit(2);});
process.on('unhandledRejection',()=>{process.stderr.write('HOME_FATAL:UNHANDLED_REJECTION\n');app.exit(2);});
protocol.registerSchemesAsPrivileged([{scheme:'aether',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
const fixture=__QUALIFICATION_ROOT__;if(!fixture&&!process.env.LOCALAPPDATA)throw Error('MANAGED_DATA_LOCATION_UNAVAILABLE');
const root=guardedRoot(fixture||join(process.env.LOCALAPPDATA??app.getPath('home'),'Aether'));
if(__EXISTING_INSTALLATION_ONLY__&&!existsSync(guardedRoot(join(root,'security','credentials.dpapi'))))throw Error('EXISTING_INSTALLATION_REQUIRED');
const temporary=guardedRoot(join(root,'cache','tmp'));mkdirSync(temporary,{recursive:true});process.env.TEMP=process.env.TMP=temporary;app.setPath('temp',temporary);
app.setPath('userData',guardedRoot(join(root,'home','chromium')));
app.setPath('crashDumps',join(root,'logs','crashes'));
if(!app.requestSingleInstanceLock()){app.quit();}else{
let window:BrowserWindow|null=null;
const coreDirectory=resolve(process.resourcesPath,'../../core');
const broker=new Broker(root,coreDirectory);
const verifierPath=join(coreDirectory,'owner-verifier.exe');
const enrollment=__ENROLLMENT_ENABLED__?new EnrollmentController(root,join(coreDirectory,'aether-local.exe'),()=>ownerSid(verifierPath),nativeVerifier(verifierPath,__OWNER_HELPER_SHA__,()=>{if(!window)throw Error('HOME_WINDOW_UNAVAILABLE');const b=window.getNativeWindowHandle();return (b.length===8?b.readBigUInt64LE():BigInt(b.readUInt32LE())).toString();}),async()=>{broker.close();await quiesceCore(root,coreDirectory,join(coreDirectory,'stop-enrollment-core.ps1'),__QUIESCE_SHA__);},()=>broker.connect(false),path=>{checkHelper(verifierPath,__OWNER_HELPER_SHA__);const r=spawnSync(verifierPath,['local-path'],{input:path+'\n',timeout:5000,windowsHide:true});if(r.status!==0)throw Error('LOCAL_FIXED_DISK_EXPORT_REQUIRED');}):null;
type Appearance={version:1;style:'Adaptive'|'Classic'|'Messaging';theme:'Amethyst'|'Sapphire'|'Emerald';activityCollapsed:boolean};
const defaults:Appearance={version:1,style:'Adaptive',theme:'Amethyst',activityCollapsed:false};
let preferences:Appearance={...defaults};
const prefs=guardedRoot(join(root,'home','appearance.json'));
function valid(v:unknown):v is Appearance{return plain(v)&&keys(v,['version','style','theme','activityCollapsed'])&&v.version===1&&['Adaptive','Classic','Messaging'].includes(String(v.style))&&['Amethyst','Sapphire','Emerald'].includes(String(v.theme))&&typeof v.activityCollapsed==='boolean';}
function sender(event:IpcMainInvokeEvent){if(!window||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!=='aether://home/index.html')throw Error('UNTRUSTED_SENDER');}
function handle(channel:string,action:(v:unknown)=>unknown){ipcMain.handle(channel,async(event,value:unknown)=>{try{sender(event);return await action(value);}catch(error){const message=error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'OPERATION_UNAVAILABLE';throw Error(message);}});}
handle('aether:connect',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');if(__EXISTING_INSTALLATION_ONLY__&&!existsSync(guardedRoot(join(root,'security','credentials.dpapi'))))throw Error('EXISTING_INSTALLATION_REQUIRED');return broker.connect(!__EXISTING_INSTALLATION_ONLY__);});
handle('aether:status',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return broker.status();});
handle('aether:renew',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return broker.renew();});
handle('aether:disconnect',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');broker.close();return broker.view();});
handle('aether:revoke',async value=>{if(value!==undefined||broker.view().state!=='connected')throw Error('AUTHORIZATION_DENIED');const choice=await dialog.showMessageBox(window!,{type:'warning',buttons:['Keep trust','Revoke local trust'],defaultId:0,cancelId:0,message:'Revoke this Home’s local trust?',detail:'Secure renewal and reconnection will stop. Fresh enrollment approval will be required.'});if(choice.response!==1)return broker.view();if(enrollment?.store.managed()){broker.close();await enrollment.revoke();return broker.connect(false);}return broker.revoke();});
handle('aether:enrollment:status',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return enrollment?.view()??{state:'unavailable',message:'Fresh enrollment is not enabled in this build.'};});
handle('aether:enrollment:begin',value=>{if(value!==undefined||!enrollment)throw Error('ENROLLMENT_UNAVAILABLE');return enrollment.begin();});
handle('aether:enrollment:cancel',value=>{if(value!==undefined||!enrollment)throw Error('ENROLLMENT_UNAVAILABLE');return enrollment.cancel();});
handle('aether:enrollment:maintain',async value=>{if(value!==undefined||!enrollment)throw Error('ENROLLMENT_UNAVAILABLE');const choice=await dialog.showSaveDialog(window!,{title:'Export enrollment history before maintenance',defaultPath:'Aether-enrollment-history.json',filters:[{name:'Enrollment metadata',extensions:['json']}]});if(choice.canceled||!choice.filePath)return enrollment.view();await enrollment.maintain(choice.filePath);broker.close();await broker.connect(false);return enrollment.view();});
handle('aether:appearance:get',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return preferences;});
handle('aether:appearance:set',value=>{if(!valid(value))throw Error('INVALID_APPEARANCE');mkdirSync(join(root,'home'),{recursive:true});const pending=prefs+'.'+randomUUID()+'.pending';const fd=openSync(pending,'wx');try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}renameSync(pending,prefs);preferences={...value};return preferences;});
app.on('second-instance',()=>{window?.restore();window?.focus();});
app.whenReady().then(async()=>{
 if(existsSync(prefs)){try{const b=readFileSync(prefs);if(b.length>2048)throw Error();const parsed:unknown=JSON.parse(b.toString());if(!valid(parsed))throw Error();preferences=parsed;}catch{dialog.showErrorBox('Appearance settings unavailable','Saved appearance settings are invalid. Defaults are shown; the original file has been preserved.');}}
 const files=new Map([['/index.html',['index.html','text/html']],['/renderer.js',['renderer.js','text/javascript']],['/styles.css',['styles.css','text/css']],...['Selene','Athena','Zelda','Hephaestus','Alex'].map(n=>['/icons/'+n+'.svg',['icons/'+n+'.svg','image/svg+xml']] as [string,string[]])]);
 const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
 protocol.handle('aether',request=>{const url=new URL(request.url);const file=files.get(url.pathname);if(url.protocol!=='aether:'||url.hostname!=='home'||url.port||url.username||url.password||url.search||url.hash||request.method!=='GET'||!file)return new Response('',{status:404});return new Response(readFileSync(join(__dirname,...file[0]!.split('/'))),{headers:{'content-type':file[1]!,'content-security-policy':csp,'x-content-type-options':'nosniff'}});});
 session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 session.defaultSession.setPermissionCheckHandler(()=>false);
 session.defaultSession.on('will-download',event=>event.preventDefault());
 session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith('aether://home/')}));
 window=new BrowserWindow({width:1360,height:900,minWidth:980,minHeight:650,title:'Aether — Selene’s Home',backgroundColor:'#101014',show:false,webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,devTools:!!fixture,backgroundThrottling:true}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());window.webContents.on('will-attach-webview',event=>event.preventDefault());
 window.once('ready-to-show',()=>window?.show());window.on('closed',()=>{enrollment?.cancel();window=null;broker.close();});await window.loadURL('aether://home/index.html');
 if(existsSync(join(root,'security','credentials.dpapi')))await broker.connect(false);
}).catch(()=>{dialog.showErrorBox('Aether could not start','Secure Home initialization failed. Existing data has been preserved.');app.exit(2);});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',()=>broker.close());
}
