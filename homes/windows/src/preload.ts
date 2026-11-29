import {contextBridge,ipcRenderer} from 'electron';
function empty(channel:string,args:unknown[]){if(args.length)return Promise.reject(Error('INVALID_PAYLOAD'));return ipcRenderer.invoke(channel);}
contextBridge.exposeInMainWorld('aether',Object.freeze({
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
 setAppearance:(...args:unknown[])=>{const v=args[0];if(args.length!==1||!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4||JSON.stringify(v).length>256)return Promise.reject(Error('INVALID_APPEARANCE'));return ipcRenderer.invoke('aether:appearance:set',v);},
}));
