import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { verifyPublishedManifest } from "./verify-published-manifest.mjs";

function signedFixture() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const manifest = {
    schemaVersion: 1,
    product: "httprunner-harness",
    version: "5.0.0",
    sourceCommit: "47996ed22fb19dd911e382002cceb898a2897f06",
    artifacts: {
      "darwin-x64": { url: "https://example.invalid/hrp", sha256: "a".repeat(64), size: 1, fileName: "hrp" },
    },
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

test("accepts the published manifest only when its signature matches the packaging trust anchor", async () => {
  const fixture = signedFixture();
  const result = await verifyPublishedManifest({
    publicKeyPem: fixture.publicKeyPem,
    manifestUrl: "https://example.invalid/manifest.json",
    fetchImpl: async url => ({ ok: true, status: 200, url, json: async () => fixture.envelope }),
  });
  assert.deepEqual(result, {
    version: "5.0.0",
    sourceCommit: "47996ed22fb19dd911e382002cceb898a2897f06",
    targets: ["darwin-x64"],
  });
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
