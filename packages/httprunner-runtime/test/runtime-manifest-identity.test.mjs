import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { verifySignedManifest } from "../src/index.mjs";

test("rejects a signed manifest that identifies a different engine", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const manifest = {
    schemaVersion: 1,
    product: "httprunner-harness",
    engine: "OtherEngine",
    version: "5.0.0",
    sourceCommit: "47996ed22fb19dd911e382002cceb898a2897f06",
    artifacts: {
      "darwin-arm64": {
        url: "https://downloads.example.invalid/hrp",
        sha256: "a".repeat(64),
        size: 1,
        fileName: "hrp",
      },
    },
  };
  const payload = Buffer.from(JSON.stringify(manifest));
  const envelope = {
    payload: payload.toString("base64"),
    signature: crypto.sign(null, payload, privateKey).toString("base64"),
  };
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });

  assert.throws(
    () => verifySignedManifest(envelope, publicKeyPem),
    /Unsupported HttpRunner runtime manifest/,
  );
});
