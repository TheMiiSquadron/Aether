import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {join,resolve,sep} from 'node:path';
import {composerPrompt} from '../homes/windows/src/composer-copy.ts';

const require=createRequire(resolve('homes/windows/package.json'));
const {_electron}=require('playwright'),{AxeBuilder}=require('@axe-core/playwright');
const build=JSON.parse(fs.readFileSync(process.env.AETHER_HOME_BUILD,'utf8'));
assert.ok(build.qualificationInspector&&build.qualificationRoot.startsWith(resolve('.fixtures')+sep));
const evidence=fs.mkdtempSync(resolve('.evidence/m1-b-composer/composer-'));
const env={...process.env};
for(const key of Object.keys(env))if(/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(key))delete env[key];
const checks=[];let app;
try{
 assert.deepEqual(composerPrompt(['Selene']),{label:'Message Selene',placeholder:'Message Selene...'});
 assert.equal(composerPrompt(['Selene','Athena']).placeholder,'Message Selene and Athena...');
 assert.equal(composerPrompt(['Hephaestus','Selene','Athena','Zelda']).placeholder,'Message the Pantheon...');
 assert.equal(composerPrompt(['Selene','Selene']).placeholder,'Message Selene...');
 checks.push('Recipient copy stays separate from live participation');
 app=await _electron.launch({executablePath:join(build.packaged[0].packagedPath,'Aether.exe'),env,timeout:15000});
 const p=await app.firstWindow(),input=p.getByRole('textbox',{name:'Message Selene',exact:true}),send=p.getByRole('button',{name:'Send message - unavailable',exact:true});
 await input.waitFor();
 assert.equal(await input.getAttribute('placeholder'),'Message Selene...');
 assert.equal(await input.getAttribute('aria-describedby'),'composer-availability');
 assert.equal(await input.isDisabled(),true);
 assert.equal(await send.isDisabled(),true);
 assert.equal(await p.locator('.composer button').count(),1);
 assert.equal(await p.locator('#composer-availability').isVisible(),true);
 assert.equal(await p.locator('label[for="composer"]').evaluate(el=>el.getBoundingClientRect().height),1);
 assert.deepEqual(await p.evaluate(()=>Array.from(document.querySelectorAll('.sidebar-content > section'),el=>el.className)),['pinned-section','recents-section','pantheon-section']);
 assert.equal(await p.getByRole('button',{name:'New Conversation - unavailable',exact:true}).isDisabled(),true);
 checks.push('No visible label, typing, sending, or filler buttons; accessible name and notice preserved; sidebar order retained');

 const themes=['Amethyst','Sapphire','Emerald'];
 const viewport=[[1360,900],[1150,760],[980,650]];
 const states=[[false,false],[true,false],[false,true],[true,true]];
 async function sidebar(collapsed){
  if(await p.locator('.home').evaluate(el=>el.classList.contains('sidebar-collapsed'))!==collapsed)
   await p.getByRole('button',{name:collapsed?'Collapse sidebar':'Expand sidebar',exact:true}).click();
 }
 for(const [index,theme] of themes.entries()){
  for(const [w,h] of viewport){
   for(const [nav,activity] of states){
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(...size),[w,h]);
    await p.evaluate(value=>window.aether.setAppearance(value),{version:1,style:'Adaptive',theme,activityCollapsed:activity});
    await p.reload();await p.locator('.home.theme-'+theme.toLowerCase()).waitFor();
    await p.waitForFunction(activity=>document.querySelector('.workspace').classList.contains('activity-collapsed')===activity,activity);
    await sidebar(nav);
    const g=await p.evaluate(()=>{
     const comp=document.querySelector('.composer-inner'),text=document.querySelector('#composer'),send=document.querySelector('.composer-send'),theme=getComputedStyle(document.querySelector('.home'));
     const probe=document.createElement('span');probe.style.color=theme.getPropertyValue('--gem-soft').trim();document.body.append(probe);const bg=getComputedStyle(probe).color;probe.remove();
     const r=comp.getBoundingClientRect(),t=text.getBoundingClientRect(),b=send.getBoundingClientRect(),main=document.querySelector('main').getBoundingClientRect();
     return {pill:r.height,corner:parseFloat(getComputedStyle(comp).borderRadius),circle:b.width===b.height&&getComputedStyle(send).borderRadius==='50%',themed:bg===getComputedStyle(send).backgroundColor,fit:r.left>=main.left&&r.right<=main.right&&b.right<r.right&&t.right<b.left,outerOverflow:document.documentElement.scrollWidth>innerWidth};
    });
    assert.equal(g.pill,56);assert.equal(g.corner,28);assert.ok(g.circle&&g.themed&&g.fit&&!g.outerOverflow,JSON.stringify({theme,w,h,nav,activity,g}));
    if(w===viewport[index][0]&&nav===(index===1)&&activity===(index===2)){
      await p.locator('main .connection-line').getByText('Paused',{exact:true}).waitFor({timeout:12000});
      await p.locator('.composer').scrollIntoViewIfNeeded();
      await p.screenshot({path:join(evidence,theme.toLowerCase()+'.png')});
    }
   }
  }
 }
 checks.push('36 layouts: three themes, three window sizes, four sidebar and Activity configurations');

 await p.emulateMedia({reducedMotion:'reduce'});
 await input.evaluate(el=>{
   // Exercise browser-only layout; do not enable, dispatch input, or write a draft.
   try{
    const shell=el.closest('.composer-inner'),empty=shell.clientHeight;
    el.value='Layout check\n'.repeat(2)+'Layout check';
    if(shell.clientHeight<=empty)throw Error('Composer did not grow');
    el.value='Layout check\n'.repeat(30);
    if(shell.clientHeight>160||el.scrollHeight<=el.clientHeight)throw Error('Growth not bounded');
    if(!el.disabled||!shell.querySelector('button').disabled)throw Error('Composer enabled');
   }finally{el.value='';}
 });
 assert.equal(await input.inputValue(),'');
 assert.equal(await input.isDisabled(),true);
 const axe=await new AxeBuilder({page:p}).setLegacyMode(true).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
 assert.deepEqual(axe.violations.map(v=>v.id),[]);
 checks.push('CSS-only multiline growth, scroll cap and reduced-motion accessibility');
}catch(error){console.error(error);process.exitCode=1;}
finally{if(app)await app.close();fs.writeFileSync(join(evidence,'checks.json'),JSON.stringify({checks,exitCode:process.exitCode??0},null,2));console.log(JSON.stringify({evidence,checks}));}
