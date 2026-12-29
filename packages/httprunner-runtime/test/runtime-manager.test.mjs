import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import {defaultAppDataDir,platformKey,validateManifest,verifySignedManifest,HttpRunnerRuntimeManager,getProcessIdentity,resolveProcessIdentityHelperPath,renameWithRetry} from "../src/index.mjs";
import { validatePublicKey } from "../../../scripts/runtime/embed-public-key.mjs";
const commit="47996ed22fb19dd911e382002cceb898a2897f06";
const artifact={url:"https://downloads.example.invalid/hrp",sha256:"a".repeat(64),size:1234,fileName:"hrp"};
test("packaged HttpRunner runtime initializes offline from bundled files without fetching a manifest",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-bundled-"));
 try{
  const runtimeDir=path.join(root,"resources","httprunner");
  await mkdir(runtimeDir,{recursive:true});
  const executable=path.join(runtimeDir,"hrp");
  await writeFile(executable,"bundled hrp executable",{mode:0o700});
  const sha256=crypto.createHash("sha256").update("bundled hrp executable").digest("hex");
  await writeFile(path.join(runtimeDir,"runtime.json"),JSON.stringify({
   product:"httprunner-harness",engine:"HttpRunner",version:"5.0.0",
   sourceCommit:commit,target:"darwin-arm64",sha256,
  }));
  let fetchCalls=0;
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,bundledRuntimeDir:runtimeDir,platform:"darwin",arch:"arm64",
   fetchImpl:async()=>{fetchCalls++;throw new Error("network must not be used");},
   spawnImpl:(command,args)=>{assert.equal(command,executable);assert.ok(args.includes("-v"));const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();setImmediate(()=>{child.stdout.end("hrp version 5.0.0");child.emit("close",0,null);});return child;},
  });
  const result=await manager.initialize();
  assert.equal(result.bundled,true);
  assert.equal(result.version,"5.0.0");
  assert.equal(result.executable,executable);
  assert.equal(fetchCalls,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("Windows ARM64 emulation validates the bundled x64 HttpRunner target",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-win-arm64-bundled-"));
 try{
  const runtimeDir=path.join(root,"resources","managed-httprunner","x64");
  await mkdir(runtimeDir,{recursive:true});
  const executable=path.join(runtimeDir,"hrp.exe");
  await writeFile(executable,"bundled x64 hrp executable",{mode:0o700});
  const sha256=crypto.createHash("sha256").update("bundled x64 hrp executable").digest("hex");
  await writeFile(path.join(runtimeDir,"runtime.json"),JSON.stringify({
   product:"httprunner-harness",engine:"HttpRunner",version:"5.0.0",
   sourceCommit:commit,target:"win32-x64",sha256,
  }));
  let fetchCalls=0;
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,bundledRuntimeDir:runtimeDir,platform:"win32",arch:"x64",
   fetchImpl:async()=>{fetchCalls++;throw new Error("network must not be used");},
   spawnImpl:(command,args)=>{assert.equal(command,executable);assert.ok(args.includes("-v"));const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();setImmediate(()=>{child.stdout.end("hrp version 5.0.0");child.emit("close",0,null);});return child;},
  });
  const result=await manager.initialize();
  assert.equal(result.bundled,true);
  assert.equal(result.version,"5.0.0");
  assert.equal(result.executable,executable);
  assert.equal(fetchCalls,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("retries transient Windows directory rename locks but does not retry permanent errors",async()=>{
 let attempts=0;
 const result=await renameWithRetry("stage","install","win32",async(source,destination)=>{
  attempts++;
  if(attempts<3){const error=new Error("file temporarily held by scanner");error.code="EPERM";throw error;}
  return [source,destination];
 });
 assert.deepEqual(result,["stage","install"]);
 assert.equal(attempts,3);
 let permanentAttempts=0;
 await assert.rejects(renameWithRetry("stage","install","win32",async()=>{permanentAttempts++;const error=new Error("missing source");error.code="ENOENT";throw error;}),{code:"ENOENT"});
 assert.equal(permanentAttempts,1);
});

test("Windows runtime installation retries a transient directory swap lock end to end",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-win-rename-retry-"));
 try{
  const fixture=runtimeFixture({target:"win32-x64"});
  let renameAttempts=0;
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"win32",arch:"x64",
   renameImpl:async(source,destination)=>{
    renameAttempts++;
    if(renameAttempts===1){const error=new Error("temporary Windows sharing violation");error.code="EPERM";throw error;}
    return rename(source,destination);
   },
  });
  const installed=await manager.initialize();
  assert.equal(installed.version,"5.0.0");
  assert.ok(renameAttempts>=2);
  assert.equal(await readFile(path.join(installed.installDir,"runtime.json"),"utf8").then(JSON.parse).then(x=>x.target),"win32-x64");
  assert.equal(manager.getSnapshot().phase,"ready");
 }finally{await rm(root,{recursive:true,force:true});}
});


test("resolves native process identity helpers only from the packaged resources directory",()=>{
 const resources="/opt/HttpRunner Harness/resources";
 assert.equal(resolveProcessIdentityHelperPath("darwin",resources),path.join(resources,"process-identity-helper","process-identity-helper"));
 assert.equal(resolveProcessIdentityHelperPath("win32",resources),path.join(resources,"process-identity-helper","process-identity-helper.exe"));
 assert.equal(resolveProcessIdentityHelperPath("linux",resources),null);
 assert.equal(resolveProcessIdentityHelperPath("darwin",null),null);
 assert.equal(resolveProcessIdentityHelperPath("darwin","relative/resources"),null);
});

test("captures Windows and macOS process identities through the native sidecar client",async()=>{
 for(const [platform,identity] of [
  ["win32","win-filetime:133700000000000000"],
  ["darwin","darwin-proc:1760000000:123456"],
 ]){
  let observed;
  const helperPath=path.join(path.sep,"trusted","resources",platform==="win32"?"process-identity-helper.exe":"process-identity-helper");
  const spawnImpl=(executable,args,options)=>{
   observed={executable,args,options};
   const child=new EventEmitter();
   child.stdin=new PassThrough();
   child.stdout=new PassThrough();
   child.kill=()=>{};
   child.stdin.on("finish",()=>{
    const request=JSON.parse(observed.stdinText);
    assert.equal(request.operation,"capture-process-identity");
    assert.equal(request.platform,platform);
    assert.equal(request.pid,4321);
    setImmediate(()=>{
     child.stdout.end(JSON.stringify({protocolVersion:1,status:"CAPTURED",startIdentity:identity}),()=>{
      child.emit("close",0,null);
     });
    });
   });
   const originalEnd=child.stdin.end.bind(child.stdin);
   child.stdin.end=data=>{observed.stdinText=data;originalEnd();return child.stdin;};
   return child;
  };
  assert.equal(await getProcessIdentity(4321,platform,{helperPath,spawnImpl}),identity);
  assert.equal(observed.executable,helperPath);
  assert.deepEqual(observed.args,[]);
  assert.equal(observed.options.shell,false);
  assert.deepEqual(observed.options.env,{});
 }
});


test("fails closed for DEAD, UNKNOWN, malformed, and cross-platform native identity responses",async()=>{
 const helperPath=path.join(path.sep,"trusted","resources","process-identity-helper");
 const responses=[
  {protocolVersion:1,status:"DEAD"},
  {protocolVersion:1,status:"UNKNOWN"},
  {protocolVersion:1,status:"CAPTURED",startIdentity:"darwin-proc:not-a-timestamp"},
  {protocolVersion:1,status:"CAPTURED",startIdentity:"win-filetime:123",unexpected:true},
  {protocolVersion:2,status:"CAPTURED",startIdentity:"darwin-proc:1760000000:123456"},
 ];
 for(const response of responses){
  const spawnImpl=()=>{
   const child=new EventEmitter();
   child.stdin=new PassThrough();
   child.stdout=new PassThrough();
   child.kill=()=>{};
   child.stdin.on("finish",()=>setImmediate(()=>{
    child.stdout.end(JSON.stringify(response),()=>child.emit("close",0,null));
   }));
   return child;
  };
  assert.equal(await getProcessIdentity(4321,"darwin",{helperPath,spawnImpl}),null,
   `unexpected identity accepted from response: ${JSON.stringify(response)}`);
 }
});

test("does not invent an identity when native helper capture is unavailable",async()=>{
 const helperPath=path.join(path.sep,"trusted","resources","process-identity-helper");
 assert.equal(await getProcessIdentity(4321,"darwin",{helperPath,spawnImpl:()=>{throw new Error("missing helper");}}),null);
 assert.equal(await getProcessIdentity(0,"darwin",{helperPath}),null);
 assert.equal(await getProcessIdentity(4321,"win32",{helperPath:"relative-helper"}),null);
});

test("maps Windows and macOS architectures and rejects unsupported targets",()=>{assert.equal(platformKey("darwin","arm64"),"darwin-arm64");assert.equal(platformKey("win32","x64"),"win32-x64");assert.throws(()=>platformKey("linux","x64"),/supports Windows and macOS/);assert.throws(()=>platformKey("darwin","ia32"),/Unsupported CPU/);});
test("uses app-private platform data directories",()=>{assert.equal(defaultAppDataDir("darwin",{},"/Users/demo"),"/Users/demo/Library/Application Support/HttpRunner Harness");assert.equal(defaultAppDataDir("win32",{LOCALAPPDATA:"C:\\Users\\demo\\AppData\\Local"},"x"),"C:\\Users\\demo\\AppData\\Local\\HttpRunner Harness");});
test("places the HttpRunner Python plugin venv inside the application data directory",()=>{
 const appDataDir=path.resolve("/private/app-data");
 const manager=new HttpRunnerRuntimeManager({appDataDir,platform:"darwin",arch:"arm64"});
 assert.equal(manager.pythonVenvPath,path.join(appDataDir,"runtime","python-venv"));
 assert.equal(manager.runtimeRoot,path.join(appDataDir,"runtime","httprunner"));
});
test("validates manifest identity, source pin, HTTPS and checksums",()=>{const m={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version:"5.0.0-dev",sourceCommit:commit,artifacts:{"darwin-arm64":artifact}};assert.equal(validateManifest(m),m);assert.throws(()=>validateManifest({...m,sourceCommit:"main"}),/exact upstream/);assert.throws(()=>validateManifest({...m,artifacts:{"darwin-arm64":{...artifact,url:"http://bad"}}}),/HTTPS/);});
test("rejects HTTPS downgrade after manifest and artifact redirects", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-https-redirect-"));
 try {
  const manifestFixture = runtimeFixture();
  const manifestFetch = async url => {
   const response = await manifestFixture.fetchImpl(url);
   return url.includes("manifest") ? { ...response, url: "http://downloads.example.invalid/redirected-manifest" } : response;
  };
  const manifestManager = new HttpRunnerRuntimeManager({
   appDataDir: path.join(root, "manifest"), manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: manifestFixture.publicKeyPem, fetchImpl: manifestFetch,
   spawnImpl: manifestFixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await assert.rejects(manifestManager.initialize(), /Runtime manifest request failed/);
  assert.equal(manifestFixture.downloads, 0, "an HTTP manifest redirect must stop before artifact download");

  const artifactFixture = runtimeFixture();
  const artifactFetch = async url => {
   const response = await artifactFixture.fetchImpl(url);
   return url.includes("manifest") ? response : { ...response, url: "http://downloads.example.invalid/redirected-hrp" };
  };
  const artifactManager = new HttpRunnerRuntimeManager({
   appDataDir: path.join(root, "artifact"), manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: artifactFixture.publicKeyPem, fetchImpl: artifactFetch,
   spawnImpl: artifactFixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await assert.rejects(artifactManager.initialize(), /HttpRunner download failed/);
  const runtimeRoot = path.join(root, "artifact", "runtime", "httprunner");
  assert.deepEqual((await readdir(runtimeRoot)).filter(name => name.startsWith(".staging-")), [],
   "an HTTP artifact redirect must not leave staged runtime bytes");
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

test("verifies Ed25519 signature before trusting manifest",()=>{const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");const m={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version:"5.0.0-dev",sourceCommit:commit,artifacts:{"darwin-arm64":artifact}};const payload=Buffer.from(JSON.stringify(m));const env={payload:payload.toString("base64"),signature:crypto.sign(null,payload,privateKey).toString("base64")};const pub=publicKey.export({type:"spki",format:"pem"});assert.equal(verifySignedManifest(env,pub).version,m.version);assert.throws(()=>verifySignedManifest({...env,payload:Buffer.from("{}").toString("base64")},pub),/signature/);});
test("defers host platform validation until runtime initialization",async()=>{const m=new HttpRunnerRuntimeManager({platform:"linux",arch:"x64"});await assert.rejects(m.initialize(),/supports Windows and macOS/);});

test("exposes runtime initialization state and resets it after failure", async () => {
 const manager = new HttpRunnerRuntimeManager({ platform: "linux", arch: "x64" });
 assert.equal(manager.getSnapshot().phase, "idle");
 await assert.rejects(manager.initialize(), /supports Windows and macOS/);
 assert.equal(manager.getSnapshot().phase, "error");
 assert.match(manager.getSnapshot().message, /supports Windows and macOS/);
});
test("accepts only Ed25519 public keys for build-time trust embedding", () => {
 const { publicKey } = crypto.generateKeyPairSync("ed25519");
 const pem = publicKey.export({ type: "spki", format: "pem" });
 assert.equal(validatePublicKey(pem), pem);
 assert.throws(() => validatePublicKey("not a PEM"), /Ed25519 public key PEM/);
 const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" });
 assert.throws(() => validatePublicKey(rsa), /must be Ed25519/);
});

function runtimeFixture({ corruptFirstDownload = false, executableScript = false, version = "5.0.0", healthVersion = version, target = "darwin-arm64" } = {}) {
 const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const bytes = Buffer.from(executableScript ? `#!/bin/sh\necho ${version}\n` : `#!/bin/sh\\necho ${version}\\n`);
 const artifactMeta = { url: "https://downloads.example.invalid/hrp", sha256: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.length, fileName: target.startsWith("win32-") ? "hrp.exe" : "hrp" };
 const manifest = { schemaVersion: 1, product: "httprunner-harness", engine: "HttpRunner", version, sourceCommit: commit, artifacts: { [target]: artifactMeta } };
 const payload = Buffer.from(JSON.stringify(manifest));
 const envelope = { payload: payload.toString("base64"), signature: crypto.sign(null, payload, privateKey).toString("base64") };
 let downloads = 0;
 const fetchImpl = async url => {
  if (url.includes("manifest")) return { ok: true, url, status: 200, json: async () => envelope };
  downloads++;
  const data = corruptFirstDownload && downloads === 1 ? Buffer.from("bad") : bytes;
  return { ok: true, url, status: 200, headers: { get: name => name === "content-length" ? String(data.length) : null }, body: Readable.toWeb(Readable.from([data])) };
 };
 const spawnImpl = () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => {};
  setImmediate(() => { child.stdout.write(healthVersion + "\\n"); child.stdout.end(); child.stderr.end(); child.emit("close", 0, null); });
  return child;
 };
 return { publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), fetchImpl, spawnImpl, get downloads() { return downloads; } };
}
test("installs atomically, reports progress, and reuses a verified runtime", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-"));
 try {
  const fixture = runtimeFixture(), phases = [];
  const options = { appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64", onProgress: p => phases.push(p.phase) };
  const first = new HttpRunnerRuntimeManager(options);
  const installed = await first.initialize();
  assert.equal(first.getSnapshot().phase, "ready");
  assert.equal(installed.version, "5.0.0");
  assert.ok(phases.includes("download"));
  assert.ok(phases.includes("verifying"));
  const second = new HttpRunnerRuntimeManager(options);
  assert.equal((await second.initialize()).executable, installed.executable);
  assert.equal(fixture.downloads, 1);
  assert.deepEqual((await readdir(path.join(root, "runtime", "httprunner"))).filter(x => x.startsWith(".staging-")), []);
 } finally { await rm(root, { recursive: true, force: true }); }
});
test("failed runtime upgrade preserves the previous version and a healthy upgrade retains rollback", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-upgrade-rollback-"));
 try {
  const firstFixture = runtimeFixture();
  const options = fixture => ({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  const previous = await new HttpRunnerRuntimeManager(options(firstFixture)).initialize();
  const previousBytes = await readFile(previous.executable);
  const previousMetadata = await readFile(path.join(previous.installDir, "runtime.json"), "utf8");

  const unhealthyFixture = runtimeFixture({ version: "5.1.0", healthVersion: "unexpected-version" });
  const unhealthyManager = new HttpRunnerRuntimeManager(options(unhealthyFixture));
  await assert.rejects(unhealthyManager.initialize(), /health check failed/);
  assert.deepEqual(await readFile(previous.executable), previousBytes,
   "a candidate that fails health validation must not replace the last known-good runtime");
  assert.equal(await readFile(path.join(previous.installDir, "runtime.json"), "utf8"), previousMetadata);
  let entries = await readdir(path.join(root, "runtime", "httprunner"));
  assert.equal(entries.some(name => name.startsWith(".staging-") || name === ".install.lock"), false);

  const healthyFixture = runtimeFixture({ version: "5.1.0" });
  const upgraded = await new HttpRunnerRuntimeManager(options(healthyFixture)).initialize();
  assert.equal(upgraded.version, "5.1.0");
  assert.deepEqual(await readFile(previous.executable), previousBytes,
   "installing a new version must leave the previous version directory immutable");
  entries = await readdir(path.join(root, "runtime", "httprunner"));
  assert.ok(entries.includes("5.0.0"), "the previous verified version remains available as a rollback candidate");
  assert.ok(entries.includes("5.1.0"));
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("removes abandoned staging directories while holding the install lock",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-orphan-staging-"));
 try{
  const fixture=runtimeFixture();
  const runtimeRoot=path.join(root,"runtime","httprunner");
  const abandoned=path.join(runtimeRoot,".staging-123-abandoned");
  await mkdir(abandoned,{recursive:true});
  await writeFile(path.join(abandoned,"partial.bin"),"incomplete");
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
  });
  await manager.initialize();
  await assert.rejects(lstat(abandoned),{code:"ENOENT"});
  assert.equal(fixture.downloads,1);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("defers backup cleanup while any runtime lease exists",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-backup-lease-guard-"));
 try{
  const fixture=runtimeFixture();
  const options={
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
  };
  const manager=new HttpRunnerRuntimeManager(options);
  await manager.initialize();
  const runtimeRoot=manager.runtimeRoot;
  const backup=path.join(runtimeRoot,".backup-5.0.0-interrupted");
  await mkdir(backup);
  await writeFile(path.join(backup,"retained.txt"),"may be in use");
  const lease=path.join(runtimeRoot,".lease-5.0.0-active");
  await writeFile(lease,JSON.stringify({state:"running"}));
  await new HttpRunnerRuntimeManager(options).initialize();
  assert.equal(await readFile(path.join(backup,"retained.txt"),"utf8"),"may be in use");
  await rm(lease);
  await new HttpRunnerRuntimeManager(options).initialize();
  await assert.rejects(lstat(backup),{code:"ENOENT"});
  assert.equal(fixture.downloads,1);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("rejects a symlinked installed executable and repairs it from the signed artifact",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-symlink-executable-"));
 try{
  const fixture=runtimeFixture();
  const options={
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
  };
  const manager=new HttpRunnerRuntimeManager(options);
  const installed=await manager.initialize();
  const outside=path.join(root,"outside-executable");
  await writeFile(outside,await readFile(installed.executable),{mode:0o700});
  await rm(installed.executable);
  await symlink(outside,installed.executable);
  const repaired=await new HttpRunnerRuntimeManager(options).initialize();
  const info=await lstat(repaired.executable);
  assert.equal(info.isSymbolicLink(),false);
  assert.equal(info.isFile(),true);
  assert.equal(fixture.downloads,2);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("reclaims a provably stale lease before repairing the current runtime",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-stale-current-lease-"));
 try{
  const fixture=runtimeFixture();
  const options={
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
   processIdentityImpl:async pid=>pid===process.pid?"current-process-start":null,
  };
  const installed=await new HttpRunnerRuntimeManager(options).initialize();
  const staleLease=path.join(path.dirname(installed.installDir),".lease-5.0.0-stale");
  await writeFile(staleLease,JSON.stringify({
   pid:process.pid,parentPid:123,processIdentity:"previous-process-start",
   state:"running",version:"5.0.0",startedAt:"old",
  }));
  await writeFile(installed.executable,"tampered executable",{mode:0o700});
  const repaired=await new HttpRunnerRuntimeManager(options).initialize();
  assert.equal(repaired.version,"5.0.0");
  await assert.rejects(lstat(staleLease),{code:"ENOENT"});
  assert.equal(fixture.downloads,2);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("rejects an installed runtime with matching bytes but incorrect provenance metadata", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-provenance-"));
 try {
  const fixture = runtimeFixture();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const installDir = path.join(runtimeRoot, "5.0.0");
  const bytes = Buffer.from("#!/bin/sh\\necho 5.0.0\\n");
  await mkdir(installDir, { recursive: true });
  await writeFile(path.join(installDir, "hrp"), bytes, { mode: 0o700 });
  await writeFile(path.join(installDir, "runtime.json"), JSON.stringify({
   product: "untrusted-product", engine: "HttpRunner", version: "5.0.0",
   sourceCommit: commit, target: "darwin-arm64",
   sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  }), { mode: 0o600 });
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.equal(fixture.downloads, 1);
  const metadata = JSON.parse(await readFile(path.join(installDir, "runtime.json"), "utf8"));
  assert.equal(metadata.product, "httprunner-harness");
  assert.equal(metadata.engine, "HttpRunner");
  assert.equal(metadata.sourceCommit, commit);
  assert.equal(metadata.target, "darwin-arm64");
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("cleans a failed staged download and permits a clean retry", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-retry-"));
 try {
  const fixture = runtimeFixture({ corruptFirstDownload: true });
  const manager = new HttpRunnerRuntimeManager({ appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64" });
  await assert.rejects(manager.initialize(), /length mismatch|integrity verification failed/);
  assert.equal(manager.getSnapshot().phase, "error");
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.deepEqual((await readdir(runtimeRoot)).filter(x => x.startsWith(".staging-") || x === ".install.lock"), []);
  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.equal(fixture.downloads, 2);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("recovers an installation lock left by a process that no longer exists", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-stale-lock-"));
 try {
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  await mkdir(runtimeRoot, { recursive: true });
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  const deadPid = child.pid;
  await new Promise((resolve, reject) => {
   child.once("error", reject);
   child.once("close", resolve);
  });
  await writeFile(
   path.join(runtimeRoot, ".install.lock"),
   JSON.stringify({ pid: deadPid, startedAt: "2020-01-01T00:00:00.000Z" }),
   { mode: 0o600 },
  );
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.equal(manager.getSnapshot().phase, "ready");
  await assert.rejects(readFile(path.join(runtimeRoot, ".install.lock")), { code: "ENOENT" });
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("restores the previous runtime after a process exits during directory swap", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-backup-recovery-"));
 try {
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const backup = path.join(runtimeRoot, ".backup-5.0.0-interrupted");
  await mkdir(backup, { recursive: true });
  const bytes = Buffer.from("#!/bin/sh\\necho 5.0.0\\n");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  await writeFile(path.join(backup, "hrp"), bytes, { mode: 0o700 });
  await writeFile(path.join(backup, "runtime.json"), JSON.stringify({
   product: "httprunner-harness", engine: "HttpRunner", version: "5.0.0",
   sourceCommit: commit, target: "darwin-arm64", sha256,
  }), { mode: 0o600 });
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.equal(installed.executable, path.join(runtimeRoot, "5.0.0", "hrp"));
  assert.equal(fixture.downloads, 0);
  await assert.rejects(readFile(backup), { code: "ENOENT" });
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects a corrupted interrupted backup and installs a verified runtime instead", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-corrupt-backup-"));
 try {
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const backup = path.join(runtimeRoot, ".backup-5.0.0-corrupted");
  await mkdir(backup, { recursive: true });
  const fixture = runtimeFixture();
  const expectedSha = crypto.createHash("sha256").update(Buffer.from("#!/bin/sh\\necho 5.0.0\\n")).digest("hex");
  await writeFile(path.join(backup, "hrp"), "tampered executable", { mode: 0o700 });
  await writeFile(path.join(backup, "runtime.json"), JSON.stringify({
   product: "httprunner-harness", engine: "HttpRunner", version: "5.0.0",
   sourceCommit: commit, target: "darwin-arm64", sha256: expectedSha,
  }), { mode: 0o600 });
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.equal(fixture.downloads, 1);
  assert.equal(manager.getSnapshot().phase, "ready");
  assert.equal(await readFile(path.join(backup, "hrp"), "utf8"), "tampered executable");
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("does not treat a reused PID as the owner of an old installation lock",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-reused-lock-pid-"));
 try{
  const runtimeRoot=path.join(root,"runtime","httprunner");
  await mkdir(runtimeRoot,{recursive:true});
  const lockPath=path.join(runtimeRoot,".install.lock");
  await writeFile(lockPath,JSON.stringify({
   pid:process.pid,processIdentity:"previous-process-start",
   startedAt:"2020-01-01T00:00:00.000Z",
  }),{mode:0o600});
  const fixture=runtimeFixture();
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
   processIdentityImpl:async()=> "current-process-start",
  });
  const result=await manager.initialize();
  assert.equal(result.version,"5.0.0");
  await assert.rejects(readFile(lockPath),{code:"ENOENT"});
 }finally{await rm(root,{recursive:true,force:true});}
});

test("preserves an unreadable installation lock instead of age-based deletion",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-malformed-lock-"));
 try{
  const runtimeRoot=path.join(root,"runtime","httprunner");
  await mkdir(runtimeRoot,{recursive:true});
  const lockPath=path.join(runtimeRoot,".install.lock");
  await writeFile(lockPath,"{partial", {mode:0o600});
  const old=new Date(Date.now()-120000);
  await utimes(lockPath,old,old);
  const fixture=runtimeFixture();
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
  });
  await assert.rejects(manager.initialize(),/unreadable; preserving it/);
  assert.equal(await readFile(lockPath,"utf8"),"{partial");
  assert.equal(fixture.downloads,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("does not reclaim an installation lock owned by a live process", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-live-lock-"));
 try {
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  await mkdir(runtimeRoot, { recursive: true });
  const lockPath = path.join(runtimeRoot, ".install.lock");
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64", installLockWaitMs: 20,
  });
  await assert.rejects(manager.initialize(), /Timed out waiting for another HttpRunner runtime installation/);
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).pid, process.pid);
  assert.equal(fixture.downloads, 0);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("retries initialization after a transient manifest network failure", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-manifest-retry-"));
 try {
  const fixture = runtimeFixture();
  const originalFetch = fixture.fetchImpl;
  let manifestAttempts = 0;
  const fetchImpl = async (url, options) => {
   if (url.includes("manifest") && ++manifestAttempts === 1) throw new Error("temporary network failure");
   return originalFetch(url, options);
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl, spawnImpl: fixture.spawnImpl,
   platform: "darwin", arch: "arm64",
  });
  await assert.rejects(manager.initialize(), /temporary network failure/);
  assert.equal(manager.getSnapshot().phase, "error");
  const status = await manager.status();
  assert.equal(status.available, true);
  assert.equal(status.version, "5.0.0");
  assert.equal(manifestAttempts, 2);
  assert.equal(fixture.downloads, 1);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("prunes old runtimes but preserves active leases and one rollback version", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-prune-"));
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await manager.initialize();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  for (const version of ["4.6.0", "4.7.0", "4.9.0", "4.10.0"]) await mkdir(path.join(runtimeRoot, version));
  const activeLease = path.join(runtimeRoot, `.lease-4.7.0-${process.pid}-active`);
  const staleLease = path.join(runtimeRoot, ".lease-4.6.0-99999999-stale");
  await writeFile(activeLease, JSON.stringify({ pid: process.pid, version: "4.7.0" }));
  await writeFile(staleLease, JSON.stringify({ pid: 99999999, version: "4.6.0" }));
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  manager.spawnImpl = () => child;
  await manager.spawnHrp(["run", "case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("5.0.0"), true);
  assert.equal((await readdir(runtimeRoot)).includes("4.10.0"), true);
  assert.equal((await readdir(runtimeRoot)).includes("4.9.0"), false);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"), true);
  assert.equal((await readdir(runtimeRoot)).includes("4.6.0"), false);
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(staleLease)), false);
  child.emit("close", 0, null);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("terminates an already spawned child if persisting its PID lease fails", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-lease-write-failure-"));
 try {
  const fixture = runtimeFixture();
  let writes = 0;
  let child;
  const writeFileImpl = async (...args) => {
   writes++;
   if (writes === 2) throw new Error("simulated lease PID write failure");
   return writeFile(...args);
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl,
   writeFileImpl, platform: "darwin", arch: "arm64", terminationGraceMs: 100,
  });
  await manager.initialize();
  manager.spawnImpl = () => {
   child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore" });
   return child;
  };
  await assert.rejects(manager.spawnHrp(["run", "case.yml"]), /simulated lease PID write failure/);
  assert.ok(child, "the process should have been created before lease persistence failed");
  assert.ok(child.exitCode !== null || child.signalCode !== null, "the spawned process must be stopped before its lease is removed");
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.equal((await readdir(runtimeRoot)).some(name => name.startsWith(".lease-")), false);
  assert.equal((await readdir(runtimeRoot)).includes(".install.lock"), false);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("releases a runtime lease when spawning HttpRunner throws synchronously", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-spawn-failure-"));
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await manager.initialize();
  manager.spawnImpl = () => { throw new Error("simulated process creation failure"); };
  await assert.rejects(manager.spawnHrp(["run", "case.yml"]), /simulated process creation failure/);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.equal((await readdir(runtimeRoot)).some(name => name.startsWith(".lease-")), false);
  assert.equal((await readdir(runtimeRoot)).includes(".install.lock"), false);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("releases a runtime lease when the child reports a spawn error without a PID", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-spawn-error-"));
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await manager.initialize();
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  manager.spawnImpl = () => child;
  await manager.spawnHrp(["run", "case.yml"]);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.equal((await readdir(runtimeRoot)).some(name => name.startsWith(".lease-")), true);
  child.emit("error", Object.assign(new Error("spawn failed"), { code: "ENOENT" }));
  for (let attempt = 0; attempt < 20 && (await readdir(runtimeRoot)).some(name => name.startsWith(".lease-")); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await readdir(runtimeRoot)).some(name => name.startsWith(".lease-")), false);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("holds a runtime lease for the full lifetime of a spawned HttpRunner process", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-process-lease-"));
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await manager.initialize();
  let child;
  manager.spawnImpl = () => {
   child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: ["ignore", "pipe", "pipe"] });
   return child;
  };
  const running = await manager.spawnHrp(["run", "case.yml"]);
  assert.equal(running, child);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const lease = (await readdir(runtimeRoot)).find(name => name.startsWith(".lease-5.0.0-"));
  assert.ok(lease, "a process lease must exist while hrp is running");
  assert.equal(JSON.parse(await readFile(path.join(runtimeRoot, lease), "utf8")).pid, child.pid);
  child.kill("SIGTERM");
  await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  for (let attempt = 0; attempt < 20 && (await readdir(runtimeRoot)).some(name => name.startsWith(".lease-5.0.0-")); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await readdir(runtimeRoot)).some(name => name.startsWith(".lease-5.0.0-")), false);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("keeps the cross-process install lock until installation work is complete", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-cross-process-lock-"));
 try {
  const firstFixture = runtimeFixture();
  const secondFixture = runtimeFixture({ version: "5.1.0" });
  let announceDownload;
  let releaseDownload;
  let secondManifestRequests = 0;
  const downloading = new Promise(resolve => { announceDownload = resolve; });
  const gate = new Promise(resolve => { releaseDownload = resolve; });
  const firstFetch = async (url, options) => {
   if (url.includes("hrp")) { announceDownload(); await gate; }
   return firstFixture.fetchImpl(url, options);
  };
  const secondFetch = async (url, options) => {
   if (url.includes("manifest")) secondManifestRequests++;
   return secondFixture.fetchImpl(url, options);
  };
  const makeManager = (fixture, fetchImpl) => new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl, spawnImpl: fixture.spawnImpl,
   platform: "darwin", arch: "arm64",
  });
  const first = makeManager(firstFixture, firstFetch);
  const second = makeManager(secondFixture, secondFetch);
  const firstInstall = first.initialize();
  await downloading;
  let secondSettled = false;
  const secondInstall = second.initialize().finally(() => { secondSettled = true; });
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(secondSettled, false, "a second app instance waits for the active installer");
  assert.equal(secondManifestRequests, 0,
   "a waiting manager must fetch its manifest after acquiring the lock, not reuse a stale pre-lock snapshot");
  releaseDownload();
  assert.equal((await firstInstall).version, "5.0.0");
  assert.equal((await secondInstall).version, "5.1.0",
   "the waiting manager must observe and install the newer signed release");
  assert.equal(secondFixture.downloads, 1);
  const versions = await readdir(path.join(root, "runtime", "httprunner"));
  assert.ok(versions.includes("5.0.0"), "the previous version remains available for rollback");
  assert.ok(versions.includes("5.1.0"));
  await assert.rejects(readFile(path.join(root, "runtime", "httprunner", ".install.lock")), { code: "ENOENT" });
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("coalesces concurrent first-start initialization into one runtime install", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-single-flight-"));
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  const [first, second, third] = await Promise.all([
   manager.initialize(), manager.initialize(), manager.initialize(),
  ]);
  assert.equal(first.executable, second.executable);
  assert.equal(second.executable, third.executable);
  assert.equal(fixture.downloads, 1);
  assert.equal(manager.getSnapshot().phase, "ready");
 } finally { await rm(root, { recursive: true, force: true }); }
});


test("waits for a timed-out runtime health-check process to exit after forced termination", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-health-timeout-"));
 try {
  const fixture = runtimeFixture();
  const signals = [];
  const spawnImpl = () => {
   const child = new EventEmitter();
   child.stdout = new PassThrough();
   child.stderr = new PassThrough();
   child.kill = signal => {
    signals.push(signal);
    if (signal === "SIGKILL") setImmediate(() => child.emit("close", null, signal));
    return true;
   };
   return child;
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl,
   platform: "darwin", arch: "arm64", healthCheckTimeoutMs: 15, terminationGraceMs: 15,
  });
  await assert.rejects(manager.initialize(), /health check timed out; the process was terminated/);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(manager.getSnapshot().phase, "error");
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.deepEqual((await readdir(runtimeRoot)).filter(name => name === ".install.lock" || name.startsWith(".staging-")), []);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("reports a health-check process that does not exit after SIGKILL", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-health-stuck-"));
 try {
  const fixture = runtimeFixture();
  const signals = [];
  const spawnImpl = () => {
   const child = new EventEmitter();
   child.stdout = new PassThrough();
   child.stderr = new PassThrough();
   child.kill = signal => { signals.push(signal); return true; };
   return child;
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl,
   platform: "darwin", arch: "arm64", healthCheckTimeoutMs: 10, terminationGraceMs: 10,
  });
  await assert.rejects(manager.initialize(), /did not exit after SIGKILL/);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(manager.getSnapshot().phase, "error");
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("sends SIGTERM immediately and escalates to SIGKILL when lease persistence fails", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-lease-termination-escalation-"));
 try {
  const fixture = runtimeFixture();
  const signals = [];
  let child;
  let writes = 0;
  const writeFileImpl = async (...args) => {
   if (++writes === 2) throw new Error("simulated lease PID write failure");
   return writeFile(...args);
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, writeFileImpl,
   platform: "darwin", arch: "arm64", terminationGraceMs: 30,
  });
  await manager.initialize();
  manager.spawnImpl = () => {
   child = new EventEmitter();
   child.pid = 12345;
   child.stdout = new PassThrough();
   child.stderr = new PassThrough();
   child.kill = signal => {
    signals.push(signal);
    if (signal === "SIGKILL") setImmediate(() => child.emit("close", null, signal));
    return true;
   };
   return child;
  };
  await assert.rejects(manager.spawnHrp(["run", "case.yml"]), /simulated lease PID write failure/);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.equal((await readdir(runtimeRoot)).some(name => name.startsWith(".lease-")), false);
  assert.equal((await readdir(runtimeRoot)).includes(".install.lock"), false);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("retains an ambiguous starting lease after its parent crashes", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-orphaned-start-lease-"));
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await manager.initialize();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const oldRuntime = path.join(runtimeRoot, "4.7.0");
  await mkdir(path.join(runtimeRoot, "4.10.0"));
  await mkdir(oldRuntime);
  const leasePath = path.join(runtimeRoot, ".lease-4.7.0-99999999-crashed-parent");
  await writeFile(leasePath, JSON.stringify({
   pid: 99999999, parentPid: 99999999, state: "starting",
   version: "4.7.0", startedAt: new Date().toISOString(),
  }));
  manager.spawnImpl = () => {
   const child = new EventEmitter();
   child.stdout = new PassThrough(); child.stderr = new PassThrough();
   return child;
  };
  await manager.spawnHrp(["run", "case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"), true,
   "an ambiguous lease must protect a runtime even after its parent PID disappears");
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(leasePath)), true,
   "the ambiguous lease must remain for conservative recovery");
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("preserves an older runtime lease across independent managers and reclaims it after child exit", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-live-child-lease-"));
 let child;
 try {
  const fixture = runtimeFixture();
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await manager.initialize();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const oldRuntime = path.join(runtimeRoot, "4.7.0");
  await mkdir(path.join(runtimeRoot, "4.10.0"));
  await mkdir(oldRuntime);
  child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore" });
  await new Promise((resolve, reject) => {
   child.once("spawn", resolve);
   child.once("error", reject);
  });
  const leasePath = path.join(runtimeRoot, ".lease-4.7.0-child-process");
  await writeFile(leasePath, JSON.stringify({
   pid: child.pid, parentPid: process.pid, version: "4.7.0",
   startedAt: new Date().toISOString(),
  }));
  // A second manager instance models another application process sharing the
  // same app-data directory. Its cleanup must honor the first process's lease.
  const cleanupManager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
  });
  await cleanupManager.initialize();
  cleanupManager.spawnImpl = () => {
   const fake = new EventEmitter();
   fake.stdout = new PassThrough(); fake.stderr = new PassThrough();
   return fake;
  };
  await cleanupManager.spawnHrp(["run", "case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"), true);
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(leasePath)), true);

  child.kill("SIGTERM");
  await new Promise((resolve, reject) => {
   child.once("error", reject);
   child.once("close", resolve);
  });
  await cleanupManager.spawnHrp(["run", "case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"), false);
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(leasePath)), false);
 } finally {
  if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await rm(root, { recursive: true, force: true });
 }
});


test("allows a Windows child to exit before forceful lease-failure termination", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-windows-lease-termination-"));
 try {
  const fixture = runtimeFixture();
  const signals = [];
  let child;
  let announceSpawn;
  const spawned = new Promise(resolve => { announceSpawn = resolve; });
  let writes = 0;
  const writeFileImpl = async (...args) => {
   if (++writes === 2) throw new Error("simulated lease PID write failure");
   return writeFile(...args);
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, writeFileImpl,
   platform: "darwin", arch: "arm64", terminationGraceMs: 30,
  });
  await manager.initialize();
  // The runtime fixture is macOS-only; exercise the Windows termination policy
  // after installation without changing the artifact selected by initialize().
  manager.platform = "win32";
  manager.spawnImpl = () => {
   child = new EventEmitter();
   child.pid = 23456;
   child.stdout = new PassThrough();
   child.stderr = new PassThrough();
   child.kill = signal => {
    signals.push(signal);
    if (signal === "SIGTERM") setImmediate(() => child.emit("close", null, signal));
    return true;
   };
   announceSpawn();
   return child;
  };
  const attempt = manager.spawnHrp(["run", "case.yml"]);
  await spawned;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(signals, [], "Windows should allow the process a grace window before forceful termination");
  await assert.rejects(attempt, /simulated lease PID write failure/);
  assert.deepEqual(signals, ["SIGTERM"]);
 } finally { await rm(root, { recursive: true, force: true }); }
});


function crossProcessRuntimeScript(sourceUrl) {
 return `
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { HttpRunnerRuntimeManager } from ${JSON.stringify(sourceUrl)};
const cfg = JSON.parse(Buffer.from(process.env.RUNTIME_TEST_CONFIG, "base64").toString("utf8"));
const fetchImpl = async url => {
 if (url.includes("manifest")) return { ok:true, url, status:200, json:async()=>cfg.envelope };
 if (cfg.crashOnDownload) process.exit(23);
 if (cfg.delayMs) await new Promise(resolve=>setTimeout(resolve,cfg.delayMs));
 const bytes=Buffer.from(cfg.bytes,"base64");
 return { ok:true,url,status:200,headers:{get:name=>name==="content-length"?String(bytes.length):null},body:Readable.toWeb(Readable.from([bytes])) };
};
const spawnImpl = () => {
 const child=new EventEmitter(); child.stdout=new PassThrough(); child.stderr=new PassThrough();
 setImmediate(()=>{child.stdout.write("5.0.0\\n");child.stdout.end();child.stderr.end();child.emit("close",0,null);});
 return child;
};
const manager=new HttpRunnerRuntimeManager({
 appDataDir:cfg.root,manifestUrl:"https://downloads.example.invalid/manifest",
 publicKeyPem:cfg.publicKeyPem,fetchImpl,spawnImpl,platform:"darwin",arch:"arm64",
});
try { const result=await manager.initialize(); process.stdout.write("READY:"+result.version); }
catch(error) { process.stderr.write(error.message); process.exitCode=1; }
`;
}
function startCrossProcessManager(sourceUrl, config) {
 const script=crossProcessRuntimeScript(sourceUrl);
 const child=spawn(process.execPath,["--input-type=module","-e",script],{
  env:{...process.env,RUNTIME_TEST_CONFIG:Buffer.from(JSON.stringify(config)).toString("base64")},
  stdio:["ignore","pipe","pipe"],
 });
 let stdout="",stderr="";
 child.stdout.setEncoding("utf8").on("data",chunk=>stdout+=chunk);
 child.stderr.setEncoding("utf8").on("data",chunk=>stderr+=chunk);
 const closed=new Promise((resolve,reject)=>{
  child.once("error",reject);
  child.once("close",(code,signal)=>resolve({code,signal,stdout,stderr}));
 });
 return {child,closed};
}
function crossProcessFixture(root,{delayMs=0,crashOnDownload=false}={}) {
 const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
 const bytes=Buffer.from("#!/bin/sh\\necho 5.0.0\\n");
 const artifactMeta={url:"https://downloads.example.invalid/hrp",sha256:crypto.createHash("sha256").update(bytes).digest("hex"),size:bytes.length,fileName:"hrp"};
 const manifest={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version:"5.0.0",sourceCommit:commit,artifacts:{"darwin-arm64":artifactMeta}};
 const payload=Buffer.from(JSON.stringify(manifest));
 const envelope={payload:payload.toString("base64"),signature:crypto.sign(null,payload,privateKey).toString("base64")};
 return {root,publicKeyPem:publicKey.export({type:"spki",format:"pem"}),envelope,bytes:bytes.toString("base64"),delayMs,crashOnDownload};
}
test("waits for a competing runtime installation across independent Node processes",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-independent-process-lock-"));
 try {
  const sourceUrl=new URL("../src/index.mjs",import.meta.url).href;
  const first=startCrossProcessManager(sourceUrl,crossProcessFixture(root,{delayMs:700}));
  await new Promise(resolve=>setTimeout(resolve,180));
  const second=startCrossProcessManager(sourceUrl,crossProcessFixture(root));
  const [firstResult,secondResult]=await Promise.all([first.closed,second.closed]);
  assert.equal(firstResult.code,0,firstResult.stderr);
  assert.match(firstResult.stdout,/READY:5.0.0/);
  assert.equal(secondResult.code,0,secondResult.stderr);
  assert.match(secondResult.stdout,/READY:5.0.0/);
  assert.equal((await readdir(path.join(root,"runtime","httprunner"))).includes(".install.lock"),false);
 } finally { await rm(root,{recursive:true,force:true}); }
});
test("recovers an install lock left by an independently crashed process",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-independent-crash-lock-"));
 try {
  const sourceUrl=new URL("../src/index.mjs",import.meta.url).href;
  const crashed=startCrossProcessManager(sourceUrl,crossProcessFixture(root,{crashOnDownload:true}));
  const crashResult=await crashed.closed;
  assert.equal(crashResult.code,23,"the fixture process must exit abruptly while holding the install lock");
  const lockPath=path.join(root,"runtime","httprunner",".install.lock");
  const stale=JSON.parse(await readFile(lockPath,"utf8"));
  assert.equal(stale.pid,crashed.child.pid);
  const recovered=startCrossProcessManager(sourceUrl,crossProcessFixture(root));
  const recoveredResult=await recovered.closed;
  assert.equal(recoveredResult.code,0,recoveredResult.stderr);
  assert.match(recoveredResult.stdout,/READY:5.0.0/);
  assert.equal((await readdir(path.join(root,"runtime","httprunner"))).includes(".install.lock"),false);
 } finally { await rm(root,{recursive:true,force:true}); }
});


function independentLeaseFixture(root,version) {
 const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
 const bytes=Buffer.from(`#!/bin/sh\\necho ${version}\\n`);
 const artifactMeta={url:"https://downloads.example.invalid/hrp",sha256:crypto.createHash("sha256").update(bytes).digest("hex"),size:bytes.length,fileName:"hrp"};
 const manifest={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version,sourceCommit:commit,artifacts:{"darwin-arm64":artifactMeta}};
 const payload=Buffer.from(JSON.stringify(manifest));
 return {root,version,bytes:bytes.toString("base64"),publicKeyPem:publicKey.export({type:"spki",format:"pem"}),envelope:{payload:payload.toString("base64"),signature:crypto.sign(null,payload,privateKey).toString("base64")}};
}
function independentLeaseProcessScript(sourceUrl) {
 return `
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { HttpRunnerRuntimeManager } from ${JSON.stringify(sourceUrl)};
const cfg=JSON.parse(Buffer.from(process.env.RUNTIME_TEST_CONFIG,"base64").toString("utf8"));
const fetchImpl=async url=>url.includes("manifest")
 ? {ok:true,url,status:200,json:async()=>cfg.envelope}
 : {ok:true,url,status:200,headers:{get:name=>name==="content-length"?String(Buffer.from(cfg.bytes,"base64").length):null},body:(await import("node:stream")).Readable.toWeb((await import("node:stream")).Readable.from([Buffer.from(cfg.bytes,"base64")]))};
const spawnImpl=(exe,args,options)=>{
 if(args[0]==="-v"){
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>true;
  setImmediate(()=>{child.stdout.write(cfg.version+"\\n");child.stdout.end();child.stderr.end();child.emit("close",0,null);});
  return child;
 }
 if(cfg.holdChild){
  return spawn(process.execPath,["-e","setInterval(()=>{},1000)"],options);
 }
 const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>true;
 setImmediate(()=>{child.stdout.end();child.stderr.end();child.emit("close",0,null);});
 return child;
};
const manager=new HttpRunnerRuntimeManager({
 appDataDir:cfg.root,manifestUrl:"https://downloads.example.invalid/manifest",
 publicKeyPem:cfg.publicKeyPem,fetchImpl,spawnImpl,platform:"darwin",arch:"arm64",
});
try{
 await manager.initialize();
 if(cfg.seedVersion) await (await import("node:fs/promises")).mkdir(new URL(".", "file://"+cfg.root+"/"),{recursive:true});
 const child=await manager.spawnHrp(["run","case.yml"]);
 if(cfg.holdChild){
  child.unref();child.stdout?.destroy();child.stderr?.destroy();
  process.stdout.write("HELD:"+child.pid);
 }else{
  await new Promise(resolve=>setTimeout(resolve,120));
  process.stdout.write("CLEANUP_DONE");
 }
}catch(error){process.stderr.write(error.stack||error.message);process.exitCode=1;}
`;
}
function startIndependentLeaseProcess(sourceUrl,config){
 const child=spawn(process.execPath,["--input-type=module","-e",independentLeaseProcessScript(sourceUrl)],{
  env:{...process.env,RUNTIME_TEST_CONFIG:Buffer.from(JSON.stringify(config)).toString("base64")},
  stdio:["ignore","pipe","pipe"],
 });
 let stdout="",stderr="";
 child.stdout.setEncoding("utf8").on("data",chunk=>stdout+=chunk);
 child.stderr.setEncoding("utf8").on("data",chunk=>stderr+=chunk);
 const closed=new Promise((resolve,reject)=>{
  child.once("error",reject);
  child.once("close",(code,signal)=>resolve({code,signal,stdout,stderr}));
 });
 return {child,closed};
}
async function waitForPidExit(pid){
 const deadline=Date.now()+4000;
 while(Date.now()<deadline){
  try{process.kill(pid,0);}catch(error){if(error.code==="ESRCH")return;}
  await new Promise(resolve=>setTimeout(resolve,40));
 }
 throw new Error(`Child process ${pid} did not exit in time.`);
}
test("protects an older runtime used by a child owned by an independent process", { skip: process.platform === "win32" }, async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-independent-live-lease-"));
 let heldPid;
 try{
  const sourceUrl=new URL("../src/index.mjs",import.meta.url).href;
  const old=independentLeaseFixture(root,"4.7.0");
  const middle=independentLeaseFixture(root,"4.8.0");
  const current=independentLeaseFixture(root,"5.0.0");
  const runtimeRoot=path.join(root,"runtime","httprunner");
  await mkdir(path.join(runtimeRoot,"4.8.0"),{recursive:true});
  const holder=startIndependentLeaseProcess(sourceUrl,{...old,holdChild:true});
  const held=await holder.closed;
  assert.equal(held.code,0,held.stderr);
  const match=held.stdout.match(/HELD:(\d+)/);
  assert.ok(match,held.stdout);
  heldPid=Number(match[1]);
  const leaseNames=(await readdir(runtimeRoot)).filter(name=>name.startsWith(".lease-4.7.0-"));
  assert.equal(leaseNames.length,1);
  const lease=JSON.parse(await readFile(path.join(runtimeRoot,leaseNames[0]),"utf8"));
  assert.equal(lease.pid,heldPid);
  process.kill(heldPid,0);

  const cleanup=startIndependentLeaseProcess(sourceUrl,{...current,holdChild:false});
  const cleaned=await cleanup.closed;
  assert.equal(cleaned.code,0,cleaned.stderr);
  assert.equal(cleaned.stdout,"CLEANUP_DONE");
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"),true,
   "a different process must not delete an old runtime while its child is alive");
  assert.equal((await readdir(runtimeRoot)).includes(leaseNames[0]),true);

  process.kill(heldPid,"SIGTERM");
  await waitForPidExit(heldPid);
  heldPid=undefined;
  const reclaim=startIndependentLeaseProcess(sourceUrl,{...current,holdChild:false});
  const reclaimed=await reclaim.closed;
  assert.equal(reclaimed.code,0,reclaimed.stderr);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"),false,
   "the old runtime should be reclaimed after the independent child exits");
  assert.equal((await readdir(runtimeRoot)).includes(leaseNames[0]),false);
 }finally{
  if(heldPid){try{process.kill(heldPid,"SIGKILL");}catch{}}
  await rm(root,{recursive:true,force:true});
 }
});

test("reads a stable Linux process start identity from procfs", { skip: process.platform !== "linux" }, async()=>{
 const identity=await getProcessIdentity(process.pid,"linux");
 assert.match(identity,/^linux-start:\d+$/);
 assert.equal(await getProcessIdentity(-1,"linux"),null);
});

test("reclaims a lease when its PID has been reused by a different process",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-pid-reuse-"));
 try{
  const fixture=runtimeFixture();
  const identities=new Map([[process.pid,"new-process-start"]]);
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
   processIdentityImpl:async pid=>identities.get(pid)||null,
  });
  await manager.initialize();
  const runtimeRoot=path.join(root,"runtime","httprunner");
  await mkdir(path.join(runtimeRoot,"4.7.0"));
  await mkdir(path.join(runtimeRoot,"4.8.0"));
  const staleLease=path.join(runtimeRoot,".lease-4.7.0-123-old");
  await writeFile(staleLease,JSON.stringify({
   pid:process.pid,parentPid:123,processIdentity:"old-process-start",
   state:"running",version:"4.7.0",startedAt:new Date().toISOString(),
  }));
  manager.spawnImpl=()=>{
   const child=new EventEmitter();child.pid=56789;
   child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>true;
   return child;
  };
  identities.set(56789,"new-child-start");
  await manager.spawnHrp(["run","case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"),false);
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(staleLease)),false);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("retains a live lease when process identity cannot be verified",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-unknown-process-identity-"));
 try{
  const fixture=runtimeFixture();
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   spawnImpl:fixture.spawnImpl,platform:"darwin",arch:"arm64",
   processIdentityImpl:async()=>null,
  });
  await manager.initialize();
  const runtimeRoot=path.join(root,"runtime","httprunner");
  await mkdir(path.join(runtimeRoot,"4.7.0"));
  await mkdir(path.join(runtimeRoot,"4.8.0"));
  const leasePath=path.join(runtimeRoot,".lease-4.7.0-123-unknown");
  await writeFile(leasePath,JSON.stringify({
   pid:process.pid,parentPid:123,processIdentity:"previous-start",
   state:"running",version:"4.7.0",startedAt:new Date().toISOString(),
  }));
  manager.spawnImpl=()=>{
   const child=new EventEmitter();child.pid=56790;
   child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>true;
   return child;
  };
  await manager.spawnHrp(["run","case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"),true);
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(leasePath)),true);
 }finally{await rm(root,{recursive:true,force:true});}
});


test("does not unlink a lease that is replaced while stale-owner identity is being checked", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-lease-replacement-"));
 try {
  const fixture = runtimeFixture();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  let replacementWritten = false, replacementArmed = false;
  const leasePath = path.join(runtimeRoot, ".lease-4.7.0-replacement");
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
   processIdentityImpl: async pid => {
    if (replacementArmed && pid === process.pid && !replacementWritten) {
     replacementWritten = true;
     await writeFile(leasePath, JSON.stringify({
      pid: process.pid, parentPid: process.pid, ownerIdentity: "new-owner",
      processIdentity: "new-process-start", state: "running", version: "4.7.0",
      startedAt: "replacement",
     }));
     return "different-process-start";
    }
    return null;
   },
  });
  await manager.initialize();
  await mkdir(path.join(runtimeRoot, "4.7.0"), { recursive: true });
  await mkdir(path.join(runtimeRoot, "4.8.0"), { recursive: true });
  await writeFile(leasePath, JSON.stringify({
   pid: process.pid, parentPid: 123, ownerIdentity: "old-owner",
   processIdentity: "old-process-start", state: "running", version: "4.7.0",
   startedAt: "original",
  }));
  // Trigger replacement only during the subsequent cleanup pass.
  replacementWritten = false;
  replacementArmed = true;
  manager.spawnImpl = () => {
   const child = new EventEmitter();
   child.stdout = new PassThrough(); child.stderr = new PassThrough();
   return child;
  };
  await manager.spawnHrp(["run", "case.yml"]);
  assert.equal(replacementWritten, true);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"), true,
   "a replacement lease must continue protecting its runtime");
  const retained = JSON.parse(await readFile(leasePath, "utf8"));
  assert.equal(retained.startedAt, "replacement");
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

test("preserves ambiguous starting leases after the parent process has exited", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-orphan-starting-lease-"));
 try {
  const fixture = runtimeFixture();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64",
   processIdentityImpl: async () => null,
  });
  await manager.initialize();
  await mkdir(path.join(runtimeRoot, "4.7.0"), { recursive: true });
  await mkdir(path.join(runtimeRoot, "4.8.0"), { recursive: true });
  const leasePath = path.join(runtimeRoot, ".lease-4.7.0-999999-dead-parent");
  await writeFile(leasePath, JSON.stringify({
   pid: 999999, parentPid: 999999, ownerIdentity: null, processIdentity: null,
   state: "starting", version: "4.7.0", startedAt: new Date().toISOString(),
  }));
  manager.spawnImpl = () => {
   const child = new EventEmitter();
   child.stdout = new PassThrough(); child.stderr = new PassThrough();
   return child;
  };
  await manager.spawnHrp(["run", "case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"), true);
  assert.equal((await readdir(runtimeRoot)).includes(path.basename(leasePath)), true,
   "without a supervisor handshake, an orphaned child cannot be ruled out safely");
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});


test("independent process supervisor stops HttpRunner when its parent disconnects", async () => {
 const {fork}=await import("node:child_process");
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-process-supervisor-"));
 const supervisorPath=new URL("../src/process-supervisor.mjs",import.meta.url);
 let supervisor,childPid;
 try{
  const leasePath=path.join(root,".lease-supervisor-test");
  await writeFile(leasePath,JSON.stringify({state:"starting"}));
  supervisor=fork(supervisorPath,[],{
   execPath:process.execPath,
   env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},
   stdio:["pipe","pipe","pipe","ipc"],
  });
  const stdout=[],stderr=[];
  supervisor.stdout?.setEncoding("utf8").on("data",chunk=>stdout.push(chunk));
  supervisor.stderr?.setEncoding("utf8").on("data",chunk=>stderr.push(chunk));
  const started=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error("supervisor startup timed out")),5000);
   supervisor.on("message",message=>{
    if(message?.type==="started"){clearTimeout(timer);resolve(message.pid);}
    if(message?.type==="error"){clearTimeout(timer);reject(new Error(message.message));}
   });
   supervisor.once("error",error=>{clearTimeout(timer);reject(error);});
  });
  supervisor.send({type:"start",executable:process.execPath,args:["-e","process.stdin.on(\"data\",d=>process.stdout.write(d))"],cwd:root,env:process.env,leasePath});
  childPid=await started;process.kill(childPid,0);
  const echoed=new Promise((resolve,reject)=>{
   let finished=false;
   const timer=setTimeout(()=>{finished=true;reject(new Error("supervisor did not forward stdin: "+stdout.join("")));},3000);
   const poll=()=>{
    if(finished)return;
    if(stdout.join("").includes("supervisor-input")){finished=true;clearTimeout(timer);resolve();}
    else setTimeout(poll,20);
   };
   poll();
  });
  supervisor.stdin.write("supervisor-input");
  await echoed;
  supervisor.stdin.end();
  supervisor.disconnect();
  await waitForPidExit(childPid);
  const deadline=Date.now()+3000;
  while(Date.now()<deadline){
   try{await readFile(leasePath,"utf8");}catch(error){if(error.code==="ENOENT")break;throw error;}
   await new Promise(resolve=>setTimeout(resolve,20));
  }
  await assert.rejects(readFile(leasePath,"utf8"),error=>error.code==="ENOENT");
 }finally{
  if(supervisor&&supervisor.exitCode===null){try{supervisor.kill("SIGKILL");}catch{}}
  if(childPid){try{process.kill(childPid,"SIGKILL");}catch{}}
  await rm(root,{recursive:true,force:true});
 }
});



test("independent process supervisor terminates HttpRunner descendants when its parent disconnects", async () => {
 const {fork}=await import("node:child_process");
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-process-tree-supervisor-"));
 const supervisorPath=new URL("../src/process-supervisor.mjs",import.meta.url);
 const grandchildPidFile=path.join(root,"grandchild.pid");
 let supervisor,childPid,grandchildPid;
 try{
  const leasePath=path.join(root,".lease-process-tree-test");
  await writeFile(leasePath,JSON.stringify({state:"starting"}));
  supervisor=fork(supervisorPath,[],{
   execPath:process.execPath,
   env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},
   stdio:["pipe","pipe","pipe","ipc"],
  });
  const started=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error("process-tree supervisor startup timed out")),5000);
   supervisor.on("message",message=>{
    if(message?.type==="started"){clearTimeout(timer);resolve(message.pid);}
    if(message?.type==="error"){clearTimeout(timer);reject(new Error(message.message));}
   });
   supervisor.once("error",error=>{clearTimeout(timer);reject(error);});
  });
  const script=[
   'const {spawn}=require("node:child_process");',
   'const fs=require("node:fs");',
   'const grandchild=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});',
   'fs.writeFileSync(process.env.GRANDCHILD_PID_FILE,String(grandchild.pid));',
   'setInterval(()=>{},1000);',
  ].join("");
  supervisor.send({
   type:"start",executable:process.execPath,args:["-e",script],cwd:root,
   env:{...process.env,GRANDCHILD_PID_FILE:grandchildPidFile},leasePath,
  });
  childPid=await started;
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
   try{grandchildPid=Number(await readFile(grandchildPidFile,"utf8"));if(Number.isSafeInteger(grandchildPid)&&grandchildPid>0)break;}
   catch{}
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.ok(grandchildPid>0,"HttpRunner child must start a descendant process");
  process.kill(childPid,0);process.kill(grandchildPid,0);
  supervisor.disconnect();
  await waitForPidExit(childPid);
  await waitForPidExit(grandchildPid);
 }finally{
  if(supervisor&&supervisor.exitCode===null){try{supervisor.kill("SIGKILL");}catch{}}
  for(const pid of [childPid,grandchildPid])if(pid){try{process.kill(pid,"SIGKILL");}catch{}}
  await rm(root,{recursive:true,force:true});
 }
});


test("supervisor cleans up descendants after HttpRunner exits naturally", { skip: process.platform === "win32" }, async () => {
 const {fork}=await import("node:child_process");
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-process-tree-natural-exit-"));
 const supervisorPath=new URL("../src/process-supervisor.mjs",import.meta.url);
 const grandchildPidFile=path.join(root,"grandchild.pid");
 let supervisor,grandchildPid;
 try{
  const leasePath=path.join(root,".lease-natural-exit-test");
  await writeFile(leasePath,JSON.stringify({state:"starting"}));
  supervisor=fork(supervisorPath,[],{
   execPath:process.execPath,env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},
   stdio:["pipe","pipe","pipe","ipc"],
  });
  const exited=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error("supervisor child exit timed out")),5000);
   supervisor.on("message",message=>{
    if(message?.type==="exit"){clearTimeout(timer);resolve(message);}
    if(message?.type==="error"){clearTimeout(timer);reject(new Error(message.message));}
   });
   supervisor.once("error",error=>{clearTimeout(timer);reject(error);});
  });
  const script=[
   'const {spawn}=require("node:child_process");',
   'const fs=require("node:fs");',
   'const grandchild=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});',
   'fs.writeFileSync(process.env.GRANDCHILD_PID_FILE,String(grandchild.pid));',
   'setTimeout(()=>process.exit(0),100);',
  ].join("");
  supervisor.send({
   type:"start",executable:process.execPath,args:["-e",script],cwd:root,
   env:{...process.env,GRANDCHILD_PID_FILE:grandchildPidFile},leasePath,
  });
  await exited;
  grandchildPid=Number(await readFile(grandchildPidFile,"utf8"));
  assert.ok(grandchildPid>0,"HttpRunner child must start a descendant before exiting");
  await waitForPidExit(grandchildPid);
 }finally{
  if(supervisor&&supervisor.exitCode===null){try{supervisor.kill("SIGKILL");}catch{}}
  if(grandchildPid){try{process.kill(grandchildPid,"SIGKILL");}catch{}}
  await rm(root,{recursive:true,force:true});
 }
});


test("propagates nonzero HttpRunner child exit codes through the supervisor", { skip: process.platform === "win32" }, async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-supervisor-exit-code-"));
 try {
  const fixture = runtimeFixture({ executableScript: true });
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl,
   platform: "darwin", arch: "arm64",
  });
  const runtime = await manager.initialize();
  await writeFile(runtime.executable, "#!/bin/sh\nexit 7\n", { mode: 0o700 });
  const child = await manager.spawnHrp(["run", "case.yml"]);
  const result = await new Promise((resolve, reject) => {
   child.once("error", reject);
   child.once("close", (code, signal) => resolve({ code, signal }));
  });
  assert.deepEqual(result, { code: 7, signal: null });
  assert.deepEqual((await readdir(manager.runtimeRoot)).filter(name => name.startsWith(".lease-5.0.0-")), [],
   "the lease must still be released after a failed HttpRunner run");
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("runtime manager launches real HttpRunner through the independent supervisor and proxies stdio", { skip: process.platform === "win32" }, async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-supervised-spawn-"));
 try{
  const fixture=runtimeFixture({executableScript:true});
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,
   platform:"darwin",arch:"arm64",
  });
  const runtime=await manager.initialize();
  await writeFile(runtime.executable, `#!/bin/sh
exec node -e 'process.stdin.on("data",d=>process.stdout.write(d));process.stdin.on("end",()=>process.exit(0))'
`, {mode:0o700});
  const child=await manager.spawnHrp(["run","case.yml"],{stdio:["pipe","pipe","pipe"]});
  let output="";
  child.stdout.setEncoding("utf8").on("data",chunk=>output+=chunk);
  const closed=new Promise((resolve,reject)=>{
   child.once("error",reject);
   child.once("close",(code,signal)=>resolve({code,signal}));
  });
  child.stdin.write("supervised-stdio");
  child.stdin.end();
  const result=await closed;
  assert.equal(result.code,0);
  assert.equal(output,"supervised-stdio");
  const leases=(await readdir(manager.runtimeRoot)).filter(name=>name.startsWith(".lease-5.0.0-"));
  assert.deepEqual(leases,[]);
 }finally{await rm(root,{recursive:true,force:true});}
});


test("retains an old runtime when its supervisor died but the HttpRunner child remains alive", async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"harness-runtime-orphan-child-"));
 let child;
 try{
  const fixture=runtimeFixture();
  const runtimeRoot=path.join(root,"runtime","httprunner");
  const manager=new HttpRunnerRuntimeManager({
   appDataDir:root,manifestUrl:"https://downloads.example.invalid/manifest",
   publicKeyPem:fixture.publicKeyPem,fetchImpl:fixture.fetchImpl,spawnImpl:fixture.spawnImpl,
   platform:"darwin",arch:"arm64",processIdentityImpl:async()=>null,
  });
  await manager.initialize();
  await mkdir(path.join(runtimeRoot,"4.7.0"),{recursive:true});
  await mkdir(path.join(runtimeRoot,"4.8.0"),{recursive:true});
  child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});
  await new Promise((resolve,reject)=>{child.once("spawn",resolve);child.once("error",reject);});
  const leasePath=path.join(runtimeRoot,".lease-4.7.0-supervisor-crashed");
  await writeFile(leasePath,JSON.stringify({
   pid:999999,parentPid:123,ownerIdentity:null,processIdentity:null,
   state:"running",supervisor:true,childPid:child.pid,version:"4.7.0",startedAt:new Date().toISOString(),
  }));
  await manager.spawnHrp(["run","case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"),true,
   "a surviving HttpRunner child must continue protecting its runtime after supervisor loss");
  child.kill("SIGTERM");
  await waitForPidExit(child.pid);
  child=undefined;
  await manager.spawnHrp(["run","case.yml"]);
  assert.equal((await readdir(runtimeRoot)).includes("4.7.0"),false,
   "the old runtime becomes reclaimable after the orphaned child exits");
 }finally{
  if(child){try{child.kill("SIGKILL");}catch{}}
  await rm(root,{recursive:true,force:true});
 }
});

test("removes partial staging data after an interrupted response stream and retries cleanly", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-stream-retry-"));
 try {
  const fixture = runtimeFixture();
  let interrupted = false;
  const fetchImpl = async url => {
   const response = await fixture.fetchImpl(url);
   if (!url.includes("manifest") && !interrupted) {
    interrupted = true;
    return {
     ...response,
     body: Readable.toWeb(Readable.from((async function* () {
      yield Buffer.from("partial-runtime-bytes");
      throw new Error("simulated connection reset during artifact stream");
     })())),
    };
   }
   return response;
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root,
   manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem,
   fetchImpl,
   spawnImpl: fixture.spawnImpl,
   platform: "darwin",
   arch: "arm64",
  });
  await assert.rejects(manager.initialize(), /simulated connection reset/);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.deepEqual(
   (await readdir(runtimeRoot)).filter(name => name.startsWith(".staging-") || name === ".install.lock"),
   [],
   "an interrupted response must not leave partial executable bytes or a stale install lock",
  );

  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.equal(fixture.downloads, 2);
  assert.equal(manager.getSnapshot().phase, "ready");
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

test("rejects malformed artifact content-length headers before writing runtime bytes", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-invalid-length-"));
 try {
  const fixture = runtimeFixture();
  let malformed = true;
  const fetchImpl = async url => {
   const response = await fixture.fetchImpl(url);
   if (!url.includes("manifest") && malformed) {
    malformed = false;
    return {
     ...response,
     headers: { get: name => name === "content-length" ? "not-a-number" : response.headers.get(name) },
    };
   }
   return response;
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root,
   manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem,
   fetchImpl,
   spawnImpl: fixture.spawnImpl,
   platform: "darwin",
   arch: "arm64",
  });
  await assert.rejects(manager.initialize(), /invalid content length/);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  assert.deepEqual(
   (await readdir(runtimeRoot)).filter(name => name.startsWith(".staging-") || name === ".install.lock"),
   [],
  );
  assert.equal((await manager.initialize()).version, "5.0.0");
  assert.equal(fixture.downloads, 2);
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

test("cleans a candidate when runtime metadata cannot be persisted and retries without losing rollback", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-metadata-write-"));
 try {
  const previousFixture = runtimeFixture();
  const baseOptions = fixture => ({
   appDataDir: root,
   manifestUrl: "https://downloads.example.invalid/manifest",
   publicKeyPem: fixture.publicKeyPem,
   fetchImpl: fixture.fetchImpl,
   spawnImpl: fixture.spawnImpl,
   platform: "darwin",
   arch: "arm64",
  });
  const previous = await new HttpRunnerRuntimeManager(baseOptions(previousFixture)).initialize();
  const previousBytes = await readFile(previous.executable);
  const candidateFixture = runtimeFixture({ version: "5.1.0" });
  let failMetadataWrite = true;
  const writeFileImpl = async (filePath, ...args) => {
   if (failMetadataWrite && path.basename(filePath) === "runtime.json") {
    throw new Error("simulated disk write failure");
   }
   return writeFile(filePath, ...args);
  };
  const manager = new HttpRunnerRuntimeManager({
   ...baseOptions(candidateFixture),
   metadataWriteFileImpl: writeFileImpl,
  });

  await assert.rejects(manager.initialize(), /simulated disk write failure/);
  assert.equal(manager.getSnapshot().phase, "error");
  assert.deepEqual(await readFile(previous.executable), previousBytes);
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  let entries = await readdir(runtimeRoot);
  assert.ok(entries.includes("5.0.0"), "the previous verified runtime remains available");
  assert.equal(entries.some(name => name.startsWith(".staging-") || name === ".install.lock"), false,
   "failed metadata persistence must clean the candidate and release the install lock");

  failMetadataWrite = false;
  const upgraded = await manager.initialize();
  assert.equal(upgraded.version, "5.1.0");
  assert.deepEqual(await readFile(previous.executable), previousBytes);
  entries = await readdir(runtimeRoot);
  assert.ok(entries.includes("5.0.0"));
  assert.ok(entries.includes("5.1.0"));
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

test("verifies a runtime manifest against any key in a rotation trust set",()=>{
 const first=crypto.generateKeyPairSync("ed25519");
 const active=crypto.generateKeyPairSync("ed25519");
 const manifest={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version:"5.0.0-dev",sourceCommit:commit,artifacts:{"darwin-arm64":artifact}};
 const payload=Buffer.from(JSON.stringify(manifest));
 const envelope={payload:payload.toString("base64"),signature:crypto.sign(null,payload,active.privateKey).toString("base64")};
 const keys=[first.publicKey,active.publicKey].map(key=>key.export({type:"spki",format:"pem"}));
 assert.equal(verifySignedManifest(envelope,keys).version,manifest.version);
 assert.equal(verifySignedManifest(envelope,JSON.stringify(keys)).version,manifest.version);
});

test("resolves the bundled process identity helper from Electron resources",()=>{
 const resourcesPath=path.join(path.sep,"opt","httprunner-harness","resources");
 assert.equal(
  resolveProcessIdentityHelperPath("win32",resourcesPath),
  path.join(resourcesPath,"process-identity-helper","process-identity-helper.exe"),
 );
 assert.equal(
  resolveProcessIdentityHelperPath("darwin",resourcesPath),
  path.join(resourcesPath,"process-identity-helper","process-identity-helper"),
 );
 assert.equal(resolveProcessIdentityHelperPath("linux",resourcesPath),null);
 assert.equal(resolveProcessIdentityHelperPath("darwin","relative/resources"),null);
 assert.equal(resolveProcessIdentityHelperPath("win32",undefined),null);
});
