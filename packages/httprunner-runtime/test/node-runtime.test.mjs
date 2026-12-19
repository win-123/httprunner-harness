import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  getNodeRuntimeArtifact,
  isSupportedAgentNodeVersion,
  validateNodeRuntimeManifest,
  verifySignedNodeRuntimeManifest,
} from "../src/node-runtime.mjs";

function fixture(version = "24.22.3") {
  const artifacts = {};
  for (const target of ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"]) {
    const platform = target.startsWith("win32-") ? "win" : "darwin";
    const arch = target.endsWith("-arm64") ? "arm64" : "x64";
    const fileName = `node-v${version}-${platform}-${arch}.${platform === "win" ? "zip" : "tar.gz"}`;
    artifacts[target] = {
      url: `https://nodejs.org/dist/v${version}/${fileName}`,
      fileName,
      sha256: "a".repeat(64),
      size: 20 * 1024 * 1024,
    };
  }
  return { schemaVersion: 1, product: "httprunner-harness", runtime: "Node.js", version, releaseDate: "2026-12-01", artifacts };
}

test("validates signed Node runtime metadata for all four desktop targets", () => {
  const manifest = fixture();
  assert.equal(validateNodeRuntimeManifest(manifest), manifest);
  assert.equal(getNodeRuntimeArtifact("darwin", "arm64", manifest).fileName, "node-v24.22.3-darwin-arm64.tar.gz");
  assert.equal(getNodeRuntimeArtifact("win32", "x64", manifest).fileName, "node-v24.22.3-win-x64.zip");
});

test("enforces the Agent SDK Node engine range and rejects Node 25", () => {
  for (const version of ["24.22.3", "24.99.0", "26.13.1", "27.0.0"]) assert.equal(isSupportedAgentNodeVersion(version), true);
  for (const version of ["20.20.0", "24.22.2", "25.0.0", "26.13.0", "v24.22.3", "24.22"]) assert.equal(isSupportedAgentNodeVersion(version), false);
});

test("rejects malformed metadata, unsupported targets, and untrusted artifact URLs", () => {
  assert.throws(() => validateNodeRuntimeManifest(null), /Invalid managed Node runtime manifest/);
  assert.throws(() => getNodeRuntimeArtifact("linux", "x64", fixture()), /No managed Node runtime published for linux-x64/);
  const wrongDigest = fixture(); wrongDigest.artifacts["darwin-x64"].sha256 = "bad";
  assert.throws(() => validateNodeRuntimeManifest(wrongDigest), /Invalid managed Node runtime artifact/);
  const wrongHost = fixture(); wrongHost.artifacts["darwin-x64"].url = wrongHost.artifacts["darwin-x64"].url.replace("nodejs.org", "example.com");
  assert.throws(() => validateNodeRuntimeManifest(wrongHost), /Untrusted managed Node runtime URL/);
  const wrongPath = fixture(); wrongPath.artifacts["darwin-x64"].url += "?mirror=1";
  assert.throws(() => validateNodeRuntimeManifest(wrongPath), /Untrusted managed Node runtime URL/);
  const wrongVersion = fixture("25.0.0");
  assert.throws(() => validateNodeRuntimeManifest(wrongVersion), /Node.js 25/);
  const wrongSize = fixture(); wrongSize.artifacts["win32-x64"].size = 0;
  assert.throws(() => validateNodeRuntimeManifest(wrongSize), /Invalid managed Node runtime artifact/);
});

test("verifies Ed25519 signatures with an independent Node runtime trust anchor", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const manifest = fixture();
  const payload = Buffer.from(JSON.stringify(manifest));
  const envelope = {
    payload: payload.toString("base64"),
    signature: crypto.sign(null, payload, privateKey).toString("base64"),
  };
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  assert.deepEqual(verifySignedNodeRuntimeManifest(envelope, publicKeyPem), manifest);
  assert.throws(() => verifySignedNodeRuntimeManifest(envelope, undefined), /public key is not configured/);
  assert.throws(() => verifySignedNodeRuntimeManifest({ ...envelope, signature: Buffer.alloc(64).toString("base64") }, publicKeyPem), /signature verification failed/);
  const tampered = { ...envelope, payload: Buffer.from(JSON.stringify({ ...manifest, version: "24.22.4" })).toString("base64") };
  assert.throws(() => verifySignedNodeRuntimeManifest(tampered, publicKeyPem), /signature verification failed/);
});
