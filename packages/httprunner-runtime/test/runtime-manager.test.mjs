import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile, stat } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import {defaultAppDataDir,platformKey,validateManifest,verifySignedManifest,HttpRunnerRuntimeManager} from "../src/index.mjs";
import { validatePublicKey, publicKeyFromEnvironment, privateKeyFromEnvironment } from "../../../scripts/runtime/embed-public-key.mjs";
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

function runtimeFixture({ corruptFirstDownload = false, version = "5.0.0", healthFails = false } = {}) {
 const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
 const bytes = Buffer.from(`#!/bin/sh\\necho ${version}\\n`);
 const artifactMeta = { url: "https://downloads.example.invalid/hrp", sha256: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.length, fileName: "hrp" };
 const manifest = { schemaVersion: 1, product: "httprunner-harness", version, sourceCommit: commit, artifacts: { "darwin-arm64": artifactMeta } };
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
  setImmediate(() => { child.stdout.write(healthFails ? "runtime health failure\\n" : `${version}\\n`); child.stdout.end(); child.stderr.end(); child.emit("close", healthFails ? 1 : 0, null); });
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

test("derives the embedded trust anchor from the same Ed25519 manifest signing key", () => {
 const pair = crypto.generateKeyPairSync("ed25519");
 const privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
 const publicPem = pair.publicKey.export({ type: "spki", format: "pem" });
 const env = { HTTPRUNNER_MANIFEST_PRIVATE_KEY: privatePem };
 assert.equal(privateKeyFromEnvironment(env).asymmetricKeyType, "ed25519");
 assert.equal(validatePublicKey(publicKeyFromEnvironment(env)), publicPem);
 assert.throws(() => privateKeyFromEnvironment({}), /HTTPRUNNER_MANIFEST_PRIVATE_KEY is required/);
 assert.throws(() => privateKeyFromEnvironment({ HTTPRUNNER_MANIFEST_PRIVATE_KEY: "bad pem" }), /valid PEM/);
 const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
 assert.throws(() => privateKeyFromEnvironment({ HTTPRUNNER_MANIFEST_PRIVATE_KEY: rsa }), /must be an Ed25519/);
 const otherPair = crypto.generateKeyPairSync("ed25519");
 const otherPublicPem = otherPair.publicKey.export({ type: "spki", format: "pem" });
 assert.throws(() => publicKeyFromEnvironment({ HTTPRUNNER_MANIFEST_PRIVATE_KEY: privatePem, HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: otherPublicPem }), /does not match/);
});

test("recovers an abandoned install lock when its owner process no longer exists", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-stale-lock-"));
 try {
  const fixture = runtimeFixture();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  await (await import("node:fs/promises")).mkdir(runtimeRoot, { recursive: true });
  await (await import("node:fs/promises")).writeFile(path.join(runtimeRoot, ".install.lock"), JSON.stringify({ pid: 999999999, startedAt: new Date().toISOString() }));
  const manager = new HttpRunnerRuntimeManager({ appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64" });
  const installed = await manager.initialize();
  assert.equal(installed.version, "5.0.0");
  assert.deepEqual((await readdir(runtimeRoot)).filter(name => name === ".install.lock"), []);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("does not steal an install lock owned by a live process", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-live-lock-"));
 try {
  const fixture = runtimeFixture();
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  await (await import("node:fs/promises")).mkdir(runtimeRoot, { recursive: true });
  const lockPath = path.join(runtimeRoot, ".install.lock");
  await (await import("node:fs/promises")).writeFile(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  const manager = new HttpRunnerRuntimeManager({ appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64" });
  await assert.rejects(manager.initialize(), /installation is already in progress/);
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).pid, process.pid);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("preserves the previous working runtime when an upgrade fails its health check", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-rollback-"));
 try {
  const first = runtimeFixture({ version: "5.0.0" });
  const common = { appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", platform: "darwin", arch: "arm64" };
  const previous = await new HttpRunnerRuntimeManager({ ...common, publicKeyPem: first.publicKeyPem, fetchImpl: first.fetchImpl, spawnImpl: first.spawnImpl }).initialize();
  assert.equal(previous.version, "5.0.0");

  const failedUpgrade = runtimeFixture({ version: "6.0.0", healthFails: true });
  const manager = new HttpRunnerRuntimeManager({ ...common, publicKeyPem: failedUpgrade.publicKeyPem, fetchImpl: failedUpgrade.fetchImpl, spawnImpl: failedUpgrade.spawnImpl });
  await assert.rejects(manager.initialize(), /health check failed/);

  const oldMetadata = JSON.parse(await readFile(path.join(previous.installDir, "runtime.json"), "utf8"));
  assert.equal(oldMetadata.version, "5.0.0");
  assert.equal((await stat(previous.executable)).isFile(), true);
  const entries = await readdir(path.join(root, "runtime", "httprunner"));
  assert.equal(entries.includes("6.0.0"), false);
  assert.equal(entries.some(name => name.startsWith(".staging-") || name.startsWith(".backup-") || name === ".install.lock"), false);
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("prunes old managed versions but keeps one rollback version and unknown folders", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-prune-"));
 try {
  const fixture = runtimeFixture({ version: "8.0.0" });
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const makeVersion = async (version, installedAt) => {
   const dir = path.join(runtimeRoot, version);
   await mkdir(dir, { recursive: true });
   await writeFile(path.join(dir, "runtime.json"), JSON.stringify({ product: "httprunner-harness", version, installedAt }));
  };
  await makeVersion("6.0.0", "2026-01-01T00:00:00.000Z");
  await makeVersion("7.0.0", "2026-02-01T00:00:00.000Z");
  await mkdir(path.join(runtimeRoot, "user-data"), { recursive: true });
  await writeFile(path.join(runtimeRoot, "user-data", "keep.txt"), "keep");
  const manager = new HttpRunnerRuntimeManager({ appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64", maxPreviousVersions: 1 });
  await manager.initialize();
  const entries = await readdir(runtimeRoot);
  assert.ok(entries.includes("8.0.0"));
  assert.ok(entries.includes("7.0.0"));
  assert.equal(entries.includes("6.0.0"), false);
  assert.ok(entries.includes("user-data"));
  assert.equal(await readFile(path.join(runtimeRoot, "user-data", "keep.txt"), "utf8"), "keep");
 } finally { await rm(root, { recursive: true, force: true }); }
});

test("allows disabling previous-version retention without deleting unknown directories", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "harness-runtime-prune-none-"));
 try {
  const fixture = runtimeFixture({ version: "9.0.0" });
  const runtimeRoot = path.join(root, "runtime", "httprunner");
  const oldDir = path.join(runtimeRoot, "7.0.0");
  await mkdir(oldDir, { recursive: true });
  await writeFile(path.join(oldDir, "runtime.json"), JSON.stringify({ product: "httprunner-harness", version: "7.0.0", installedAt: "2026-02-01T00:00:00.000Z" }));
  await mkdir(path.join(runtimeRoot, "manual-backup"), { recursive: true });
  const manager = new HttpRunnerRuntimeManager({ appDataDir: root, manifestUrl: "https://downloads.example.invalid/manifest", publicKeyPem: fixture.publicKeyPem, fetchImpl: fixture.fetchImpl, spawnImpl: fixture.spawnImpl, platform: "darwin", arch: "arm64", maxPreviousVersions: 0 });
  await manager.initialize();
  const entries = await readdir(runtimeRoot);
  assert.equal(entries.includes("7.0.0"), false);
  assert.ok(entries.includes("manual-backup"));
 } finally { await rm(root, { recursive: true, force: true }); }
});
