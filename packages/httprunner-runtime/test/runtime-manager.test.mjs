import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {defaultAppDataDir,platformKey,validateManifest,verifySignedManifest,HttpRunnerRuntimeManager} from "../src/index.mjs";
import { validatePublicKey } from "../../../scripts/runtime/embed-public-key.mjs";
const commit="47996ed22fb19dd911e382002cceb898a2897f06";
const artifact={url:"https://downloads.example.invalid/hrp",sha256:"a".repeat(64),size:1234,fileName:"hrp"};
test("maps Windows and macOS architectures and rejects unsupported targets",()=>{assert.equal(platformKey("darwin","arm64"),"darwin-arm64");assert.equal(platformKey("win32","x64"),"win32-x64");assert.throws(()=>platformKey("linux","x64"),/supports Windows and macOS/);assert.throws(()=>platformKey("darwin","ia32"),/Unsupported CPU/);});
test("uses app-private platform data directories",()=>{assert.equal(defaultAppDataDir("darwin",{},"/Users/demo"),"/Users/demo/Library/Application Support/HttpRunner Harness");assert.equal(defaultAppDataDir("win32",{LOCALAPPDATA:"C:\\Users\\demo\\AppData\\Local"},"x"),"C:\\Users\\demo\\AppData\\Local\\HttpRunner Harness");});
test("validates manifest identity, source pin, HTTPS and checksums",()=>{const m={schemaVersion:1,product:"httprunner-harness",version:"5.0.0-dev",sourceCommit:commit,artifacts:{"darwin-arm64":artifact}};assert.equal(validateManifest(m),m);assert.throws(()=>validateManifest({...m,sourceCommit:"main"}),/exact upstream/);assert.throws(()=>validateManifest({...m,artifacts:{"darwin-arm64":{...artifact,url:"http://bad"}}}),/HTTPS/);});
test("verifies Ed25519 signature before trusting manifest",()=>{const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");const m={schemaVersion:1,product:"httprunner-harness",version:"5.0.0-dev",sourceCommit:commit,artifacts:{"darwin-arm64":artifact}};const payload=Buffer.from(JSON.stringify(m));const env={payload:payload.toString("base64"),signature:crypto.sign(null,payload,privateKey).toString("base64")};const pub=publicKey.export({type:"spki",format:"pem"});assert.equal(verifySignedManifest(env,pub).version,m.version);assert.throws(()=>verifySignedManifest({...env,payload:Buffer.from("{}").toString("base64")},pub),/signature/);});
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
