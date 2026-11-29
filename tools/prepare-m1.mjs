import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
const root=resolve('.'), node=resolve('.tools/node-v26.13.1-win-x64/node.exe');
if(process.execPath.toLowerCase()!==node.toLowerCase()||process.version!=='v26.13.1')throw new Error('Qualified runtime required');
const evidence=resolve('.evidence/m1-a-preparation'); mkdirSync(evidence,{recursive:true});
const npm=resolve('.tools/node-v26.13.1-win-x64/node_modules/npm/bin/npm-cli.js');
const env={...process.env,PATH:join(root,'.tools/node-v26.13.1-win-x64')+';'+process.env.PATH,TEMP:resolve('.cache/m1/tmp'),TMP:resolve('.cache/m1/tmp'),NODE_COMPILE_CACHE:resolve('.cache/m1/node-compile'),NPM_CONFIG_CACHE:resolve('.cache/m1/npm'),NPM_CONFIG_USERCONFIG:resolve('.cache/m1/npm-user.npmrc'),NPM_CONFIG_GLOBALCONFIG:resolve('.cache/m1/npm-global.npmrc'),NPM_CONFIG_REGISTRY:'https://registry.npmjs.org/',NPM_CONFIG_IGNORE_SCRIPTS:'true',ELECTRON_CACHE:resolve('.cache/m1/electron'),PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:'1',PLAYWRIGHT_BROWSERS_PATH:resolve('.cache/m1/playwright')};
delete env.NODE_OPTIONS;delete env.NODE_PATH;delete env.NPM_TOKEN;delete env.NODE_AUTH_TOKEN;
const projects=process.argv.includes('--home-only')?['homes/windows']:['homes/windows','providers/lmstudio'];
const action=process.argv[2];if(!['resolve','audit','install'].includes(action))throw new Error('Use resolve, audit or install');
for(const project of projects){
 if(action==='install') { const audit=JSON.parse(readFileSync(join(evidence,project.replaceAll('/','-')+'-audit.json'),'utf8')); if(!audit.metadata||audit.metadata.vulnerabilities.high||audit.metadata.vulnerabilities.critical||audit.error)throw new Error('Installation blocked by unresolved advisory/review: '+project); }
 const args=action==='resolve'?['install','--package-lock-only','--ignore-scripts','--strict-peer-deps','--no-audit','--no-fund']:action==='install'?['ci','--ignore-scripts','--strict-peer-deps','--no-audit','--no-fund']:['audit','--json'];
 const started=new Date().toISOString();const result=spawnSync(node,[npm,...args],{cwd:resolve(project),env,windowsHide:true,encoding:'utf8',timeout:180000,maxBuffer:12*1024*1024});
 appendFileSync(join(evidence,'commands.jsonl'),JSON.stringify({action,project,executable:node,args:[npm,...args],started,ended:new Date().toISOString(),exitCode:result.status,error:result.error?.message,stdout:result.stdout,stderr:result.stderr})+'\n');
 if(action==='audit'){writeFileSync(join(evidence,project.replaceAll('/','-')+'-audit.json'),result.stdout??'');process.stdout.write(project+': audit exit '+result.status+'\n');if(result.error)process.exit(1);continue;}
 if(result.stdout)process.stdout.write(result.stdout);if(result.stderr)process.stderr.write(result.stderr);
 if(result.error||result.status!==0)process.exit(result.status??1);
 const lock=JSON.parse(readFileSync(resolve(project,'package-lock.json'),'utf8'));
 for(const [path,pkg]of Object.entries(lock.packages??{})){if(!path)continue;if(pkg.link||!pkg.resolved?.startsWith('https://registry.npmjs.org/')||!pkg.integrity?.startsWith('sha512-'))throw new Error('Unreviewed source/integrity at '+path);}
 process.stdout.write(project+': '+(Object.keys(lock.packages).length-1)+' resolved entries; official-registry SHA-512 only\n');
}
