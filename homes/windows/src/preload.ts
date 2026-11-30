import {contextBridge,ipcRenderer} from 'electron';
function empty(channel:string,args:unknown[]){if(args.length)return Promise.reject(Error('INVALID_PAYLOAD'));return ipcRenderer.invoke(channel);}
contextBridge.exposeInMainWorld('aether',Object.freeze({
 observeActivity:(callback:unknown,...args:unknown[])=>{if(typeof callback!=='function'||args.length)throw Error('INVALID_PAYLOAD');let closed=false,revision=0;const listener=(_event:unknown,value:unknown)=>{revision++;if(!closed&&typeof value==='boolean')callback(value);};ipcRenderer.on('aether:activity',listener);const initial=revision;void ipcRenderer.invoke('aether:activity').then(value=>{if(!closed&&revision===initial&&typeof value==='boolean')callback(value);}).catch(()=>{if(!closed)callback(false);});return()=>{closed=true;ipcRenderer.removeListener('aether:activity',listener);};},
 openWindowMenu:(...args:unknown[])=>empty('aether:window-menu',args),
 activateProfile:(...args:unknown[])=>empty('aether:profile:activate',args),
 operationsStatus:(...args:unknown[])=>empty('aether:operations:status',args),
 pause:(...args:unknown[])=>empty('aether:safety:pause',args),
 stop:(...args:unknown[])=>empty('aether:safety:stop',args),
 lockdown:(...args:unknown[])=>empty('aether:safety:lockdown',args),
 resume:(...args:unknown[])=>empty('aether:safety:resume',args),
 cancelMaintenance:(...args:unknown[])=>empty('aether:operations:cancel',args),
 exportAudit:(...args:unknown[])=>empty('aether:audit:export',args),
 removeExportedAudit:(...args:unknown[])=>empty('aether:audit:remove',args),
 enrollmentStatus:(...args:unknown[])=>empty('aether:enrollment:status',args),
 beginEnrollment:(...args:unknown[])=>empty('aether:enrollment:begin',args),
 cancelEnrollment:(...args:unknown[])=>empty('aether:enrollment:cancel',args),
 maintainEnrollment:(...args:unknown[])=>empty('aether:enrollment:maintain',args),
 connect:(...args:unknown[])=>empty('aether:connect',args),
 status:(...args:unknown[])=>empty('aether:status',args),
 renew:(...args:unknown[])=>empty('aether:renew',args),
 disconnect:(...args:unknown[])=>empty('aether:disconnect',args),
 revoke:(...args:unknown[])=>empty('aether:revoke',args),
 getAppearance:(...args:unknown[])=>empty('aether:appearance:get',args),
 conversation:(operation:unknown,payload:unknown,...args:unknown[])=>{
  if(args.length||typeof operation!=='string'||operation.length>40||!payload||typeof payload!=='object'||Array.isArray(payload))return Promise.reject(Error('INVALID_PAYLOAD'));
  return ipcRenderer.invoke('aether:conversation',{operation,payload});
 },
 setAppearance:(...args:unknown[])=>{const v=args[0];if(args.length!==1||!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4||JSON.stringify(v).length>256)return Promise.reject(Error('INVALID_APPEARANCE'));return ipcRenderer.invoke('aether:appearance:set',v);},
}));
