import {createRequire}from'node:module';
import{pathToFileURL}from'node:url';
import{resolve,join}from'node:path';
import{readFileSync,writeFileSync,mkdirSync,copyFileSync,readdirSync,realpathSync}from'node:fs';
import{createHash,randomUUID}from'node:crypto';
import{spawnSync}from'node:child_process';
const root=resolve('.'),require=createRequire(resolve('homes/windows/package.json'));
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
process.env.TEMP=process.env.TMP=resolve('.cache/m1/tmp');
const {build}=require('esbuild');const {api}=await import(pathToFileURL(require.resolve('@electron-forge/core')));
const operationsTest=process.argv.includes('--operations-qualification'),operationsProduction=process.argv.includes('--operations-production');
const operations=operationsTest||operationsProduction;
const conversations=process.argv.includes('--conversations');
if(conversations&&!operations)throw Error('Conversation Link requires operations profile');
// In-process sampling only in explicitly selected synthetic qualification builds.
const cpuDirectory=process.env.AETHER_CPU_PROFILE_DIRECTORY?resolve(process.env.AETHER_CPU_PROFILE_DIRECTORY):'';
if(cpuDirectory&&(!operationsTest||!cpuDirectory.toLowerCase().startsWith(resolve('.evidence/m1-b-cpu').toLowerCase()+'\\')))throw Error('Synthetic CPU evidence directory required');
const cpuBanner=role=>cpuDirectory?{js:`;(()=>{const fs=require('node:fs'),inspector=require('node:inspector'),wt=require('node:worker_threads');const s=new inspector.Session();setTimeout(()=>{s.connect();s.post('Profiler.enable',()=>s.post('Profiler.start',()=>setTimeout(()=>s.post('Profiler.stop',(e,r)=>{if(!e)fs.writeFileSync(${JSON.stringify(cpuDirectory)}+'/${role}-'+process.pid+'-'+wt.threadId+'.cpuprofile',JSON.stringify(r.profile));s.disconnect();}),25000).unref()));},5000).unref();})();`}:undefined;
const enrollmentTest=operationsTest||process.argv.includes('--enrollment-qualification'),enrollmentProduction=operationsProduction||process.argv.includes('--enrollment-production');
if(enrollmentProduction&&(enrollmentTest||process.argv.includes('--qualification')))throw Error('Production and qualification profiles cannot be combined');
const enrollment=enrollmentTest||enrollmentProduction;const test=enrollmentTest||process.argv.includes('--qualification');const profile=operationsProduction?'operations-production':operationsTest?'operations':enrollmentProduction?'enrollment-production':enrollmentTest?'enrollment':test?'qualification':'release';
const stage=resolve('.cache/m1/home-'+profile),distribution=resolve('.cache/m1/distribution-'+profile+((test||enrollmentProduction)?'-'+randomUUID():'')),core=join(distribution,'core');
mkdirSync(stage,{recursive:true});mkdirSync(core,{recursive:true});
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const native=resolve('.tools/aether-native/aether-local.exe'),node=resolve('.tools/node-v26.13.1-win-x64/node.exe');
const ownerVerifier=resolve(operations?'.tools/aether-profile-activation-native/owner-verifier.exe':'.tools/aether-enrollment-native/owner-verifier.exe'),quiesce=resolve('homes/windows/src/stop-enrollment-core.ps1');
const ownerHelperSha=enrollment?sha(ownerVerifier):'',quiesceSha=enrollment?sha(quiesce):'';
if(enrollment){copyFileSync(ownerVerifier,join(core,'owner-verifier.exe'));copyFileSync(quiesce,join(core,'stop-enrollment-core.ps1'));}
const helperSha=sha(native),nodeSha=sha(node);const rootOption=process.argv.find(a=>a.startsWith('--qualification-root='));let qualificationRoot=test?resolve('.fixtures/m1-b-home-'+randomUUID()):'';if(rootOption){if(!test)throw Error('Qualification root is test-only');const candidate=realpathSync(rootOption.slice('--qualification-root='.length));if(!candidate.toLowerCase().startsWith(realpathSync('.fixtures').toLowerCase()+'\\'))throw Error('Synthetic fixture root required');qualificationRoot=candidate;}
const options={bundle:true,platform:'node',format:'cjs',target:'node24',logLevel:'warning',external:['electron'],metafile:true};
let operationsWorkerSha='';if(operations){await build({...options,banner:cpuBanner('worker'),entryPoints:['homes/windows/src/operations-worker.ts'],outfile:join(core,'operations-worker.cjs')});await build({...options,entryPoints:['homes/windows/src/audit-reader.ts'],outfile:join(core,'audit-reader.cjs')});operationsWorkerSha=sha(join(core,'operations-worker.cjs'));}
let conversationWorkerSha='',conversationInputs=[];
if(conversations){
 const addon=join(core,'conversation-sqlite.node');
 copyFileSync('node_modules/better-sqlite3/prebuilds/win32-x64.node',addon);
 const worker=await build({...options,entryPoints:['homes/windows/src/conversation-worker.ts'],outfile:join(core,'conversation-worker.cjs'),define:{__HELPER_SHA__:JSON.stringify(helperSha),__SQLITE_SHA__:JSON.stringify(sha(addon))}});
 conversationInputs=Object.keys(worker.metafile.inputs);
 conversationWorkerSha=sha(join(core,'conversation-worker.cjs'));
}
const coreMeta=await build({...options,banner:cpuBanner('core'),entryPoints:['homes/windows/src/core-service.ts'],outfile:join(core,'core.cjs'),define:{__HELPER_SHA__:JSON.stringify(helperSha),__OPERATIONS_ENABLED__:String(operations),__OPERATIONS_WORKER_SHA__:JSON.stringify(operationsWorkerSha),__CONVERSATIONS_ENABLED__:String(conversations),__CONVERSATION_WORKER_SHA__:JSON.stringify(conversationWorkerSha)}});
copyFileSync(native,join(core,'aether-local.exe'));copyFileSync(node,join(core,'node.exe'));copyFileSync('.tools/node-v26.13.1-win-x64/LICENSE',join(core,'NODE-LICENSE.txt'));const packages=new Set([...Object.keys(coreMeta.metafile.inputs),...conversationInputs].filter(p=>p.startsWith('node_modules/')).map(p=>{const a=p.split('/');return a[1].startsWith('@')?a.slice(0,3).join('/'):a.slice(0,2).join('/');}));let coreNotices='';for(const folder of packages){const meta=JSON.parse(readFileSync(join(folder,'package.json'),'utf8'));const files=readdirSync(folder).filter(n=>/^(license|licence|copying|notice|copyright)(\.|$)/i.test(n));if(!files.length)throw Error('Missing Core dependency notice: '+folder);for(const file of files)coreNotices+=meta.name+'@'+meta.version+'\n'+readFileSync(join(folder,file),'utf8')+'\n\n';}writeFileSync(join(core,'DEPENDENCY-NOTICES.txt'),coreNotices);
await build({...options,banner:cpuBanner('main'),entryPoints:['homes/windows/src/main.ts'],outfile:join(stage,'main.cjs'),define:{__HELPER_SHA__:JSON.stringify(helperSha),__NODE_SHA__:JSON.stringify(nodeSha),__CORE_SHA__:JSON.stringify(sha(join(core,'core.cjs'))),__QUALIFICATION_ROOT__:JSON.stringify(qualificationRoot),__ENROLLMENT_ENABLED__:String(enrollment),__EXISTING_INSTALLATION_ONLY__:String(enrollmentProduction),__OWNER_HELPER_SHA__:JSON.stringify(ownerHelperSha),__QUIESCE_SHA__:JSON.stringify(quiesceSha),__OPERATIONS_ENABLED__:String(operations),__OPERATIONS_WORKER_SHA__:JSON.stringify(operationsWorkerSha)}});
await build({...options,entryPoints:['homes/windows/src/preload.ts'],outfile:join(stage,'preload.cjs')});
const rendererMeta=await build({bundle:true,platform:'browser',format:'esm',target:'chrome156',logLevel:'warning',entryPoints:['homes/windows/src/renderer.tsx'],outfile:join(stage,'renderer.js'),metafile:true,define:{'process.env.NODE_ENV':'"production"'}});
for(const f of ['index.html','styles.css'])copyFileSync('homes/windows/src/'+f,join(stage,f));
mkdirSync(join(stage,'icons'),{recursive:true});for(const f of ['Selene.svg','Athena.svg','Zelda.svg','Hephaestus.svg','Alex.svg']){const source=join('homes/windows/assets/icons',f);if(/<script|foreignObject|(?:href|url)\s*[=(]/i.test(readFileSync(source,'utf8')))throw Error('Unsafe SVG reference');copyFileSync(source,join(stage,'icons',f));}
mkdirSync(join(stage,'notices'),{recursive:true});copyFileSync('homes/windows/notices/SUPPLEMENTAL-NOTICES.txt',join(stage,'notices','SUPPLEMENTAL-NOTICES.txt'));
const notices=JSON.parse(readFileSync('.evidence/m1-a-preparation/notices/index.json','utf8'));writeFileSync(join(stage,'notices','DEPENDENCY-NOTICES.txt'),notices.map(n=>`${n.package}@${n.version}\n${readFileSync(n.retained,'utf8')}\n`).join('\n-----\n'));
const fusesPath=pathToFileURL(require.resolve('@electron-forge/plugin-fuses')).href;
const config=`import{FusesPlugin}from ${JSON.stringify(fusesPath)};export default{packagerConfig:{ignore:[/^\\/forge\\.config\\.mjs$/],asar:true,asarIntegrityDigest:true,electronZipDir:${JSON.stringify(resolve('.cache/m1/electron'))},prune:false,tmpdir:${JSON.stringify(resolve('.cache/m1/tmp'))}},rebuildConfig:{onlyModules:[]},plugins:[new FusesPlugin({version:'1',0:false,1:true,2:false,3:${test},4:true,5:true,7:false})],makers:[]};`;
writeFileSync(join(stage,'forge.config.mjs'),config);writeFileSync(join(stage,'package.json'),JSON.stringify({name:'aether-windows-home',productName:'Aether',version:'0.1.0',description:'Secure local Windows Home for Aether',author:'Alex',private:true,main:'main.cjs',devDependencies:{electron:'45.5.0'},config:{forge:'./forge.config.mjs'}},null,2));
const result=await api.package({dir:stage,arch:'x64',platform:'win32',outDir:distribution,interactive:false});
const record={conversationsEnabled:conversations,conversationWorkerSha,conversationInputs,operationsEnabled:operations,operationsWorkerSha,ownerHelperSha,quiesceSha,profile,enrollmentEnabled:enrollment,production:!test,existingInstallationOnly:enrollmentProduction,qualificationInspector:test,qualificationRoot,date:new Date().toISOString(),coreDirectory:core,nodeSha,helperSha,coreSha:sha(join(core,'core.cjs')),packaged:result,coreInputs:Object.keys(coreMeta.metafile.inputs),rendererInputs:Object.keys(rendererMeta.metafile.inputs)};
writeFileSync(process.env.AETHER_BUILD_RECORD??((enrollment?'.evidence/m1-b-enrollment/':'.evidence/m1-b-preparation/')+'home-build-'+profile+'.json'),JSON.stringify(record,null,2));
if(enrollment)writeFileSync('.evidence/m1-b-enrollment/home-build-'+profile+'-'+randomUUID()+'.json',JSON.stringify(record,null,2));
for(const p of [...record.coreInputs,...record.rendererInputs])if(/better-sqlite3|@lmstudio|node_modules[\\/]zod/.test(p))throw Error('Dependency boundary violation');
console.log('Packaged '+profile+' Home; separate standalone Core'+(conversations?'; SQLite confined to conversation worker':'; no provider/native SQLite inputs'));
