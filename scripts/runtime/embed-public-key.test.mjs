import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { validatePublicKey } from "./embed-public-key.mjs";

function publicPem(type = "ed25519") {
  const pair = type === "ed25519"
    ? crypto.generateKeyPairSync("ed25519")
    : crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return pair.publicKey.export({ type: "spki", format: "pem" }).toString();
}

test("normalizes escaped PEM newlines before embedding the trust anchor", () => {
  const pem = publicPem();
  assert.equal(validatePublicKey(pem.replace(/\n/g, "\\n")), pem);
});

test("accepts a standard multiline Ed25519 public key", () => {
  const pem = publicPem();
  assert.equal(validatePublicKey(pem), pem);
});

test("rejects non-Ed25519 public keys", () => {
  assert.throws(() => validatePublicKey(publicPem("rsa")), /must be Ed25519/);
});

test("rejects missing or non-PEM values", () => {
  assert.throws(() => validatePublicKey(undefined), /public key PEM/);
  assert.throws(() => validatePublicKey("not a public key"), /public key PEM/);
});

test("accepts a JSON list of Ed25519 public keys for trust-anchor rotation", async () => {
  const first = publicPem();
  const second = publicPem();
  const { validatePublicKeys } = await import("./embed-public-key.mjs");
  assert.deepEqual(validatePublicKeys(JSON.stringify([first, second])), [first, second]);
});

test("rejects duplicate keys and oversized trust-anchor lists", async () => {
  const { validatePublicKeys } = await import("./embed-public-key.mjs");
  const pem = publicPem();
  assert.throws(() => validatePublicKeys([pem, pem]), /duplicate/);
  assert.throws(() => validatePublicKeys([pem, pem, publicPem(), publicPem(), publicPem()]), /between one and four/);
});

test("validates and normalizes HTTPS runtime manifest URLs", async () => {
  const { validateManifestUrl, DEFAULT_RUNTIME_MANIFEST_URL } = await import("./embed-public-key.mjs");
  assert.equal(validateManifestUrl(DEFAULT_RUNTIME_MANIFEST_URL), DEFAULT_RUNTIME_MANIFEST_URL);
  assert.equal(validateManifestUrl("https://example.test/runtime/manifest.json"), "https://example.test/runtime/manifest.json");
});

test("rejects insecure or credential-bearing runtime manifest URLs", async () => {
  const { validateManifestUrl } = await import("./embed-public-key.mjs");
  assert.throws(() => validateManifestUrl("http://example.test/manifest.json"), /must use HTTPS/);
  assert.throws(() => validateManifestUrl("https://user:pass@example.test/manifest.json"), /must use HTTPS/);
  assert.throws(() => validateManifestUrl("not a URL"), /valid HTTPS URL/);
});
