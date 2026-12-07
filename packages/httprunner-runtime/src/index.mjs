import { BUILT_IN_RUNTIME_PUBLIC_KEY } from "./trust-anchor.mjs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import { access, chmod, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { spawn } from "node:child_process";

const MAX_BYTES=1024*1024*1024;
const VERSION=/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const SHA=/^[a-f0-9]{64}$/i;
export function platformKey(platform=process.platform,arch=process.arch){
 if(!["win32","darwin"].includes(platform)) throw new Error(`HttpRunner Harness supports Windows and macOS, not ${platform}.`);
 if(!["x64","arm64"].includes(arch)) throw new Error(`Unsupported CPU architecture: ${arch}.`);
 return `${platform}-${arch}`;
}
export function defaultAppDataDir(platform=process.platform,env=process.env,home=os.homedir()){
 if(platform==="win32") return path.win32.join(env.LOCALAPPDATA||path.win32.join(home,"AppData","Local"),"HttpRunner Harness");
 if(platform==="darwin") return path.join(home,"Library","Application Support","HttpRunner Harness");
 return path.join(env.XDG_DATA_HOME||path.join(home,".local","share"),"HttpRunner Harness");
}
function decode(value,label){if(typeof value!=="string"||!value||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw new Error(`Invalid manifest ${label} encoding.`);const b=Buffer.from(value,"base64");if(b.toString("base64")!==value)throw new Error(`Malformed manifest ${label}.`);return b;}
export function validateManifest(m){
 if(!m||m.schemaVersion!==1||m.product!=="httprunner-harness")throw new Error("Unsupported HttpRunner runtime manifest.");
 if(typeof m.version!=="string"||!VERSION.test(m.version))throw new Error("Invalid HttpRunner version.");
 if(typeof m.sourceCommit!=="string"||! /^[a-f0-9]{40}$/i.test(m.sourceCommit))throw new Error("Manifest must pin an exact upstream source commit.");
 if(!m.artifacts||typeof m.artifacts!=="object")throw new Error("Manifest has no artifacts.");
 for(const [target,a] of Object.entries(m.artifacts)){
  if(!/^(win32|darwin)-(x64|arm64)$/.test(target))throw new Error(`Unsupported target: ${target}`);
  if(!a||typeof a.url!=="string"||new URL(a.url).protocol!=="https:")throw new Error(`Artifact ${target} must use HTTPS.`);
  if(typeof a.sha256!=="string"||!SHA.test(a.sha256))throw new Error(`Artifact ${target} has invalid SHA-256.`);
  if(!Number.isSafeInteger(a.size)||a.size<1||a.size>MAX_BYTES)throw new Error(`Artifact ${target} has invalid size.`);
  if(a.fileName!==(target.startsWith("win32-")?"hrp.exe":"hrp"))throw new Error(`Artifact ${target} has invalid executable name.`);
 }
 return m;
}
export function verifySignedManifest(envelope,publicKeyPem){
 if(typeof publicKeyPem!=="string"||!publicKeyPem.includes("BEGIN PUBLIC KEY"))throw new Error("Runtime signing public key is not configured.");
 const payload=decode(envelope?.payload,"payload"),signature=decode(envelope?.signature,"signature");
 if(!crypto.verify(null,payload,publicKeyPem,signature))throw new Error("Runtime manifest signature verification failed.");
 let manifest;try{manifest=JSON.parse(payload.toString("utf8"));}catch{throw new Error("Signed runtime manifest contains invalid JSON.");}return validateManifest(manifest);
}
function digest(file){return new Promise((resolve,reject)=>{const h=crypto.createHash("sha256"),s=createReadStream(file);s.on("data",c=>h.update(c));s.on("error",reject);s.on("end",()=>resolve(h.digest("hex")));});}
function health(exe,version,spawnImpl,cwd){return new Promise((resolve,reject)=>{const p=spawnImpl(exe,["-v"],{cwd,shell:false,windowsHide:true,stdio:["ignore","pipe","pipe"]});let out="",done=false;const finish=(e)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(out.trim());};const timer=setTimeout(()=>{p.kill();finish(new Error("HttpRunner runtime health check timed out."));},8000);for(const s of [p.stdout,p.stderr])s.on("data",c=>{out=(out+c.toString()).slice(-65536);});p.once("error",finish);p.once("close",code=>code===0&&out.includes(version)?finish():finish(new Error(`Bundled HttpRunner health check failed (exit ${code}): ${out.trim()}`)));});}
async function installLockIsStale(lockPath){
 let info;
 try{info=await stat(lockPath);}catch(error){if(error.code==="ENOENT")return true;throw error;}
 let record;
 try{record=JSON.parse(await readFile(lockPath,"utf8"));}catch{return Date.now()-info.mtimeMs>10*60*1000;}
 if(Number.isSafeInteger(record?.pid)&&record.pid>0){
  try{process.kill(record.pid,0);return false;}
  catch(error){if(error.code==="ESRCH")return true;return false;}
 }
 return Date.now()-info.mtimeMs>10*60*1000;
}
async function acquireInstallLock(lockPath){
 try{return await open(lockPath,"wx",0o600);}
 catch(error){
  if(error.code!=="EEXIST")throw error;
  if(!await installLockIsStale(lockPath))throw new Error("HttpRunner runtime installation is already in progress.");
  const stalePath=`${lockPath}.stale-${process.pid}-${crypto.randomUUID()}`;
  try{await rename(lockPath,stalePath);}catch(renameError){if(renameError.code!=="ENOENT"&&renameError.code!=="EEXIST")throw renameError;}
  await rm(stalePath,{force:true});
  try{return await open(lockPath,"wx",0o600);}
  catch(retryError){
   if(retryError.code==="EEXIST")throw new Error("HttpRunner runtime installation is already in progress.");
   throw retryError;
  }
 }
}
async function pruneRuntimeVersions(runtimeRoot,currentVersion,keepPrevious=1){
 const entries=await readdir(runtimeRoot,{withFileTypes:true});
 const candidates=[];
 for(const entry of entries){
  if(!entry.isDirectory()||entry.name===currentVersion||!VERSION.test(entry.name))continue;
  try{
   const metadata=JSON.parse(await readFile(path.join(runtimeRoot,entry.name,"runtime.json"),"utf8"));
   if(metadata.product!=="httprunner-harness"||metadata.version!==entry.name||!Number.isFinite(Date.parse(metadata.installedAt)))continue;
   candidates.push({name:entry.name,installedAt:Date.parse(metadata.installedAt)});
  }catch{}
 }
 candidates.sort((a,b)=>b.installedAt-a.installedAt);
 for(const old of candidates.slice(keepPrevious))await rm(path.join(runtimeRoot,old.name),{recursive:true,force:true});
}
async function download(url,dest,a,fetchImpl,onProgress){const r=await fetchImpl(url,{redirect:"follow",signal:AbortSignal.timeout(120000)});if(!r.ok||!r.url||new URL(r.url).protocol!=="https:"||!r.body)throw new Error(`HttpRunner download failed (HTTP ${r.status}).`);const len=Number(r.headers.get("content-length")||0);if(len&&len!==a.size)throw new Error("HttpRunner download length mismatch.");let got=0;const meter=new Transform({transform(c,e,cb){got+=c.length;if(got>a.size)return cb(new Error("HttpRunner download exceeds manifest size."));onProgress({phase:"download",received:got,total:a.size,percent:Math.min(99,Math.floor(got/a.size*100))});cb(null,c);}});await pipeline(Readable.fromWeb(r.body),meter,createWriteStream(dest,{flags:"wx",mode:0o700}));if((await stat(dest)).size!==a.size||(await digest(dest)).toLowerCase()!==a.sha256.toLowerCase())throw new Error("HttpRunner artifact integrity verification failed.");onProgress({phase:"download",received:got,total:a.size,percent:100});}
export class HttpRunnerRuntimeManager{
 constructor({appDataDir=process.env.HTTPRUNNER_HARNESS_DATA_DIR||defaultAppDataDir(),manifestUrl,publicKeyPem=BUILT_IN_RUNTIME_PUBLIC_KEY || process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY,fetchImpl=fetch,spawnImpl=spawn,platform=process.platform,arch=process.arch,onProgress=()=>{},maxPreviousVersions=1}={}){this.maxPreviousVersions=Number.isSafeInteger(maxPreviousVersions)&&maxPreviousVersions>=0?Math.min(maxPreviousVersions,10):1;this.appDataDir=path.resolve(appDataDir);this.manifestUrl=manifestUrl;this.publicKeyPem=publicKeyPem;this.fetchImpl=fetchImpl;this.spawnImpl=spawnImpl;this.platform=platform;this.arch=arch;this.onProgress=progress=>{this.phase=progress.phase;this.progress=progress;onProgress(progress);};this.initialization=null;this.phase="idle";this.progress={phase:"idle",percent:0};this.lastError=null;this.result=null;}
 get runtimeRoot(){return path.join(this.appDataDir,"runtime","httprunner");}
 async fetchManifest(){if(!this.manifestUrl||new URL(this.manifestUrl).protocol!=="https:")throw new Error("Signed HttpRunner runtime manifest URL is not configured.");const r=await this.fetchImpl(this.manifestUrl,{redirect:"follow",signal:AbortSignal.timeout(30000),headers:{accept:"application/json"}});if(!r.ok||!r.url||new URL(r.url).protocol!=="https:")throw new Error(`Runtime manifest request failed (HTTP ${r.status}).`);return verifySignedManifest(await r.json(),this.publicKeyPem);}
 getSnapshot(){return{available:this.phase==="ready",managed:true,phase:this.phase,progress:this.progress,version:this.result?.version||null,sourceCommit:this.result?.sourceCommit||null,message:this.lastError|| (this.phase==="ready"?"":this.phase==="idle"?"Runtime initialization has not started.":"HttpRunner runtime initialization is in progress.")};}
 async initialize(){if(this.initialization)return this.initialization;this.phase="checking";this.lastError=null;this.progress={phase:"checking",percent:0};this.initialization=this.#initialize().then(result=>{this.result=result;this.phase="ready";this.progress={phase:"ready",percent:100};return result;}).catch(e=>{this.phase="error";this.lastError=e.message;this.initialization=null;throw e;});return this.initialization;}
 async #initialize(){
  this.phase="manifest";this.progress={phase:"manifest",percent:0};
  const target=platformKey(this.platform,this.arch),m=await this.fetchManifest(),a=m.artifacts[target];
  if(!a)throw new Error(`No HttpRunner runtime published for ${target}.`);
  await mkdir(this.runtimeRoot,{recursive:true,mode:0o700});
  const lockPath=path.join(this.runtimeRoot,".install.lock");
  const lock=await acquireInstallLock(lockPath);
  try{
   await lock.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString(),version:m.version}));
   const dir=path.join(this.runtimeRoot,m.version),exe=path.join(dir,a.fileName);
   try{
    const meta=JSON.parse(await readFile(path.join(dir,"runtime.json"),"utf8"));
    if(meta.version===m.version&&meta.sha256===a.sha256&&(await digest(exe)).toLowerCase()===a.sha256.toLowerCase()){
     await health(exe,m.version,this.spawnImpl,dir);
     return{version:m.version,sourceCommit:m.sourceCommit,executable:exe,installDir:dir};
    }
   }catch{}
   const stage=path.join(this.runtimeRoot,`.staging-${process.pid}-${crypto.randomUUID()}`);
   const backup=path.join(this.runtimeRoot,`.backup-${m.version}-${crypto.randomUUID()}`);
   let backedUp=false;
   try{
    await mkdir(stage,{recursive:false,mode:0o700});
    const staged=path.join(stage,a.fileName);
    this.phase="downloading";
    await download(a.url,staged,a,this.fetchImpl,this.onProgress);
    this.onProgress({phase:"verifying",percent:100});
    if(this.platform!=="win32")await chmod(staged,0o700);
    await writeFile(path.join(stage,"runtime.json"),JSON.stringify({product:"httprunner-harness",engine:"HttpRunner",version:m.version,sourceCommit:m.sourceCommit,target,sha256:a.sha256,installedAt:new Date().toISOString()},null,2),{mode:0o600});
    await health(staged,m.version,this.spawnImpl,stage);
    this.onProgress({phase:"installing",percent:100});
    try{await rename(dir,backup);backedUp=true;}
    catch(e){if(e.code!=="ENOENT")throw e;}
    try{await rename(stage,dir);}
    catch(e){if(backedUp)await rename(backup,dir);throw e;}
    if(backedUp)await rm(backup,{recursive:true,force:true}).catch(()=>{});
    await pruneRuntimeVersions(this.runtimeRoot,m.version,this.maxPreviousVersions).catch(()=>{});
    return{version:m.version,sourceCommit:m.sourceCommit,executable:exe,installDir:dir};
   }catch(e){
    await rm(stage,{recursive:true,force:true});
    if(backedUp){try{await access(path.join(dir,"runtime.json"));}catch{await rename(backup,dir).catch(()=>{});}}
    throw e;
   }
  }finally{await lock.close();await rm(lockPath,{force:true});}
 }
 async status(){try{const r=await this.initialize();return{available:true,managed:true,version:r.version,sourceCommit:r.sourceCommit,message:""};}catch(e){return{available:false,managed:true,message:e.message};}}
 async spawnHrp(args,options={}){if(!Array.isArray(args)||args.some(x=>typeof x!=="string"))throw new TypeError("HttpRunner arguments must be an array of strings.");const r=await this.initialize();return this.spawnImpl(r.executable,args,{cwd:options.cwd||r.installDir,env:{...process.env,NO_COLOR:"1",...(options.env||{})},shell:false,windowsHide:true,stdio:options.stdio||["ignore","pipe","pipe"]});}
}
export function createHttpRunnerRuntimeManager(options){return new HttpRunnerRuntimeManager(options);}
