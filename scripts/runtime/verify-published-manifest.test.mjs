import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { verifyPublishedManifest } from "./verify-published-manifest.mjs";

function signedFixture({ omitTarget } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const artifact = { url: "https://example.invalid/hrp", sha256: "a".repeat(64), size: 1, fileName: "hrp" };
  const artifacts = {
    "darwin-arm64": { ...artifact },
    "darwin-x64": { ...artifact },
    "win32-arm64": { ...artifact, fileName: "hrp.exe" },
    "win32-x64": { ...artifact, fileName: "hrp.exe" },
  };
  if (omitTarget) delete artifacts[omitTarget];
  const manifest = {
    schemaVersion: 1,
    product: "httprunner-harness",
    engine: "HttpRunner",
    version: "5.0.0",
    sourceCommit: "47996ed22fb19dd911e382002cceb898a2897f06",
    artifacts,
  };
  const payload = Buffer.from(JSON.stringify(manifest));
  const envelope = {
    payload: payload.toString("base64"),
    signature: crypto.sign(null, payload, privateKey).toString("base64"),
  };
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    envelope,
  };
}

test("accepts the published manifest only when signature, engine, and all targets match", async () => {
  const fixture = signedFixture();
  const result = await verifyPublishedManifest({
    publicKeyPem: fixture.publicKeyPem,
    manifestUrl: "https://example.invalid/manifest.json",
    fetchImpl: async url => ({ ok: true, status: 200, url, json: async () => fixture.envelope }),
  });
  assert.deepEqual(result, {
    version: "5.0.0",
    sourceCommit: "47996ed22fb19dd911e382002cceb898a2897f06",
    targets: ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"],
  });
});

test("rejects a signed manifest that omits a supported platform artifact", async () => {
  const fixture = signedFixture({ omitTarget: "win32-arm64" });
  await assert.rejects(verifyPublishedManifest({
    publicKeyPem: fixture.publicKeyPem,
    manifestUrl: "https://example.invalid/manifest.json",
    fetchImpl: async url => ({ ok: true, status: 200, url, json: async () => fixture.envelope }),
  }), /all four supported platform artifacts/);
});

test("rejects a manifest signed by a different key", async () => {
  const fixture = signedFixture();
  const other = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
  await assert.rejects(verifyPublishedManifest({
    publicKeyPem: other,
    manifestUrl: "https://example.invalid/manifest.json",
    fetchImpl: async url => ({ ok: true, status: 200, url, json: async () => fixture.envelope }),
  }), /signature verification failed/);
});

test("rejects insecure manifest URLs and insecure redirect destinations", async () => {
  const fixture = signedFixture();
  await assert.rejects(verifyPublishedManifest({
    publicKeyPem: fixture.publicKeyPem,
    manifestUrl: "http://example.invalid/manifest.json",
  }), /must use HTTPS/);
  await assert.rejects(verifyPublishedManifest({
    publicKeyPem: fixture.publicKeyPem,
    manifestUrl: "https://example.invalid/manifest.json",
    fetchImpl: async () => ({ ok: true, status: 200, url: "http://downgrade.invalid/manifest.json", json: async () => fixture.envelope }),
  }), /request failed/);
});

test("accepts a published manifest signed by any trusted rotation key", async () => {
  const fixture = signedFixture();
  const next = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
  const result = await verifyPublishedManifest({
    publicKeyPem: JSON.stringify([next, fixture.publicKeyPem]),
    manifestUrl: "https://example.invalid/manifest.json",
    fetchImpl: async url => ({ ok: true, status: 200, url, json: async () => fixture.envelope }),
  });
  assert.equal(result.version, "5.0.0");
});
