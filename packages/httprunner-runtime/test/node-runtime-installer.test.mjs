import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { downloadVerifiedNodeRuntimeArchive } from "../src/node-runtime-installer.mjs";

function signedFixture({ bytes = Buffer.alloc(1024 * 1024 + 16, 0x5a), target = "darwin-arm64" } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const version = "24.22.3";
  const artifacts = {};
  for (const key of ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"]) {
    const platform = key.startsWith("win32-") ? "win" : "darwin";
    const arch = key.endsWith("-arm64") ? "arm64" : "x64";
    const fileName = `node-v${version}-${platform}-${arch}.${platform === "win" ? "zip" : "tar.gz"}`;
    artifacts[key] = {
      url: `https://nodejs.org/dist/v${version}/${fileName}`,
      fileName,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    };
  }
  const manifest = {
    schemaVersion: 1, product: "httprunner-harness", runtime: "Node.js",
    version, releaseDate: "2026-12-01", artifacts,
  };
  const payload = Buffer.from(JSON.stringify(manifest));
  const manifestEnvelope = {
    payload: payload.toString("base64"),
    signature: crypto.sign(null, payload, privateKey).toString("base64"),
  };
  return {
    bytes, manifestEnvelope,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    artifact: artifacts[target],
  };
}

function response(url, bytes, { contentLength = String(bytes.length), finalUrl = url } = {}) {
  return {
    ok: true, status: 200, url: finalUrl,
    headers: { get: name => name.toLowerCase() === "content-length" ? contentLength : null },
    body: Readable.toWeb(Readable.from([bytes])),
  };
}

async function assertDownloadDirectoryWasNotCreated(root) {
  await assert.rejects(
    readdir(path.join(root, "runtime", "node-downloads")),
    { code: "ENOENT" },
  );
}

test("downloads a signed Node archive, verifies SHA-256, and atomically publishes it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-download-"));
  try {
    const fixture = signedFixture(), progress = [];
    const result = await downloadVerifiedNodeRuntimeArchive({
      appDataDir: root, manifestEnvelope: fixture.manifestEnvelope,
      publicKeyPem: fixture.publicKeyPem, platform: "darwin", arch: "arm64",
      fetchImpl: async url => response(url, fixture.bytes),
      onProgress: value => progress.push(value),
    });
    assert.equal(result.fileName, fixture.artifact.fileName);
    assert.deepEqual(await readFile(result.archivePath), fixture.bytes);
    assert.equal(progress.at(-1).received, fixture.bytes.length);
    assert.deepEqual(await readdir(path.dirname(result.archivePath)), [fixture.artifact.fileName]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects tampered archive bytes and removes partial files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-download-bad-hash-"));
  try {
    const fixture = signedFixture();
    await assert.rejects(downloadVerifiedNodeRuntimeArchive({
      appDataDir: root, manifestEnvelope: fixture.manifestEnvelope,
      publicKeyPem: fixture.publicKeyPem, platform: "darwin", arch: "arm64",
      fetchImpl: async url => response(url, Buffer.alloc(fixture.bytes.length, 0x41)),
    }), /SHA-256 verification failed/);
    assert.deepEqual(await readdir(path.join(root, "runtime", "node-downloads")), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects incorrect content length, redirects, and HTTP errors before publishing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-download-response-"));
  try {
    const fixture = signedFixture();
    const args = {
      appDataDir: root, manifestEnvelope: fixture.manifestEnvelope,
      publicKeyPem: fixture.publicKeyPem, platform: "darwin", arch: "arm64",
    };
    await assert.rejects(downloadVerifiedNodeRuntimeArchive({
      ...args, fetchImpl: async url => response(url, fixture.bytes, { contentLength: "999" }),
    }), /size does not match/);
    await assert.rejects(downloadVerifiedNodeRuntimeArchive({
      ...args, fetchImpl: async url => response(url, fixture.bytes, { finalUrl: "https://example.com/redirect" }),
    }), /redirected away/);
    await assert.rejects(downloadVerifiedNodeRuntimeArchive({
      ...args, fetchImpl: async () => ({ ok: false, status: 503, body: null }),
    }), /HTTP 503/);
    await assertDownloadDirectoryWasNotCreated(root);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects incomplete streams and leaves no partial archive", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-node-download-short-"));
  try {
    const fixture = signedFixture();
    await assert.rejects(downloadVerifiedNodeRuntimeArchive({
      appDataDir: root, manifestEnvelope: fixture.manifestEnvelope,
      publicKeyPem: fixture.publicKeyPem, platform: "darwin", arch: "arm64",
      fetchImpl: async url => response(url, fixture.bytes.subarray(0, fixture.bytes.length - 1), { contentLength: null }),
    }), /incomplete or has an unexpected size/);
    assert.deepEqual(await readdir(path.join(root, "runtime", "node-downloads")), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});
