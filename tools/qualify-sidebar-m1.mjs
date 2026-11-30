import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const require=createRequire(resolve('homes/windows/package.json'));
const {_electron}=require('playwright');
const {AxeBuilder}=require('@axe-core/playwright');
const build=JSON.parse(readFileSync(process.env.AETHER_HOME_BUILD??'.evidence/m1-b-preparation/home-build-qualification.json','utf8'));
const evidence=resolve('.evidence/m1-b-followup/sidebar-'+Date.now());mkdirSync(evidence,{recursive:true});
writeFileSync('.evidence/m1-b-followup/latest-sidebar.json',JSON.stringify({evidence,fixture:build.qualificationRoot}));
const env={...process.env,TEMP:resolve('.cache/m1/tmp'),TMP:resolve('.cache/m1/tmp')};delete env.NODE_OPTIONS;delete env.NODE_PATH;delete env.ELECTRON_RUN_AS_NODE;
const checks=[];let app;
async function check(name,fn){try{await fn();checks.push({name,status:'passed'});}catch(error){checks.push({name,status:'failed',error:String(error)});}writeFileSync(join(evidence,'checks.json'),JSON.stringify(checks,null,2));}
try{
 app=await _electron.launch({executablePath:join(build.packaged[0].packagedPath,'Aether.exe'),env,timeout:15000});
 const page=await app.firstWindow();await page.getByRole('heading',{name:'A place for our conversations.'}).waitFor();await page.evaluate(()=>window.aether.setAppearance({version:1,style:'Adaptive',theme:'Amethyst',activityCollapsed:false}));await page.reload();await page.getByRole('heading',{name:'A place for our conversations.'}).waitFor();
 await check('Navigation order and disabled search',async()=>{
  assert.deepEqual(await page.locator('.primary-navigation .nav-label').allTextContents(),['New chat','Projects','Workshop','Journals','Knowledge','Tasks']);
  assert.equal(await page.locator('.primary-navigation button:disabled').count(),6);
  const search=page.getByRole('searchbox',{name:'Search conversations'});
  const pill=page.locator('.conversation-search');
  assert.equal(await search.isDisabled(),true);
  assert.equal(await search.getAttribute('placeholder'),'Search conversations...');
  assert.equal(await pill.getByText('Unavailable',{exact:true}).isVisible(),true);
  assert.equal(await pill.locator('svg').count(),1);
  assert.equal(await page.locator('.sidebar-content').evaluate(el=>el.firstElementChild?.className),'conversation-search');
  assert.ok((await pill.boundingBox()).y<(await page.locator('.new-chat').boundingBox()).y);
  assert.equal(await page.locator('.recents-heading > button').count(),1);
  assert.equal(await page.locator('.recent-conversations').innerText(),'');
  assert.equal(await page.locator('.recent-conversations').evaluate(el=>getComputedStyle(el).overflowY),'auto');
  const fills=new Set();
  for(const theme of ['Amethyst','Sapphire','Emerald']){
   await page.evaluate(theme=>window.aether.setAppearance({version:1,style:'Adaptive',theme,activityCollapsed:false}),theme);
   await page.reload();
   await page.locator('.theme-'+theme.toLowerCase()).waitFor();
   fills.add(await pill.evaluate(el=>getComputedStyle(el).backgroundColor));
  }
  assert.equal(fills.size,3);
  await page.evaluate(()=>window.aether.setAppearance({version:1,style:'Adaptive',theme:'Amethyst',activityCollapsed:false}));
  await page.reload();
  await page.locator('.theme-amethyst').waitFor();
 });
 await check('Exact identity assets, compact Pantheon and bottom-anchored founder',async()=>{assert.equal(await page.locator('.caption-menu img').getAttribute('src'),'/icons/Alex.svg');assert.equal(await page.locator('.workshop img').getAttribute('src'),'/icons/Hephaestus.svg');assert.equal(await page.locator('.participant').count(),4);assert.equal(await page.locator('.participant:disabled').count(),3);assert.equal(await page.locator('.participant small').count(),0);assert.equal(await page.locator('.founder').count(),1);assert.equal(await page.locator('.nav-bottom .founder').count(),1);assert.equal(await page.getByRole('button',{name:'Selene, The Companion',exact:true}).count(),1);for(const [name,color]of [['Selene','rgb(139, 124, 255)'],['Athena','rgb(96, 165, 250)'],['Zelda','rgb(250, 204, 21)'],['Hephaestus','rgb(249, 115, 22)']])assert.equal(await page.locator('.participant').filter({has:page.locator('strong',{hasText:name})}).locator('strong').evaluate(el=>getComputedStyle(el).color),color);const pos=await page.locator('.nav-bottom').boundingBox();assert.ok(pos.y+pos.height>=await page.evaluate(()=>innerHeight)-16);await page.screenshot({path:join(evidence,'sidebar-expanded.png'),fullPage:true});});
 await check('Independent sidebar, Pantheon and right-panel collapse; keyboard controls',async()=>{const pantheon=page.getByRole('button',{name:'Collapse Pantheon',exact:true});await pantheon.focus();await page.keyboard.press('Enter');assert.equal(await page.locator('#pantheon-list').isVisible(),false);await page.getByRole('button',{name:'Expand Pantheon',exact:true}).press('Space');assert.equal(await page.locator('#pantheon-list').isVisible(),true);await page.getByRole('button',{name:'Collapse sidebar',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Expand sidebar',exact:true}).getAttribute('aria-expanded'),'false');assert.equal(await page.locator('.caption-menu img').isVisible(),true);await page.screenshot({path:join(evidence,'sidebar-collapsed.png'),fullPage:true});await page.getByRole('button',{name:'Hide activity panel'}).click();await page.locator('.activity').waitFor({state:'hidden'});await page.getByRole('button',{name:'Expand sidebar',exact:true}).press('Enter');assert.equal(await page.locator('#pantheon-list').isVisible(),true);await page.getByRole('button',{name:'Show activity panel'}).click();await page.locator('.activity').waitFor();});
 await check('Small-window layout, settings access and empty recents stay usable',async()=>{await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(980,700));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('heading',{name:'Home settings',exact:true}).waitFor();assert.equal(await page.locator('.nav-bottom .founder').isVisible(),true);await page.screenshot({path:join(evidence,'sidebar-small.png'),fullPage:true});await page.getByRole('button',{name:'Selene, The Companion',exact:true}).click();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1360,900));});
 await check('Recents disclosure and New Conversation placeholder work independently of sidebar collapse',async()=>{
  const toggle=page.getByRole('button',{name:'Recents',exact:true}),action=page.getByRole('button',{name:'New Conversation - unavailable',exact:true}),recents=page.locator('#recent-conversations');
  const sections=page.locator('.sidebar-content > section');
  assert.deepEqual(await sections.evaluateAll(elements=>elements.map(el=>el.className)),['pinned-section','recents-section','pantheon-section']);
  assert.ok((await sections.nth(0).boundingBox()).y<(await sections.nth(1).boundingBox()).y);
  const pinned=page.getByRole('button',{name:'Pinned',exact:true});
  await pinned.press('Enter');assert.equal(await pinned.getAttribute('aria-expanded'),'false');
  await pinned.press('Space');assert.equal(await pinned.getAttribute('aria-expanded'),'true');
  await toggle.focus();
  await page.keyboard.press('Tab');assert.equal(await page.getByRole('button',{name:'Collapse Pantheon',exact:true}).evaluate(el=>document.activeElement===el),true);
  assert.equal(await action.isDisabled(),true);
  assert.equal(await action.locator('..').getByRole('button',{name:'Recents',exact:true}).count(),1);
  assert.equal(await page.getByRole('button',{name:'Conversations - unavailable',exact:true}).count(),0);
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  await toggle.press('Enter');assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await recents.isVisible(),false);assert.equal(await action.isVisible(),true);
  await page.getByRole('button',{name:'Collapse sidebar',exact:true}).click();assert.equal(await action.isVisible(),true);
  await page.getByRole('button',{name:'Expand sidebar',exact:true}).press('Enter');assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.press('Space');assert.equal(await recents.getAttribute('hidden'),null);
  await page.screenshot({path:join(evidence,'new-conversation-next-to-recents.png')});
 });
 await check('Automated accessibility with expanded and collapsed navigation',async()=>{for(const mode of ['expanded','collapsed']){if(mode==='collapsed')await page.getByRole('button',{name:'Collapse sidebar',exact:true}).click();const result=await new AxeBuilder({page}).setLegacyMode(true).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();writeFileSync(join(evidence,'axe-'+mode+'.json'),JSON.stringify(result,null,2));assert.equal(result.violations.length,0,JSON.stringify(result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)}))));}});
}catch(error){checks.push({name:'Sidebar harness',status:'failed',error:String(error)});}finally{if(app)await app.close();writeFileSync(join(evidence,'checks.json'),JSON.stringify(checks,null,2));console.log(JSON.stringify({evidence,checks}));}
if(checks.some(c=>c.status!=='passed'))process.exitCode=1;
