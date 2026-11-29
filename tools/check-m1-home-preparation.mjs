import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root=resolve('.');
const expected=resolve('.tools/node-v26.13.1-win-x64/node.exe');
assert.equal(process.execPath.toLowerCase(),expected.toLowerCase());
const work=resolve('.cache/m1/preparation-smoke');mkdirSync(work,{recursive:true});
const require=createRequire(resolve('homes/windows/package.json'));
const results=[];
const env={...process.env,TEMP:resolve('.cache/m1/tmp'),TMP:resolve('.cache/m1/tmp'),NODE_COMPILE_CACHE:resolve('.cache/m1/node-compile')};
function check(name,fn){const start=performance.now();try{const detail=fn();results.push({name,status:'passed',milliseconds:performance.now()-start,detail});}catch(error){results.push({name,status:'failed',milliseconds:performance.now()-start,error:String(error)});}}
function command(executable,args){const r=spawnSync(executable,args,{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:30000});const evidence={executable,args,exitCode:r.status,stdout:r.stdout,stderr:r.stderr,error:r.error?.message};assert.equal(r.status,0,JSON.stringify(evidence));return evidence;}
check('React and React DOM synthetic server rendering',()=>{const React=require('react');const server=require('react-dom/server');const html=server.renderToStaticMarkup(React.createElement('p',null,'Synthetic <fixture>'));assert.equal(html,'<p>Synthetic &lt;fixture&gt;</p>');return {react:React.version,html};});
check('jsdom and Testing Library synthetic DOM',()=>{const {JSDOM}=require('jsdom');const {getByRole}=require('@testing-library/dom');const dom=new JSDOM('<!doctype html><button>Fixture</button>');try{assert.equal(getByRole(dom.window.document.body,'button',{name:'Fixture'}).textContent,'Fixture');return {jsdom:require('jsdom/package.json').version};}finally{dom.window.close();}});
check('Pinned prebuilt esbuild executable',()=>command(resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe'),['--version']));
check('esbuild synthetic TSX bundle',()=>{writeFileSync(join(work,'fixture.tsx'),'import React from "react"; export const fixture = <p>Synthetic fixture</p>;\n');return command(resolve('homes/windows/node_modules/@esbuild/win32-x64/esbuild.exe'),[join(work,'fixture.tsx'),'--bundle','--platform=node','--external:react','--outfile='+join(work,'fixture.cjs')]);});
check('Strict TypeScript synthetic TSX compilation',()=>{const config={compilerOptions:{strict:true,noEmit:true,target:'ES2023',module:'NodeNext',moduleResolution:'NodeNext',jsx:'react-jsx',skipLibCheck:false,paths:{'react':[resolve('homes/windows/node_modules/@types/react/index.d.ts')],'react/*':[resolve('homes/windows/node_modules/@types/react/*.d.ts')]},types:['react','react-dom'],typeRoots:[resolve('homes/windows/node_modules/@types')]},files:[join(work,'fixture.tsx')]};writeFileSync(join(work,'tsconfig.json'),JSON.stringify(config,null,2));return command(expected,[resolve('homes/windows/node_modules/typescript/bin/tsc'),'--project',join(work,'tsconfig.json')]);});
const report={date:new Date().toISOString(),runtime:process.version,platform:process.platform,arch:process.arch,scope:'Dependency-only synthetic smoke checks; no Electron, native helper, Core or M1-B implementation qualification',results};
writeFileSync(resolve('.evidence/m1-a-preparation/home-smoke.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
if(results.some(r=>r.status!=='passed'))process.exitCode=1;
