import {createRequire} from 'node:module';
import {resolve,join,dirname,sep} from 'node:path';
import * as fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {waitForStatus} from './m1-home-test-status.mjs';

const require=createRequire(resolve('homes/windows/package.json'));
const {_electron}=require('playwright'),{AxeBuilder}=require('@axe-core/playwright'),{build}=require('esbuild');
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
const evidence=fs.mkdtempSync(resolve('.evidence/m1-b-security-design/navigation-'));
const checks=[];let app,meta,root;
const evidencePath=join(evidence,'checks.json');
const node=resolve('.tools/node-v26.13.1-win-x64/node.exe'),helper=resolve('.tools/aether-native/aether-local.exe');
const env={...process.env};
for(const k of Object.keys(env))if(/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(k)&&k!=='ESBUILD_BINARY_PATH')delete env[k];
const library=join(evidence,'fixture-library.cjs');
await build({stdin:{contents:"export * from './homes/windows/src/trust.ts';export * from './homes/windows/src/enrollment.ts';export * from './homes/windows/src/safety-store.ts';",resolveDir:resolve('.')},bundle:true,platform:'node',format:'cjs',outfile:library,logLevel:'silent'});
const lib=require(library);
function check(name){checks.push(name);fs.writeFileSync(evidencePath,JSON.stringify({checks},null,2));console.log('PASS '+name);}
async function open(profile3){
 root=fs.mkdtempSync(resolve('.fixtures/m1-b-security-design-'));
 assert.ok(fs.realpathSync(root).toLowerCase().startsWith(fs.realpathSync('.fixtures').toLowerCase()+sep));
 const original=lib.bootstrap(root,helper);
 const e=new lib.EnrollmentController(root,helper,()=> 'S-1-5-21-100-200-300-1001',async binding=>({binding:lib.bindingHash(binding),verifiedAt:Date.now()}),async()=>{},async()=>({state:'disconnected',message:'Synthetic preparation only'}));
 e.begin();assert.equal((await e.settled()).state,'enrolled');
 if(profile3){new lib.SafetyStore(root,helper).initialize(original.ownerId,original.installationId);e.store.enableOperationsProfile();}
 const log=profile3?'profile3':'profile2',manifest=join(evidence,log+'-build.json');
 const b=spawnSync(node,['tools/build-home-m1.mjs','--operations-qualification','--qualification-root='+root],{env:{...env,AETHER_BUILD_RECORD:manifest},encoding:'utf8',windowsHide:true,timeout:75000,maxBuffer:4*1024*1024});
 fs.writeFileSync(join(evidence,log+'-build.log'),(b.stdout??'')+(b.stderr??''));
 assert.equal(b.status,0,b.stderr);
 meta=JSON.parse(fs.readFileSync(manifest,'utf8'));assert.equal(meta.qualificationRoot,root);assert.equal(meta.qualificationInspector,true);
 app=await _electron.launch({executablePath:join(meta.packaged[0].packagedPath,'Aether.exe'),env,timeout:15000});
 const page=await app.firstWindow();
 await page.getByRole('heading',{name:'A place for our conversations.'}).waitFor();
 return page;
}
async function close(){
 if(app){await app.close();app=null;}
 if(meta&&root){await lib.quiesceCore(root,meta.coreDirectory,join(meta.coreDirectory,'stop-enrollment-core.ps1'),meta.quiesceSha);meta=null;root=null;}
}
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const heading=(p,name)=>p.getByRole('heading',{name,exact:true});
const focused=(p,id)=>p.waitForFunction(id=>document.activeElement?.id===id,id);
const main=p=>p.locator('main');
const home=p=>button(p,'Back to Selene').click();
async function axe(p,tag){
 const result=await new AxeBuilder({page:p}).setLegacyMode(true).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
 fs.writeFileSync(join(evidence,'axe-'+tag+'.json'),JSON.stringify(result,null,2));
 assert.deepEqual(result.violations.map(v=>({id:v.id,target:v.nodes.map(n=>n.target)})),[]);
}
try{
 let page=await open(true);
 await waitForStatus(page,'connected');await page.locator('.connection-line').getByText('Core connected',{exact:true}).waitFor();
 await main(page).getByText('Paused',{exact:true}).waitFor();
 assert.equal(await page.locator('#composer').isDisabled(),true);
 for(const name of ['Fresh local enrollment','Local connection & trust','Security profile','Audit history','Restrictions & recovery'])assert.equal(await heading(page,name).count(),0);
 for(const name of ['Pause','Stop','Lockdown'])assert.equal(await button(page,name).isEnabled(),true);
 await page.screenshot({path:join(evidence,'home-connected-paused.png')});
 check('Profile 3 authenticated/Paused Home shows no administrative panels and keeps independent safety actions');
 await axe(page,'home');
 await button(page,'Settings').press('Enter');await focused(page,'home-heading');
 await button(page,'Security').press('Space');await focused(page,'security-heading');
 await heading(page,'Security profile').waitFor();
 assert.equal(await main(page).evaluate(el=>el.scrollTop),0,'Normal Settings navigation must not hide the header or section tabs');
 for(const name of ['Local connection & trust','Fresh local enrollment','Restrictions & recovery','Audit history'])await heading(page,name).waitFor();
 assert.equal(await button(page,'Remove exported history with Windows Hello').isDisabled(),true);
 assert.equal(await button(page,'Cancel enrollment').isDisabled(),true);
 await page.screenshot({path:join(evidence,'security-settings.png')});
 await heading(page,'Restrictions & recovery').evaluate(el=>el.scrollIntoView({block:'start'}));
 await page.screenshot({path:join(evidence,'security-restrictions-audit.png')});
 await axe(page,'security');
 check('Keyboard Settings navigation, heading focus, existing safeguards and automated Home/Security accessibility');
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(980,650));
 await page.emulateMedia({reducedMotion:'reduce'});
 assert.equal(await page.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('main').scrollWidth<=document.querySelector('main').clientWidth),true);
 assert.equal(await page.locator('.security-card button').first().evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
 await button(page,'Verify with Windows Hello').scrollIntoViewIfNeeded();
 assert.equal(await button(page,'Verify with Windows Hello').isVisible(),true);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1360,900));
 check('Security stays keyboard reachable at 980 × 650 and honors reduced motion');
 await app.evaluate(({dialog})=>{
   globalThis.aetherTestDialogCount=0;
   dialog.showSaveDialog=()=>{globalThis.aetherTestDialogCount++;return new Promise(resolve=>globalThis.aetherTestCloseDialog=resolve);};
 });
 await button(page,'Export encrypted audit history').click();
 for(let i=0;i<2;i++){await home(page);await button(page,'Settings').click();await button(page,'Security').click();}
 assert.equal(await app.evaluate(()=>globalThis.aetherTestDialogCount),1);
 await app.evaluate(()=>globalThis.aetherTestCloseDialog({canceled:true}));
 // Drive the real renderer/bridge again after cancellation; no test replaces its bridge.
 assert.equal(await button(page,'Remove exported history with Windows Hello').isDisabled(),true);
 assert.equal(fs.readdirSync(root).some(x=>x.endsWith('.aether-audit')),false);
 await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:0,checkboxChecked:false});});
 await button(page,'Revoke local trust').click();await waitForStatus(page,'connected');
 check('A pending export dialog survives two navigation round trips exactly once; cancellation and keeping trust preserve safeguards');
 await page.evaluate(()=>window.aether.disconnect());
 await home(page);
 await main(page).getByText('Connect to local Core in Security settings.',{exact:true}).waitFor();
 await button(page,'Stop').click();await main(page).getByText('Stopped',{exact:true}).waitFor();
 await button(page,'Open Security settings').press('Enter');await focused(page,'security-connection');
 assert.equal(await button(page,'Renew secure session').isDisabled(),true);
 await heading(page,'Restrictions & recovery').waitFor();
 assert.equal(await button(page,'Lift restrictions with Windows Hello').isEnabled(),true);
 check('Disconnected Home deep-links to connection settings and Stop remains effective without the ordinary connection');
 await close();
 page=await open(false);
 await main(page).getByText('Security profile activation needs your attention.',{exact:true}).waitFor();
 assert.equal(await button(page,'Activate security profile 3 with Windows Hello').count(),0);
 await button(page,'Open Security settings').press('Enter');await focused(page,'security-profile');
 assert.equal(await button(page,'Activate security profile 3 with Windows Hello').isEnabled(),true);
 assert.equal(await button(page,'Cancel activation').isDisabled(),true);
 await expectRejectedConnect(page);
 check('Profile activation required: intervention deep-link works; connect remains blocked and Windows Hello action stays explicit');
 await close();
}catch(e){fs.writeFileSync(evidencePath,JSON.stringify({checks,error:String(e)},null,2));console.error(e);process.exitCode=1;}
finally{try{await close();}catch(e){console.error('Synthetic process cleanup failed',String(e));process.exitCode=1;}console.log('Evidence '+evidence);}
async function expectRejectedConnect(page){
 const err=await page.evaluate(async()=>{try{await window.aether.connect();return '';}catch(e){return String(e);}});
 assert.match(err,/SECURITY_PROFILE_ACTIVATION_REQUIRED/);
}
