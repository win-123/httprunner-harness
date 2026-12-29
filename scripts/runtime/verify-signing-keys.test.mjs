import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { validateNodeSigningKeyPair, validateSigningKeyPair } from "./verify-signing-keys.mjs";

function keyPair() {
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    privatePem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

test("accepts a matching Ed25519 key pair", () => {
  const pair = keyPair();
  assert.equal(validateSigningKeyPair({
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: pair.privatePem,
    HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: pair.publicPem,
  }), true);
});

test("accepts PEM values with escaped newlines", () => {
  const pair = keyPair();
  assert.equal(validateSigningKeyPair({
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: pair.privatePem.replace(/\n/g, "\\n"),
    HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: pair.publicPem.replace(/\n/g, "\\n"),
  }), true);
});

test("rejects missing signing configuration without exposing key material", () => {
  assert.throws(
    () => validateSigningKeyPair({}),
    error => error.message.includes("HTTPRUNNER_MANIFEST_PRIVATE_KEY") && error.message.includes("HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY") && !error.message.includes("PRIVATE KEY-----"),
  );
});

test("rejects a public key that does not match the private key", () => {
  const privatePair = keyPair();
  const otherPair = keyPair();
  assert.throws(() => validateSigningKeyPair({
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: privatePair.privatePem,
    HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: otherPair.publicPem,
  }), /does not match/);
});

test("rejects non-Ed25519 signing keys", () => {
  const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.throws(() => validateSigningKeyPair({
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  }), /must both use Ed25519/);
});

test("rejects malformed PEM values", () => {
  assert.throws(() => validateSigningKeyPair({
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: "not a private key",
    HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: "not a public key",
  }), /PEM is invalid/);
});

test("accepts a signing private key matching any key in a rotation trust set", () => {
  const active = keyPair();
  const next = keyPair();
  assert.equal(validateSigningKeyPair({
    HTTPRUNNER_MANIFEST_PRIVATE_KEY: next.privatePem,
    HTTPRUNNER_RUNTIME_MANIFEST_PUBLIC_KEY: JSON.stringify([active.publicPem, next.publicPem]),
  }), true);
});

test("accepts a matching independent Node runtime Ed25519 key pair", () => {
  const pair = keyPair();
  assert.equal(validateNodeSigningKeyPair({
    HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY: pair.privatePem,
    HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY: pair.publicPem,
  }), true);
});

test("rejects a mismatched Node runtime signing key pair", () => {
  const privatePair = keyPair();
  const otherPair = keyPair();
  assert.throws(() => validateNodeSigningKeyPair({
    HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY: privatePair.privatePem,
    HTTPRUNNER_NODE_RUNTIME_MANIFEST_PUBLIC_KEY: otherPair.publicPem,
  }), /does not match/);
});

test("rejects missing Node runtime signing configuration", () => {
  assert.throws(() => validateNodeSigningKeyPair({}), /HTTPRUNNER_NODE_RUNTIME_MANIFEST_PRIVATE_KEY/);
});
