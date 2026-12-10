import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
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
const sha256=async file=>new Promise((resolve,reject)=>{const h=crypto.createHash("sha256"),s=createReadStream(file);s.on("data",d=>h.update(d));s.on("error",reject);s.on("end",()=>resolve(h.digest("hex")));});
const artifacts={};
for(const [target,spec] of Object.entries(targets)){
 const file=path.join(dist,spec.asset);
 let info;
 try{info=await stat(file);}catch(error){if(error.code==="ENOENT")throw new Error(`Missing or invalid artifact: ${spec.asset}`);throw error;}
 if(!info.isFile()||info.size<1||info.size>1024*1024*1024)throw new Error(`Missing or invalid artifact: ${spec.asset}`);
 const checksum=await sha256(file);
 // Content-addressed names keep old manifest URLs valid while a new release is published.
 const publishedAsset=`runtime-${version}-${target}-${checksum}.${target.startsWith("win32-")?"exe":"bin"}`;
 await copyFile(file,path.join(dist,publishedAsset));
 artifacts[target]={url:`https://github.com/${repo}/releases/download/${tag}/${publishedAsset}`,sha256:checksum,size:info.size,fileName:spec.fileName};
}
const manifest={schemaVersion:1,product:"httprunner-harness",engine:"HttpRunner",version,sourceCommit,createdAt:new Date().toISOString(),artifacts};
const payload=Buffer.from(JSON.stringify(manifest));
const key=crypto.createPrivateKey(privateKey.replace(/\\n/g,"\n"));
if(key.asymmetricKeyType!=="ed25519")throw new Error("Manifest signing key must be Ed25519.");
const envelope={payload:payload.toString("base64"),signature:crypto.sign(null,payload,key).toString("base64")};
await mkdir(dist,{recursive:true});
await writeFile(path.join(dist,"manifest.json"),JSON.stringify(envelope,null,2)+"\n",{mode:0o600});
console.log(`Signed manifest for ${Object.keys(artifacts).length} runtime targets (${version}).`);
