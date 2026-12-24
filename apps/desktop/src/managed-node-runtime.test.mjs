import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { prepareManagedNodeRuntime } from "./managed-node-runtime.mjs";

const releaseUrl = "https://github.com/win-123/httprunner-harness/releases/download/httprunner-dev-123-1/node-manifest.json";
const manifest = {
  schemaVersion: 1,
  product: "httprunner-harness",
  runtime: "Node.js",
  version: "24.22.3",
  releaseDate: "2026-10-01",
  artifacts: {
    "darwin-arm64": { url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz", fileName: "node-v24.22.3-darwin-arm64.tar.gz", sha256: "a".repeat(64), size: 1024 * 1024 },
    "darwin-x64": { url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-x64.tar.gz", fileName: "node-v24.22.3-darwin-x64.tar.gz", sha256: "b".repeat(64), size: 1024 * 1024 },
    "win32-arm64": { url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-arm64.zip", fileName: "node-v24.22.3-win-arm64.zip", sha256: "c".repeat(64), size: 1024 * 1024 },
    "win32-x64": { url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip", fileName: "node-v24.22.3-win-x64.zip", sha256: "d".repeat(64), size: 1024 * 1024 },
  },
};

function signedManifest() {
  const pair = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const payload = Buffer.from(JSON.stringify(manifest));
  const envelope = { payload: payload.toString("base64"), signature: crypto.sign(null, payload, pair.privateKey).toString("base64") };
  return { envelope, publicKeyPem };
}

test("authenticates release metadata before invoking the managed runtime installer", async () => {
  const { envelope, publicKeyPem } = signedManifest();
  let installArgs;
  const result = await prepareManagedNodeRuntime({
    appDataDir: "/app-data",
    publicKeyPem,
    manifestUrl: releaseUrl,
    platform: "darwin",
    arch: "arm64",
    fetchImpl: async url => new Response(JSON.stringify(envelope), { status: 200, headers: { "content-type": "application/json" } }),
    installImpl: async args => { installArgs = args; return { executablePath: "/app-data/runtime/node/node-24.22.3-darwin-arm64/node", version: "24.22.3", target: "darwin-arm64", reused: false }; },
  });
  assert.equal(result.manifestVersion, "24.22.3");
  assert.equal(result.target, "darwin-arm64");
  assert.deepEqual(installArgs.manifestEnvelope, envelope);
});

test("rejects an invalid signature without invoking the installer", async () => {
  const { envelope, publicKeyPem } = signedManifest();
  envelope.signature = Buffer.alloc(64).toString("base64");
  let installCalled = false;
  await assert.rejects(prepareManagedNodeRuntime({
    appDataDir: "/app-data",
    publicKeyPem,
    manifestUrl: releaseUrl,
    fetchImpl: async () => new Response(JSON.stringify(envelope), { status: 200 }),
    installImpl: async () => { installCalled = true; },
  }), /signature verification failed/);
  assert.equal(installCalled, false);
});

test("rejects missing trust anchors and non-release URLs before network access", async () => {
  const noNetwork = () => { throw new Error("network must not be called"); };
  await assert.rejects(prepareManagedNodeRuntime({ appDataDir: "/app-data", publicKeyPem: null, manifestUrl: releaseUrl, fetchImpl: noNetwork }), /trust anchor is missing/);
  const { publicKeyPem } = signedManifest();
  await assert.rejects(prepareManagedNodeRuntime({ appDataDir: "/app-data", publicKeyPem, manifestUrl: "https://example.com/manifest.json", fetchImpl: noNetwork }), /outside the approved/);
});

test("rejects a release download redirected to an untrusted host", async () => {
  const { envelope, publicKeyPem } = signedManifest();
  await assert.rejects(prepareManagedNodeRuntime({
    appDataDir: "/app-data",
    publicKeyPem,
    manifestUrl: releaseUrl,
    fetchImpl: async () => {
      const response = new Response(JSON.stringify(envelope), { status: 200 });
      Object.defineProperty(response, "url", { value: "https://evil.example/manifest.json" });
      return response;
    },
    installImpl: async () => { throw new Error("installer must not run"); },
  }), /untrusted release host/);
});
