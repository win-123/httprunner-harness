import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const root=process.cwd();
const dist=path.join(root,"dist");
const targets={
 "darwin-x64":{fileName:"hrp",asset:"darwin-x64-hrp"},
 "darwin-arm64":{fileName:"hrp",asset:"darwin-arm64-hrp"},
 "win32-x64":{fileName:"hrp.exe",asset:"win32-x64-hrp.exe"},
 "win32-arm64":{fileName:"hrp.exe",asset:"win32-arm64-hrp.exe"}
};
const version=process.env.HTTPRUNNER_RUNTIME_VERSION;
const sourceCommit=process.env.HTTPRUNNER_SOURCE_COMMIT;
const tag=process.env.HTTPRUNNER_RELEASE_TAG||"httprunner-runtime-latest";
const repo=process.env.GITHUB_REPOSITORY;
const privateKey=process.env.HTTPRUNNER_MANIFEST_PRIVATE_KEY;
if(!version||!sourceCommit||!repo||!privateKey)throw new Error("Missing runtime version, source commit, repository, or signing private key.");
if(!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/.test(version))throw new Error("Invalid runtime version label.");
if(!/^[a-f0-9]{40}$/i.test(sourceCommit))throw new Error("Source commit must be a full 40-character Git SHA.");
if(!/^[^/]+\/[^/]+$/.test(repo))throw new Error("GITHUB_REPOSITORY must be owner/name.");
let signingKey;
try { signingKey = crypto.createPrivateKey(privateKey.replace(/\\n/g, "\n")); }
catch { throw new Error("HTTPRUNNER_MANIFEST_PRIVATE_KEY must be a valid PEM Ed25519 private key."); }
if (signingKey.asymmetricKeyType !== "ed25519") throw new Error("HTTPRUNNER_MANIFEST_PRIVATE_KEY must be an Ed25519 private key.");
const sha256=async file=>new Promise((resolve,reject)=>{const h=crypto.createHash("sha256"),s=createReadStream(file);s.on("data",d=>h.update(d));s.on("error",reject);s.on("end",()=>resolve(h.digest("hex")));});
const artifacts={};
for(const [target,spec] of Object.entries(targets)){
 const file=path.join(dist,spec.asset);
 const info=await stat(file);
 if(!info.isFile()||info.size<1||info.size>1024*1024*1024)throw new Error(`Missing or invalid artifact: ${spec.asset}`);
 artifacts[target]={url:`https://github.com/${repo}/releases/download/${tag}/${spec.asset}`,sha256:await sha256(file),size:info.size,fileName:spec.fileName};
}
const manifest={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version,sourceCommit,createdAt:new Date().toISOString(),artifacts};
const payload=Buffer.from(JSON.stringify(manifest));
const envelope={payload:payload.toString("base64"),signature:crypto.sign(null,payload,signingKey).toString("base64")};
await mkdir(dist,{recursive:true});
await writeFile(path.join(dist,"manifest.json"),JSON.stringify(envelope,null,2)+"\n",{mode:0o600});
console.log(`Signed manifest for ${Object.keys(artifacts).length} runtime targets (${version}).`);
