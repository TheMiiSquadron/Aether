import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {join,resolve,sep} from 'node:path';
import {spawnSync} from 'node:child_process';
import {openBoundConversationDatabase} from '../dist/src/conversations/store.js';

const require=createRequire(resolve('homes/windows/package.json'));
const {_electron}=require('playwright'),{AxeBuilder}=require('@axe-core/playwright');
process.env.ESBUILD_BINARY_PATH=resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe');
const evidence=fs.mkdtempSync(resolve('.evidence/m1-c-foundation/home-'));
const root=fs.mkdtempSync(resolve('.fixtures/m1-c-home-'));
assert.ok(root.startsWith(resolve('.fixtures')+sep));
const buildFile=join(evidence,'build.json');
const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(name)));
const build=spawnSync(process.execPath,['tools/build-home-m1.mjs','--operations-qualification','--conversations','--qualification-root='+root],
 {env:{...env,AETHER_BUILD_RECORD:buildFile},windowsHide:true,encoding:'utf8',timeout:60000});
fs.writeFileSync(join(evidence,'build.log'),(build.stdout??'')+(build.stderr??''));
assert.equal(build.status,0,build.stderr);
const meta=JSON.parse(fs.readFileSync(buildFile,'utf8'));
assert.ok(meta.qualificationInspector&&meta.conversationsEnabled&&meta.qualificationRoot===root);
const core=meta.coreDirectory,helper=join(core,'aether-local.exe');
const library=join(evidence,'fixture.cjs');
await require('esbuild').build({
 stdin:{contents:['enrollment','enrollment-store','safety-store','trust'].map(name=>"export * from './homes/windows/src/"+name+".ts';").join('\n'),resolveDir:resolve('.')},
 bundle:true,platform:'node',format:'cjs',outfile:library,
});
const lib=require(library);
const identity=lib.bootstrap(root,helper);
const setup=new lib.EnrollmentController(root,helper,()=> 'S-1-5-21-100-200-300-1001',
 async b=>({binding:lib.bindingHash(b),verifiedAt:Date.now()}),async()=>{},async()=>({state:'disconnected',message:'Synthetic fixture'}));
setup.begin();assert.equal((await setup.settled()).state,'enrolled');
const safety=new lib.SafetyStore(root,helper);
safety.initialize(identity.ownerId,identity.installationId);
setup.store.enableOperationsProfile();
assert.equal(safety.request('pause').durable,true);
const {installationId,ownerId,assistantId}=identity;
const binding={installationId,ownerId,assistantId},principal={installationId,id:ownerId,role:'user'};
const seed=openBoundConversationDatabase(join(root,'data'),binding);
const prior=seed.create(principal,'Fixture history');
const first='First stored message. '+'x'.repeat(32746);
assert.equal(Buffer.byteLength(first),32768);
for(const text of [first,'Second stored message. '+'y'.repeat(32745)])seed.acceptSend(principal,{conversationId:prior.id,clientId:randomUUID(),idempotencyKey:randomUUID(),text});
seed.close();

const results=[];
let app,page;
const launch=async()=>{
 app=await _electron.launch({executablePath:join(meta.packaged[0].packagedPath,'Aether.exe'),env,timeout:15000});
 page=await app.firstWindow();
 await page.getByRole('searchbox',{name:'Search conversations'}).waitFor();
 await page.waitForFunction(()=>!document.querySelector('.conversation-search input')?.disabled);
};
const check=async(name,fn)=>{
 try{await fn();results.push({name,passed:true});}
 catch(error){results.push({name,passed:false,error:String(error)});throw error;}
 finally{fs.writeFileSync(join(evidence,'results.json'),JSON.stringify(results,null,2));}
};
const composer=()=>page.getByRole('textbox',{name:'Message Selene',exact:true});
const search=()=>page.getByRole('searchbox',{name:'Search conversations'});
const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
const row=(title,scope=page)=>scope.locator('.conversation-entry').filter({has:page.locator('.conversation-title',{hasText:title})});
const recent=()=>page.locator('#recent-conversations');
const pinned=()=>page.locator('#pinned-conversations');
const screenshot=name=>page.screenshot({path:join(evidence,name+'.png')});
async function action(title,name,scope=page){
 const entry=row(title,scope);
 await entry.locator('summary').click();
 await button(name,entry).click();
}
function replaceConfirmation(response){
 return app.evaluate(async({dialog},response)=>{
  dialog.showMessageBox=async(_window,options)=>{
   if(options.message!=='Move this conversation to Trash?')throw Error('Unexpected native confirmation');
   return {response,checkboxChecked:false};
  };
 },response);
}
try{
 await launch();
 await check('Conversation IPC remains isolated and disallowed operations have no renderer route',async()=>{
  assert.deepEqual(await page.evaluate(async()=>{
   const denied=[];
   for(const action of [()=>window.aether.conversation('conversation.send',{}),()=>window.aether.conversation('conversation.create',{title:'Bypass autosave'}),()=>window.aether.conversation('conversation.draft.read',{conversationId:'invalid',ownerId:'spoofed'})]){
    try{await action();denied.push(false);}catch{denied.push(true);}
   }
   return [typeof window.require,typeof window.process,...denied];
  }),['undefined','undefined',true,true,true]);
  const blocked=await app.evaluate(async({BrowserWindow,app})=>{
   const other=new BrowserWindow({show:false,webPreferences:{preload:app.getAppPath()+'/preload.cjs',sandbox:true,nodeIntegration:false,contextIsolation:true}});
   try{await other.loadURL('aether://home/index.html');return await other.webContents.executeJavaScript("window.aether.conversation('conversation.sidebar',{before:null,limit:1}).then(()=>false,()=>true)");}
   finally{other.destroy();}
  });
  assert.equal(blocked,true);
 });
 await check('Centered New Chat never creates a record until the first durable private draft',async()=>{
  await page.getByRole('heading',{name:'What’s on your mind?'}).waitFor();
  await page.getByText('The Companion · Private conversation · Paused',{exact:true}).waitFor();
  await row('Fixture history',recent()).waitFor();
  assert.equal(await button('Send message - unavailable').isDisabled(),true);
  assert.equal(await composer().isEnabled(),true);
  await button('New chat').click();
  await button('New Conversation').click();
  assert.equal(await recent().locator('.conversation-entry').count(),1);
  await screenshot('new-chat');
  await composer().fill('First private draft.');
  await row('New chat',recent()).getByText('Draft',{exact:true}).waitFor();
  await page.getByText('Draft saved',{exact:true}).waitFor();
  assert.equal(await composer().inputValue(),'First private draft.');
  await composer().press('Control+Enter');
  assert.equal(await page.locator('.history-message').count(),0);
 });
 await check('Clearing the only unnamed draft removes Recents until the same conversation has a draft again',async()=>{
  await composer().fill('');
  await page.getByText('Draft cleared',{exact:true}).waitFor();
  await row('New chat',recent()).waitFor({state:'detached'});
  await composer().fill('First private draft.');
  await row('New chat',recent()).getByText('Draft',{exact:true}).waitFor();
  assert.equal(await row('New chat',recent()).count(),1);
 });
 await check('Rename, independent draft saves, actual activity order, and opening without bumping',async()=>{
  await action('New chat','Rename',recent());
  const dialog=page.getByRole('dialog',{name:'Rename conversation'});
  await dialog.getByRole('textbox',{name:'Title'}).fill('Planning draft');
  await button('Save title',dialog).click();
  await row('Planning draft',recent()).waitFor();
  await row('Fixture history',recent()).locator('.conversation-select').click();
  await page.getByRole('heading',{name:'Fixture history',exact:true}).waitFor();
  assert.equal(await recent().locator('.conversation-title').first().innerText(),'Planning draft');
  assert.equal(await composer().inputValue(),'');
  await composer().fill('Another private draft.');
  await page.getByText('Draft saved',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('#recent-conversations .conversation-title')?.textContent==='Fixture history');
  await row('Planning draft',recent()).locator('.conversation-select').click();
  await page.getByRole('heading',{name:'Planning draft',exact:true}).waitFor();
  assert.equal(await composer().inputValue(),'First private draft.');
  assert.equal(await recent().locator('.conversation-title').first().innerText(),'Fixture history');
 });
 await check('Pinned and Recents have no duplicate entries; the persisted assistant dot uses Selene violet',async()=>{
  await action('Planning draft','Pin',recent());
  await row('Planning draft',pinned()).waitFor();
  assert.equal(await row('Planning draft',recent()).count(),0);
  const dot=row('Planning draft',pinned()).getByRole('img',{name:'Selene'});
  assert.equal(await dot.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(139, 124, 255)');
  await button('Pinned').press('Enter');assert.equal(await pinned().isVisible(),false);
  await button('Pinned').press('Space');assert.equal(await pinned().isVisible(),true);
  await screenshot('pinned-and-drafts');
  await action('Planning draft','Unpin',pinned());
  await row('Planning draft',recent()).waitFor();
  assert.equal(await row('Planning draft',pinned()).count(),0);
 });
 await check('Ctrl+K opens search from the collapsed sidebar; archive search and Unarchive work',async()=>{
  await action('Planning draft','Archive',recent());
  await row('Planning draft',recent()).waitFor({state:'detached'});
  await button('Collapse sidebar').click();
  await page.keyboard.press('Control+k');
  await search().waitFor();
  await page.waitForFunction(()=>document.activeElement===document.querySelector('.conversation-search input'));
  await search().fill('planning');
  const results=page.getByRole('region',{name:'Title search results'});
  await row('Planning draft',results).getByText('Archived',{exact:true}).waitFor();
  await screenshot('archived-title-search');
  await action('Planning draft','Unarchive',results);
  await row('Planning draft',results).getByText('Archived',{exact:true}).waitFor({state:'detached'});
  await search().press('Escape');
  await row('Planning draft',recent()).waitFor();
 });
 await check('Reopening history preserves byte-bounded pages, and drafts survive actual Home and Core restart',async()=>{
  await row('Fixture history',recent()).locator('.conversation-select').click();
  await page.getByRole('heading',{name:'Fixture history',exact:true}).waitFor();
  assert.equal(await page.locator('.history-message').count(),1);
  assert.equal(await page.locator('.history-message p').first().textContent(),first);
  await button('Load more history').click();
  await page.waitForFunction(()=>document.querySelectorAll('.history-message').length===2);
  assert.equal(await button('Load more history').count(),0);
  assert.equal(await composer().inputValue(),'Another private draft.');
  await app.close();app=null;
  await lib.quiesceCore(root,core,join(core,'stop-enrollment-core.ps1'),meta.quiesceSha);
  await launch();
  await row('Planning draft',recent()).locator('.conversation-select').click();
  await page.getByRole('heading',{name:'Planning draft',exact:true}).waitFor();
  assert.equal(await composer().inputValue(),'First private draft.');
  await row('Fixture history',recent()).locator('.conversation-select').click();
  await page.getByRole('heading',{name:'Fixture history',exact:true}).waitFor();
  assert.equal(await composer().inputValue(),'Another private draft.');
 });
 await check('Native confirmation is required before moving a conversation to Trash',async()=>{
  await replaceConfirmation(0);
  await action('Planning draft','Delete',recent());
  await row('Planning draft',recent()).waitFor();
  await replaceConfirmation(1);
  await action('Planning draft','Delete',recent());
  await row('Planning draft',recent()).waitFor({state:'detached'});
  await search().fill('Planning draft');
  await page.getByText('No conversations found.').waitFor();
  await search().press('Escape');
 });
 await check('Keyboard and accessible names survive narrow layout, gem theme and automated WCAG checks',async()=>{
  await button('New chat').click();
  await page.getByRole('heading',{name:'What’s on your mind?'}).waitFor();
  assert.equal(await composer().evaluate(el=>document.activeElement===el),true);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(980,700));
  await page.evaluate(()=>window.aether.setAppearance({version:1,style:'Adaptive',theme:'Sapphire',activityCollapsed:true}));
  await page.reload();
  await page.locator('.theme-sapphire').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const report=await new AxeBuilder({page}).setLegacyMode(true).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  fs.writeFileSync(join(evidence,'axe.json'),JSON.stringify(report,null,2));
  assert.deepEqual(report.violations.map(({id,nodes})=>({id,targets:nodes.map(n=>n.target)})),[]);
  await screenshot('sapphire-narrow');
 });
}finally{
 if(app)await app.close();
 await lib.quiesceCore(root,core,join(core,'stop-enrollment-core.ps1'),meta.quiesceSha);
 console.log(JSON.stringify({evidence,results}));
}
