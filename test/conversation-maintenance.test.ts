import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { openBoundConversationDatabase } from "../src/conversations/store.js";
import { inspectManagedConversation, inspectManagedConversationReview, migrateManagedConversation, restoreManagedConversationForReview, snapshotManagedConversation } from "../src/conversations/maintenance.js";

const native=resolve("node_modules/better-sqlite3/prebuilds/win32-x64.node");
function setup(){
 const root=mkdtempSync(resolve(".fixtures/m1-c-managed-"));
 const data=join(root,"data");
 mkdirSync(data);
 mkdirSync(join(root,"security"));
 const sentinel=join(root,"security","credential-sentinel");
 writeFileSync(sentinel,"Synthetic protected state");
 const binding={installationId:randomUUID(),ownerId:randomUUID(),assistantId:randomUUID()};
 const owner={installationId:binding.installationId,id:binding.ownerId,role:"user"} as const;
 const store=openBoundConversationDatabase(data,binding,native);
 const conversation=store.create(owner,"Synthetic managed conversation");
 store.acceptSend(owner,{conversationId:conversation.id,clientId:randomUUID(),idempotencyKey:randomUUID(),text:"First durable message"});
 store.saveDraft(owner,conversation.id,0,"Private synthetic draft");
 store.close();
 return {root,data,binding,owner,conversation,sentinel};
}

test("first managed migration creates an empty conversation store under the original installation binding",()=>{
 const root=mkdtempSync(resolve(".fixtures/m1-c-managed-"));
 mkdirSync(join(root,"data"));
 const binding={installationId:randomUUID(),ownerId:randomUUID(),assistantId:randomUUID()};
 assert.equal(inspectManagedConversation(root,binding,native),null);
 const proof=migrateManagedConversation(root,binding,native);
 assert.equal(proof.version,5);
 const store=openBoundConversationDatabase(join(root,"data"),binding,native);
 try{assert.deepEqual(store.list({installationId:binding.installationId,id:binding.ownerId,role:"user"},null,100),{items:[],next:null});}
 finally{store.close();}
 assert.equal(existsSync(join(root,"snapshots")),false);
});

test("managed SQLite backup and restricted review preserve identities, messages and private draft without restoring active data or security",async()=>{
 const {root,data,binding,owner,conversation,sentinel}=setup();
 const before=inspectManagedConversation(root,binding,native);
 const id=await snapshotManagedConversation(root,binding,native);
 const store=openBoundConversationDatabase(data,binding,native);
 store.saveDraft(owner,conversation.id,1,"Newer live private draft");
 store.close();
 const current=inspectManagedConversation(root,binding,native);
 const review=restoreManagedConversationForReview(root,id,binding,native);
 assert.deepEqual(inspectManagedConversationReview(root,review,binding,native),before);
 assert.notDeepEqual(current,before);
 assert.deepEqual(inspectManagedConversation(root,binding,native),current);
 assert.equal(readFileSync(sentinel,"utf8"),"Synthetic protected state");
 assert.deepEqual(readdirSync(join(root,"snapshots","conversation-review",review+".object")).sort(),["conversations.sqlite","manifest.json"]);
 assert.equal(existsSync(join(root,"snapshots","conversation-backups",id+".commit.json")),true);
});

test("managed review refuses wrong identity, unpublished objects and tampered inventory bytes",async()=>{
 const {root,binding}=setup();
 const id=await snapshotManagedConversation(root,binding,native);
 assert.throws(()=>restoreManagedConversationForReview(root,id,{...binding,ownerId:randomUUID()},native),{code:"DENIED"});
 const folder=join(root,"snapshots","conversation-backups");
 const uncommitted=randomUUID();
 mkdirSync(join(folder,uncommitted+".object"));
 copyFileSync(join(folder,id+".object","conversations.sqlite"),join(folder,uncommitted+".object","conversations.sqlite"));
 assert.throws(()=>restoreManagedConversationForReview(root,uncommitted,binding,native),{code:"ENOENT"});
 const database=join(folder,id+".object","conversations.sqlite");
 const bytes=readFileSync(database);
 bytes[bytes.length-1]!^=1;
 writeFileSync(database,bytes);
 assert.throws(()=>restoreManagedConversationForReview(root,id,binding,native),{code:"RECOVERY_REQUIRED"});
});

test("process exit at snapshot publication leaves only a committed record reviewable",()=>{
 const moduleUrl=new URL("../src/conversations/maintenance.js",import.meta.url).href;
 for(const committed of [false,true]){
  const {root,binding}=setup();
  const prior=inspectManagedConversation(root,binding,native);
  const id=randomUUID();
  const script=`const fs=require('node:fs');const link=fs.linkSync;
fs.linkSync=(a,b)=>{if(!b.endsWith('.commit.json'))return link(a,b);
if(${committed})link(a,b);process.exit(86);};
require('node:module').syncBuiltinESMExports();
(async()=>{const m=await import(${JSON.stringify(moduleUrl)});
await m.snapshotManagedConversation(${JSON.stringify(root)},${JSON.stringify(binding)},${JSON.stringify(native)},${JSON.stringify(id)});process.exit(87);})().catch(error=>{console.error(error);process.exit(1);});`;
  const child=spawnSync(process.execPath,["--input-type=commonjs","-"],{input:script,encoding:"utf8",timeout:8000});
  assert.equal(child.status,86,child.stderr||String(child.error));
  assert.deepEqual(inspectManagedConversation(root,binding,native),prior);
  if(committed){
   const review=restoreManagedConversationForReview(root,id,binding,native);
   assert.deepEqual(inspectManagedConversationReview(root,review,binding,native),prior);
  }else assert.throws(()=>restoreManagedConversationForReview(root,id,binding,native),{code:"ENOENT"});
 }
});
