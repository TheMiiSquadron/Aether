import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, constants, existsSync, fsyncSync, closeSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { childPath, durableNew, sha256 } from "../persistence/paths.js";
import { conversationFault, isConversationId, type ConversationIdentity } from "./contracts.js";
import { CONVERSATION_SCHEMA_VERSION, inspectConversationSchema } from "./schema.js";
import { openBoundConversationDatabase } from "./store.js";

const filename="conversations.sqlite";
const maxSnapshotBytes=256*1024*1024;
function canonical(path:string):string{
 const full=resolve(path);
 for(let part=full;;part=dirname(part)){
  const st=lstatSync(part);
  if(!st.isDirectory()||st.isSymbolicLink()||realpathSync(part).toLowerCase()!==part.toLowerCase())conversationFault("INVALID_REQUEST");
  if(dirname(part)===part)break;
 }
 return full;
}
function regular(path:string,limit:number,links=1){
 const st=lstatSync(path);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink<1||st.nlink>links||st.size>limit)conversationFault("RECOVERY_REQUIRED");
 return st;
}
function digestFile(path:string):string {
 const {size}=regular(path,maxSnapshotBytes);
 const fd=openSync(path,"r");
 const buffer=Buffer.alloc(1024*1024),hash=createHash("sha256");
 try {
  let total=0,n:number;
  while((n=readSync(fd,buffer,0,buffer.length,null))!==0){total+=n;if(total>size)conversationFault("RECOVERY_REQUIRED");hash.update(buffer.subarray(0,n));}
  if(total!==size)conversationFault("RECOVERY_REQUIRED");
  return hash.digest("hex");
 } finally { buffer.fill(0);closeSync(fd); }
}
function flush(path:string){const fd=openSync(path,"r+");try{fsyncSync(fd);}finally{closeSync(fd);}}
function structure(root:string,name:"backup"|"review"):string{
 const snapshots=childPath(canonical(root),"snapshots");
 if(!existsSync(snapshots))mkdirSync(snapshots);
 canonical(snapshots);
 const result=childPath(snapshots,name==="backup"?"conversation-backups":"conversation-review");
 if(!existsSync(result))mkdirSync(result);
 return canonical(result);
}
function activeDatabase(root:string):string{
 const data=canonical(join(canonical(root),"data"));
 for(const suffix of ["-wal","-shm","-journal"]){
  const path=childPath(data,filename+suffix);
  try{regular(path,maxSnapshotBytes);}catch(e){
   if(!(e&&typeof e==="object"&&"code" in e&&e.code==="ENOENT"))throw e;
  }
 }
 return childPath(data,filename);
}
export interface ConversationDatabaseProof {
 version:number;
 running:number;
 tables:Record<string,string>;
}
function inspectFile(file:string,identity:ConversationIdentity,nativeBinding:string):ConversationDatabaseProof{
 regular(file,maxSnapshotBytes);
 const db=new Database(file,{readonly:true,fileMustExist:true,timeout:1000,nativeBinding});
 try{
  const result=inspectConversationSchema(db,identity);
  const tables:Record<string,string>={};
  for(const table of result.tables){
   const columns=(db.pragma("table_info("+table+")") as {cid:number}[]).map(c=>c.cid+1);
   const hash=createHash("sha256");
   for(const row of db.prepare("SELECT * FROM "+table+" ORDER BY "+columns.join(",")).iterate())hash.update(JSON.stringify(row)+"\n");
   tables[table]=hash.digest("hex");
  }
  const running=result.version<2?0:(db.prepare("SELECT COUNT(*) AS n FROM generation_runs WHERE state IN ('queued','running','cancel-requested')").get() as {n:number}).n;
  return {version:result.version,running,tables};
 }finally{db.close();}
}
export function inspectManagedConversation(root:string,identity:ConversationIdentity,nativeBinding:string):ConversationDatabaseProof|null{
 const active=activeDatabase(root);
 try { lstatSync(active); } catch(e) {
  if(e&&typeof e==="object"&&"code" in e&&e.code==="ENOENT")return null;
  throw e;
 }
 return inspectFile(active,identity,nativeBinding);
}
export function migrateManagedConversation(root:string,identity:ConversationIdentity,nativeBinding:string){
 const prior=inspectManagedConversation(root,identity,nativeBinding);
 if(prior?.running)conversationFault("RECOVERY_REQUIRED");
 openBoundConversationDatabase(dirname(activeDatabase(root)),identity,nativeBinding).close();
 const after=inspectManagedConversation(root,identity,nativeBinding);
 if(!after||after.version!==CONVERSATION_SCHEMA_VERSION)conversationFault("RECOVERY_REQUIRED");
 for(const [table,digest] of Object.entries(prior?.tables??{}))if(after.tables[table]!==digest)conversationFault("RECOVERY_REQUIRED");
 return after;
}

interface Manifest { version:1;kind:"backup"|"review";id:string;sourceId:string|null;installationId:string;
 schema:number;database:{size:number;sha256:string};activation:"restricted" }
function manifest(file:string,id:string,kind:Manifest["kind"],sourceId:string|null,installationId:string,schema:number):Manifest{
 return {version:1,kind,id,sourceId,installationId,schema,database:{size:regular(file,maxSnapshotBytes).size,sha256:digestFile(file)},activation:"restricted"};
}
function publication(folder:string,id:string){
 if(!isConversationId(id))conversationFault("INVALID_REQUEST");
 return {object:childPath(folder,id+".object"),pending:join(folder,id+".commit.tmp"),commit:join(folder,id+".commit.json")};
}
function createObject(folder:string,id:string):string{
 if(readdirSync(folder).length>=48)conversationFault("CONFLICT");
 const {object}=publication(folder,id);
 mkdirSync(object);
 return object;
}
function publish(folder:string,value:Manifest):void{
 const paths=publication(folder,value.id);
 const text=JSON.stringify(value);
 durableNew(childPath(paths.object,"manifest.json"),text);
 const record=JSON.stringify({version:1,id:value.id,kind:value.kind,activation:"restricted",manifestSha256:sha256(text)});
 durableNew(paths.pending,record);
 if(digestFile(childPath(paths.object,filename))!==value.database.sha256)conversationFault("RECOVERY_REQUIRED");
 linkSync(paths.pending,paths.commit);
 try{unlinkSync(paths.pending);}catch{/* The published record remains visible and verifiable. */}
}
function openPublished(folder:string,id:string,kind:Manifest["kind"],identity:ConversationIdentity,nativeBinding:string){
 const paths=publication(folder,id);
 const st=regular(paths.commit,4096,2);
 if(st.nlink===2){
  const pending=regular(paths.pending,4096,2);
  if(st.ino!==pending.ino||st.dev!==pending.dev)conversationFault("RECOVERY_REQUIRED");
 }
 const record=readFileSync(paths.commit,"utf8");
 canonical(paths.object);
 if(readdirSync(paths.object).sort().join(",")!==filename+",manifest.json")conversationFault("RECOVERY_REQUIRED");
 const manifestPath=childPath(paths.object,"manifest.json");
 regular(manifestPath,4096);
 const text=readFileSync(manifestPath,"utf8"), stored=JSON.parse(text) as Manifest;
 const file=childPath(paths.object,filename);
 if(stored.version!==1||stored.kind!==kind||stored.id!==id||stored.installationId!==identity.installationId||stored.activation!=="restricted"||
   record!==JSON.stringify({version:1,id,kind,activation:"restricted",manifestSha256:sha256(text)})||
   stored.database.size!==regular(file,maxSnapshotBytes).size||stored.database.sha256!==digestFile(file))conversationFault("RECOVERY_REQUIRED");
 const proof=inspectFile(file,identity,nativeBinding);
 if(proof.version!==stored.schema)conversationFault("RECOVERY_REQUIRED");
 return {stored,file,proof};
}
/** Managed data only. Call while the identified installation is quiescent. */
export async function snapshotManagedConversation(root:string,identity:ConversationIdentity,nativeBinding:string,id:string=randomUUID()):Promise<string>{
 const active=activeDatabase(root),prior=inspectManagedConversation(root,identity,nativeBinding);
 if(!prior)conversationFault("NOT_FOUND");
 const folder=structure(root,"backup"),object=createObject(folder,id),file=childPath(object,filename);
 const db=new Database(active,{readonly:true,fileMustExist:true,timeout:1000,nativeBinding});
 try{await db.backup(file);}finally{db.close();}
 const copied=new Database(file,{fileMustExist:true,nativeBinding});
 try{copied.pragma("journal_mode = DELETE");}finally{copied.close();}
 flush(file);
 const proof=inspectFile(file,identity,nativeBinding);
 if(JSON.stringify(prior)!==JSON.stringify(proof))conversationFault("RECOVERY_REQUIRED");
 publish(folder,manifest(file,id,"backup",null,identity.installationId,proof.version));
 openPublished(folder,id,"backup",identity,nativeBinding);
 return id;
}
/** Publish an inactive review copy. This function has no live restore destination. */
export function restoreManagedConversationForReview(root:string,id:string,identity:ConversationIdentity,nativeBinding:string):string{
 const source=openPublished(structure(root,"backup"),id,"backup",identity,nativeBinding);
 const folder=structure(root,"review"),reviewId=randomUUID(),object=createObject(folder,reviewId),file=childPath(object,filename);
 copyFileSync(source.file,file,constants.COPYFILE_EXCL);
 flush(file);
 if(digestFile(file)!==source.stored.database.sha256||JSON.stringify(inspectFile(file,identity,nativeBinding))!==JSON.stringify(source.proof))conversationFault("RECOVERY_REQUIRED");
 publish(folder,manifest(file,reviewId,"review",id,identity.installationId,source.proof.version));
 openPublished(folder,reviewId,"review",identity,nativeBinding);
 return reviewId;
}
export function inspectManagedConversationReview(root:string,id:string,identity:ConversationIdentity,nativeBinding:string){
 return openPublished(structure(root,"review"),id,"review",identity,nativeBinding).proof;
}
