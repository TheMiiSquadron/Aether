import {createRequire} from 'node:module';
import {resolve,join,sep} from 'node:path';
import * as fs from 'node:fs';
import assert from 'node:assert/strict';
const require=createRequire(resolve('homes/windows/package.json'));
const {_electron}=require('playwright'),{AxeBuilder}=require('@axe-core/playwright');
const manifest=process.env.AETHER_HOME_BUILD;
const b=JSON.parse(fs.readFileSync(manifest,'utf8'));
assert.ok(b.qualificationInspector&&b.qualificationRoot.startsWith(resolve('.fixtures')+sep),'Synthetic build required');
const evidence=fs.mkdtempSync(resolve('.evidence/m1-b-title-design/title-'));
const exe=join(b.packaged[0].packagedPath,'Aether.exe'), checks=[];
const env={...process.env};
for(const k of Object.keys(env))if(/^(NODE_|ELECTRON_|AETHER_|npm_config_)/i.test(k))delete env[k];
const opts=(args=[])=>({executablePath:exe,args,env,timeout:15000});
const button=p=>p.getByRole('button',{name:'Aether menu',exact:true});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let a;
function pass(name,extra={}){checks.push({name,...extra});console.log('PASS '+name);}
async function app(){
 const p=await a.firstWindow();
 await p.getByRole('heading',{name:'A place for our conversations.'}).waitFor();
 await p.waitForFunction(()=>navigator.windowControlsOverlay?.visible);
 return p;
}
async function geometry(p){
 return p.evaluate(()=>{const {x,y,width,height}=navigator.windowControlsOverlay.getTitlebarAreaRect(),button=document.querySelector('.caption-menu'),box=button.getBoundingClientRect();return {x,y,width,height,screenWidth:innerWidth,dpr:devicePixelRatio,box:{left:box.left,right:box.right,top:box.top,bottom:box.bottom},drag:getComputedStyle(document.querySelector('.caption-area')).getPropertyValue('app-region')||getComputedStyle(document.querySelector('.caption-area')).getPropertyValue('-webkit-app-region'),noDrag:getComputedStyle(button).getPropertyValue('app-region')||getComputedStyle(button).getPropertyValue('-webkit-app-region'),overflow:document.documentElement.scrollWidth>innerWidth};});
}
function assertFit(g){assert.ok(g.height>0&&g.width>0&&g.x+g.width<g.screenWidth);assert.ok(g.box.left>=g.x&&g.box.right<=g.x+g.width&&g.box.top>=g.y&&g.box.bottom<=g.y+g.height+1);assert.equal(g.drag,'drag');assert.equal(g.noDrag,'no-drag');assert.equal(g.overflow,false);}
async function captionLayout(p,collapsed){
 const css=await p.evaluate(()=>{
  const rect=s=>{const {left,right,top,bottom,width,height}=document.querySelector(s).getBoundingClientRect();return {left,right,top,bottom,width,height};};
  return {header:rect('.integrated-title'),brand:rect('.caption-menu'),mark:rect('.caption-menu .symbol'),toggle:rect('.sidebar-toggle'),nav:rect('.navigation'),topItem:rect('.primary-navigation'),toggleRegion:getComputedStyle(document.querySelector('.sidebar-toggle')).getPropertyValue('app-region'),wordSize:parseFloat(getComputedStyle(document.querySelector('.caption-menu')).fontSize),safeRight:navigator.windowControlsOverlay.getTitlebarAreaRect().right};
 });
 assert.equal(await p.locator('.sidebar-brand').count(),0);
 assert.ok(Math.abs(css.nav.top-css.header.bottom)<=1);
 assert.ok(css.topItem.top-css.nav.top<=5,'No redundant row below the caption');
 assert.ok(css.toggle.top>=css.header.top&&css.toggle.bottom<=css.header.bottom+1);
 assert.ok(css.toggle.right<=css.nav.right&&css.nav.right-css.toggle.right<24);
 assert.equal(css.toggleRegion,'no-drag');
 assert.ok(css.wordSize>=21&&css.mark.width>=29);
 if(collapsed)assert.ok(css.brand.left>=css.nav.right);
 else assert.ok(css.brand.right+8<css.toggle.left);
 assert.ok(css.safeRight-Math.max(css.brand.right,css.toggle.right)>=120,'Keep substantial draggable space before native controls');
}
// CDP keyboard events bypass Electron's main-process before-input hook. Exercise the
// handler here; actual OS key input is a separate native qualification step.
async function localKey(key,control=false){
 const prevented=await a.evaluate(({BrowserWindow},data)=>{
  let stopped=false;
  BrowserWindow.getAllWindows()[0].webContents.emit('before-input-event',{preventDefault(){stopped=true;}},{type:'keyDown',key:data.key,control:data.control,alt:false,meta:false,shift:false,isComposing:false,isAutoRepeat:false});
  return stopped;
 },{key,control});
 assert.equal(prevented,true);
}
try{
 a=await _electron.launch(opts());let p=await app();assertFit(await geometry(p));
 assert.equal(await p.locator('header img[src="/icons/Alex.svg"]').count(),1);
 await captionLayout(p,false);
 assert.equal(await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMenuBarVisible()),false);
 for(const key of ['Alt','F10'])await p.keyboard.press(key);
 assert.equal(await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMenuBarVisible()),false);
 pass('Caption area is disjoint from overlay controls; no duplicate brand or traditional menu bar');
 const injected=await p.evaluate(async()=>{try{await window.aether.openWindowMenu({command:'toggledevtools',x:999});return false;}catch(e){return String(e).includes('INVALID_PAYLOAD');}});
 assert.equal(injected,true);
 await a.evaluate(({Menu})=>{const original=Menu.prototype.popup;globalThis.aetherPopups=[];Menu.prototype.popup=function(options){const roles=x=>x.items.flatMap(i=>i.submenu?roles(i.submenu):i.role?[i.role]:[]);globalThis.aetherPopups.push({instance:this,roles:roles(this)});return original.call(this,options);};});
 await button(p).press('Enter');
 await p.waitForFunction(()=>document.querySelector('.caption-menu').getAttribute('aria-expanded')==='true');
 const roles=await a.evaluate(()=>globalThis.aetherPopups.map(x=>x.roles));
 assert.deepEqual(roles,[['undo','redo','cut','copy','paste','delete','selectall','zoomin','zoomout','resetzoom','togglefullscreen','minimize','close']]);
 await a.evaluate(({BrowserWindow})=>globalThis.aetherPopups[0].instance.closePopup(BrowserWindow.getAllWindows()[0]));
 await p.waitForFunction(()=>document.activeElement?.classList.contains('caption-menu')&&document.activeElement.getAttribute('aria-expanded')==='false');
 assert.equal(await button(p).evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
 pass('Keyboard opens fixed native popup; dismissal returns visible focus; payload injection rejected');
 const result=await new AxeBuilder({page:p}).setLegacyMode(true).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
 assert.deepEqual(result.violations.map(v=>v.id),[]);
 const oldZoom=await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getZoomLevel());
 await localKey('-',true);
 await delay(150);
 const zoom=await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getZoomLevel());
 assert.ok(zoom<oldZoom,'Local accelerator must retain the Ctrl+- shortcut');
 await localKey('0',true);await delay(150);
 assert.equal(await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getZoomLevel()),0);
 await localKey('F11');await delay(250);
 assert.equal(await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isFullScreen()),true);
 await localKey('F11');await delay(250);await p.waitForFunction(()=>navigator.windowControlsOverlay.visible);
 pass('Local keyboard handler retains zoom and fullscreen accelerators; no renderer axe violations');
 await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].maximize());
 await delay(350);assertFit(await geometry(p));
 assert.equal(await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMaximized()),true);
 await a.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setSize(980,650);});
 await delay(350);assertFit(await geometry(p));
 await p.emulateMedia({reducedMotion:'reduce'});
 for(const theme of ['Amethyst','Sapphire','Emerald']){
  await p.evaluate(theme=>window.aether.setAppearance({version:1,style:'Adaptive',theme,activityCollapsed:false}),theme);
  await p.reload();await p.waitForFunction(theme=>document.querySelector('.home').classList.contains('theme-'+theme.toLowerCase()),theme);assertFit(await geometry(p));
 }
 await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1360,900));
 pass('Native API maximize, restore and shrink; Amethyst, Sapphire, Emerald renderer layout at minimum size');
 const sidebar=p.locator('.caption-area .sidebar-toggle');
 await captionLayout(p,false);
 await p.screenshot({path:join(evidence,'restored-expanded-renderer.png')});
 await sidebar.press('Enter');await captionLayout(p,true);
 assert.equal(await sidebar.getAttribute('aria-expanded'),'false');
 assert.equal(await sidebar.evaluate(el=>document.activeElement===el&&getComputedStyle(el).outlineStyle==='solid'),true);
 await p.keyboard.press('Tab');assert.equal(await button(p).evaluate(el=>document.activeElement===el),true);
 await p.screenshot({path:join(evidence,'restored-collapsed-renderer.png')});
 await a.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].maximize());await delay(350);
 assertFit(await geometry(p));await captionLayout(p,true);
 await p.screenshot({path:join(evidence,'maximized-collapsed-renderer.png')});
 await sidebar.press('Space');await captionLayout(p,false);
 assert.equal(await sidebar.getAttribute('aria-expanded'),'true');
 assert.equal(await sidebar.evaluate(el=>document.activeElement===el),true);
 await p.screenshot({path:join(evidence,'maximized-expanded-renderer.png')});
 pass('Shared caption/sidebar geometry, keyboard focus and reading order restored and maximized');

 await a.close();a=null;
 for(const scale of [1,1.5,2]){
  a=await _electron.launch(opts(['--force-device-scale-factor='+scale]));p=await app();
  const g=await geometry(p);assert.equal(g.dpr,scale);assertFit(g);
  pass('Chromium forced device scale '+scale,{geometry:g});await a.close();a=null;
 }
}catch(e){console.error(e);process.exitCode=1;}
finally{if(a)await a.close();fs.writeFileSync(join(evidence,'checks.json'),JSON.stringify({checks,exitCode:process.exitCode??0},null,2));console.log('Evidence '+evidence);}
