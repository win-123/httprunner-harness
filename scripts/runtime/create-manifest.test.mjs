import assert from "node:assert/strict";
import crypto from "node:crypto";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { verifySignedManifest } from "../../packages/httprunner-runtime/src/index.mjs";

const script = fileURLToPath(new URL("./create-manifest.mjs", import.meta.url));
const sourceCommit = "47996ed22fb19dd911e382002cceb898a2897f06";
const targets = [
  "darwin-x64-hrp",
  "darwin-arm64-hrp",
  "win32-x64-hrp.exe",
  "win32-arm64-hrp.exe",
];

async function fixture(t, { omit } = {}) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "httprunner-manifest-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dist = path.join(cwd, "dist");
  await mkdir(dist);
  for (const name of targets) {
    if (name !== omit) await writeFile(path.join(dist, name), `fixture-binary:${name}`);
  }
  const keys = crypto.generateKeyPairSync("ed25519");
  const privateKey = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  const env = {
    ...process.env,
    HTTPRUNNER_RUNTIME_VERSION: "5.0.0",
    HTTPRUNNER_SOURCE_COMMIT: sourceCommit,
    HTTPRUNNER_RELEASE_TAG: "httprunner-runtime-latest",
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: privateKey,
    GITHUB_REPOSITORY: "win-123/httprunner-harness",
  };
  return { cwd, dist, env, publicKey };
}

test("creates a verifiable signed manifest for all four runtime assets", async t => {
  const f = await fixture(t);
  const run = spawnSync(process.execPath, [script], { cwd: f.cwd, env: f.env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const envelope = JSON.parse(await readFile(path.join(f.dist, "manifest.json"), "utf8"));
  const manifest = verifySignedManifest(envelope, f.publicKey);
  assert.equal(manifest.version, "5.0.0");
  assert.equal(manifest.sourceCommit, sourceCommit);
  assert.deepEqual(Object.keys(manifest.artifacts).sort(), [
    "darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64",
  ]);
  for (const [target, artifact] of Object.entries(manifest.artifacts)) {
    assert.ok(artifact.size > 0);
    assert.match(artifact.sha256, /^[a-f0-9]{64}$/);
    assert.ok(artifact.url.startsWith("https://github.com/win-123/httprunner-harness/releases/download/httprunner-runtime-latest/runtime-5.0.0-"));\n    const assetName = new URL(artifact.url).pathname.split("/").at(-1);\n    assert.match(assetName, /^runtime-5\\.0\\.0-(darwin|win32)-(x64|arm64)-[a-f0-9]{64}\\.(bin|exe)$/);\n    await access(path.join(f.dist, assetName));
    assert.equal(artifact.fileName, target.startsWith("win32-") ? "hrp.exe" : "hrp");
  }
  const tampered = { ...envelope, payload: Buffer.from(JSON.stringify({ ...manifest, version: "5.0.1" })).toString("base64") };
  assert.throws(() => verifySignedManifest(tampered, f.publicKey), /signature verification failed/);
});

test("refuses to publish a manifest when any platform binary is missing", async t => {
  const f = await fixture(t, { omit: "win32-arm64-hrp.exe" });
  const run = spawnSync(process.execPath, [script], { cwd: f.cwd, env: f.env, encoding: "utf8" });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Missing or invalid artifact: win32-arm64-hrp\.exe/);
});
