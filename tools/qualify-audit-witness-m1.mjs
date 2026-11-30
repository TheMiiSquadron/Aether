import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join,resolve} from 'node:path';

const require=createRequire(resolve('homes/windows/package.json'));
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
const evidence=fs.mkdtempSync(resolve('.evidence/m1-c-foundation/audit-witness-'));
const root=fs.mkdtempSync(resolve('.fixtures/m1-c-audit-witness-'));
const library=join(evidence,'audit.cjs');
await require('esbuild').build({
 stdin:{contents:"export * from './homes/windows/src/audit-store.ts';",resolveDir:resolve('.')},bundle:true,platform:'node',format:'cjs',outfile:library,
});
const {AuditStore}=require(library);
const helper=resolve('.tools/aether-native/aether-local.exe');
const audit=new AuditStore(root,helper);
audit.record('authentication',{allowed:true});
const tail=join(audit.directory,'tail.json');
fs.copyFileSync(join(audit.directory,'tail-1.commit'),tail,fs.constants.COPYFILE_EXCL);
const prior=fs.readFileSync(tail);
const held=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
 "$f=[IO.File]::Open($env:AETHER_FIXTURE_TAIL,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);[Console]::WriteLine('READY');try{[void][Console]::ReadLine()}finally{$f.Dispose()}"],
 {env:{...process.env,AETHER_FIXTURE_TAIL:tail},windowsHide:true,stdio:['pipe','pipe','pipe']});
const timer=setTimeout(()=>held.kill(),5000);
let original;
try{
 const result=await Promise.race([once(held.stdout,'data'),once(held,'exit')]);
 assert.equal(String(result[0]).trim(),'READY');
 const replacement=join(audit.directory,'held-test.pending');
 fs.writeFileSync(replacement,prior,{flag:'wx'});
 assert.throws(()=>fs.renameSync(replacement,tail),error=>{
  original={code:error.code,syscall:error.syscall};
  return ['EPERM','EACCES','EBUSY'].includes(error.code)&&error.syscall==='rename';
 });
 assert.deepEqual(fs.readFileSync(tail),prior);
 assert.equal(audit.record('conversation-request',{operation:'conversation.unarchive',allowed:true}),2);
 assert.ok(fs.existsSync(join(audit.directory,'tail-2.commit')));
 assert.deepEqual(fs.readFileSync(tail),prior);
}finally{clearTimeout(timer);const exited=once(held,'exit');held.stdin.end('\n');await exited;}
const recovered=new AuditStore(root,helper);
assert.equal(recovered.record('conversation-outcome',{operation:'conversation.unarchive',allowed:true}),3);
const result={original,replacement:'passed under held legacy handle',restart:'verified chain and new witness'};
fs.writeFileSync(join(evidence,'result.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({evidence,...result}));
