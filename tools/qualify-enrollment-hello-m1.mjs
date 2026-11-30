import{waitForStatus}from'./m1-home-test-status.mjs';
import {createRequire}from'node:module';import{readFileSync,writeFileSync,mkdirSync,existsSync}from'node:fs';import{resolve,join}from'node:path';import{spawnSync}from'node:child_process';import assert from'node:assert/strict';
const require=createRequire(resolve('homes/windows/package.json'));const{_electron}=require('playwright');
const build=JSON.parse(readFileSync('.evidence/m1-b-enrollment/home-build-enrollment.json','utf8'));const mode=process.argv[2];if(!['cancel','verify','reconcile'].includes(mode))throw Error('Specify cancel or verify');
const fixture=build.qualificationRoot;if(!fixture.includes('\\.fixtures\\m1-b-home-'))throw Error('SYNTHETIC_ROOT_REQUIRED');
const evidence=resolve('.evidence/m1-b-enrollment/hello-'+mode+'-'+Date.now());mkdirSync(evidence,{recursive:true});
let app;const result={mode,fixture,started:new Date().toISOString(),status:'pending'};writeFileSync(join(evidence,'result.json'),JSON.stringify(result,null,2));
const env={...process.env};for(const k of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'])delete env[k];
try{
 app=await _electron.launch({executablePath:join(build.packaged[0].packagedPath,'Aether.exe'),env,timeout:15000});const page=await app.firstWindow();await page.getByRole('heading',{name:'A place for our conversations.'}).waitFor();
 if(!existsSync(join(fixture,'security','credentials.dpapi'))){await page.evaluate(()=>window.aether.connect());await waitForStatus(page,'connected');await page.evaluate(()=>window.aether.disconnect());writeFileSync(join(fixture,'security','revoked'),'synthetic-revocation-for-hello-qualification');await page.reload();}
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.restore();w.show();w.focus();});
 await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'Security',exact:true}).click();await page.getByRole('region',{name:'Fresh local enrollment'}).waitFor();await page.screenshot({path:join(evidence,'recovery-before.png'),fullPage:true});
 const before=readFileSync(join(fixture,'security','credentials.dpapi'));
 console.log('SYNTHETIC_HELLO_'+mode.toUpperCase()+'_READY');
 if(mode!=='reconcile')await page.getByRole('button',{name:'Verify with Windows Hello',exact:true}).click();
 const deadline=Date.now()+135000;for(;;){const v=await page.evaluate(()=>window.aether.enrollmentStatus());if(['failed','cancelled','enrolled','reconciliation-required'].includes(v.state))break;if(Date.now()>deadline)throw Error('HELLO_QUALIFICATION_DEADLINE');await new Promise(r=>setTimeout(r,250));}
 const view=await page.evaluate(()=>window.aether.enrollmentStatus());result.view=view;
 if(mode==='cancel'){assert.notEqual(view.state,'enrolled');assert.match(view.message,/CANCEL/);assert.deepEqual(readFileSync(join(fixture,'security','credentials.dpapi')),before);}
 else{assert.equal(view.state,'enrolled',view.message);assert.ok(existsSync(join(fixture,'security','managed-required')));let status;const until=Date.now()+15000;do{status=await page.evaluate(()=>window.aether.status());if(status.state==='connected')break;await new Promise(r=>setTimeout(r,200));}while(Date.now()<until);result.connection=status;assert.equal(status.state,'connected',status.message);}
 await page.screenshot({path:join(evidence,'recovery-after.png'),fullPage:true});result.status='passed';
}catch(error){result.status='failed';result.error=String(error);process.exitCode=1;}finally{if(app)await app.close();result.finished=new Date().toISOString();writeFileSync(join(evidence,'result.json'),JSON.stringify(result,null,2));writeFileSync('.evidence/m1-b-enrollment/latest-hello-'+mode+'.json',JSON.stringify({evidence}));console.log(JSON.stringify(result));}
