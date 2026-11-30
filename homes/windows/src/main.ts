import {app,BrowserWindow,ipcMain,protocol,session,dialog,Menu,type MenuItemConstructorOptions,type IpcMainInvokeEvent} from 'electron';
import {readFileSync,writeFileSync,mkdirSync,existsSync,openSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {Broker} from './broker.js';
import {ProfileActivation} from './profile-activation.js';
import {OperationsController} from './operations.js';
import {EnrollmentStore} from './enrollment-store.js';
import {EnrollmentController,nativeVerifier,ownerSid,quiesceCore} from './enrollment.js';
import {plain,keys,guardedRoot,checkHelper} from './trust.js';
import {isConversationOperation} from '../../../src/conversations/link.js';
declare const __QUALIFICATION_ROOT__:string;
declare const __ENROLLMENT_ENABLED__:boolean;
declare const __EXISTING_INSTALLATION_ONLY__:boolean;
declare const __OWNER_HELPER_SHA__:string;
declare const __QUIESCE_SHA__:string;
declare const __HELPER_SHA__:string;
declare const __OPERATIONS_ENABLED__:boolean;
declare const __OPERATIONS_WORKER_SHA__:string;
process.on('uncaughtException',error=>{process.stderr.write('HOME_FATAL:'+((error as NodeJS.ErrnoException).code??'INTERNAL_ERROR')+'\n');app.exit(2);});
process.on('unhandledRejection',()=>{process.stderr.write('HOME_FATAL:UNHANDLED_REJECTION\n');app.exit(2);});
protocol.registerSchemesAsPrivileged([{scheme:'aether',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
const fixture=__QUALIFICATION_ROOT__;if(!fixture&&!process.env.LOCALAPPDATA)throw Error('MANAGED_DATA_LOCATION_UNAVAILABLE');
const root=guardedRoot(fixture||join(process.env.LOCALAPPDATA??app.getPath('home'),'Aether'));
if(__EXISTING_INSTALLATION_ONLY__&&!existsSync(guardedRoot(join(root,'security','credentials.dpapi'))))throw Error('EXISTING_INSTALLATION_REQUIRED');
if(!__OPERATIONS_ENABLED__&&existsSync(join(root,'security','managed-required'))){const helper=resolve(process.resourcesPath,'../../core/aether-local.exe');checkHelper(helper,__HELPER_SHA__);if(new EnrollmentStore(root,helper).operationsEnabled())throw Error('UNSUPPORTED_SECURITY_PROFILE');}
const temporary=guardedRoot(join(root,'cache','tmp'));mkdirSync(temporary,{recursive:true});process.env.TEMP=process.env.TMP=temporary;app.setPath('temp',temporary);
app.setPath('userData',guardedRoot(join(root,'home','chromium')));
app.setPath('crashDumps',join(root,'logs','crashes'));
if(!app.requestSingleInstanceLock()){app.quit();}else{
let window:BrowserWindow|null=null;
const titleBar={color:'#15151b',symbolColor:'#eeeef5',height:44};
function windowCommands():MenuItemConstructorOptions[]{return [
 {label:'Edit',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'delete'},{role:'selectAll'}]},
 {role:'zoomIn'},{role:'zoomOut'},{role:'resetZoom'},
 {type:'separator'},{role:'togglefullscreen'},{role:'minimize'},{role:'close'}
];}
let appMenuOpen=false;

const coreDirectory=resolve(process.resourcesPath,'../../core');
checkHelper(join(coreDirectory,'aether-local.exe'),__HELPER_SHA__);
const broker=new Broker(root,coreDirectory);
const verifierPath=join(coreDirectory,'owner-verifier.exe');
const enrollment=__ENROLLMENT_ENABLED__?new EnrollmentController(root,join(coreDirectory,'aether-local.exe'),()=>{checkHelper(verifierPath,__OWNER_HELPER_SHA__);return ownerSid(verifierPath);},nativeVerifier(verifierPath,__OWNER_HELPER_SHA__,()=>{if(!window)throw Error('HOME_WINDOW_UNAVAILABLE');const b=window.getNativeWindowHandle();return (b.length===8?b.readBigUInt64LE():BigInt(b.readUInt32LE())).toString();}),async()=>{broker.close();await quiesceCore(root,coreDirectory,join(coreDirectory,'stop-enrollment-core.ps1'),__QUIESCE_SHA__);},()=>broker.connect(false),path=>{checkHelper(verifierPath,__OWNER_HELPER_SHA__);const r=spawnSync(verifierPath,['local-path'],{input:path+'\n',timeout:5000,windowsHide:true});if(r.status!==0)throw Error('LOCAL_FIXED_DISK_EXPORT_REQUIRED');}):null;
let operations:OperationsController|null=null;
const startOperations=()=>{if(operations)return;operations=__OPERATIONS_ENABLED__&&enrollment?new OperationsController(root,coreDirectory,enrollment,__OPERATIONS_WORKER_SHA__,__OWNER_HELPER_SHA__,()=>{if(!window)throw Error('HOME_WINDOW_UNAVAILABLE');const b=window.getNativeWindowHandle();return(b.length===8?b.readBigUInt64LE():BigInt(b.readUInt32LE())).toString();},async()=>{broker.close();await quiesceCore(root,coreDirectory,join(coreDirectory,'stop-enrollment-core.ps1'),__QUIESCE_SHA__);},()=>broker.connect(false),path=>{checkHelper(verifierPath,__OWNER_HELPER_SHA__);const r=spawnSync(verifierPath,['local-path'],{input:path+'\n',timeout:5000,windowsHide:true});if(r.status!==0)throw Error('LOCAL_FIXED_DISK_EXPORT_REQUIRED');}):null;};
const activation=__OPERATIONS_ENABLED__&&enrollment?new ProfileActivation(enrollment,async()=>{startOperations();return broker.connect(false);}):null;
const available=()=>!activation||activation.view().active;
const activationStatus=async()=>({...((operations&&available())?await operations.view():{state:'activation-required',message:activation?.view().message??''}),...(activation?{activation:activation.view()}:{})});
const requireActivation=()=>{if(!available())throw Error('SECURITY_PROFILE_ACTIVATION_REQUIRED');};
type Appearance={version:1;style:'Adaptive'|'Classic'|'Messaging';theme:'Amethyst'|'Sapphire'|'Emerald';activityCollapsed:boolean};
const defaults:Appearance={version:1,style:'Adaptive',theme:'Amethyst',activityCollapsed:false};
let preferences:Appearance={...defaults};
const prefs=guardedRoot(join(root,'home','appearance.json'));
function valid(v:unknown):v is Appearance{return plain(v)&&keys(v,['version','style','theme','activityCollapsed'])&&v.version===1&&['Adaptive','Classic','Messaging'].includes(String(v.style))&&['Amethyst','Sapphire','Emerald'].includes(String(v.theme))&&typeof v.activityCollapsed==='boolean';}
function sender(event:IpcMainInvokeEvent){if(!window||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!=='aether://home/index.html')throw Error('UNTRUSTED_SENDER');}
function handle(channel:string,action:(v:unknown)=>unknown){ipcMain.handle(channel,async(event,value:unknown)=>{try{sender(event);return await action(value);}catch(error){const message=error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'OPERATION_UNAVAILABLE';throw Error(message);}});}
const active=()=>!!window&&window.isVisible()&&!window.isMinimized()&&window.isFocused();
handle('aether:activity',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return active();});
handle('aether:connect',value=>{requireActivation();if(value!==undefined)throw Error('INVALID_PAYLOAD');if(__EXISTING_INSTALLATION_ONLY__&&!existsSync(guardedRoot(join(root,'security','credentials.dpapi'))))throw Error('EXISTING_INSTALLATION_REQUIRED');return broker.connect(!__EXISTING_INSTALLATION_ONLY__);});
handle('aether:status',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');if(!available())return{...broker.view(),state:'error',message:activation?.view().message};return broker.status();});
handle('aether:renew',value=>{requireActivation();if(value!==undefined)throw Error('INVALID_PAYLOAD');return broker.renew();});
handle('aether:disconnect',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');broker.close();return broker.view();});
handle('aether:conversation',async value=>{
 requireActivation();
 if(!plain(value)||!keys(value,['operation','payload'])||typeof value.operation!=='string'||
    !isConversationOperation(value.operation)||value.operation==='conversation.create'||!plain(value.payload)||
    Buffer.byteLength(JSON.stringify(value))>60*1024)throw Error('INVALID_PAYLOAD');
 if(broker.view().state!=='connected'||!broker.view().conversationLink)throw Error('CONVERSATION_UNAVAILABLE');
 if(value.operation==='conversation.delete'){
  const choice=await dialog.showMessageBox(window!,{type:'warning',buttons:['Cancel','Move to Trash'],defaultId:0,cancelId:0,
   message:'Move this conversation to Trash?',detail:'It will be removed from conversation lists and search.'});
  if(choice.response!==1)return {cancelled:true};
 }
 return broker.request(value.operation,value.payload);
});
handle('aether:revoke',async value=>{if(value!==undefined||!operations&&broker.view().state!=='connected')throw Error('AUTHORIZATION_DENIED');const choice=await dialog.showMessageBox(window!,{type:'warning',buttons:['Keep trust','Revoke local trust'],defaultId:0,cancelId:0,message:'Revoke this Home’s local trust?',detail:'Secure renewal and reconnection will stop. Fresh enrollment approval will be required.'});if(choice.response!==1)return broker.view();if(operations){await operations.revoke();broker.close();return broker.connect(false);}if(enrollment?.store.managed()){broker.close();await enrollment.revoke();return broker.connect(false);}return broker.revoke();});
handle('aether:operations:status',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return activationStatus();});
for(const action of ['pause','stop','lockdown'] as const)handle('aether:safety:'+action,value=>{if(value!==undefined||!operations)throw Error('SAFETY_CONTROL_UNAVAILABLE');return operations.restrict(action);});
handle('aether:safety:resume',value=>{if(value!==undefined||!operations)throw Error('SAFETY_CONTROL_UNAVAILABLE');return operations.resume();});
handle('aether:operations:cancel',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');if(activation?.busy){activation.cancel();return activationStatus();}return operations?.cancel()??activationStatus();});
handle('aether:profile:activate',value=>{if(value!==undefined||!activation)throw Error('PROFILE_ACTIVATION_UNAVAILABLE');activation.begin();return activationStatus();});
handle('aether:audit:export',async value=>{if(value!==undefined||!operations)throw Error('AUDIT_MAINTENANCE_UNAVAILABLE');const choice=await dialog.showSaveDialog(window!,{title:'Save portable encrypted audit history',defaultPath:'Aether-history.aether-audit',filters:[{name:'Encrypted Aether audit',extensions:['aether-audit']}]});if(choice.canceled||!choice.filePath)return operations.view();return operations.export(choice.filePath);});
handle('aether:audit:remove',value=>{if(value!==undefined||!operations)throw Error('AUDIT_MAINTENANCE_UNAVAILABLE');return operations.removeExported();});
handle('aether:enrollment:status',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return enrollment?.view()??{state:'unavailable',message:'Fresh enrollment is not enabled in this build.'};});
handle('aether:enrollment:begin',value=>{if(value!==undefined||!enrollment)throw Error('ENROLLMENT_UNAVAILABLE');if(activation?.busy)throw Error('PROFILE_ACTIVATION_IN_PROGRESS');return enrollment.begin();});
handle('aether:enrollment:cancel',value=>{if(value!==undefined||!enrollment)throw Error('ENROLLMENT_UNAVAILABLE');return enrollment.cancel();});
handle('aether:enrollment:maintain',async value=>{if(value!==undefined||!enrollment)throw Error('ENROLLMENT_UNAVAILABLE');const choice=await dialog.showSaveDialog(window!,{title:'Export enrollment history before maintenance',defaultPath:'Aether-enrollment-history.json',filters:[{name:'Enrollment metadata',extensions:['json']}]});if(choice.canceled||!choice.filePath)return enrollment.view();await enrollment.maintain(choice.filePath);broker.close();await broker.connect(false);return enrollment.view();});
// Fixed native menu at the left of the caption; no renderer-supplied commands, labels or coordinates.
handle('aether:window-menu',value=>{
 if(value!==undefined||!window)throw Error('INVALID_PAYLOAD');
 if(appMenuOpen)return;
 const target=window;
 appMenuOpen=true;
 return new Promise<void>((done,reject)=>{
  try{Menu.buildFromTemplate(windowCommands()).popup({window:target,x:8,y:titleBar.height,callback:()=>{appMenuOpen=false;done();}});}
  catch(error){appMenuOpen=false;reject(error);}
 });
});
handle('aether:appearance:get',value=>{if(value!==undefined)throw Error('INVALID_PAYLOAD');return preferences;});
handle('aether:appearance:set',value=>{if(!valid(value))throw Error('INVALID_APPEARANCE');mkdirSync(join(root,'home'),{recursive:true});const pending=prefs+'.'+randomUUID()+'.pending';const fd=openSync(pending,'wx');try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}renameSync(pending,prefs);preferences={...value};return preferences;});
app.on('second-instance',()=>{window?.restore();window?.focus();});
app.whenReady().then(async()=>{
 if(activation){try{await activation.recover();if(available())startOperations();}catch{/* Recovery interface stays available; Core remains unavailable. */}}else if(__OPERATIONS_ENABLED__)startOperations();
 if(existsSync(prefs)){try{const b=readFileSync(prefs);if(b.length>2048)throw Error();const parsed:unknown=JSON.parse(b.toString());if(!valid(parsed))throw Error();preferences=parsed;}catch{dialog.showErrorBox('Appearance settings unavailable','Saved appearance settings are invalid. Defaults are shown; the original file has been preserved.');}}
 const files=new Map([['/index.html',['index.html','text/html']],['/renderer.js',['renderer.js','text/javascript']],['/styles.css',['styles.css','text/css']],...['Selene','Athena','Zelda','Hephaestus','Alex'].map(n=>['/icons/'+n+'.svg',['icons/'+n+'.svg','image/svg+xml']] as [string,string[]])]);
 const csp="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
 protocol.handle('aether',request=>{const url=new URL(request.url);const file=files.get(url.pathname);if(url.protocol!=='aether:'||url.hostname!=='home'||url.port||url.username||url.password||url.search||url.hash||request.method!=='GET'||!file)return new Response('',{status:404});return new Response(readFileSync(join(__dirname,...file[0]!.split('/'))),{headers:{'content-type':file[1]!,'content-security-policy':csp,'x-content-type-options':'nosniff'}});});
 session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 session.defaultSession.setPermissionCheckHandler(()=>false);
 session.defaultSession.on('will-download',event=>event.preventDefault());
 session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith('aether://home/')}));
 Menu.setApplicationMenu(null);
 window=new BrowserWindow({titleBarStyle:'hidden',titleBarOverlay:titleBar,width:1360,height:900,minWidth:980,minHeight:650,title:fixture?'Aether — Synthetic qualification':'Aether — Selene’s Home',backgroundColor:'#101014',show:false,webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,devTools:!!fixture,backgroundThrottling:true}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());window.webContents.on('will-attach-webview',event=>event.preventDefault());
 const activityChanged=()=>window?.webContents.send('aether:activity',active());
 window.on('focus',activityChanged).on('blur',activityChanged).on('minimize',activityChanged).on('restore',activityChanged).on('show',activityChanged).on('hide',activityChanged);
 // No hidden menu or global shortcuts: handle only the former local accelerators.
 const captionWindow=window,content=captionWindow.webContents;
 captionWindow.removeMenu();
 content.on('before-input-event',(event,input)=>{
  if(input.type!=='keyDown'||input.alt||input.meta||input.isComposing||appMenuOpen)return;
  const key=input.key.toLowerCase();
  if(!input.control&&!input.shift&&key==='f11'){
   event.preventDefault();if(!input.isAutoRepeat)captionWindow.setFullScreen(!captionWindow.isFullScreen());return;
  }
  if(!input.control)return;
  switch(key){
   case '-':case '_':case '+':case '=':case '0':{
    if(key==='0'&&input.shift)return;
    event.preventDefault();
    const step=key==='-'||key==='_'?-.5:.5;
    content.setZoomLevel(key==='0'?0:Math.max(-4,Math.min(6,content.getZoomLevel()+step)));return;
   }
   case 'z':event.preventDefault();input.shift?content.redo():content.undo();return;
   default:if(input.shift)return;
  }
  switch(key){
   case 'y':event.preventDefault();content.redo();return;
   case 'x':event.preventDefault();content.cut();return;
   case 'c':event.preventDefault();content.copy();return;
   case 'v':event.preventDefault();content.paste();return;
   case 'a':event.preventDefault();content.selectAll();return;
   case 'm':event.preventDefault();if(!input.isAutoRepeat)captionWindow.minimize();return;
   case 'w':event.preventDefault();if(!input.isAutoRepeat)captionWindow.close();return;
  }
 });
 window.once('ready-to-show',()=>window?.show());window.on('closed',()=>{enrollment?.cancel();activation?.cancel();void operations?.close();window=null;broker.close();});await window.loadURL('aether://home/index.html');
 if(available()&&existsSync(join(root,'security','credentials.dpapi')))await broker.connect(false);
}).catch(()=>{dialog.showErrorBox('Aether could not start','Secure Home initialization failed. Existing data has been preserved.');app.exit(2);});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',()=>broker.close());
}
