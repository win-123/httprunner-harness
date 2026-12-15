import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { cp, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { HttpRunnerRuntimeManager } from "../src/index.mjs";

function makeManifest(version, artifact) {
  return {
    schemaVersion: 1,
    product: "httprunner-harness",
    engine: "HttpRunner",
    version,
    sourceCommit: "a".repeat(40),
    artifacts: {
      "darwin-arm64": {
        url: "https://runtime.example.test/hrp",
        sha256: crypto.createHash("sha256").update(artifact).digest("hex"),
        size: artifact.length,
        fileName: "hrp",
      },
    },
  };
}

function fakeSpawn(executable, args) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => true;
  if (args[0] === "-v") {
    setImmediate(async () => {
      const contents = await readFile(executable, "utf8");
      const version = contents === "runtime-one" ? "1.0.0" : "2.0.0";
      child.stdout.end(version + "\n", () => {
        child.exitCode = 0;
        child.emit("close", 0, null);
      });
    });
  }
  return child;
}

test("spawnHrp refreshes a cached runtime when another installer reclaimed its version", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-recovery-"));
  try {
    const artifacts = {
      "1.0.0": Buffer.from("runtime-one"),
      "2.0.0": Buffer.from("runtime-two"),
    };
    let manifest = makeManifest("1.0.0", artifacts["1.0.0"]);
    const downloaded = [];
    const manager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: fakeSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => {
        const artifact = artifacts[manifest.version];
        downloaded.push(manifest.version);
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
          body: Readable.toWeb(Readable.from([artifact])),
        };
      },
    });
    manager.fetchManifest = async () => manifest;

    const first = await manager.initialize();
    assert.equal(first.version, "1.0.0");

    // Simulate a second application instance upgrading and reclaiming v1 after
    // this manager cached its successful initialization result.
    await rm(first.installDir, { recursive: true, force: true });
    manifest = makeManifest("2.0.0", artifacts["2.0.0"]);

    const child = await manager.spawnHrp(["run", "smoke.yml"]);
    assert.ok(child instanceof EventEmitter);
    assert.equal(manager.result.version, "2.0.0");
    assert.deepEqual(downloaded, ["1.0.0", "2.0.0"]);
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("runtime manifest redirects cannot downgrade a signed HTTPS request to HTTP", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-https-redirect-"));
 try {
  const requests = [];
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root,
   manifestUrl: "https://runtime.example.test/manifest",
   platform: "darwin",
   arch: "arm64",
   fetchImpl: async (url, options) => {
    requests.push({ url, redirect: options.redirect });
    return {
     ok: false,
     status: 302,
     headers: { get: name => name.toLowerCase() === "location" ? "http://attacker.example.test/manifest" : null },
     body: { cancel: async () => {} },
     url,
    };
   },
  });
  await assert.rejects(manager.fetchManifest(), /redirects must remain on HTTPS/);
  assert.deepEqual(requests, [{ url: "https://runtime.example.test/manifest", redirect: "manual" }]);
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});

test("runtime manifest follows bounded HTTPS redirects", async () => {
 const root = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-https-redirect-chain-"));
 try {
  const requests = [];
  const keyPair = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" });
  const manifest = makeManifest("1.0.0", Buffer.from("runtime-one"));
  const payload = Buffer.from(JSON.stringify(manifest));
  const envelope = {
   payload: payload.toString("base64"),
   signature: crypto.sign(null, payload, keyPair.privateKey).toString("base64"),
  };
  const manager = new HttpRunnerRuntimeManager({
   appDataDir: root,
   manifestUrl: "https://runtime.example.test/manifest",
   publicKeyPem,
   platform: "darwin",
   arch: "arm64",
   fetchImpl: async (url, options) => {
    requests.push(url);
    if (url === "https://runtime.example.test/manifest") {
     return { status: 302, ok: false, headers: { get: name => name.toLowerCase() === "location" ? "/v1/manifest" : null }, body: { cancel: async () => {} }, url };
    }
    return { status: 200, ok: true, url, headers: { get: () => null }, json: async () => envelope };
   },
  });
  const verified = await manager.fetchManifest();
  assert.equal(verified.version, "1.0.0");
  assert.deepEqual(requests, [
   "https://runtime.example.test/manifest",
   "https://runtime.example.test/v1/manifest",
  ]);
 } finally {
  await rm(root, { recursive: true, force: true });
 }
});


test("initialize can retry cleanly after a transient runtime download failure", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-download-retry-"));
  try {
    const artifact = Buffer.from("runtime-one");
    const manifest = makeManifest("1.0.0", artifact);
    let attempts = 0;
    const manager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: fakeSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => {
        attempts += 1;
        if (attempts === 1) throw new Error("simulated temporary network outage");
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
          body: Readable.toWeb(Readable.from([artifact])),
        };
      },
    });
    manager.fetchManifest = async () => manifest;

    await assert.rejects(manager.initialize(), /simulated temporary network outage/);
    assert.equal(manager.getSnapshot().phase, "error");
    assert.equal(manager.getSnapshot().available, false);

    const recovered = await manager.initialize();
    assert.equal(recovered.version, "1.0.0");
    assert.equal(manager.getSnapshot().phase, "ready");
    assert.equal(manager.getSnapshot().available, true);
    assert.equal(attempts, 2);
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("initialize removes a corrupt partial artifact and succeeds on a clean retry", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-integrity-retry-"));
  try {
    const expected = Buffer.from("runtime-one");
    const corrupt = Buffer.from("runtime-bad");
    const manifest = makeManifest("1.0.0", expected);
    let attempts = 0;
    const manager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: fakeSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => {
        attempts += 1;
        const body = attempts === 1 ? corrupt : expected;
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: name => name.toLowerCase() === "content-length" ? String(body.length) : null },
          body: Readable.toWeb(Readable.from([body])),
        };
      },
    });
    manager.fetchManifest = async () => manifest;

    await assert.rejects(manager.initialize(), /artifact integrity verification failed/);
    assert.equal(manager.getSnapshot().phase, "error");
    assert.equal(manager.getSnapshot().available, false);

    const recovered = await manager.initialize();
    assert.equal(recovered.version, "1.0.0");
    assert.equal(manager.getSnapshot().available, true);
    assert.equal(attempts, 2);

    const runtimeRoot = path.join(appDataDir, "runtime", "httprunner");
    const entries = await (await import("node:fs/promises")).readdir(runtimeRoot);
    assert.equal(entries.some(name => name.startsWith(".staging-")), false);
    assert.equal(await readFile(recovered.executable, "utf8"), "runtime-one");
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("initialize restores the previous healthy runtime when staged directory promotion fails", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-promotion-rollback-"));
  try {
    const artifact = Buffer.from("runtime-one");
    const manifest = makeManifest("1.0.0", artifact);
    const firstManager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: fakeSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => ({
        ok: true,
        status: 200,
        url,
        headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
        body: Readable.toWeb(Readable.from([artifact])),
      }),
    });
    firstManager.fetchManifest = async () => manifest;
    const installed = await firstManager.initialize();
    assert.equal(installed.version, "1.0.0");

    // A new pinned source commit forces a refresh while preserving the old runtime as backup.
    const refreshedManifest = { ...manifest, sourceCommit: "b".repeat(40) };
    let failPromotion = true;
    const retryManager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: fakeSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      renameImpl: async (source, destination) => {
        if (failPromotion && path.basename(source).startsWith(".staging-") &&
            path.basename(destination) === "1.0.0") {
          failPromotion = false;
          const error = new Error("simulated staged directory promotion failure");
          error.code = "EIO";
          throw error;
        }
        return rename(source, destination);
      },
      fetchImpl: async url => ({
        ok: true,
        status: 200,
        url,
        headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
        body: Readable.toWeb(Readable.from([artifact])),
      }),
    });
    retryManager.fetchManifest = async () => refreshedManifest;

    await assert.rejects(retryManager.initialize(), /simulated staged directory promotion failure/);
    const restoredExecutable = path.join(installed.installDir, "hrp");
    assert.equal(await readFile(restoredExecutable, "utf8"), "runtime-one");

    const entries = await readdir(path.join(appDataDir, "runtime", "httprunner"));
    assert.equal(entries.some(name => name.startsWith(".backup-1.0.0-")), false);
    const recovered = await retryManager.initialize();
    assert.equal(recovered.version, "1.0.0");
    assert.equal(await readFile(recovered.executable, "utf8"), "runtime-one");
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("initialize rejects a corrupted interrupted backup and installs a verified runtime", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-corrupt-backup-"));
  try {
    const artifact = Buffer.from("runtime-one");
    const manifest = makeManifest("1.0.0", artifact);
    let downloads = 0;
    const manager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: fakeSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => {
        downloads += 1;
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
          body: Readable.toWeb(Readable.from([artifact])),
        };
      },
    });
    manager.fetchManifest = async () => manifest;
    const installed = await manager.initialize();
    const backupDir = path.join(appDataDir, "runtime", "httprunner", ".backup-1.0.0-interrupted");
    await rename(installed.installDir, backupDir);
    await writeFile(path.join(backupDir, "hrp"), "tampered-runtime");

    // Simulate a fresh application process discovering an interrupted install.
    manager.initialization = null;
    manager.result = null;
    const recovered = await manager.initialize();
    assert.equal(downloads, 2);
    assert.equal(await readFile(recovered.executable, "utf8"), "runtime-one");
    assert.equal(await readFile(path.join(backupDir, "hrp"), "utf8"), "tampered-runtime");
    assert.equal(recovered.installDir, installed.installDir);
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("initialize refuses an unhealthy interrupted backup and installs a fresh runtime", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-unhealthy-backup-"));
  try {
    const artifact = Buffer.from("runtime-one");
    const manifest = makeManifest("1.0.0", artifact);
    let downloads = 0;
    const backupAwareSpawn = (executable, args) => {
      if (args[0] !== "-v" || !executable.includes(".backup-")) return fakeSpawn(executable, args);
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.signalCode = null;
      child.kill = () => true;
      setImmediate(() => {
        child.stdout.end("9.9.9\\n", () => {
          child.exitCode = 0;
          child.emit("close", 0, null);
        });
      });
      return child;
    };
    const manager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: backupAwareSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => {
        downloads += 1;
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
          body: Readable.toWeb(Readable.from([artifact])),
        };
      },
    });
    manager.fetchManifest = async () => manifest;
    const installed = await manager.initialize();
    const backupDir = path.join(appDataDir, "runtime", "httprunner", ".backup-1.0.0-interrupted");
    await rename(installed.installDir, backupDir);

    // A fresh manager must run the backup health check rather than trust its metadata.
    const restartedManager = new HttpRunnerRuntimeManager({
      appDataDir,
      platform: "darwin",
      arch: "arm64",
      spawnImpl: backupAwareSpawn,
      processIdentityImpl: async pid => "test-process:" + pid,
      fetchImpl: async url => {
        downloads += 1;
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
          body: Readable.toWeb(Readable.from([artifact])),
        };
      },
    });
    restartedManager.fetchManifest = async () => manifest;

    const recovered = await restartedManager.initialize();
    assert.equal(downloads, 2);
    assert.equal(await readFile(recovered.executable, "utf8"), "runtime-one");
    assert.equal(await readFile(path.join(backupDir, "hrp"), "utf8"), "runtime-one");
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("initialize rejects an interrupted backup with mismatched runtime metadata", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-metadata-backup-"));
  try {
    const artifact = Buffer.from("runtime-one");
    const manifest = makeManifest("1.0.0", artifact);
    let downloads = 0;
    const createManager = () => {
      const manager = new HttpRunnerRuntimeManager({
        appDataDir,
        platform: "darwin",
        arch: "arm64",
        spawnImpl: fakeSpawn,
        processIdentityImpl: async pid => "test-process:" + pid,
        fetchImpl: async url => {
          downloads += 1;
          return {
            ok: true,
            status: 200,
            url,
            headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
            body: Readable.toWeb(Readable.from([artifact])),
          };
        },
      });
      manager.fetchManifest = async () => manifest;
      return manager;
    };

    const installed = await createManager().initialize();
    const backupDir = path.join(appDataDir, "runtime", "httprunner", ".backup-1.0.0-interrupted");
    await rename(installed.installDir, backupDir);
    const metadataPath = path.join(backupDir, "runtime.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    metadata.version = "9.9.9";
    await writeFile(metadataPath, JSON.stringify(metadata));

    const recovered = await createManager().initialize();
    assert.equal(downloads, 2);
    assert.equal(await readFile(recovered.executable, "utf8"), "runtime-one");
    assert.equal(JSON.parse(await readFile(metadataPath, "utf8")).version, "9.9.9");
    assert.equal(recovered.installDir, installed.installDir);
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});


test("initialize skips a newer invalid backup and restores an older healthy backup", async () => {
  const appDataDir = await mkdtemp(path.join(os.tmpdir(), "hrh-runtime-backup-fallback-"));
  try {
    const artifact = Buffer.from("runtime-one");
    const manifest = makeManifest("1.0.0", artifact);
    let downloads = 0;
    const createManager = () => {
      const manager = new HttpRunnerRuntimeManager({
        appDataDir,
        platform: "darwin",
        arch: "arm64",
        spawnImpl: fakeSpawn,
        processIdentityImpl: async pid => "test-process:" + pid,
        fetchImpl: async url => {
          downloads += 1;
          return {
            ok: true,
            status: 200,
            url,
            headers: { get: name => name.toLowerCase() === "content-length" ? String(artifact.length) : null },
            body: Readable.toWeb(Readable.from([artifact])),
          };
        },
      });
      manager.fetchManifest = async () => manifest;
      return manager;
    };

    const installed = await createManager().initialize();
    const runtimeRoot = path.join(appDataDir, "runtime", "httprunner");
    const healthyBackup = path.join(runtimeRoot, ".backup-1.0.0-healthy");
    const invalidBackup = path.join(runtimeRoot, ".backup-1.0.0-invalid");
    await rename(installed.installDir, healthyBackup);
    await cp(healthyBackup, invalidBackup, { recursive: true });
    const invalidMetadataPath = path.join(invalidBackup, "runtime.json");
    const invalidMetadata = JSON.parse(await readFile(invalidMetadataPath, "utf8"));
    invalidMetadata.sourceCommit = "c".repeat(40);
    await writeFile(invalidMetadataPath, JSON.stringify(invalidMetadata));

    // Make candidate ordering deterministic across filesystems and timestamp resolutions.
    await utimes(healthyBackup, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    await utimes(invalidBackup, new Date("2021-01-01T00:00:00Z"), new Date("2021-01-01T00:00:00Z"));

    const recovered = await createManager().initialize();
    assert.equal(downloads, 1);
    assert.equal(recovered.installDir, installed.installDir);
    assert.equal(await readFile(recovered.executable, "utf8"), "runtime-one");
    // Once a verified runtime is active, cleanup removes obsolete backups of this version.
    await assert.rejects(readFile(path.join(invalidBackup, "runtime.json")), { code: "ENOENT" });
    await assert.rejects(readFile(healthyBackup), { code: "ENOENT" });
  } finally {
    await rm(appDataDir, { recursive: true, force: true });
  }
});
