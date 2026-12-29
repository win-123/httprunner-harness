export { downloadVerifiedNodeRuntimeArchive, installVerifiedNodeRuntime } from "./node-runtime-installer.mjs";
export { verifyManagedNodeExecutable } from "./node-runtime-verify.mjs";
export { extractNodeRuntimeExecutable } from "./node-runtime-archive.mjs";
export { validateNodeRuntimeManifest, verifySignedNodeRuntimeManifest, getNodeRuntimeArtifact, isSupportedAgentNodeVersion } from "./node-runtime.mjs";
export { PythonRuntimeManager, resolveManagedPythonPaths, createManagedPythonEnvironment } from "./python-runtime-installer.mjs";
export { PYTHON_RUNTIME_MANIFEST, validatePythonRuntimeManifest, getPythonRuntimeArtifact } from "./python-runtime.mjs";
export { BUILT_IN_RUNTIME_PUBLIC_KEY, BUILT_IN_RUNTIME_PUBLIC_KEYS, BUILT_IN_RUNTIME_MANIFEST_URL, BUILT_IN_NODE_RUNTIME_PUBLIC_KEY, BUILT_IN_NODE_RUNTIME_MANIFEST_URL } from "./trust-anchor.mjs";
import { BUILT_IN_RUNTIME_PUBLIC_KEY, BUILT_IN_RUNTIME_PUBLIC_KEYS } from "./trust-anchor.mjs";
import { captureProcessIdentityWithSidecar } from "./process-identity-sidecar.mjs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import { access, chmod, lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { fork, spawn } from "node:child_process";

const MAX_BYTES=1024*1024*1024;
const VERSION=/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const SHA=/^[a-f0-9]{64}$/i;
const MAX_REDIRECTS=5;
async function fetchHttpsWithRedirects(initialUrl,options,fetchImpl){
 let current=new URL(initialUrl);
 if(current.protocol!=="https:")throw new Error("HttpRunner runtime requests must use HTTPS.");
 for(let redirects=0;redirects<=MAX_REDIRECTS;redirects++){
  const response=await fetchImpl(current.href,{...options,redirect:"manual"});
  if(![301,302,303,307,308].includes(response.status))return response;
  const location=response.headers?.get?.("location");
  await response.body?.cancel?.().catch(()=>{});
  if(!location)throw new Error("HttpRunner runtime redirect is missing Location.");
  if(redirects===MAX_REDIRECTS)throw new Error("HttpRunner runtime request exceeded the redirect limit.");
  const next=new URL(location,current);
  if(next.protocol!=="https:")throw new Error("HttpRunner runtime redirects must remain on HTTPS.");
  if(next.username||next.password)throw new Error("HttpRunner runtime redirects must not contain credentials.");
  current=next;
 }
 throw new Error("HttpRunner runtime request exceeded the redirect limit.");
}

export async function renameWithRetry(source,destination,platform=process.platform,renameImpl=rename){
 let attempt=0;
 for(;;){
  try{return await renameImpl(source,destination);}
  catch(error){
   if(platform!=="win32"||!["EPERM","EBUSY"].includes(error.code)||attempt>=7)throw error;
   const delay=Math.min(800,50*2**attempt);
   attempt++;
   await new Promise(resolve=>setTimeout(resolve,delay));
  }
 }
}
export function platformKey(platform=process.platform,arch=process.arch){
 if(!["win32","darwin"].includes(platform)) throw new Error(`HttpRunner Harness supports Windows and macOS, not ${platform}.`);
 if(!["x64","arm64"].includes(arch)) throw new Error(`Unsupported CPU architecture: ${arch}.`);
 return `${platform}-${arch}`;
}
export function defaultAppDataDir(platform=process.platform,env=process.env,home=os.homedir()){
 if(platform==="win32") return path.win32.join(env.LOCALAPPDATA||path.win32.join(home,"AppData","Local"),"HttpRunner Harness");
 if(platform==="darwin") return path.posix.join(home,"Library","Application Support","HttpRunner Harness");
 return path.join(env.XDG_DATA_HOME||path.join(home,".local","share"),"HttpRunner Harness");
}
function decode(value,label){if(typeof value!=="string"||!value||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw new Error(`Invalid manifest ${label} encoding.`);const b=Buffer.from(value,"base64");if(b.toString("base64")!==value)throw new Error(`Malformed manifest ${label}.`);return b;}
export function validateManifest(m){
 if(!m||m.schemaVersion!==1||m.product!=="httprunner-harness"||m.engine!=="HttpRunner")throw new Error("Unsupported HttpRunner runtime manifest.");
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
 let supplied=publicKeyPem;
 if(typeof supplied==="string"&&supplied.trimStart().startsWith("[")){try{supplied=JSON.parse(supplied);}catch{throw new Error("Runtime public key list is invalid JSON.");}}
 const keys=(Array.isArray(supplied)?supplied:[supplied]).filter(key=>typeof key==="string"&&key.includes("BEGIN PUBLIC KEY"));
 if(keys.length===0)throw new Error("Runtime signing public key is not configured.");
 const payload=decode(envelope?.payload,"payload"),signature=decode(envelope?.signature,"signature");
 let verified=false;
 for(const key of keys){try{if(crypto.verify(null,payload,key,signature)){verified=true;break;}}catch{throw new Error("Runtime signing public key is invalid.");}}
 if(!verified)throw new Error("Runtime manifest signature verification failed.");
 let manifest;try{manifest=JSON.parse(payload.toString("utf8"));}catch{throw new Error("Signed runtime manifest contains invalid JSON.");}return validateManifest(manifest);
}
async function cleanupInterruptedStaging(runtimeRoot){
 const entries=await readdir(runtimeRoot,{withFileTypes:true});
 for(const entry of entries){
  if(!entry.name.startsWith(".staging-"))continue;
  // The installation lock is held by the caller, so no other installer can
  // still own a staging directory. rm does not follow symlinks.
  await rm(path.join(runtimeRoot,entry.name),{recursive:true,force:true});
 }
}
async function cleanupCommittedBackups(runtimeRoot,version){
 const entries=await readdir(runtimeRoot,{withFileTypes:true});
 const prefix=`.backup-${version}-`;
 // Any lease, including an unreadable or stale one, blocks backup deletion.
 // A later lease-aware cleanup can reclaim it once ownership is established.
 if(entries.some(entry=>entry.name.startsWith(`.lease-${version}-`)))return 0;
 let removed=0;
 for(const entry of entries){
  if(!entry.name.startsWith(prefix))continue;
  await rm(path.join(runtimeRoot,entry.name),{recursive:true,force:true});
  removed++;
 }
 return removed;
}
async function hasRuntimeLease(runtimeRoot,version,platform,processIdentityImpl){
 const entries=await readdir(runtimeRoot);
 const names=entries.filter(name=>name.startsWith(`.lease-${version}-`));
 for(const name of names){
  const leasePath=path.join(runtimeRoot,name);
  let record,info;
  try{info=await stat(leasePath);record=JSON.parse(await readFile(leasePath,"utf8"));}
  catch{return true;}
  if(record.state==="starting"||!Number.isSafeInteger(record.pid)||record.pid<1)return true;
  let ownerAlive=true;
  try{process.kill(record.pid,0);}catch(error){if(error.code==="ESRCH")ownerAlive=false;else return true;}
  if(ownerAlive){
   const identity=typeof record.processIdentity==="string"&&record.processIdentity
    ?await processIdentityImpl(record.pid,platform):null;
   if(!identity||identity===record.processIdentity)return true;
  }
  // A dead supervisor does not release a lease while its HttpRunner child lives.
  if(record.supervisor===true&&Number.isSafeInteger(record.childPid)&&record.childPid>0){
   try{process.kill(record.childPid,0);return true;}
   catch(error){if(error.code!=="ESRCH")return true;}
  }
  if(!await removeLeaseIfUnchanged(leasePath,info,record))return true;
 }
 return false;
}
async function restoreInterruptedBackup(runtimeRoot,installDir,manifest,artifact,target,spawnImpl,healthCheckTimeoutMs,terminationGraceMs,platform,renameImpl){
 try{await access(installDir);return false;}catch(error){if(error.code!=="ENOENT")throw error;}
 const version=manifest.version;
 const names=(await readdir(runtimeRoot,{withFileTypes:true}))
  .filter(entry=>entry.isDirectory()&&entry.name.startsWith(`.backup-${version}-`))
  .map(entry=>entry.name);
 const candidates=await Promise.all(names.map(async name=>({name,mtime:(await stat(path.join(runtimeRoot,name))).mtimeMs})));
 candidates.sort((a,b)=>b.mtime-a.mtime);
 for(const candidate of candidates){
  const backup=path.join(runtimeRoot,candidate.name);
  try{
   const backupInfo=await lstat(backup);
   const metaPath=path.join(backup,"runtime.json");
   const metaInfo=await lstat(metaPath);
   const executable=path.join(backup,artifact.fileName);
   const executableInfo=await lstat(executable);
   if(!backupInfo.isDirectory()||backupInfo.isSymbolicLink()||
      !metaInfo.isFile()||metaInfo.isSymbolicLink()||
      !executableInfo.isFile()||executableInfo.isSymbolicLink())continue;
   const meta=JSON.parse(await readFile(metaPath,"utf8"));
   if(meta.product!=="httprunner-harness"||meta.engine!=="HttpRunner"||meta.version!==version||
      meta.sourceCommit!==manifest.sourceCommit||meta.target!==target||meta.sha256!==artifact.sha256)continue;
   if((await digest(executable)).toLowerCase()!==artifact.sha256.toLowerCase())continue;
   await health(executable,version,spawnImpl,backup,healthCheckTimeoutMs,terminationGraceMs);
   await renameWithRetry(backup,installDir,platform,renameImpl);
   return true;
  }catch(error){
   if(error.code==="ENOENT"||error.code==="EEXIST")continue;
   // An invalid or unhealthy backup must never be promoted to the active runtime.
   continue;
  }
 }
 return false;
}
async function acquireInstallLock(lockPath,platform,processIdentityImpl,waitMs=150000){
 const deadline=Date.now()+waitMs;
 for(;;){
  let handle;
  try{handle=await open(lockPath,"wx",0o600);}
  catch(error){
   if(error.code!=="EEXIST")throw error;
   let owner,info;
   try{info=await stat(lockPath);owner=JSON.parse(await readFile(lockPath,"utf8"));}
   catch(readError){if(readError.code==="ENOENT")continue;throw new Error("HttpRunner runtime installation lock is unreadable; preserving it for safety.");}
   if(!Number.isSafeInteger(owner.pid)||owner.pid<1)throw new Error("HttpRunner runtime installation lock has an invalid owner; preserving it for safety.");
   let alive=true;
   try{process.kill(owner.pid,0);}catch(signalError){alive=signalError.code!=="ESRCH";}
   if(alive){
    const identity=typeof owner.processIdentity==="string"&&owner.processIdentity?await processIdentityImpl(owner.pid,platform):null;
    if(!identity||identity===owner.processIdentity){
     const remaining=deadline-Date.now();
     if(remaining<=0)throw new Error("Timed out waiting for another HttpRunner runtime installation to finish.");
     await new Promise(resolve=>setTimeout(resolve,Math.min(100,remaining)));
     continue;
    }
   }
   const latest=await stat(lockPath).catch(()=>null);
   if(!latest||latest.dev!==info.dev||latest.ino!==info.ino)continue;
   let latestOwner;
   try{latestOwner=JSON.parse(await readFile(lockPath,"utf8"));}catch{continue;}
   if(latestOwner.pid!==owner.pid||latestOwner.processIdentity!==owner.processIdentity)continue;
   await rm(lockPath,{force:true});
   continue;
  }
  try{
   const processIdentity=await processIdentityImpl(process.pid,platform);
   await handle.writeFile(JSON.stringify({pid:process.pid,processIdentity,startedAt:new Date().toISOString()}));
  }catch(error){await handle.close().catch(()=>{});throw error;}
  return handle;
 }
}

async function removeLeaseIfUnchanged(leasePath,observedInfo,observedRecord){
 const latestInfo=await stat(leasePath).catch(()=>null);
 if(!latestInfo||latestInfo.dev!==observedInfo.dev||latestInfo.ino!==observedInfo.ino)return false;
 let latestRecord;
 try{latestRecord=JSON.parse(await readFile(leasePath,"utf8"));}catch{return false;}
 // Reclaim only the exact lease record we inspected. This narrows replacement
 // races; Node does not expose an atomic compare-and-unlink filesystem primitive.
 for(const key of ["pid","parentPid","ownerIdentity","processIdentity","state","version","startedAt"])
  if(latestRecord[key]!==observedRecord[key])return false;
 await rm(leasePath,{force:true});
 return true;
}
export function compareRuntimeVersions(left,right){
 // Semantic version precedence: build metadata is ignored and a release
 // outranks every prerelease of the same core version.
 const parse=value=>{
  const normalized=String(value).replace(/^v(?=\d)/,"").split("+",1)[0];
  const dash=normalized.indexOf("-");
  const core=(dash<0?normalized:normalized.slice(0,dash)).split(".");
  const prerelease=dash<0?null:normalized.slice(dash+1).split(".");
  return {core,prerelease};
 };
 const a=parse(left),b=parse(right);
 for(let i=0;i<Math.max(a.core.length,b.core.length);i++){
  const x=a.core[i]??"0",y=b.core[i]??"0";
  if(x===y)continue;
  if(/^\d+$/.test(x)&&/^\d+$/.test(y)){
   const nx=BigInt(x),ny=BigInt(y);
   if(nx!==ny)return nx<ny?-1:1;
  }else{
   const order=x<y?-1:1;
   if(order)return order<0?-1:1;
  }
 }
 if(a.prerelease===null||b.prerelease===null){
  if(a.prerelease===b.prerelease)return 0;
  return a.prerelease===null?1:-1;
 }
 for(let i=0;i<Math.max(a.prerelease.length,b.prerelease.length);i++){
  if(a.prerelease[i]===undefined)return -1;
  if(b.prerelease[i]===undefined)return 1;
  const x=a.prerelease[i],y=b.prerelease[i];
  if(x===y)continue;
  const xn=/^\d+$/.test(x),yn=/^\d+$/.test(y);
  if(xn&&yn){const nx=BigInt(x),ny=BigInt(y);if(nx!==ny)return nx<ny?-1:1;continue;}
  if(xn!==yn)return xn?-1:1;
  const order=x<y?-1:1;
  if(order)return order<0?-1:1;
 }
 return 0;
}
async function terminateSpawnedChild(child,graceMs,platform){
 if(!child)return;
 const alreadyExited=child.exitCode!==null&&child.exitCode!==undefined||child.signalCode!==null&&child.signalCode!==undefined;
 if(alreadyExited)return;
 const closed=new Promise(resolve=>child.once("close",()=>resolve(true)));
 const wait=async()=>{let timer;const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),graceMs);});const result=await Promise.race([closed,timeout]);clearTimeout(timer);return result;};
 // Windows maps SIGTERM and SIGKILL to the same abrupt termination. Give the child
 // a grace window to finish on its own before using the first forceful termination.
 if(platform==="win32"&&await wait())return;
 // On macOS, SIGTERM is catchable and gives the child a graceful shutdown opportunity.
 try{child.kill("SIGTERM");}catch{}
 if(await wait())return;
 try{child.kill("SIGKILL");}catch{}
 if(!await wait())throw new Error("HttpRunner process could not be confirmed stopped after lease persistence failed.");
}
export function resolveProcessIdentityHelperPath(platform=process.platform,resourcesPath=process.resourcesPath){
 if(platform!=="win32"&&platform!=="darwin")return null;
 if(typeof resourcesPath!=="string"||!path.isAbsolute(resourcesPath))return null;
 const executable=platform==="win32"?"process-identity-helper.exe":"process-identity-helper";
 return path.join(resourcesPath,"process-identity-helper",executable);
}
export async function getProcessIdentity(pid,platform=process.platform,{helperPath=resolveProcessIdentityHelperPath(platform),spawnImpl}={}){
 if(!Number.isSafeInteger(pid)||pid<1)return null;
 if(platform==="linux"){
  try{
   const statText=await readFile(`/proc/${pid}/stat`,"utf8");
   const close=statText.lastIndexOf(")");
   if(close<0)return null;
   const fields=statText.slice(close+1).trim().split(/\s+/);
   const startTicks=fields[19];
   return /^\d+$/.test(startTicks||"")?`linux-start:${startTicks}`:null;
  }catch{return null;}
 }
 if(platform!=="win32"&&platform!=="darwin")return null;
 if(typeof helperPath!=="string"||!path.isAbsolute(helperPath))return null;
 try{
  const result=await captureProcessIdentityWithSidecar({helperPath,pid,platform,...(spawnImpl?{spawnImpl}:{})});
  return result.status==="CAPTURED"?result.startIdentity:null;
 }catch{return null;}
}
async function cleanupOldVersions(runtimeRoot,currentVersion,platform,processIdentityImpl){
 const entries=await readdir(runtimeRoot,{withFileTypes:true});
 const versions=[];
 for(const entry of entries){
  if(!entry.isDirectory()||!VERSION.test(entry.name))continue;
  const dir=path.join(runtimeRoot,entry.name);
  versions.push({version:entry.name,dir,mtime:(await stat(dir)).mtimeMs});
 }
 versions.sort((a,b)=>compareRuntimeVersions(b.version,a.version)||b.mtime-a.mtime);
 const keep=new Set([currentVersion,...versions.filter(item=>item.version!==currentVersion).slice(0,1).map(item=>item.version)]);
 for(const item of versions){
  if(keep.has(item.version))continue;
  const prefix=`.lease-${item.version}-`;
  const leases=(await readdir(runtimeRoot)).filter(name=>name.startsWith(prefix));
  let active=false;
  for(const name of leases){
   const leasePath=path.join(runtimeRoot,name);
   let record,leaseInfo;
   try{leaseInfo=await stat(leasePath);record=JSON.parse(await readFile(leasePath,"utf8"));}catch{active=true;continue;}
   // A "starting" lease means the supervisor has not durably recorded its child PID.
   // If it dies in that narrow window, preserve the runtime rather than guess.
   if(record.state==="starting"){active=true;continue;}
   if(!Number.isSafeInteger(record.pid)||record.pid<1){active=true;continue;}
   let ownerAlive=true;
   try{process.kill(record.pid,0);}catch(error){if(error.code==="ESRCH")ownerAlive=false;else active=true;}
   if(ownerAlive){
    const identity=typeof record.processIdentity==="string"&&record.processIdentity
     ?await processIdentityImpl(record.pid,platform):null;
    // Missing identity is conservatively active; a mismatch means this PID was reused.
    if(!identity||identity===record.processIdentity)active=true;
   }
   // If the supervisor crashed, its HttpRunner child may still be alive. Keep the
   // runtime protected until that child is also confirmed gone.
   if(!active&&record.supervisor===true&&Number.isSafeInteger(record.childPid)&&record.childPid>0){
    try{process.kill(record.childPid,0);active=true;}
    catch(error){if(error.code!=="ESRCH")active=true;}
   }
   if(!active&&!await removeLeaseIfUnchanged(leasePath,leaseInfo,record))active=true;
  }
  if(!active)await rm(item.dir,{recursive:true,force:true});
 }
}
function digest(file){return new Promise((resolve,reject)=>{const h=crypto.createHash("sha256"),s=createReadStream(file);s.on("data",c=>h.update(c));s.on("error",reject);s.on("end",()=>resolve(h.digest("hex")));});}
function health(exe,version,spawnImpl,cwd,timeoutMs,terminationGraceMs){return new Promise((resolve,reject)=>{
 const p=spawnImpl(exe,["-v"],{cwd,shell:false,windowsHide:true,stdio:["ignore","pipe","pipe"]});
 let out="",done=false,timedOut=false,killTimer,finalTimer;
 const finish=(error)=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(killTimer);clearTimeout(finalTimer);error?reject(error):resolve(out.trim());};
 const timer=setTimeout(()=>{
  timedOut=true;
  try{p.kill("SIGTERM");}catch{}
  killTimer=setTimeout(()=>{
   if(done)return;
   try{p.kill("SIGKILL");}catch{}
   if(!done)finalTimer=setTimeout(()=>finish(new Error("HttpRunner runtime health check timed out and the process did not exit after SIGKILL.")),terminationGraceMs);
  },terminationGraceMs);
 },timeoutMs);
 for(const stream of [p.stdout,p.stderr])stream?.on("data",chunk=>{out=(out+chunk.toString()).slice(-65536);});
 p.once("error",error=>finish(timedOut?new Error("HttpRunner runtime health check timed out: "+error.message):error));
 p.once("close",code=>{
  if(timedOut)return finish(new Error("HttpRunner runtime health check timed out; the process was terminated."));
  return code===0&&out.includes(version)?finish():finish(new Error("Bundled HttpRunner health check failed (exit "+code+"): "+out.trim()));
 });
});}
async function download(url,dest,a,fetchImpl,onProgress){const r=await fetchHttpsWithRedirects(url,{signal:AbortSignal.timeout(120000)},fetchImpl);if(!r.ok||!r.url||new URL(r.url).protocol!=="https:"||!r.body)throw new Error(`HttpRunner download failed (HTTP ${r.status}).`);const contentLength=r.headers.get("content-length");if(contentLength!==null){if(!/^[0-9]+$/.test(contentLength.trim()))throw new Error("HttpRunner download has an invalid content length.");const len=Number(contentLength);if(!Number.isSafeInteger(len)||len!==a.size)throw new Error("HttpRunner download length mismatch.");}let got=0;const meter=new Transform({transform(c,e,cb){got+=c.length;if(got>a.size)return cb(new Error("HttpRunner download exceeds manifest size."));onProgress({phase:"download",received:got,total:a.size,percent:Math.min(99,Math.floor(got/a.size*100))});cb(null,c);}});await pipeline(Readable.fromWeb(r.body),meter,createWriteStream(dest,{flags:"wx",mode:0o700}));if((await stat(dest)).size!==a.size||(await digest(dest)).toLowerCase()!==a.sha256.toLowerCase())throw new Error("HttpRunner artifact integrity verification failed.");onProgress({phase:"download",received:got,total:a.size,percent:100});}
export class HttpRunnerRuntimeManager{
 constructor({appDataDir=process.env.HTTPRUNNER_HARNESS_DATA_DIR||defaultAppDataDir(),manifestUrl,bundledRuntimeDir=process.env.HTTPRUNNER_BUNDLED_HTTPRUNNER_DIR,publicKeyPem=BUILT_IN_RUNTIME_PUBLIC_KEYS || BUILT_IN_RUNTIME_PUBLIC_KEY || process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEYS || process.env.HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY,fetchImpl=fetch,spawnImpl=spawn,platform=process.platform,arch=process.arch,healthCheckTimeoutMs=8000,terminationGraceMs=1000,onProgress=()=>{},writeFileImpl=writeFile,metadataWriteFileImpl=writeFile,processIdentityImpl=getProcessIdentity,installLockWaitMs=150000,renameImpl=rename}={}){if(!Number.isFinite(healthCheckTimeoutMs)||healthCheckTimeoutMs<1)throw new RangeError('healthCheckTimeoutMs must be a positive finite number.');if(!Number.isFinite(terminationGraceMs)||terminationGraceMs<1)throw new RangeError('terminationGraceMs must be a positive finite number.');this.healthCheckTimeoutMs=healthCheckTimeoutMs;if(!Number.isFinite(installLockWaitMs)||installLockWaitMs<1)throw new RangeError("installLockWaitMs must be a positive finite number.");this.installLockWaitMs=installLockWaitMs;this.terminationGraceMs=terminationGraceMs;this.writeFileImpl=writeFileImpl;this.metadataWriteFileImpl=metadataWriteFileImpl;this.processIdentityImpl=processIdentityImpl;this.renameImpl=renameImpl;this.appDataDir=path.resolve(appDataDir);this.manifestUrl=manifestUrl;this.bundledRuntimeDir=bundledRuntimeDir?path.resolve(bundledRuntimeDir):null;this.publicKeyPem=publicKeyPem;this.fetchImpl=fetchImpl;this.spawnImpl=spawnImpl;this.platform=platform;this.arch=arch;this.onProgress=progress=>{this.phase=progress.phase;this.progress=progress;onProgress(progress);};this.initialization=null;this.phase="idle";this.progress={phase:"idle",percent:0};this.lastError=null;this.result=null;}
 get runtimeRoot(){return path.join(this.appDataDir,"runtime","httprunner");}
 get pythonVenvPath(){return path.join(this.appDataDir,"runtime","python-venv");}
 async fetchManifest(){if(!this.manifestUrl||new URL(this.manifestUrl).protocol!=="https:")throw new Error("Signed HttpRunner runtime manifest URL is not configured.");const r=await fetchHttpsWithRedirects(this.manifestUrl,{signal:AbortSignal.timeout(30000),headers:{accept:"application/json"}},this.fetchImpl);if(!r.ok||!r.url||new URL(r.url).protocol!=="https:")throw new Error(`Runtime manifest request failed (HTTP ${r.status}).`);return verifySignedManifest(await r.json(),this.publicKeyPem);}
 getSnapshot(){return{available:this.phase==="ready",managed:true,phase:this.phase,progress:this.progress,version:this.result?.version||null,sourceCommit:this.result?.sourceCommit||null,message:this.lastError|| (this.phase==="ready"?"":this.phase==="idle"?"Runtime initialization has not started.":"HttpRunner runtime initialization is in progress.")};}
 async initialize(){if(this.initialization)return this.initialization;this.phase="checking";this.lastError=null;this.progress={phase:"checking",percent:0};this.initialization=this.#initialize().then(result=>{this.result=result;this.phase="ready";this.progress={phase:"ready",percent:100};return result;}).catch(e=>{this.phase="error";this.lastError=e.message;this.initialization=null;throw e;});return this.initialization;}
 async #initialize(){
  const target=platformKey(this.platform,this.arch);
  await mkdir(this.runtimeRoot,{recursive:true,mode:0o700});
  const lockPath=path.join(this.runtimeRoot,".install.lock");
  const lock=await acquireInstallLock(lockPath,this.platform,this.processIdentityImpl,this.installLockWaitMs);
  try{
   if(this.bundledRuntimeDir){
    const bundledExe=path.join(this.bundledRuntimeDir,this.platform==="win32"?"hrp.exe":"hrp");
    const metaPath=path.join(this.bundledRuntimeDir,"runtime.json");
    const [meta,exeInfo]=await Promise.all([
     readFile(metaPath,"utf8").then(JSON.parse),
     lstat(bundledExe),
    ]);
    if(exeInfo.isSymbolicLink()||!exeInfo.isFile())throw new Error("Bundled HttpRunner executable is missing or is not a regular file.");
    if(meta.product!=="httprunner-harness"||meta.engine!=="HttpRunner"||meta.target!==target||
       typeof meta.version!=="string"||!VERSION.test(meta.version)||
       typeof meta.sourceCommit!=="string"||! /^[a-f0-9]{40}$/i.test(meta.sourceCommit)||
       typeof meta.sha256!=="string"||!SHA.test(meta.sha256)||
       (await digest(bundledExe)).toLowerCase()!==meta.sha256.toLowerCase()){
     throw new Error("Bundled HttpRunner runtime metadata or SHA-256 verification failed.");
    }
    await health(bundledExe,meta.version,this.spawnImpl,this.bundledRuntimeDir,this.healthCheckTimeoutMs,this.terminationGraceMs);
    return{version:meta.version,sourceCommit:meta.sourceCommit,executable:bundledExe,installDir:this.bundledRuntimeDir,bundled:true};
   }
   // Development installs retain the signed online installer. Packaged builds
   // must set bundledRuntimeDir and never fall back to downloading the engine.
   this.phase="manifest";this.progress={phase:"manifest",percent:0};
   const m=await this.fetchManifest(),a=m.artifacts[target];
   if(!a)throw new Error(`No HttpRunner runtime published for ${target}.`);
   const dir=path.join(this.runtimeRoot,m.version),exe=path.join(dir,a.fileName);
   await restoreInterruptedBackup(this.runtimeRoot,dir,m,a,target,this.spawnImpl,this.healthCheckTimeoutMs,this.terminationGraceMs,this.platform,this.renameImpl);
   await cleanupInterruptedStaging(this.runtimeRoot);
   try{
    const dirInfo=await lstat(dir);
    const metaPath=path.join(dir,"runtime.json");
    const metaInfo=await lstat(metaPath);
    const exeInfo=await lstat(exe);
    if(dirInfo.isDirectory()&&!dirInfo.isSymbolicLink()&&metaInfo.isFile()&&!metaInfo.isSymbolicLink()&&
       exeInfo.isFile()&&!exeInfo.isSymbolicLink()){
     const meta=JSON.parse(await readFile(metaPath,"utf8"));
     if(meta.product==="httprunner-harness"&&meta.engine==="HttpRunner"&&meta.version===m.version&&meta.sourceCommit===m.sourceCommit&&meta.target===target&&meta.sha256===a.sha256&&(await digest(exe)).toLowerCase()===a.sha256.toLowerCase()){
      await health(exe,m.version,this.spawnImpl,dir,this.healthCheckTimeoutMs,this.terminationGraceMs);
      await cleanupCommittedBackups(this.runtimeRoot,m.version);
      return{version:m.version,sourceCommit:m.sourceCommit,executable:exe,installDir:dir};
     }
    }
   }catch(error){
    if(error.code!=="ENOENT"&&error.code!=="ENOTDIR")this.lastIntegrityError=error.message;
   }
   if(await hasRuntimeLease(this.runtimeRoot,m.version,this.platform,this.processIdentityImpl))
    throw new Error("The installed HttpRunner runtime failed integrity verification while a process lease exists; preserving the runtime until all users have exited.");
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
    await this.metadataWriteFileImpl(path.join(stage,"runtime.json"),JSON.stringify({product:"httprunner-harness",engine:"HttpRunner",version:m.version,sourceCommit:m.sourceCommit,target,sha256:a.sha256,installedAt:new Date().toISOString()},null,2),{mode:0o600});
    await health(staged,m.version,this.spawnImpl,stage,this.healthCheckTimeoutMs,this.terminationGraceMs);
    this.onProgress({phase:"installing",percent:100});
    try{await renameWithRetry(dir,backup,this.platform,this.renameImpl);backedUp=true;}
    catch(e){if(e.code!=="ENOENT")throw e;}
    try{await renameWithRetry(stage,dir,this.platform,this.renameImpl);}
    catch(e){if(backedUp)await renameWithRetry(backup,dir,this.platform,this.renameImpl);throw e;}
    if(backedUp)await rm(backup,{recursive:true,force:true}).catch(()=>{});
    return{version:m.version,sourceCommit:m.sourceCommit,executable:exe,installDir:dir};
   }catch(e){
    await rm(stage,{recursive:true,force:true});
    if(backedUp){try{await access(path.join(dir,"runtime.json"));}catch{await renameWithRetry(backup,dir,this.platform,this.renameImpl).catch(()=>{});}}
    throw e;
   }
  }finally{try{await rm(lockPath,{force:true});}finally{await lock.close();}}
 }
 async status(){try{const r=await this.initialize();return{available:true,managed:true,version:r.version,sourceCommit:r.sourceCommit,message:""};}catch(e){return{available:false,managed:true,message:e.message};}}
 async spawnHrp(args,options={},recoveryAttempt=0){
  if(!Array.isArray(args)||args.some(x=>typeof x!=="string"))throw new TypeError("HttpRunner arguments must be an array of strings.");
  const runtime=await this.initialize();
  const lockPath=path.join(this.runtimeRoot,".install.lock");
  const lock=await acquireInstallLock(lockPath,this.platform,this.processIdentityImpl,this.installLockWaitMs);
  let leasePath,child,retryInitialization=false;
  try{
   await cleanupOldVersions(this.runtimeRoot,runtime.version,this.platform,this.processIdentityImpl);
   try{await access(runtime.executable);}
   catch(error){
    if(!["ENOENT","ENOTDIR"].includes(error.code))throw error;
    if(recoveryAttempt>=1)throw new Error("The managed HttpRunner runtime changed during process startup and remained unavailable after one recovery attempt.");
    // Another application instance may have upgraded and reclaimed this cached
    // version between initialize() and acquiring the process-start lock. Invalidate
    // the stale snapshot only after observing the missing executable under the lock.
    this.initialization=null;this.result=null;this.phase="idle";this.lastError=null;
    retryInitialization=true;
   }
   if(!retryInitialization){
   if(this.spawnImpl===spawn){
    const supervisorDir=path.join(this.appDataDir,"runtime");
    await mkdir(supervisorDir,{recursive:true,mode:0o700});
    const supervisorPath=path.join(supervisorDir,"process-supervisor.mjs");
    const supervisorSource=await readFile(new URL("./process-supervisor.mjs",import.meta.url),"utf8");
    await writeFile(supervisorPath,supervisorSource,{mode:0o600});
    child=fork(supervisorPath,[],{execPath:process.execPath,env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},windowsHide:true,execArgv:[],stdio:["pipe","pipe","pipe","ipc"]});
    const ownerIdentity=await this.processIdentityImpl(child.pid,this.platform);
    leasePath=path.join(this.runtimeRoot,`.lease-${runtime.version}-${child.pid}-${crypto.randomUUID()}`);
    await this.writeFileImpl(leasePath,JSON.stringify({pid:child.pid,parentPid:process.pid,ownerIdentity,processIdentity:ownerIdentity,state:"starting",supervisor:true,version:runtime.version,startedAt:new Date().toISOString()}),{flag:"wx",mode:0o600});
    let released=false;
    const release=()=>{if(released)return;released=true;void rm(leasePath,{force:true}).catch(()=>{});};
    child.once("close",release);
    child.once("error",()=>{if(!Number.isSafeInteger(child.pid)||child.pid<1)release();});
    const terminateSupervisor=child.kill.bind(child);
    child.kill=(signal="SIGTERM")=>{
     try{child.send({type:"shutdown",reason:"parent-requested-stop",force:signal==="SIGKILL"});return true;}
     catch{return terminateSupervisor(signal);}
    };
    await new Promise((resolve,reject)=>{
     let settled=false;
     const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);child.off("message",onMessage);child.off("close",onClose);error?reject(error):resolve();};
     const timer=setTimeout(()=>finish(new Error("HttpRunner process supervisor did not become ready.")),10000);
     const onMessage=message=>{
      if(message?.type==="started"&&Number.isSafeInteger(message.pid)&&message.pid>0)finish();
      else if(message?.type==="error")finish(new Error(message.message||"HttpRunner process supervisor failed."));
      else if(message?.type==="exit"&&!settled)finish(new Error("HttpRunner exited before supervisor startup completed."));
     };
     const onClose=(code,signal)=>finish(new Error("HttpRunner process supervisor exited during startup (code "+code+", signal "+signal+")."));
     child.on("message",onMessage);child.once("close",onClose);
     child.send({type:"start",executable:runtime.executable,args,cwd:options.cwd||runtime.installDir,env:{...process.env,NO_COLOR:"1",...(options.env||{})},leasePath,processTreeGuardPath:this.platform==="win32"&&typeof process.resourcesPath==="string"?path.join(process.resourcesPath,"process-identity-helper","process-identity-helper.exe"):null});
    });
   }else{
    leasePath=path.join(this.runtimeRoot,`.lease-${runtime.version}-${process.pid}-${crypto.randomUUID()}`);
    const ownerIdentity=await this.processIdentityImpl(process.pid,this.platform);
    await this.writeFileImpl(leasePath,JSON.stringify({pid:process.pid,parentPid:process.pid,ownerIdentity,state:"starting",version:runtime.version,startedAt:new Date().toISOString()}),{flag:"wx",mode:0o600});
    child=this.spawnImpl(runtime.executable,args,{cwd:options.cwd||runtime.installDir,env:{...process.env,NO_COLOR:"1",...(options.env||{})},shell:false,windowsHide:true,stdio:options.stdio||["ignore","pipe","pipe"]});
    let released=false;
    const release=()=>{if(released)return;released=true;void rm(leasePath,{force:true}).catch(()=>{});};
    child.once("close",release);
    child.once("error",()=>{if(!Number.isSafeInteger(child.pid)||child.pid<1)release();});
    if(Number.isSafeInteger(child.pid)&&child.pid>0){
     const processIdentity=await this.processIdentityImpl(child.pid,this.platform);
     await this.writeFileImpl(leasePath,JSON.stringify({pid:child.pid,parentPid:process.pid,ownerIdentity,processIdentity,state:"running",version:runtime.version,startedAt:new Date().toISOString()}),{mode:0o600});
     if(released)await rm(leasePath,{force:true});
    }
   }
   }
  }catch(error){
   if(child){
    try{await terminateSpawnedChild(child,this.terminationGraceMs,this.platform);}
    catch(stopError){throw new AggregateError([error,stopError],"HttpRunner process lease persistence failed and process termination could not be confirmed.");}
   }
   if(leasePath)await rm(leasePath,{force:true});
   throw error;
  }finally{try{await rm(lockPath,{force:true});}finally{await lock.close();}}
  if(retryInitialization)return this.spawnHrp(args,options,recoveryAttempt+1);
  return child;
 }
}
export function createHttpRunnerRuntimeManager(options){return new HttpRunnerRuntimeManager(options);}

export { inspectProjectPythonRequirements, PROJECT_PYTHON_DEPENDENCY_LIMITS } from "./project-python-dependencies.mjs";
export { ProjectPythonEnvironmentManager } from "./project-python-environment.mjs";
